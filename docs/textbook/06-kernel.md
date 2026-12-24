# 第 6 章 形状カーネル ── 立体を計算するしくみ

押し出し・カット・フィレット……。立体の形を実際に計算しているのが **形状カーネル** です。
SOLIDWORKS は Parasolid、Fusion は ShapeManager というカーネルを使っています。
カタチラボは **OpenCascade**（オープンカスケード）という、無料で公開されている本格的なカーネルを使っています。

この章のファイル：`src/kernel/build.ts`（計算の中身）、`src/kernel/worker.ts`（別の作業員）、`src/kernel/client.ts`（作業員への頼み方）。

## 6-1 立体の表し方：B-Rep とメッシュ

コンピューターで立体を表す方法は、大きく 2 つあります。

| 方式 | 中身 | 得意なこと | 使う場所 |
|---|---|---|---|
| **B-Rep**（境界表現） | 「この面は半径 4 の円筒」「この辺は面 A と面 B の境目」のように、**正確な数式**で面・辺・頂点とそのつながりを持つ | 正確な寸法、穴あけ・フィレットなどの加工、STEP での受け渡し | CAD のカーネル |
| **メッシュ** | 表面を **小さな三角形の集まり**で近似する | 速く描画できる | 3D 表示、STL、ゲーム |

カタチラボは、計算は B-Rep（OpenCascade）で正確に行い、**画面に出すときだけ三角形のメッシュに変換**しています。
円筒の穴を拡大すると角ばって見えるのは、表示用のメッシュが三角形の近似だからです（計算上の穴はちゃんと真円です）。

## 6-2 C++ をブラウザで動かす：WebAssembly

OpenCascade は **C++** という言語で書かれた、何十万行もある巨大なプログラムです。
本来はブラウザでは動きませんが、**WebAssembly（Wasm）** という技術で、ブラウザで動く形に変換されたものを使っています（`replicad-opencascadejs`）。
さらに、それを JavaScript から使いやすくした **replicad** というライブラリを通して呼んでいます。

```ts
// src/kernel/worker.ts
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { setOC } from "replicad";

const ready = (async () => {
  const oc = await (opencascade as any)({ locateFile: () => wasmUrl });
  setOC(oc);
})();
```

- `wasm?url` … Vite の機能で、Wasm ファイルの置き場所（URL）を受け取ります。
- `(async () => { … })()` … その場で作った非同期関数を、すぐに実行しています。結果の Promise を `ready` に入れておき、
  「Wasm の準備ができたかどうか」をあとで `await ready` で待てるようにしています。
- Wasm ファイルは約 22MB あるので、読み込みに数秒かかります。起動時に「形状カーネル（OpenCascade）を読み込んでいます…」と出るのはこのためです（`index.html` に書いてあります）。

## 6-3 別の作業員に任せる：Web Worker

形の計算は重いので、画面とは別のスレッド（作業員）である **Web Worker** で行います（第 1 章）。
Worker と画面は **メッセージ（手紙）** でやりとりします。

### Worker 側：手紙を受け取って、計算して、返事を出す

```ts
// src/kernel/worker.ts
self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    await ready;                                   // カーネルの準備ができるまで待つ
    if (req.kind === "build") {
      const result = buildModel(req.doc, req.upTo);
      const m = result.mesh;
      const transfer = m ? [m.vertices.buffer, m.normals.buffer, m.triangles.buffer, m.lines.buffer] : [];
      (self as any).postMessage({ id: req.id, ok: true, result }, transfer);
    } else if (req.kind === "export") {
      …
    } else if (req.kind === "owners") {
      (self as any).postMessage({ id: req.id, ok: true, result: faceOwners(req.doc, req.samples, req.upTo) });
    }
    …
  } catch (err) {
    (self as any).postMessage({ id: req.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
```

- 手紙には `kind`（何をしてほしいか）と `id`（手紙の番号）が書いてあります。
- 返事にも同じ `id` を書いて返します。画面側はこの番号で「どの頼みごとの返事か」を見分けます。
- `transfer` … メッシュの数値の配列（数 MB になることもある）を、**コピーせずに持ち主ごと渡す**指定です。
  大きなデータを手紙で送るとき、コピーすると時間がかかるので、「この箱ごとあげる」と渡しています（**Transferable**）。

`WorkerRequest` という型は、手紙の種類をユニオン型（第 2 章）で並べたものです。

```ts
export type WorkerRequest =
  | { id: number; kind: "build"; doc: CadDocument; upTo?: string }
  | { id: number; kind: "export"; doc: CadDocument; format: "step" | "stl" }
  | { id: number; kind: "measure"; doc: CadDocument; refs: MeasureRef[] }
  …
```

### 画面側：手紙を出して、返事を Promise で待つ

```ts
// src/kernel/client.ts
export class KernelClient {
  private worker = new KernelWorker();
  private seq = 1;                                     // 手紙の通し番号
  private pending = new Map<number, Pending>();        // 返事待ちの一覧（番号 → 約束）

  constructor() {
    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id);                  // 番号から、待っている約束を探す
      if (!p) return;
      this.pending.delete(id);
      ok ? p.resolve(result) : p.reject(new Error(error));   // 約束を果たす（または失敗にする）
    };
  }

  private call<T>(msg: any): Promise<T> {
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });       // 「返事が来たらこれを呼んで」と預ける
      this.worker.postMessage({ ...msg, id });          // 手紙を出す
    });
  }
```

`new Promise((resolve, reject) => { … })` は、Promise を **自分で作る** 書き方です。
`resolve` を預けておき、返事が届いたときに呼ぶことで、`await kernel.build(…)` が結果を受け取れるようになります。
**「手紙のやりとり」を「関数の呼び出し」のように見せる** のが、このクラスの役目です。

### 最新の頼みだけを計算する

押し出しの距離を 10 → 11 → 12 … と素早く変えると、計算の頼みが次々に来ます。全部を順番に計算するのは無駄です。

```ts
// src/kernel/client.ts（build の考え方）
build(doc, upTo) {
  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    if (this.queued) {
      this.queued.doc = doc;                 // 待っている頼みがあれば、中身を最新に差し替える
      this.queued.waiters.push(waiter);      // 返事は、まとめて最新の結果で返す
    } else {
      this.queued = { doc, upTo, waiters: [waiter] };
    }
    this.pump();
  });
}
```

計算中に来た頼みは「待ち」に入れ、さらに新しい頼みが来たら **待ちの中身を上書き**します。
計算が終わったら、待ちの（いちばん新しい）頼みだけを計算します。こうすると、途中の 11 や 12 は飛ばして、最後の値だけ計算されます。

## 6-4 フィーチャーを順番に適用する：buildModel

計算の中心が `buildModel` です。ドキュメントのフィーチャーを **上から順に** 適用していきます。

```ts
// src/kernel/build.ts
export function buildModel(doc: CadDocument, upTo?: string, meshQuality = 1): BuildResult {
  const status: FeatureStatus[] = [];
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null };   // 作業台
  let stop = false;
  for (const f of doc.features) {
    if (stop) { status.push({ id: f.id, ok: true, message: "ロールバック中（この位置より後は未計算）" }); continue; }
    if (f.suppressed) {
      status.push({ id: f.id, ok: true, message: "抑制中" });
    } else {
      try {
        applyFeature(f, ctx);                       // 1 つのフィーチャーを適用
        status.push({ id: f.id, ok: true });
      } catch (err) {
        status.push({ id: f.id, ok: false, message: humanizeError(err, f.type) });
      }
    }
    if (upTo && f.id === upTo) stop = true;         // ロールバックバーの位置で止める
  }
  let mesh = null;
  if (ctx.body) mesh = meshShape(ctx.body, meshQuality);   // 最後に表示用のメッシュへ
  return { mesh, status, volume: …, ms: … };
}
```

`ctx`（作業台）には、

- `sketches` … これまでに出てきたスケッチ（あとの押し出しが参照する）
- `tools` … フィーチャーごとの「道具の形」（パターンやミラーで再利用する）
- `body` … いまできている立体

が入っていて、フィーチャーを 1 つ適用するたびに `body` が育っていきます。**手順書を上から実行する**、まさにパラメトリック CAD です。

## 6-5 押し出しを読む

`applyFeature` は、フィーチャーの種類で分かれる大きな `switch` です。

```ts
// src/kernel/build.ts
function applyFeature(f: Feature, ctx: Ctx): void {
  const record = (tool: Shape3D, op: BodyOp) => {
    ctx.tools.set(f.id, { tool, op });
    ctx.body = applyOp(ctx.body, tool, op);
  };
  switch (f.type) {
    case "sketch":
      ctx.sketches.set(f.id, f);        // スケッチは形を作らず、覚えておくだけ
      return;
    case "extrude": …                   // 押し出し：道具の形を作って、本体と組み合わせる
    …
  }
}
```

押し出しは 2 段階です。

### ① 道具の形（ツール）を作る

```ts
// src/kernel/build.ts
function extrudeTool(f: ExtrudeFeature, sk: SketchFeature, body: Shape3D | null): Shape3D {
  const dr = sketchDrawing(sk);                  // スケッチの閉じた輪郭 → 2D の図形
  if (!dr) throw new Error("スケッチに閉じた輪郭（プロファイル）がありません。");
  const plane = makePlane(sk.plane);             // スケッチ平面
  let len = f.distance;
  …
  const sketch = dr.sketchOnPlane(plane);        // 2D の図形を 3D 空間の平面に置く
  let tool = toSolid(sketch, (s) => s.extrude(total, { extrusionDirection: dir }));   // 押し出す
  …
  return tool;
}
```

`sketchDrawing` は、第 5 章の `findLoops`・`regions` で見つけた輪郭を、replicad の図形（`Drawing`）に変換します。
外形から穴を `cut`（くり抜き）し、領域が複数あれば `fuse`（合体）しています。

```ts
// src/kernel/build.ts
export function sketchDrawing(f: SketchFeature): R.Drawing | null {
  const loops = findLoops(f.sketch);
  const regs = regions(loops);
  if (regs.length === 0) return null;
  let result: R.Drawing | null = null;
  for (const reg of regs) {
    let d = loopDrawing(loops[reg.outer]);
    for (const h of reg.holes) d = d.cut(loopDrawing(loops[h]));
    result = result ? result.fuse(d) : d;
  }
  return result;
}
```

### ② 本体と組み合わせる（ブール演算）

```ts
// src/kernel/build.ts
function applyOp(body: Shape3D | null, tool: Shape3D, op: BodyOp): Shape3D {
  if (op === "cut") {
    if (!body) throw new Error("カットする対象のボディがありません。先に押し出しなどでボディを作ってください。");
    return body.cut(tool);             // 本体から道具の形を引く
  }
  if (!body) return tool;              // まだ何もなければ、道具の形がそのまま本体
  if (op === "new") return R.makeCompound([body, tool]) as Shape3D;   // 別ボディとして並べる
  return body.fuse(tool);              // 本体に足す
}
```

立体の「足し算（fuse）」「引き算（cut）」「重なり（intersect）」を **ブール演算** と言います。
押し出しカット・穴ウィザード・回転カットは、どれも「道具の形を作って、本体から引く」だけです。
カット系のフィーチャーが少ないコードで作れるのは、この組み立て方のおかげです。

干渉チェック（アセンブリ）も、2 つの部品の **重なり（intersect）** の体積を測っているだけです。

## 6-6 エラーを人間の言葉に

OpenCascade のエラーは、`"Standard_Failure"` や、ただの数字だったりして、利用者にはわかりません。

```ts
// src/kernel/build.ts
const KERNEL_FAIL: Record<string, string> = {
  fillet: "フィレットを作れませんでした。半径が大きすぎるか、隣り合う面と干渉している可能性があります。半径を小さくしてみてください。",
  shell: "シェルを作れませんでした。厚みが大きすぎるか、薄すぎる部分がある可能性があります。",
  …
};

function humanizeError(err: unknown, type: string): string {
  // OpenCascade 内部の例外（WebAssembly.Exception など）は利用者向けの文に置き換える
  if (!(err instanceof Error) || /^\d+$/.test(err.message) || err.message === "" || /^Could not/.test(err.message)) {
    return KERNEL_FAIL[type] ?? "形状計算でエラーが発生しました。値を見直してください。";
  }
  return err.message;   // 自分で throw した日本語のエラーはそのまま
}
```

- `err instanceof Error` … `err` が Error クラスの仲間かどうか。
- `/^\d+$/.test(…)` … 「数字だけの文字列か」を調べる正規表現（付録）。
- フィーチャーの種類ごとに、**よくある原因と直し方** を書いた文を用意しています。

「エラーが出たら次に何をすればよいか」まで伝えるのは、学習アプリとして特に大事にしているところです。

## 6-7 メッシュにする：meshShape

```ts
// src/kernel/build.ts（meshShape の一部）
const tol = 0.02 / quality;
const m = body.mesh({ tolerance: tol, angularTolerance: 0.2 / quality });
const faces: FaceInfo[] = body.faces.map((f) => ({
  id: f.hashCode,
  type: f.geomType,                 // "PLANE"（平面）, "CYLINDRE"（円筒）など
  center: v3(f.center),
  normal: faceNormal(f),            // 平面なら向き
  …
}));
```

- `tolerance: 0.02` … 三角形の近似で、本当の面から **最大 0.02mm までずれてよい** という指定。小さくするほど滑らかで、三角形が増えて重くなります。
- メッシュといっしょに、面ごとの情報（種類・中心・向き）も返します。
  画面で面をクリックしたときに「平らな面だからスケッチできる」「円筒だから同心合致に使える」と判断できるのは、この情報のおかげです。

## 6-8 v0.2.0 の新機能を読む：「この面はどのフィーチャーが作った？」

ツリーでフィーチャーを選ぶと、そのフィーチャーで作られた面が色付きになります。
でも OpenCascade は「この面はどのフィーチャーで作られたか」を覚えていません（第 3 章のトポロジカル・ネーミング問題）。
そこで、こんな方法を考えました。

> 面の上の点を 1 つ選ぶ。フィーチャーを 1 つずつ適用しながら、**その点が立体の表面に「初めて乗った」フィーチャー**を、その面の作り手とする。

```ts
// src/kernel/build.ts
export function faceOwners(doc: CadDocument, samples: { faceId: number; p: Vec3 }[], upTo?: string): Record<number, string> {
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null };
  const tol = 0.06;
  let prevOn = samples.map(() => false);        // 前の段階で、各点が表面に乗っていたか
  const owner: Record<number, string> = {};
  for (const f of doc.features) {
    if (!f.suppressed) {
      const before = ctx.body;
      try { applyFeature(f, ctx); } catch { /* エラーのフィーチャーは飛ばす */ }
      if (ctx.body && ctx.body !== before) {
        const on = safe(() => pointsOnSurface(ctx.body!, samples.map((s) => s.p), tol), null);
        if (on) {
          on.forEach((v, i) => v && !prevOn[i] && (owner[samples[i].faceId] = f.id));   // 今回初めて乗った
          prevOn = on;
        }
      }
    }
    if (upTo && f.id === upTo) break;
  }
  return owner;
}
```

例えば、取り付け穴の内側の面の点は、「ベース押し出し」の段階では立体の **中身** の中にあって、表面には乗っていません。
「取り付け穴」でカットした瞬間に初めて表面に乗るので、「この面は取り付け穴が作った」とわかります。

`pointsOnSurface` は、各段階の立体をメッシュにして、点と三角形の距離（`pointTriDist2`）を調べています。
三角形の数 × 点の数だけ計算するので、まず三角形を囲む箱（バウンディングボックス）の外にある点はすぐに飛ばす、という工夫をしています。

```ts
if (p[0] < minX || p[0] > maxX || p[1] < minY || … ) continue;   // 箱の外なら、細かい計算をしない
```

**「完全な正解を出す方法がないときに、十分に役立つ近似を考える」** のは、プログラミングでよくある場面です。

## 6-9 ファイルの読み込み：STEP と STL

`readStep` と `readStl` は、ファイルの中身を OpenCascade に渡して立体にします。
OpenCascade はファイルから読む作りなので、Wasm の中にある **仮想のファイルシステム**（`oc.FS`）に一度書いてから読ませています。

```ts
// src/kernel/build.ts（readStl の一部）
oc.FS.writeFile(`/${name}`, bytes);                // 仮想のファイルに書く
const reader = new oc.StlAPI_Reader();
const shell = new oc.TopoDS_Shell();
reader.Read(shell, name);                          // 三角形を読む（まだバラバラ）
const sew = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
sew.Add(shell);
sew.Perform();                                     // 辺を共有させて縫い合わせる
const free = sew.NbFreeEdges?.() ?? 0;             // 相手のいない辺（すき間）の数
if (free > 0) throw new Error(`STL のメッシュが閉じていないため、…`);
const up = new oc.ShapeUpgrade_UnifySameDomain(sewed, true, true, false);
up.Build();                                        // 同じ平面の三角形を 1 枚の面にまとめる
```

STL は三角形の集まりなので、そのままでは「バラバラの三角形」です。

1. **縫い合わせ**（Sewing）… 同じ位置にある辺を「共有の辺」にして、つながった殻（シェル）にする。
2. **すき間チェック** … 相手のいない辺があれば、閉じていない（中身を詰められない）のでエラー。
3. **面をまとめる**（UnifySameDomain）… 同じ平面にある三角形を 1 枚の面にする。だから読み込んだ STL の平らな面にスケッチできる。
4. **ソリッドにする** … 閉じた殻から、中身の詰まった立体を作る。

この順番は、v0.2.0 を作るときに実際に試行錯誤して見つけたものです（最初は 1 の縫い合わせを忘れていて、立体になりませんでした）。

## まとめ

- 計算は正確な **B-Rep**（OpenCascade）、表示は三角形の **メッシュ**。
- C++ の OpenCascade を **WebAssembly** でブラウザで動かし、**Web Worker** で画面と別に計算する。
- 画面と Worker は **手紙（メッセージ）** でやりとり。`KernelClient` が手紙を Promise に包む。
- `buildModel` はフィーチャーを上から順に適用する。押し出しは「道具の形を作る → ブール演算」。
- 面の作り手は「初めて表面に乗ったフィーチャー」で推定する。

## やってみよう

1. `src/kernel/build.ts` の `meshShape` の `const tol = 0.02 / quality;` を `2 / quality` に変えてみましょう。
   円筒や丸い角が、ガタガタの多角形になるはずです。メッシュが三角形の近似だということが目で見てわかります（戻しましょう）。
2. `KERNEL_FAIL` の `fillet` の文を、自分の言葉に書き換えてみましょう。フィレットの半径を大きくしすぎると、その文が表示されます。
3. コンソールで次を実行すると、カーネルに直接頼みごとができます（サンプルを開いた状態で）。
   ```js
   const r = await __app.kernel.mass(__store.doc);
   console.log(r);    // 体積・表面積・重心・大きさ
   ```

---
[← 前：第 5 章](05-sketch-solver.md) ｜ [目次へ](README.md) ｜ [次：第 7 章 3D 表示とマウス操作 →](07-viewport.md)
