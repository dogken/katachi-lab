# 第 10 章 自動テスト ── ロボットに確かめてもらう

機能を 1 つ足すたびに、今までの機能を全部手で試すのは大変です。しかも、見落としが出ます。
カタチラボでは、**プログラムでプログラムを確かめる「自動テスト」** を 2 種類用意しています。
v0.2.0 でも、20 種類のテストが全部通ることを確かめてからリリースしました。

| 種類 | コマンド | 何を確かめるか | ファイル |
|---|---|---|---|
| 計算のテスト | `npm run test:kernel` | ソルバー・カーネルなどの計算が正しいか（画面なし） | `scripts/test-kernel.ts` |
| E2E テスト | `npm run test:e2e` | 実際にアプリを開き、ロボットが操作して、結果が正しいか | `scripts/e2e-*.mjs` |
| デスクトップ版 | `npm run test:desktop` | インストール版の exe が起動し、ファイルを開いて保存できるか | `scripts/desktop-smoke.ts` |

## 10-1 テストの基本形：check 関数

どのテストも、次の小さな関数を土台にしています。

```ts
// scripts/test-kernel.ts
let fails = 0;
const check = (name: string, cond: boolean, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
```

「確かめたいことの名前」と「正しければ true になる式」を渡すと、✓ か ✗ を表示し、失敗の数を数えます。
最後に失敗が 1 つでもあれば、プログラムを「失敗」で終わらせます（`process.exit(1)`）。

テストのライブラリ（Jest や Vitest など）を使う方法もありますが、カタチラボはこの 5 行だけで済ませています。
**大事なのは道具よりも、「何を確かめるか」を書き出すこと**です。

## 10-2 計算のテスト：画面なしで直接呼ぶ

```ts
// scripts/test-kernel.ts
{
  const sk = emptySketch();
  const [l0, l1] = addRectangle(sk, "o", [30, 18]);    // 原点から四角を描く
  addConstraint(sk, "distance", [l0.id], 40);           // 横 40
  addConstraint(sk, "distance", [l1.id], 20);           // 縦 20
  const r = solveSketch(sk);
  const xs = sk.points.map((p) => p.x), ys = sk.points.map((p) => p.y);
  check("矩形の寸法が反映", near(Math.max(...xs), 40) && near(Math.max(...ys), 20));
  check("矩形＋原点＋2寸法で完全定義", r.status === "full", `dof=${r.dof} status=${r.status}`);
  addConstraint(sk, "distance", [l0.id], 50);           // わざと矛盾する寸法を足す
  const r2 = solveSketch(sk);
  check("矛盾する寸法を検出", r2.status === "over", `conflicts=${r2.conflicting.size}`);
}
```

- 画面を使わず、第 5 章のソルバーを **直接呼んで**、結果の数字を確かめています。
- `near(a, b)` … 小数の計算には小さな誤差が出るので、`a === b` ではなく「差が 0.001 未満か」で比べます。**小数を `===` で比べない** のは、数値計算の鉄則です。
- `{ … }` で囲んでいるのは、テストごとに変数名（`sk` など）を使い回せるようにするためです（**ブロックスコープ**）。
- 「正しく動くこと」だけでなく、**「おかしな入力をちゃんとおかしいと言えるか」**（矛盾の検出）も確かめているのがポイントです。

このテストは `tsx` という道具で、TypeScript をそのまま Node.js（ブラウザの外で JavaScript を動かすもの）で実行しています。
OpenCascade も Node.js で動くので、押し出しの体積などのカーネルの計算もここで確かめています。

## 10-3 E2E テスト：ロボットがアプリを操作する

**E2E**（End to End）テストは、本物のアプリを開いて、人がするのと同じ操作をロボットにさせるテストです。
**Playwright** というライブラリを使って、Chromium（Chrome の中身）を画面なしで動かしています。

v0.2.0 で書いた `scripts/e2e-treeview.mjs` を読んでみましょう。「スケッチ終了で見えなくなる」不具合を直したことを確かめるテストです。

```js
// scripts/e2e-treeview.mjs（一部）
import { chromium } from "@playwright/test";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
await page.goto("http://localhost:5173/");                         // アプリを開く

// ---------- スケッチ → スマート寸法 → 終了 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();  // ツリーの「正面」をクリック
await page.click('[data-cmd="sketch"]');                            // スケッチボタン
await page.keyboard.press("r");                                     // R キーで四角ツール
await clickSk(0, 0);                                                // スケッチ座標 (0,0) をクリック
await clickSk(40, 25);                                              // (40,25) をクリック
await page.keyboard.press("Escape");
await page.keyboard.press("d");                                     // 寸法ツール
…
await page.locator('button:has-text("スケッチ終了")').first().click();
let s = await shownSketches();
check("スケッチ終了後もスケッチが見える", s.length === 1 && s[0].n > 0, JSON.stringify(s));
```

読みどころ：

- `page.locator(".tree-item.ref", { hasText: "正面" })` … CSS のセレクター（`.tree-item.ref` ＝ クラスが tree-item と ref の要素）と、含む文字で、画面の部品を探します。
- `page.click('[data-cmd="sketch"]')` … リボンのボタンには `data-cmd="sketch"` のような **テスト用の目印** を付けてあります。
  文字や位置で探すと、デザインを変えたときにテストが壊れるので、変わりにくい目印を付けておくのがコツです。
- `--use-angle=swiftshader` … 画面のないサーバーでも 3D（WebGL）を描けるように、GPU の代わりに CPU で描く指定です。
- `clickSk(x, y)` … テストの中で作った小さな関数で、**スケッチ座標をマウスの画面位置に変換**してクリックします。

```js
const sk = async (x, y) => page.evaluate(([x, y]) => {
  const a = window.__app;
  return a.vp.planeToScreen(a.editor.feature.plane, x, y);     // アプリの中の関数を、ブラウザ側で呼ぶ
}, [x, y]);
```

`page.evaluate(関数, 引数)` は、**ブラウザの中で**関数を実行して結果を受け取ります。
`window.__app`（第 1 章の main.ts で置いたもの）を使うと、アプリの内部の状態を直接確かめられます。

### 画面だけでなく、中身も確かめる

```js
const shownSketches = () => page.evaluate(() => window.__app.vp.sketchList.map((s) => ({ id: s.id, hl: s.highlight, n: s.solid.length })));
```

「スケッチが見えるか」を、スクリーンショットの色で判定するのは難しいので、
**Viewport が描こうとしているスケッチの一覧**を直接取り出して確かめています。
あわせて `page.screenshot(…)` で画像も保存しておき、最後に人間（や Claude）が目で見て確認します。

### 失敗から学ぶ：テストのほうが間違っていることもある

v0.2.0 を作ったとき、最初はこのテストが 4 つ失敗しました。原因を調べると、

- 「何もない所をクリック」のつもりが、右上の **ビューキューブ** をクリックしていた（テストの間違い）
- 押し出しを作ったあとも、使ったスケッチがツリーで選択されたままで強調表示されていた（**アプリの振る舞いを見直した**）

でした。テストが失敗したら、「アプリが悪いのか、テストが悪いのか、それとも仕様をどうするべきか」を考えます。
**テストは「仕様を言葉にしたもの」** でもあるのです。

### 時間に頼らない

```js
// scripts/e2e-config-gear.mjs
await page.click(".prop .btn.filled");
// 歯車の形状計算は数秒かかることがある（固定時間ではなく、体積が変わるまで待つ）
await page.waitForFunction((v) => Math.abs(window.__app.volume - v) > 1, vg0, { timeout: 30000 });
```

以前このテストは「2.5 秒待ってから確かめる」書き方で、パソコンが忙しいと計算が間に合わずに失敗していました。
`waitForFunction` で「**体積が変わるまで**（最大 30 秒）待つ」ように直しました。
**「◯秒待つ」ではなく「◯◯になるまで待つ」** が、安定した E2E テストのいちばん大事なコツです。

## 10-4 テストを書くときの考え方

- **直した不具合には、必ずテストを足す**：同じ不具合が二度と戻ってこないようにするため（回帰テスト）。
- **境目を試す**：0、マイナス、とても大きい値、空っぽ（STL の「閉じていないメッシュ」「STL ではないファイル」のテストがその例）。
- **結果を数字で確かめる**：「歯車が回った」ではなく「大歯車が 0.4 rad 回ると小歯車は −0.8 rad」「干渉の体積が 0.5mm³ 未満」。
- **テストの名前は日本語の文で**：失敗したとき、何が壊れたか一目でわかります。

## まとめ

- `check(名前, 条件)` だけのシンプルなテストでも十分役に立つ。
- 計算のテストは関数を直接呼ぶ。E2E テストは Playwright でロボットに操作させる。
- 画面の部品は `data-cmd` のような変わりにくい目印で探す。中身は `page.evaluate` で直接確かめる。
- 「◯秒待つ」ではなく「◯◯になるまで待つ」。

## やってみよう

1. 開発用サーバー（`npm run dev`）を動かした状態で、別のターミナルから次を実行してみましょう。ロボットがアプリを操作した結果が ✓ で並びます。
   ```sh
   node scripts/e2e-treeview.mjs
   ```
2. `scripts/test-kernel.ts` の「矩形の寸法が反映」のテストの `40` を `41` に変えて `npm run test:kernel` を実行し、✗ が出ることを確かめましょう（戻しましょう）。
   **テストがちゃんと失敗できることを確かめる** のも大事です。いつも ✓ しか出ないテストは、何も確かめていないかもしれません。
3. `scripts/test-kernel.ts` に、自分でテストを 1 つ足してみましょう。例えば「四角の中に円を 2 つ描くと、ループは 3 つ」。

---
[← 前：第 9 章](09-files-desktop.md) ｜ [目次へ](README.md) ｜ [次：第 11 章 改造に挑戦 →](11-exercises.md)
