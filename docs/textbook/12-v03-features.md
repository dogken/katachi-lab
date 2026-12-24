# 第 12 章 v0.3 の新機能のしくみ

v0.3 で追加した機能を題材に、少し進んだプログラミングの考え方を見ていきます。

| 節 | 機能 | ファイル | 学べること |
|---|---|---|---|
| 12-1 | 変数と式 | `src/model/expr.ts`, `src/model/equations.ts` | 字句解析・構文解析（再帰下降）、くり返しで依存関係を解く |
| 12-2 | スケッチのミラー | `src/sketch/copy.ts`, `src/sketch/solver.ts` | 点の折り返し（ベクトル）、新しい拘束を作る |
| 12-3 | スケッチパターン | `src/sketch/copy.ts` | 回転の式、「型紙」を関数で表す、試して捨てる |
| 12-4 | 断面表示 | `src/viewer/viewport.ts` | クリッピング、ステンシルバッファ |
| 12-5 | リボンのタブ | `src/ui/app.ts` | 1 つのデータから画面を作る、`hidden` と `dataset` |
| 12-6 | 日本語の文字 | `src/sketch/text.ts` | 必要な分だけ読み込む（遅延読み込み）、`import.meta.glob` |

---

## 12-1 変数と式：電卓を自分で作る

「幅 / 2 + 5」という **文字列** を、コンピューターはそのままでは計算できません。
JavaScript には文字列をプログラムとして実行する `eval` という関数もありますが、**どんな命令でも実行してしまう** ので危険です（ファイルに悪意のある式が書いてあったら？）。
そこで `expr.ts` では、決めた計算だけをする小さな電卓を自分で作っています。2 段階です。

### 段階 1：字句解析（文字列 → トークン）

文字を 1 つずつ見て、「数」「名前」「記号」のかたまり（**トークン**）に分けます。

```
"幅 / 2 + 5"  →  [名前:幅] [記号:/] [数:2] [記号:+] [数:5]
```

```ts
// src/model/expr.ts（一部）
} else if (NAME_START.test(c)) {          // 文字（日本語も）で始まるなら名前
  let j = i;
  while (j < s.length && NAME_CHAR.test(s[j])) j++;
  out.push({ t: "name", v: s.slice(i, j).join("") });
```

`NAME_START = /[\p{L}_]/u` の `\p{L}` は「どこかの国の文字（Letter）」を表す正規表現です。最後の `u`（Unicode モード）が必要です。
これで「幅」「板厚」のような日本語の変数名が使えます。

### 段階 2：構文解析（トークン → 木）

`2 + 3 * 4` は 14 です（20 ではありません）。かけ算を先に計算するという **優先順位** を、プログラムでどう表すのでしょう。
答えは、**規則を入れ子にする** ことです。

```
式   = 項 { (+|-) 項 }        ← 足し算・引き算でつながったもの
項   = 単項 { (*|/) 単項 }    ← かけ算・割り算でつながったもの
単項 = (-) 単項 | 累乗
累乗 = 要素 [ ^ 単項 ]
要素 = 数 | 名前 | 関数(式) | ( 式 )
```

「式」は「項」でできていて、「項」は「単項」でできている……。下の規則ほど **強く結びつく**（先に計算される）ことになります。
この規則を、そのまま関数にしたのが **再帰下降構文解析** です。

```ts
const expr = (): Node => {
  let a = term();                          // まず「項」を読む
  while (isOp("+") || isOp("-")) {         // + か − が続く限り
    const op = (toks[pos++] as { v: "+" | "-" }).v;
    a = { k: "bin", op, a, b: term() };    // 「a op 次の項」という木を作る
  }
  return a;
};
```

`2 + 3 * 4` を読むと、`term()` が `3 * 4` をひとかたまりで読むので、次のような **構文木** ができます。

```
      +
     / \
    2   *
       / \
      3   4
```

`( 式 )` の中で `expr()` をまた呼ぶので、括弧はいくらでも入れ子にできます。関数が（間接的に）自分自身を呼ぶことを **再帰** といいます。

### 段階 3：木を計算する

```ts
export function evalNode(n: Node, lookup: (name: string) => number | undefined): number {
  switch (n.k) {
    case "num": return n.v;
    case "var": { const v = lookup(n.name) ?? CONSTS[n.name]; … return v; }
    case "bin": { const a = evalNode(n.a, lookup), b = evalNode(n.b, lookup); … }
```

ここでも再帰です。木の下（葉）から順に計算していきます。
`lookup` は「変数の名前 → 値」を返す **関数を引数で受け取る** 書き方で、電卓は変数がどこに保存されているかを知らなくて済みます。

### 変数どうしの依存：計算できるものから順に

変数 `b = a * 2` が、後ろにある `a = 10` を使っていても計算できるように、`evalVariables` は「まだ計算していない変数を使っていたら、次の周に回す」をくり返します。
1 周しても何も進まなかったら、残ったものは **循環参照**（`x = y + 1`、`y = x + 1`）です。

```ts
while (left.length && progress) {
  progress = false;
  left = left.filter((v) => {
    if (まだ計算していない変数を使っている) return true;   // 残す（次の周へ）
    values.set(v.name, evaluate(v.expr, (n) => values.get(n)));
    progress = true;
    return false;                                           // 済んだので外す
  });
}
```

### いつ計算し直すか

`store.commit` の中で、変更を確定するたびに `applyEquations(next)` を呼んでいます（第 3 章の commit を思い出してください）。
**すべての変更が必ず commit を通る** という決まりにしてあるので、ここ 1 か所に足すだけで「変数を変えたら寸法が変わる」が実現できました。

---

## 12-2 スケッチのミラー：点を折り返す

点 p を、直線 ab で折り返した点 p' を求めます。

1. p から直線に垂直に下ろした足 f を求める
2. p' = 2f − p（f が p と p' のちょうど真ん中なので）

```ts
// src/sketch/copy.ts
const reflect = ([x, y]: P): P => {
  const t = ((x - a.x) * dx + (y - a.y) * dy) / L2;   // 内積で、直線上のどこに足が来るか
  const fx = a.x + t * dx, fy = a.y + t * dy;
  return [2 * fx - x, 2 * fy - y];
};
```

コピーしたあとも元と連動するように、新しい拘束 **「対称」** を作りました。第 5 章で見たとおり、拘束は「0 になってほしい式（残差）」で表します。

```ts
// src/sketch/solver.ts
case "symmetric": {
  // ① pq が ab に直交：内積 = 0
  add((x) => ((qx - px) * dx + (qy - py) * dy) / |ab|);
  // ② pq の中点が直線 ab の上：外積 = 0
  add((x) => ((mx - ax) * dy - (my - ay) * dx) / |ab|);
```

式を 2 本足すだけで、ソルバーはこの拘束を解けるようになり、自由度の計算にも自動で入ります。**仕組みを分けて作っておくと、機能を足すのが楽** になる例です。

---

## 12-3 スケッチパターン：回転の式と「型紙」

### 点を回す

点 (x, y) を、中心 (cx, cy) のまわりに角度 t 回すと：

```
x' = cx + (x − cx)·cos t − (y − cy)·sin t
y' = cy + (x − cx)·sin t + (y − cy)·cos t
```

これは高校数学で習う **回転行列** です。歯車（第 8 章）でも、3D の向き（クォータニオン）でも、同じ考え方が出てきます。

### 拘束の「型紙」を関数で持つ

コピーにも「四角は四角のまま」になるよう、元の拘束を写します。ただしコピーごとに要素の id が違うので、**「対応表を渡されたら、参照先を返す関数」** として持っておきます。

```ts
type Template = { type: SkConstraint["type"]; refs: (m: Map<string, string>) => string[] };
out.push({ type: c.type, refs: (m) => c.refs.map((r) => m.get(r)!) });
```

### 試して、ダメなら捨てる

四角の 4 辺すべてに「元と等しい」を付けると、**上の辺と下の辺はもともと等しい** ので、同じことを 2 回言うことになり「過剰定義」になってしまいます。
どれが余分かを前もって考えるのは大変なので、最初のコピーで **1 つずつ付けて解いてみて、矛盾したら外す** ようにしました。
残った型紙を 2 個目以降に使い回すので、解くのは最初の 1 回分だけで済みます。

```ts
const c = addConstraint(sk, t.type, t.refs(m));
if (check && solveSketch(structuredClone(sk)).status === "over") {
  sk.constraints = sk.constraints.filter((k) => k.id !== c.id);   // 外す
  continue;
}
```

**「賢く予測する」より「試して確かめる」ほうが、簡単で確実なこともある** という例です。

---

## 12-4 断面表示：ステンシルで切り口を塗る

### 表示だけを切る（クリッピング）

three.js の材料（マテリアル）には `clippingPlanes` があり、平面の片側を描かないようにできます。形（B-Rep）はそのままなので、一瞬で切る位置を動かせます。

```ts
this.renderer.localClippingEnabled = true;
m.clippingPlanes = [this.clip];       // 面・エッジの材料すべてに同じ平面
```

### 問題：切ると中が空っぽに見える

3D のモデルは **表面（皮）だけ** でできているので、切ると中身のない「殻」が見えてしまいます。そこで切り口にふたをします。
でも、どこが「材料の中」なのでしょう？

### 解決：ステンシルバッファで数える

**ステンシルバッファ** は、画面の 1 ピクセルごとに数を 1 つ記録できる場所です。

1. 残した形の **裏面** を描くたびに +1、**表面** を描くたびに −1 する（色は描かない）
2. 切り口の上のピクセルでは、視線が形の中から外へ出ていくので、合計が 0 にならない
3. 合計が 0 でないピクセルにだけ、ふた（ハッチング模様の板）を描く

```ts
private stencilBack = new THREE.MeshBasicMaterial({ side: THREE.BackSide, colorWrite: false, …, stencilZPass: THREE.IncrementWrapStencilOp });
private stencilFront = new THREE.MeshBasicMaterial({ side: THREE.FrontSide, colorWrite: false, …, stencilZPass: THREE.DecrementWrapStencilOp });
private capMat = new THREE.MeshBasicMaterial({ map: this.hatchTex, …, stencilFunc: THREE.NotEqualStencilFunc, stencilRef: 0 });
```

描く順番は `renderOrder` で決めています（数え用の分身が 1、ふたが 1.1）。
ふたの模様は `<canvas>` に斜線を描いて **テクスチャ** にしたもので、図面の断面のハッチングと同じ意味（ここに材料がある）です。

### 切られた部分は選べないようにする

クリックの判定（レイキャスト、第 7 章）は表示とは別なので、そのままだと見えない部分も選べてしまいます。
`kept(点)` で「残した側か」を調べ、当たった中から残した側の最初の 1 つを選ぶようにしました。

```ts
const fh = this.raycaster.intersectObjects(this.faceMeshes, false).find((x) => this.kept(x.point));
```

---

## 12-5 リボンのタブ：データから画面を作る

リボンは「タブの一覧」というデータを作ってから、画面に変換しています。

```ts
export interface RibbonTab { id: string; label: string; groups: HTMLElement[] }

tabs = [
  { id: "feature", label: "フィーチャー", groups: [ … ] },
  { id: "ref", label: "参照・変数", groups: [ … ] },
  …
];
for (const t of tabs)
  for (const g of t.groups) {
    g.dataset.tab = t.id;      // <div data-tab="feature">
    g.hidden = t !== cur;      // 開いていないタブのグループは隠す
  }
```

- **隠すだけで消さない**：全部のボタンが画面の部品（DOM）として残っているので、チュートリアルは「強調したいボタンが隠れていたら、そのタブを強調する」ことができます（`src/learn/panel.ts` の `setHighlight`）。
- `el.hidden = true` は HTML の `hidden` 属性です。ただし CSS で `display: flex` を指定していると負けてしまうので、`.ribbon-group[hidden] { display: none; }` を足しています。
- `dataset.tab` は HTML の `data-tab` 属性を読み書きする書き方です（付録 H）。

---

## 12-6 日本語の文字：必要な分だけ読み込む

日本語のフォントは漢字が何千字もあるので、まるごとだと数 MB あります。
使っている `@fontsource/noto-sans-jp` は、フォントを **文字の範囲ごとに 125 個の小さなファイル** に分けてあります。
そこで、入力された文字が入っているファイルだけを読み込みます（**遅延読み込み**）。

```ts
// どの文字がどのファイルにあるかは、CSS の unicode-range に書いてある
const css = (await import("@fontsource/noto-sans-jp/700.css?raw")).default;   // ?raw：中身を文字列として読む
const urls = import.meta.glob("/node_modules/@fontsource/noto-sans-jp/files/noto-sans-jp-*-700-normal.woff", { query: "?url", import: "default" });
```

- `import(…)` を関数のように書くと、**必要になったときに** 読み込みます（動的インポート）。最初の起動は軽いままです。
- `import.meta.glob` は Vite（開発・ビルドの道具）の機能で、パターンに合うファイルをまとめて「読み込む関数」の一覧にします。ビルドすると、ファイルがアプリに同梱されます（デスクトップ版でもネットなしで使える）。
- 一度読んだフォントは `Map` に `Promise` のまま覚えておくので（`cjkFonts`）、同じファイルを 2 回読みません。

英数字は今までどおり Roboto、無い文字だけ日本語のフォントを使います（`textContours` の `fallback`）。

---

## まとめ

- 文字列の式は、トークンに分けて → 規則どおりに木を作って → 木を計算する。規則の入れ子が優先順位になる。
- 新しい拘束は「0 になってほしい式」を足すだけ。仕組みが分かれていると機能を足しやすい。
- 余分な拘束は、試しに解いてみて矛盾したら外す。
- 切り口は、ステンシルバッファで「形の中か」を数えて塗る。
- 大きなデータは、必要な分だけあとから読み込む。

## やってみよう

1. ブラウザのコンソール（F12）で式を計算してみましょう。
   ```js
   const m = await import("/src/model/expr.ts");
   m.evaluate("2 + 3 * 4");            // 14
   m.parse("2 + 3 * 4");               // 構文木を見てみる
   m.evaluate("幅 / 2", (n) => ({ 幅: 60 })[n]);
   ```
2. `src/model/expr.ts` の `FUNCS` に、度をラジアンにする関数 `rad: (x) => x * DEG` を足して、「変数と式」の画面で `rad(180)` が 3.14159… になるか確かめましょう。
3. `src/viewer/viewport.ts` の `applyTheme` で、ハッチングの `lineWidth`（線の太さ）や色を変えて、断面表示の見た目を変えてみましょう。

---
[← 前：第 11 章](11-exercises.md) ｜ [目次へ](README.md) ｜ [次：第 13 章 ロボコン向け機能のしくみ →](13-robocon.md)
