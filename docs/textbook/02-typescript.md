# 第 2 章 TypeScript 入門 ── 実物のコードで学ぶ文法

この章では、カタチラボのコードに出てくる TypeScript（と JavaScript）の文法を、
**このプロジェクトの実物の例**を使って説明します。
全部をいっぺんに覚える必要はありません。ざっと読んで、あとの章でわからない書き方が出てきたら戻ってきてください。

## 2-1 変数：`const` と `let`

```ts
const app = new App();      // const：あとで別のものを入れ直さない
let n = 1;                   // let：あとで値を変える
while (names.has(`${base}${n}`)) n++;   // n を 1 ずつ増やす（src/model/store.ts）
```

- **基本は `const`** を使い、どうしても入れ直す必要があるときだけ `let` を使います。
  「この変数は途中で変わらない」とわかるだけで、読む人の負担がぐっと減るからです。
- 古いコードでは `var` も見かけますが、使いません。

## 2-2 型の基本

| 型 | 例 | 意味 |
|---|---|---|
| `number` | `10`, `0.5`, `-3` | 数（整数も小数も同じ） |
| `string` | `"押し出し"`, `` `スケッチ${n}` `` | 文字列 |
| `boolean` | `true`, `false` | はい／いいえ |
| `null` / `undefined` | `null` | 「何もない」 |
| 配列 | `number[]` | 同じ型の並び |
| オブジェクト | `{ x: 1, y: 2 }` | 名前つきの値の集まり |

変数や引数の後ろに `: 型` を書きます。

```ts
const tol = 0.06;                         // 書かなくても number だと推測してくれる（型推論）
function fmt(v: number): string { … }     // 引数 v は number、戻り値は string
```

TypeScript は賢いので、**明らかなときは型を書かなくても推測（型推論）** してくれます。
関数の引数のように推測できないところだけ書けば十分です。

## 2-3 タプル：決まった数の並び

3D の点やベクトルは、`[x, y, z]` という 3 つの数の並びで表しています。

```ts
// src/model/types.ts
export type Vec3 = [number, number, number];
```

`number[]` は「数がいくつでも並んだ配列」ですが、`[number, number, number]` は
「**ちょうど 3 つ**の数」という意味です。これを **タプル** と言います。
`[1, 2]` を `Vec3` に入れようとすると、TypeScript がエラーにしてくれます。

`type 名前 = …` は、型に名前を付ける書き方（**型エイリアス**）です。
`Vec3` と書くだけで「3 つの数」の意味になるので、コードが読みやすくなります。

## 2-4 オブジェクトと interface

いくつかの値をひとまとめにしたものが **オブジェクト** です。その「形」を決めるのが `interface` です。

```ts
// src/model/types.ts
export interface PlaneDef {
  label: string;      // 表示名
  origin: Vec3;       // 原点
  xDir: Vec3;         // 平面の X 方向
  normal: Vec3;       // 平面の向き（法線）
}

// 使う側（src/sketch/ops.ts）
XY: { label: "正面（XY平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] },
```

値を取り出すときは `.` を使います：`plane.normal[2]` → `1`。

### 省略できる項目：`?`

```ts
interface FeatureBase {
  id: string;
  name: string;
  suppressed?: boolean;   // ? が付いた項目は、なくてもよい
}
```

`suppressed` がないフィーチャーもあってよい、という意味です。ないときの値は `undefined` です。

### interface の継承：`extends`

```ts
export interface SketchFeature extends FeatureBase {
  type: "sketch";
  plane: PlaneDef;
  sketch: SketchData;
}
```

`extends FeatureBase` で、`id`・`name`・`suppressed` を引き継いだうえで、項目を追加しています。
すべてのフィーチャーに共通の項目を 1 か所にまとめられます。

## 2-5 ユニオン型：「どれか 1 つ」

`|`（縦棒）は「または」です。

```ts
export type BodyOp = "new" | "join" | "cut";
```

`BodyOp` には `"new"` か `"join"` か `"cut"` の **3 つの文字列のどれか** しか入れられません。
`"cutt"` と打ち間違えると、すぐエラーになります。
このように、特定の値そのものを型にしたものを **リテラル型** と言います。

### 判別可能なユニオン（このプロジェクトでいちばん大事な型の使い方）

スケッチの要素には、線・円・円弧・スプライン・文字の 5 種類があります。

```ts
// src/model/types.ts
export interface SkLine   { id: string; type: "line";   p1: string; p2: string; }
export interface SkCircle { id: string; type: "circle"; c: string; r: number; }
export interface SkArc    { id: string; type: "arc";    c: string; p1: string; p2: string; }
// …
export type SkEntity = SkLine | SkCircle | SkArc | SkSpline | SkText;
```

どれにも `type` という項目があり、値が全部違います。これを手がかりに、
**`type` を調べると、TypeScript が「どの種類か」を自動で絞り込んでくれます**。

```ts
// src/sketch/ops.ts
export function entityPointIds(e: SkEntity): string[] {
  if (e.type === "circle") return [e.c];          // ここでは e は SkCircle とわかる
  if (e.type === "line") return [e.p1, e.p2];     // ここでは SkLine
  if (e.type === "arc") return [e.c, e.p1, e.p2];
  if (e.type === "text") return [e.p];
  return e.pts;                                   // 残りは SkSpline だけ
}
```

`if (e.type === "circle")` の中では、`e.r`（半径）が使えます。でも線には半径がないので、
`if` の外で `e.r` と書くとエラーになります。**ありえない書き間違いを、実行前に防げる**わけです。

フィーチャー（`Feature`）も同じ作りで、`type` が `"sketch"`、`"extrude"`、`"fillet"`… になっています。
形状カーネルの `applyFeature` は、これを `switch` で分けています（第 6 章）。

```ts
switch (f.type) {
  case "sketch":
    ctx.sketches.set(f.id, f);
    return;
  case "extrude":
    // ここでは f は ExtrudeFeature
    …
}
```

## 2-6 関数

### ふつうの関数

```ts
// src/sketch/editor.ts
function niceDist(d: number) {
  const step = d < 10 ? 0.5 : 1;
  return Math.max(step, Math.round(d / step) * step);
}
```

`return` で結果を返します。戻り値の型（ここでは `number`）は推論されるので省略しています。

### アロー関数 `=>`

関数は、矢印 `=>` を使って短く書くこともできます。

```ts
// src/model/assembly.ts
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
```

「`a` と `b` を受け取って、`[…]` を返す関数」を `add` という名前の変数に入れています。
`{ }` を書かずに式を 1 つだけ書くと、その値がそのまま返ります。

アロー関数は、**その場で作って、ほかの関数に渡す**ときによく使います（2-9 節）。

### 引数の初期値と、残りの引数

```ts
// src/ui/components.ts
export function h(tag, attrs: Record<string, any> = {}, ...children) { … }
```

- `attrs = {}` … 引数を省略したら `{}`（空のオブジェクト）になる。**初期値**です。
- `...children` … 3 つ目以降の引数を、**全部まとめて配列**で受け取る。**残余引数（rest）** です。
  `h("div", {}, 子1, 子2, 子3)` と呼ぶと、`children` は `[子1, 子2, 子3]` になります。

## 2-7 便利な書き方いろいろ

### テンプレート文字列

`` ` ``（バッククォート）で囲むと、`${ }` の中に式を埋め込めます。

```ts
`${base}${n}`                          // "スケッチ" と 3 → "スケッチ3"
`${f.name} を削除`                       // "フィレット1 を削除"
```

### 三項演算子 `条件 ? A : B`

```ts
const step = d < 10 ? 0.5 : 1;    // d が 10 未満なら 0.5、そうでなければ 1
```

### `??`（null 合体）と `?.`（オプショナルチェーン）

```ts
const c = f.center ?? [0, 0];                 // center がなければ [0, 0]
this.editor.feature?.id                       // feature がなければ undefined（エラーにしない）
```

- `a ?? b` … `a` が `null` か `undefined` なら `b`。
- `a?.b` … `a` が `null`/`undefined` ならそこで止めて `undefined`。なければ `a.b`。

「値がないかもしれない」ものを安全に扱うための書き方で、このコードには何百回も出てきます。

### 分割代入

配列やオブジェクトから、中身を取り出して変数に入れる書き方です。

```ts
const [r0, r1] = c.refs;                       // 配列の 0 番目と 1 番目
const { origin: o, xDir: x, normal: n } = f.plane;   // オブジェクトの項目を、別名 o, x, n で
const { dof, free } = assemblyDof(a);          // 関数の戻り値（オブジェクト）から 2 つ
```

### スプレッド構文 `...`

配列やオブジェクトを「展開」します。

```ts
const all = [...sk.constraints, ...extra];     // 2 つの配列をつなげた新しい配列
const next = { ...p, face: newFace };          // p をコピーして、face だけ差し替えたオブジェクト
```

```ts
// src/sketch/ops.ts：条件つきで項目を足すテクニック
const e = { id: uid("l"), type: "line", p1, p2, ...(construction ? { construction } : {}) };
```

`construction` が `true` のときだけ `{ construction: true }` を展開し、`false` のときは空のオブジェクトを展開します。
こうすると、作図線でない線には `construction` という項目自体が付きません（保存ファイルが少し小さくなります）。

なお、`{ p1, p2 }` は `{ p1: p1, p2: p2 }` の省略形です（**プロパティの短縮記法**）。

## 2-8 クラス

**クラス**は「データと、そのデータを扱う関数（メソッド）をひとまとめにした設計図」です。

```ts
// src/model/store.ts（一部）
export class Store {
  doc: CadDocument = newDocument();       // データ（プロパティ）
  private undoStack: string[] = [];       // private：クラスの外からは触れない

  commit(label: string, mutate: (doc: CadDocument) => void) {   // メソッド
    this.undoStack.push(JSON.stringify({ doc: this.doc, … }));
    …
  }

  canUndo() {
    return this.undoStack.length > 0;
  }
}

export const store = new Store();   // 設計図から実物を 1 つ作る
```

- `this` は「このクラスから作られた実物自身」を指します。`this.undoStack` は「自分の undoStack」。
- `private` を付けた項目は、クラスの外から `store.undoStack` と書くとエラーになります。
  「中身の都合で変わるかもしれない部分」を隠しておくと、外から壊される心配が減ります。
- `new Store()` で実物（**インスタンス**）を作ります。カタチラボでは store は 1 つだけ作って、みんなで使っています。

### constructor

`new` したときに最初に 1 回だけ実行される特別なメソッドです。

```ts
// src/sketch/editor.ts
export class SketchEditor {
  constructor(private vp: Viewport) {
    vp.el.addEventListener("rendered", () => this.updateResolution());
  }
}
```

引数に `private` を付けると、「受け取った `vp` を `this.vp` として持っておく」までを 1 行で書けます。

### getter

```ts
get isActive() {
  return this.active;
}
```

`editor.isActive` と、**関数なのにかっこなしで**読めるようになります。外からは読むだけで書き換えられません。

## 2-9 関数を値として扱う（コールバック・高階関数）

JavaScript では、**関数も数や文字と同じ「値」** です。変数に入れたり、ほかの関数に渡したりできます。

### 配列のメソッドに関数を渡す

```ts
// src/model/store.ts
feature(id: string) {
  return this.doc.features.find((f) => f.id === id);
}
```

`find` は「渡された関数が `true` を返した最初の要素」を返します。
`(f) => f.id === id` は「フィーチャー `f` を受け取って、id が一致するか」を返す小さな関数です。

よく使う配列のメソッド（詳しくは付録）：

```ts
features.filter((f) => f.type === "sketch")      // 条件に合うものだけ集めた新しい配列
pts.map((p) => [p.x, p.y])                       // 1 つずつ変換した新しい配列
f.reduce((s, a) => s + a * a, 0)                 // 全部を 1 つの値にまとめる（ここでは 2 乗の合計）
list.some((x) => x.ok)                           // 1 つでも当てはまるか
list.every((x) => x.ok)                          // 全部当てはまるか
```

### 関数を受け取る関数

`store.commit` は、「ドキュメントをどう変えるか」を **関数で受け取ります**。

```ts
store.commit(`${f.name} を削除`, (d) => {
  d.features = d.features.filter((x) => !ids.has(x.id));
});
```

`commit` の中で、ドキュメントのコピーを作ってからこの関数に渡し、変えてもらいます。
こうすると「Undo のための記録」「コピー」「イベントを出す」といった決まった手順を `commit` が全部引き受けて、
呼ぶ側は「何を変えるか」だけを書けばよくなります。このような、**関数を受け取る関数を「高階関数」** と呼びます。

### クロージャー

関数は、**作られた場所の変数を覚えていて**、あとから使えます。

```ts
// src/sketch/ops.ts
let counter = 0;
export function uid(prefix: string): string {
  counter++;
  return `${prefix}${Date.now().toString(36).slice(-4)}${counter.toString(36)}…`;
}
```

`counter` は `uid` の外で作られた変数ですが、`uid` を呼ぶたびに 1 増え、前の値を覚えています。
拘束ソルバー（第 5 章）では、「どの変数の何番目を見るか」を覚えた小さな関数を、拘束の数だけ作っています。これもクロージャーです。

## 2-10 ジェネリクス：型を引数にする

```ts
// src/model/store.ts
feature<T extends Feature = Feature>(id: string): T | undefined {
  return this.doc.features.find((f) => f.id === id) as T | undefined;
}

// 使う側
const f = store.feature<SketchFeature>(id);   // f は SketchFeature | undefined
```

`<T>` は「型の引数」です。呼ぶときに `<SketchFeature>` と指定すると、戻り値の型も `SketchFeature` になります。
`T extends Feature` は「T は Feature の一種でなければならない」、`= Feature` は「省略したら Feature」という意味です。

`Map<string, number>`（キーが文字列、値が数の Map）や `Promise<BuildResult>` の `< >` も同じジェネリクスです。

### よく出てくる組み込みの型

| 書き方 | 意味 | 例 |
|---|---|---|
| `Record<K, V>` | キーが K、値が V のオブジェクト | `Record<MateType, string>`（合致の種類 → 名前） |
| `Partial<T>` | T の項目を全部「省略可」にしたもの | `extra?: Partial<SkConstraint>` |
| `ReturnType<typeof f>` | 関数 f の戻り値の型 | `ReturnType<typeof emptySketch>` |
| `keyof typeof X` | オブジェクト X のキーのどれか | `keyof typeof STD_PLANES` → `"XY" \| "XZ" \| "YZ"` |

## 2-11 Map と Set

- **Map**：キーと値の組を覚えておく箱。
- **Set**：重複のない値の集まり。「入っているか」を素早く調べられる。

```ts
// src/ui/app.ts：フィーチャーごとの計算結果（id → 成功/失敗）
this.lastStatus = new Map(res.status.map((s) => [s.id, s]));
this.lastStatus.get(f.id)          // 取り出す

// src/model/store.ts：名前の重複を調べる
const names = new Set(this.doc.features.map((f) => f.name));
while (names.has(`${base}${n}`)) n++;
```

配列の `find` で毎回探すより、Map や Set の方がずっと速く（データが多いほど差が出ます）、意図もはっきりします。

## 2-12 型を「言い切る」：`as`、`!`、型ガード

TypeScript がわからないことを、プログラマーが「大丈夫、これは〇〇だよ」と言い切る書き方があります。

```ts
document.getElementById("app")!       // ! … null ではないと言い切る
(window as any).__app = app            // as any … 型のチェックをやめる
```

便利ですが、**言い切りが間違っていたら実行時にエラーになります**。使うのは最小限にするのが原則です。

より安全なのは **型ガード** です。

```ts
// src/model/store.ts
sketches(): SketchFeature[] {
  return this.doc.features.filter((f): f is SketchFeature => f.type === "sketch");
}
```

`(f): f is SketchFeature => …` は「この関数が true を返したら、f は SketchFeature だよ」と教える書き方です。
これで `filter` の結果が `SketchFeature[]` になります。

## 2-13 エラー処理：`throw` と `try / catch`

```ts
// src/kernel/build.ts
if (!(len > 0)) throw new Error("距離は 0 より大きい値にしてください。");
```

`throw` は「ここで処理を中断して、エラーを投げる」。投げられたエラーは、`try` で囲んだところの `catch` で受け止められます。

```ts
// src/kernel/build.ts（buildModel の一部）
try {
  applyFeature(f, ctx);
  status.push({ id: f.id, ok: true });
} catch (err) {
  status.push({ id: f.id, ok: false, message: humanizeError(err, f.type) });
}
```

1 つのフィーチャーが失敗しても、モデル全体の計算は止めずに「このフィーチャーは失敗」と記録して続けます。
ツリーに赤いエラーマークが出るのは、この `ok: false` のおかげです。
エラーの文章を **利用者にわかる日本語にしてから** 見せているのも、学習アプリとして大事にしている点です。

## 2-14 非同期処理：`Promise` と `async / await`

時間がかかる処理（ファイルを読む、形を計算する）は、**終わるのを待たずに先へ進み、終わったら続きをする** 書き方をします。

```ts
// src/ui/app.ts（rebuild の一部）
private async rebuild(doc, upTo) {
  this.busy.classList.add("on");             // 「計算中」の表示
  try {
    const res = await this.kernel.build(doc, upTo);   // ← ここで結果を待つ
    this.vp.setMesh(res.mesh);               // 結果が届いたら表示
  } finally {
    this.busy.classList.remove("on");        // 成功しても失敗しても最後に必ず
  }
}
```

- `async` を付けた関数の中では、`await` が使えます。
- `await 時間のかかる処理` と書くと、**その処理が終わるまでこの関数の続きは待ちます**。
  ただし待っている間も、画面の操作など **ほかの処理は動き続けます**。ここがポイントです。
- `this.kernel.build(…)` は **Promise**（「あとで結果を渡すね」という約束の札）を返します。`await` はその札を結果に引き換えます。
- `finally` は、成功しても失敗しても最後に必ず実行される部分です。

## 2-15 モジュール：`import` と `export`

ファイルの中で `export` した関数・クラス・型は、ほかのファイルから `import` して使えます。

```ts
// src/model/store.ts
export const store = new Store();

// src/ui/app.ts
import { newDocument, store } from "../model/store";
import type { CadDocument, Feature } from "../model/types";   // 型だけを読み込む
```

- `"../model/store"` はファイルの場所です（`..` は 1 つ上のフォルダ）。拡張子 `.ts` は省略します。
- `import type` は「型だけ」を読み込む書き方で、実行時には何も読み込みません。
- `export` していないものは、そのファイルの中だけの秘密です。

```ts
// src/ui/desktop.ts：必要になったときに読み込む（動的 import）
async function core() {
  return import("@tauri-apps/api/core");
}
```

`import(…)` を関数のように書くと、**必要になったときに初めて読み込みます**。
デスクトップ版でしか使わない部品を、ブラウザ版では読み込まずに済ませるための工夫です。

## まとめ

| 書き方 | 意味 | 出てくる場所の例 |
|---|---|---|
| `const` / `let` | 変数 | どこでも |
| `type` / `interface` | 型に名前を付ける・オブジェクトの形 | `model/types.ts` |
| `"a" \| "b"` | どれか 1 つ | `BodyOp` |
| `(x) => …` | アロー関数 | 配列のメソッドに渡す関数 |
| `` `${x}` `` | テンプレート文字列 | 画面の文章 |
| `a ?? b`, `a?.b` | ないかもしれない値を安全に | どこでも |
| `[a, b] = …`, `{ x } = …` | 分割代入 | どこでも |
| `...` | 展開・残りの引数 | `h()`、`commit` |
| `class` / `new` / `this` | クラス | `Store`, `App`, `Viewport` |
| `<T>` | ジェネリクス | `store.feature<T>()` |
| `Map` / `Set` | 対応表・集合 | どこでも |
| `try` / `catch` / `throw` | エラー処理 | `kernel/build.ts` |
| `async` / `await` | 非同期処理 | ファイル・カーネル |
| `import` / `export` | モジュール | 全ファイルの先頭 |

## やってみよう

1. VS Code で `src/model/types.ts` を開き、`BodyOp` の上にマウスを乗せてみましょう。型の中身が表示されます。
2. `src/sketch/ops.ts` の `entityPointIds` の中で、`if (e.type === "circle")` の行の `e.c` の上にマウスを乗せてみましょう。
   `e` が `SkCircle` に絞り込まれているのがわかります。次に、関数の一番上（`if` の前）に `e.r;` と書くと、どんなエラーが出るでしょうか？（確かめたら消しましょう）
3. `src/model/store.ts` の `nextName` を読んで、`store.nextName("スケッチ")` が、スケッチ1・スケッチ2 があるときに何を返すか予想しましょう。
   コンソールで `__store.nextName("スケッチ")` を実行して確かめられます。

---
[← 前：第 1 章](01-overview.md) ｜ [目次へ](README.md) ｜ [次：第 3 章 データの形と「元に戻す」 →](03-data-store.md)
