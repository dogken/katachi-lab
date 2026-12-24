# 第 3 章 データの形と「元に戻す」

第 1 章で「データが主役、画面はデータを映す鏡」と書きました。
この章では、その主役である **ドキュメント**（部品の設計データ）がどんな形をしているか、
そして Ctrl+Z（元に戻す）がどうやって実現されているかを見ます。

## 3-1 ドキュメントの形

`src/model/types.ts` の最後の方に、パーツ全体を表す型があります。

```ts
// src/model/types.ts
export interface CadDocument {
  version: 1;               // ファイル形式の版（将来、形式を変えたときの目印）
  name: string;             // パーツ名
  features: Feature[];      // フィーチャーの並び（＝フィーチャーツリー）
  configs?: Configuration[];   // コンフィギュレーション（なくてもよい）
  activeConfig?: string;
}
```

驚くほどシンプルです。**パーツとは「名前」と「フィーチャーの並び」**なのです。
これは SOLIDWORKS のフィーチャーツリーと同じ考え方で、立体そのものではなく「立体の作り方（手順書）」を保存しています。

### 実物を見てみよう：サンプル「取り付けブラケット」

`src/model/sample.ts` がサンプルを作っている場所です（スケッチの中身は省略）。

```ts
// src/model/sample.ts
return {
  version: 1,
  name: "取り付けブラケット",
  features: [
    sk("s1", "スケッチ1", "XZ", s1),
    { id: "e1", type: "extrude", name: "ベース押し出し", sketchId: "s1", distance: 8, direction: "normal", op: "new" },
    sk("s2", "スケッチ2", "XY", s2),
    { id: "e2", type: "extrude", name: "壁の押し出し", sketchId: "s2", distance: 50, direction: "symmetric", op: "join" },
    sk("s3", "スケッチ3", "XZ", s3),
    { id: "e3", type: "extrude", name: "取り付け穴", sketchId: "s3", distance: 8, direction: "symmetric", through: true, op: "cut" },
    { id: "f1", type: "fillet", name: "フィレット1", radius: 6, edges: [ … ] },
  ],
};
```

アプリのツリーと見比べてみてください。上から順に、まったく同じ並びです。

- `"e1"` の押し出しは `sketchId: "s1"` で「スケッチ1 を使う」と **id で参照**しています。
- `op` は `"new"`（新しいボディ）、`"join"`（結合）、`"cut"`（カット）。押し出しと押し出しカットは、
  中身は同じ「押し出し」で、`op` が違うだけです。Fusion の押し出しダイアログの「操作」と同じ作りです。

### なぜ「ただの JSON」にしているのか

`types.ts` の先頭にはこう書いてあります。

```ts
// ドキュメント（パラメトリックモデル）のデータ定義。
// すべてプレーンな JSON で表現できるようにし、保存・Undo・Worker 転送を簡単にする。
```

**JSON** は「文字・数・true/false・配列・オブジェクト」だけでできたデータの書き方で、
`JSON.stringify(データ)` で文字列に、`JSON.parse(文字列)` でデータに戻せます。

ドキュメントを JSON だけで作っておくと、次のことが **ほぼタダで** できるようになります。

| やりたいこと | どうやるか |
|---|---|
| ファイルに保存 | `JSON.stringify` した文字列を書くだけ（`.mcad` ファイルの中身はこれ） |
| 元に戻す（Undo） | 変更前の JSON を取っておくだけ（次の節） |
| Web Worker に渡す | そのまま渡せる（第 6 章） |
| 比べる | `JSON.stringify(a) === JSON.stringify(b)` |

もしドキュメントの中に「関数」や「3D の立体そのもの」が入っていたら、どれもできなくなります。
**データは単純に保つ**。これは長く育てるプログラムでいちばん効く設計の工夫の 1 つです。

> 💡 保存した `.mcad` ファイルをメモ帳で開くと、この JSON がそのまま見られます。

## 3-2 スケッチのデータ

スケッチの中身（`SketchData`）は 3 つの配列です。

```ts
export interface SketchData {
  points: SkPoint[];           // 点：{ id, x, y }
  entities: SkEntity[];        // 線・円・円弧…：点の id を参照する
  constraints: SkConstraint[]; // 拘束・寸法：点や線の id を参照する
}
```

ポイントは、**線は座標を直接持たず、点の id を持っている**ことです。

```ts
{ id: "l1", type: "line", p1: "p1", p2: "p2" }    // 線は「p1 から p2 へ」
```

四角形の角では、2 本の線が **同じ点** を参照します。だから角の点をドラッグすると、両方の線が一緒に動きます。
もし線ごとに座標を持っていたら、角を動かすたびに 2 本の線の座標をそろえる処理が必要になってしまいます。

寸法も同じで、`{ type: "distance", refs: ["l1"], value: 60 }` は「線 l1 の長さを 60 にせよ」という **ルール**です。
このルールを満たすように点を動かすのが、第 5 章の拘束ソルバーです。

## 3-3 store：ドキュメントの番人

ドキュメントを持っていて、変更を一手に引き受けるのが `src/model/store.ts` の `Store` クラスです。
ファイルの最初のコメントが、このクラスの役割を一言で表しています。

```ts
// アプリ全体の状態。ドキュメントの変更は必ず commit() を通し、Undo/Redo と再構築を一元管理する。
```

「**必ず commit() を通す**」がルールです。画面のあちこちから好き勝手にデータを書き換えると、
「Undo の記録を忘れた」「画面の更新を忘れた」という事故が起きます。入口を 1 つにすれば、その心配がなくなります。

### commit の中身

```ts
// src/model/store.ts
commit(label: string, mutate: (doc: CadDocument) => void) {
  // ① 変更前の状態を、文字列（JSON）にして Undo の山に積む
  this.undoStack.push(JSON.stringify({ doc: this.doc, rollback: this.rollback, label }));
  if (this.undoStack.length > 200) this.undoStack.shift();   // 200 個より古いものは捨てる
  this.redoStack = [];                                        // 新しい変更をしたら「やり直し」は消える
  // ② いまのドキュメントのコピーを作って、それを変えてもらう
  const next = clone(this.doc);
  mutate(next);
  syncActive(next);           // コンフィギュレーションの記録（第 3-6 節）
  // ③ 新しいドキュメントに差し替えて、みんなに知らせる
  this.doc = next;
  this.dirty = true;          // 未保存の印
  this.emit("doc");
}
```

使う側はこうです。

```ts
store.commit("名前の変更", (d) => {
  d.features.find((x) => x.id === f.id)!.name = "新しい名前";
});
```

第 1 引数の `"名前の変更"` は Undo のときに「元に戻しました：名前の変更」と表示するためのラベルです。

#### なぜコピーしてから変えるのか

②で `clone`（`structuredClone`：オブジェクトを中身ごとまるごと複製する関数）してから変えているのには理由があります。
もし `this.doc` を直接書き換えると、「変更前」と「変更後」が同じ 1 つのオブジェクトになってしまい、
比べたり、計算中の古いデータを使ったりするときに混乱が起きます。
「**古いものは触らず、新しいものを作って差し替える**」という書き方を **イミュータブル（不変）** なデータの扱いと言い、
バグを減らす定番の工夫です。

### Undo と Redo

```ts
undo() {
  const prev = this.undoStack.pop();        // 山のいちばん上（直前の状態）を取り出す
  if (!prev) return;                        // 何もなければ何もしない
  const p = JSON.parse(prev);
  // いまの状態を「やり直し」の山に積んでから、
  this.redoStack.push(JSON.stringify({ doc: this.doc, rollback: this.rollback, label: p.label }));
  this.doc = p.doc;                         // 直前の状態に戻す
  this.rollback = p.rollback;
  this.dirty = true;
  this.emit("doc");
}
```

2 つの **スタック**（積み重ねた山。最後に積んだものから取り出す）を使っています。

```
変更するたび：        [状態0] [状態1] [状態2]  ← undoStack に積む
Ctrl+Z（Undo）：      undoStack から取り出して戻り、いまの状態を redoStack に積む
Ctrl+Y（Redo）：      redoStack から取り出して進み、いまの状態を undoStack に積む
```

「状態をまるごと保存しておく」というとても素朴なやり方ですが、
ドキュメントが JSON なので、`JSON.stringify` 1 行で済みます。
（巨大なデータのアプリでは「差分だけを記録する」方法を使いますが、CAD の手順書は小さいので十分です）

## 3-4 イベント：「変わったよ」と知らせるしくみ

store は画面のことを知りません。それでも、データが変わると画面が更新されます。どうやっているのでしょう。

```ts
// src/model/store.ts
type Listener = (reason: string) => void;
private listeners = new Set<Listener>();

on(fn: Listener) {
  this.listeners.add(fn);                    // 「変わったら教えて」と頼んできた関数を覚えておく
  return () => this.listeners.delete(fn);    // 頼むのをやめるための関数を返す
}
emit(reason: string) {
  this.listeners.forEach((l) => l(reason));  // 覚えている関数を全部呼ぶ
}
```

そして画面側（`App`）は、起動時に 1 回だけこう頼んでおきます。

```ts
// src/ui/app.ts
store.on(() => this.onDocChanged());
```

これで、`commit` や `undo` が `emit("doc")` するたびに、`App` の `onDocChanged` が呼ばれます。
`onDocChanged` はツリーやリボンを描き直し、カーネルに形の再計算を頼みます。

このように「**知らせる側は、誰が聞いているかを知らない**」作り方を **オブザーバー（観察者）パターン** と言います。
store は画面がなくても動くので、自動テストでも store だけを取り出して試せます。

## 3-5 id で参照することと、その難しさ

フィーチャーどうしは **id** でつながっています（押し出しの `sketchId: "s1"` など）。
id は `uid()` 関数で作る、他とかぶらない文字列です。

```ts
// src/sketch/ops.ts
export function uid(prefix: string): string {
  counter++;
  return `${prefix}${Date.now().toString(36).slice(-4)}${counter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}
```

時刻・通し番号・乱数を混ぜて、`"s"` などの頭文字を付けています（例：`"sk3f9a2b1x"`）。
`toString(36)` は数を 36 進数（0〜9 と a〜z）の文字にする方法で、短い文字列で大きな数を表せます。

### フィレットのエッジはどう覚えている？

サンプルのフィレットを見ると、エッジ（辺）は id ではなく **座標**で覚えています。

```ts
{ id: "f1", type: "fillet", name: "フィレット1", radius: 6,
  edges: [{ a: [40, 0, 25], b: [40, 8, 25], mid: [40, 4, 25] }, …] }
```

なぜでしょう？ 立体の辺は、形を計算し直すたびに **新しく作られる** ので、決まった名前がないのです。
「押し出しの距離を変えたら、前に選んだ辺はどれになるの？」という問題は、本物の CAD でも
**トポロジカル・ネーミング問題** と呼ばれる有名な難問です。

カタチラボでは「始点・終点・中点の座標」を覚えておき、計算し直した立体の中から **いちばん近い辺** を探す、という方法をとっています。
寸法を少し変えたくらいなら同じ辺が見つかりますが、大きく形を変えると別の辺を選んでしまうこともあります。
SOLIDWORKS で「フィレットのエッジが見つかりません」というエラーが出るのも、同じ問題が原因です。

## 3-6 使われているスケッチを調べる（実際の関数を読む）

v0.2.0 で追加した、「押し出しなどに使われているスケッチは 3D 表示で隠す」ための関数を読んでみましょう。

```ts
// src/ui/app.ts
export function consumedSketchIds(doc: CadDocument): Set<string> {
  const used = new Set<string>();
  for (const f of doc.features) {
    if (f.suppressed) continue;                       // 抑制中のフィーチャーは数えない
    const o = f as any;
    for (const k of ["sketchId", "profileId", "pathId"]) if (typeof o[k] === "string") used.add(o[k]);
    if (Array.isArray(o.sketchIds)) o.sketchIds.forEach((s: string) => used.add(s));
  }
  return used;
}
```

- `for (const f of doc.features)` … 配列の要素を 1 つずつ取り出して繰り返す（**for…of** ループ）。
- `continue` … この回は飛ばして、次の要素へ。
- `o[k]` … キーを変数で指定して値を取り出す書き方。`o["sketchId"]` は `o.sketchId` と同じです。
- 押し出し・回転は `sketchId`、スイープは `profileId` と `pathId`、ロフトは `sketchIds`（複数）でスケッチを参照しているので、全部を集めています。
- 結果は **Set** なので、同じスケッチが 2 回使われていても 1 つだけ入ります。

ここで `f as any` を使っているのは、フィーチャーの種類によって項目名が違うのを、まとめて調べるための手抜きです。
本当は種類ごとに `switch` で書く方が型の安全性は高いので、「なぜここは `any` で済ませたのか」を考えてみるのもよい練習です。

## 3-7 ロールバックとコンフィギュレーション（少しだけ）

- **ロールバック**：`store.rollback` に「どのフィーチャーまで計算するか」の id が入っています。ツリーのロールバックバーを動かすと、ここが変わります。
  ドキュメント自体は変えずに「途中までの形」を見られるのは、「手順書の途中まで実行する」だけだからです。
- **コンフィギュレーション**（`src/model/configs.ts`）：「長さ 50 版」「長さ 80 版」のような値の違いを、
  `configs` に「どのフィーチャーのどの値を何にするか」として保存しています。
  切り替えるときは、その値をフィーチャーに書き戻してから計算し直します。

## まとめ

- パーツは「フィーチャーの並び（手順書）」という **ただの JSON**。だから保存・Undo・比較が簡単。
- 変更は必ず `store.commit` を通す。中では「Undo 用に記録 → コピーして変更 → 差し替え → 知らせる」。
- 「変わったよ」は **イベント**（オブザーバーパターン）で画面に伝わる。
- フィーチャーどうしは **id** で参照する。立体の辺のように id を付けられないものは座標で探す（トポロジカル・ネーミング問題）。

## やってみよう

1. サンプルを開いて、コンソールで次を実行しましょう。押し出しの距離が 8 → 20 に変わり、画面の立体も厚くなるはずです。
   ```js
   __store.commit("テスト", (d) => { d.features.find((f) => f.name === "ベース押し出し").distance = 20; });
   ```
   そのあと Ctrl+Z を押すと、元に戻ります。**あなたが今書いた 1 行が、アプリのボタンと同じ道を通った**ことを確かめてください。
2. `src/model/store.ts` の `if (this.undoStack.length > 200)` の 200 を 3 に変えると、何回まで元に戻せるようになるでしょうか？ 試したら 200 に戻しておきましょう。
3. `src/model/sample.ts` の `distance: 8`（ベース押し出し）を 12 にして保存し、サンプルを開き直してみましょう。あなただけのサンプルになります。

---
[← 前：第 2 章](02-typescript.md) ｜ [目次へ](README.md) ｜ [次：第 4 章 画面を作る →](04-ui.md)
