# 第 11 章 改造に挑戦

ここまで読んだら、いよいよ自分でカタチラボを改造してみましょう。
課題は ★ の数で難しさを表しています。どれも **実際にアプリが変わる** ものです。

進め方のコツ：

1. まず `npm run dev` でアプリを開いておく（保存すると自動で画面が更新されます）。
2. 書き換える場所を、ヒントのファイルと関数名で探す（VS Code で Ctrl+P → ファイル名、Ctrl+F → 関数名）。
3. 少し書いたらすぐ保存して、画面で確かめる。エラーはブラウザのコンソール（F12）と、VS Code の赤い波線に出ます。
4. うまくいったら、`npx tsc --noEmit`（型のチェック）を実行して、型のエラーがないことを確かめる。
5. 困ったら `git restore ファイル名` で元に戻せます。

答えの例は、各課題の「答えの例」を開くと見られます。**まずは見ずに挑戦してみてください**。

---

## 課題 1 ★ ステータスバーにスケッチの数を出す

画面のいちばん下（ステータスバー）には「7 フィーチャー」「体積 47,072 mm³」と出ています。
ここに「スケッチ 3」のように、スケッチの数も出してみましょう。

**ヒント**
- `src/ui/app.ts` の `renderStatus` 関数。
- `items.push(h("span", { class: "item" }, icon("account_tree"), `${store.doc.features.length} フィーチャー`));` の行がお手本です。
- スケッチだけの一覧は `store.sketches()` で取れます（第 2 章 2-12 節）。
- アイコン名は `"draw"` がスケッチらしいです。

<details>
<summary>答えの例</summary>

```ts
items.push(h("span", { class: "item" }, icon("account_tree"), `${store.doc.features.length} フィーチャー`));
items.push(h("span", { class: "item" }, icon("draw"), `スケッチ ${store.sketches().length}`));   // ← 追加
```
</details>

---

## 課題 2 ★ 右クリックメニューに「この面の面積」を出す

v0.2.0 で追加したビューの右クリックメニュー（第 7 章 7-8 節）に、「この面の面積を表示」を足してみましょう。
選ぶと、画面下に「面積 3,484.0 mm²」のようなお知らせ（スナックバー）が出るようにします。

**ヒント**
- `src/ui/app.ts` の `onViewContext` 関数。`faceItems` という配列に、面のときだけ出す項目が入っています。
- 面の情報 `p.face` には `area`（面積）があります（`src/model/types.ts` の `FaceInfo`）。
- お知らせは `snackbar("文字")`、数字の見やすい表示は `fmtNum(数)`（同じファイルの下の方にあります）。

<details>
<summary>答えの例</summary>

```ts
const faceItems: MenuItem[] =
  p.kind === "face" && p.face.normal
    ? [{ label: "この面にスケッチ", icon: "draw", action: () => this.startSketch(planeFromFace(p.face)) }]
    : [];
// ↓ 追加：面ならいつでも面積を出せるようにする
if (p.kind === "face") faceItems.push({ label: "この面の面積を表示", icon: "square_foot", action: () => snackbar(`面積 ${fmtNum(p.face.area)} mm²`) });
```

`const` で作った配列でも、`push` で中身を足すことはできます（`const` は「別の配列を入れ直さない」という意味で、中身の変更は禁止しません）。
</details>

---

## 課題 3 ★ 自分のサンプル部品を作る

コンソールから、自分で作ったパーツを読み込んでみましょう。コードを書き換えずにできます。

```js
__store.load({
  version: 1,
  name: "わたしの板",
  features: [ /* ここにフィーチャー */ ],
});
```

**ヒント**
- 第 3 章で見たサンプルの形を参考にします。スケッチを手で書くのは大変なので、まずはサンプルを開いてからコンソールで
  `JSON.stringify(__store.doc)` を実行し、出てきた文字列をコピーして、数字（`distance` など）だけ書き換えて `__store.load(…)` に渡すのが簡単です。
- 読み込んだら、ツリーやステータスバーがちゃんと変わることを確かめましょう。

---

## 課題 4 ★★ 用語辞典に用語を足す

学習パネルの用語辞典に、あなたが知っている CAD の用語を 1 つ足してみましょう（例：「公差」「面粗さ」「ドラフト角」など。すでにあるものは避けてください）。

**ヒント**
- `src/learn/glossary.ts` の `GLOSSARY` という大きな配列。1 つの用語は `{ id, term, reading, en, category, aka, short, body, example, tips, related }` の形です。
- v0.2.0 で足した `gear-mate`（歯車合致）を真似するのが早いです。
- `id` は英小文字とハイフンで、ほかとかぶらない名前にします。`related` には関連する用語の `id` を書きます。
- `category` は既存の値（`"basic"`、`"feature"`、`"sketch"` など）から選びます。違う値を書くと、TypeScript がエラーで教えてくれます。
- 保存したら、学習パネルの「用語辞典」で検索してみましょう。

---

## 課題 5 ★★ 演習問題を 1 つ増やす

学習パネルの「演習」に、自分で考えた問題を足してみましょう。

**ヒント**
- `src/learn/exercises.ts` の `EXERCISES` 配列。最初の「穴あきプレート」（`ex-plate`）が、いちばん簡単なお手本です。
- `doc: () => doc("名前", [ … ])` に、**お手本のモデル** をフィーチャーの並びで書きます。採点は体積・表面積・外形の大きさで比べるので、
  利用者はどんな手順で作っても、同じ形なら合格します。
- 例えば「60 × 40 × 5 の板に ⌀10 の穴を 1 つ、中央に」なら、穴あきプレートの円を 1 つにして直径を変えるだけです。
- `addCircle(sk, [x, y], 半径)` の第 3 引数は **半径** なので、⌀10 なら 5 です。

---

## 課題 6 ★★ 歯車合致の比をあとから変えられるようにする

いまの歯車合致は、比（`ratio`）を作ったときにしか決められません。合致の一覧の鉛筆ボタンで変えられるようにしてみましょう。

**ヒント**
- `src/ui/assembly.ts` の `editMateValue` 関数が、距離合致・角度合致の値を変える処理です。これを歯車合致にも対応させます。
- 合致の一覧で鉛筆ボタンを出している条件は `m.type === "distance" || m.type === "angle" ? tip(h("button", …` の部分です。
- 値を聞くのは `askNumber(タイトル, 説明, 初期値, 単位)` です。
- 比は 0 より大きい数だけにしましょう。

<details>
<summary>答えの例（考え方）</summary>

1. 鉛筆ボタンの条件に `|| m.type === "gear"` を足す。
2. `editMateValue` の中で、`m.type === "gear"` のときは
   `askNumber("歯車合致", "1つ目が 1 回転するとき、2つ目が何回転するか", m.ratio ?? 1, "倍")` で値を聞き、
   `v > 0` なら `this.snapshot(); m.ratio = v;` として `this.refresh()` する。
3. 歯車合致は位置を変えないので、`solveAssembly` は呼ばなくても大丈夫です。
</details>

---

## 課題 7 ★★★ 新しいスケッチ拘束「周長」を作る

円に「周の長さ」を指定できる寸法を作ってみましょう（例：周長 31.4 → 半径 5）。第 5 章の内容の総まとめです。

**ヒント（順番に）**
1. `src/model/types.ts` の `ConstraintType` に `"circumference"` を足す。
2. `src/sketch/solver.ts` の `makeEquations` に `case "circumference":` を足す。残差は **`2 × π × 半径 − 値`**。
   `case "radius": case "diameter":` のすぐ下に、それを真似して書けます（`C.r(x)` が半径）。
3. `src/sketch/ops.ts` の `CONSTRAINT_LABEL` に表示名を足す（TypeScript が「足りない」とエラーで教えてくれるはずです。これが **型の力** です）。
4. ここまでで、ソルバーはこの拘束を解けるようになりました。`scripts/test-kernel.ts` にテストを書いて確かめましょう：
   ```ts
   {
     const sk = emptySketch();
     const c = addCircle(sk, [0, 0], 3);
     addConstraint(sk, "circumference", [c.id], 2 * Math.PI * 5);
     solveSketch(sk);
     check("周長の拘束で半径 5", near((c as any).r, 5));
   }
   ```
5. （さらに挑戦）スケッチエディタで、この寸法を付けられるようにする。`src/sketch/editor.ts` の寸法ツール（`dimension`）で、
   円を選んだときにどの寸法を付けるかを決めている場所を探してみましょう。

---

## 課題 8 ★★★ 自由研究

ここまでの知識で、次のようなことにも挑戦できます。どれも「どのファイルの、どの関数を見ればよいか」を自分で探すところから始めてみてください。

- 押し出しのプロパティに「距離を 2 倍にする」ボタンを付ける（`src/ui/commands.ts`）
- モーションに「1 回転したら止まる」オプションを付ける（`src/ui/assembly.ts` の `tick`）
- 選択した面の色を設定で変えられるようにする（`src/viewer/viewport.ts` の `applyTheme`）
- 自動テストを 1 本書く（第 10 章）

改造したら、`npm run test:kernel` と `npm run test:e2e` で、今までの機能を壊していないかも確かめましょう。
**プロの開発者も、まさにこの「読む → 少し変える → 確かめる」の繰り返しで仕事をしています。**

---
[← 前：第 10 章](10-testing.md) ｜ [目次へ](README.md) ｜ [次：第 12 章 v0.3 の新機能のしくみ →](12-v03-features.md)
