# 付録 よく使う関数リファレンス

カタチラボのコードによく出てくる、JavaScript／TypeScript の組み込みの関数・機能をまとめました。
例はできるだけ、このプロジェクトの実物から取っています。「この関数なんだっけ？」と思ったら、ここを引いてください。

もっと詳しく知りたいときは、[MDN Web Docs](https://developer.mozilla.org/ja/)（Mozilla が作っている Web 技術の公式な解説サイト、日本語あり）で関数名を検索するのがおすすめです。

---

## A. 配列（Array）

### 要素を足す・取り出す

| 書き方 | 意味 | 元の配列を変える？ |
|---|---|---|
| `a.push(x)` | 最後に足す | 変える |
| `a.pop()` | 最後を取り出す | 変える |
| `a.shift()` | 最初を取り出す | 変える |
| `a.splice(i, n, x)` | i 番目から n 個消して、x を入れる | 変える |
| `a.slice(i, j)` | i 番目から j 番目の手前までのコピー | 変えない |
| `[...a, ...b]` | つなげた新しい配列 | 変えない |

```ts
this.undoStack.push(JSON.stringify(…));            // Undo の山に積む（store.ts）
const prev = this.undoStack.pop();                  // いちばん上を取り出す
const id = queue.shift()!;                          // 待ち行列の先頭を取り出す（assembly.ts）
store.commit("…", (d) => d.features.splice(at, 0, f));   // at 番目に f を差し込む（0 個消して入れる）
```

### 1 つずつ調べる・変換する（関数を渡すメソッド）

| 書き方 | 返すもの | 例 |
|---|---|---|
| `a.forEach(f)` | なし（1 つずつ f を実行） | `this.listeners.forEach((l) => l(reason))` |
| `a.map(f)` | 1 つずつ変換した新しい配列 | `sk.points.map((p) => p.x)` → x 座標の配列 |
| `a.filter(f)` | 条件に合うものだけの新しい配列 | `features.filter((f) => f.type === "sketch")` |
| `a.find(f)` | 条件に合う最初の要素（なければ `undefined`） | `features.find((f) => f.id === id)` |
| `a.findIndex(f)` | 条件に合う最初の番号（なければ `-1`） | `features.findIndex((x) => x.id === id)` |
| `a.some(f)` | 1 つでも合えば `true` | `labels.some((x) => x.includes("歯車"))` |
| `a.every(f)` | 全部合えば `true` | `status.every((s) => s.ok)` |
| `a.reduce(f, 初期値)` | 全部を 1 つの値にまとめる | `f.reduce((s, a) => s + a * a, 0)`（2 乗の合計） |
| `a.flat()` | 入れ子の配列を平らに | `[[1, 2], [3]].flat()` → `[1, 2, 3]` |
| `a.flatMap(f)` | map してから flat | `segments.flatMap(segPoly)` |
| `a.sort(f)` | 並べ替え（**元の配列を変える**） | `cands.sort((a, b) => a.d - b.d)`（近い順） |

`sort` に渡す関数は、「a を先にしたいなら負の数、b を先にしたいなら正の数」を返します。`a.d - b.d` は「d が小さい順」です。

### その他

```ts
a.length                          // 要素の数
a.includes(x)                     // x が入っているか
a.join("、")                      // 文字列につなげる：["A", "B"] → "A、B"
Array.isArray(x)                  // x が配列か
Array.from({ length: 4 }, (_, i) => i)   // [0, 1, 2, 3] を作る
new Array(n).fill(0)              // 0 が n 個並んだ配列（ソルバーで使う）
```

---

## B. 文字列（String）

| 書き方 | 意味 | 例 |
|---|---|---|
| `` `…${x}…` `` | テンプレート文字列 | `` `${base}${n}` `` |
| `s.length` | 文字数 | |
| `s.includes(t)` | t を含むか | |
| `s.startsWith(t)` | t で始まるか | `k.startsWith("on")`（h 関数） |
| `s.slice(i, j)` | i〜j の手前を切り出す | `k.slice(2)`：`"onclick"` → `"click"` |
| `s.split(区切り)` | 区切って配列に | `path.split(/[\\/]/)`（パスを `\` か `/` で区切る） |
| `s.replace(a, b)` | 置き換え | `s.replace(/\s+/g, "")`（空白を全部消す） |
| `s.trim()` | 前後の空白を消す | |
| `s.toLowerCase()` | 小文字に | `e.key.toLowerCase()` |
| `n.toString(36)` | 数を 36 進数の文字に | `uid()` |
| `n.toFixed(2)` | 小数 2 桁の文字に | `ratio.toFixed(3)` |
| `n.toLocaleString("ja-JP")` | 3 桁ごとにカンマ | `47072` → `"47,072"` |
| `String(x)` | 文字列に変換 | |

---

## C. 正規表現（文字のパターン）

`/ … /` で囲んだものは **正規表現** で、「文字の並び方のパターン」を表します。

| パターン | 意味 |
|---|---|
| `^` / `$` | 先頭 / 末尾 |
| `\d` | 数字 1 文字 |
| `\s` | 空白 1 文字 |
| `[A-Z]` | A〜Z のどれか 1 文字 |
| `+` | 直前を 1 回以上 |
| `*` | 直前を 0 回以上 |
| `\|` | または |
| 後ろの `g` | 全部（1 つ目だけでなく） |
| 後ろの `i` | 大文字小文字を区別しない |

```ts
/^\d+$/.test(err.message)                   // 数字だけの文字列か（build.ts）
/\.(step|stp|stl)$/i.test(f.name)           // 名前が .step / .stp / .stl で終わるか（大小区別なし）
s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())   // 大文字を「-小文字」に（theme.ts）
```

---

## D. オブジェクト（Object）と JSON

```ts
Object.entries({ a: 1, b: 2 })        // [["a", 1], ["b", 2]]（h 関数で属性を 1 つずつ処理）
Object.keys(obj)                      // キーの配列
Object.assign(el.style, { color: "red" })   // まとめて代入（h 関数の style）
"key" in obj                          // そのキーを持っているか

JSON.stringify(doc)                   // データ → 文字列（保存・Undo）
JSON.stringify(doc, null, 2)          // 字下げ付きで見やすく（アセンブリの保存）
JSON.parse(text)                      // 文字列 → データ（読み込み）
structuredClone(doc)                  // 中身ごとまるごとコピー（store.ts の clone）
```

---

## E. Map と Set

```ts
const m = new Map<string, number>();
m.set("a", 1);       m.get("a");       m.has("a");       m.delete("a");       m.size;
for (const [key, value] of m) { … }

const s = new Set<string>();
s.add("x");          s.has("x");       s.delete("x");    s.size;
[...s]               // 配列に変換

new Map(list.map((x) => [x.id, x]))    // 配列から「id → 要素」の対応表を作る定番の書き方
```

---

## F. 数学（Math）

| 書き方 | 意味 | 出てくる場所 |
|---|---|---|
| `Math.hypot(x, y, z)` | √(x²+y²+z²)、長さ・距離 | ソルバー、ベクトル |
| `Math.abs(x)` | 絶対値 | どこでも |
| `Math.min(…)` / `Math.max(…)` | 最小 / 最大 | `Math.max(...xs)`（配列の最大値） |
| `Math.round(x)` / `Math.floor(x)` | 四捨五入 / 切り捨て | |
| `Math.sin(t)` / `Math.cos(t)` | 三角関数（t はラジアン） | 円の点、歯車 |
| `Math.atan2(y, x)` | 点 (x, y) の角度（−π〜π） | 円弧、歯車のかみ合わせ |
| `Math.PI` | 円周率 π | |
| `Math.sqrt(x)` | √x | |
| `x ** 2` | x の 2 乗 | |
| `Number.isFinite(x)` | 普通の数か（無限大や NaN でないか） | ソルバー |
| `x % n` | 割り算の余り | `depth % 2 === 0`（偶数） |

**度とラジアン**：`ラジアン = 度 × Math.PI / 180`、`度 = ラジアン × 180 / Math.PI`。

**小数の比較**：`0.1 + 0.2 === 0.3` は `false` になります（コンピューターの小数は 2 進数で表すので、わずかな誤差が出る）。
小数は `Math.abs(a - b) < 1e-9` のように「差がとても小さいか」で比べます。`1e-9` は 0.000000001 です。

---

## G. 時間と非同期

```ts
setTimeout(() => { … }, 450)          // 450 ミリ秒後に 1 回実行。番号を返す
clearTimeout(番号)                     // その予約を取り消す
requestAnimationFrame(f)              // 次の画面更新のときに f を実行（アニメーション）
cancelAnimationFrame(番号)            // その予約を取り消す
performance.now()                     // 正確な時刻（ミリ秒）。経過時間を測る
Date.now()                            // 今の時刻（1970 年からのミリ秒）

new Promise((resolve, reject) => { … })   // 自分で Promise を作る
await promise                          // 結果を待つ（async 関数の中で）
promise.catch((e) => …)                // 失敗したとき
await new Promise((r) => setTimeout(r, 250))   // 250 ミリ秒待つ（STL 読み込みの待機）
```

---

## H. DOM（画面の部品）

```ts
document.createElement("div")              // 要素を作る
document.getElementById("app")             // id で探す
document.querySelector(".menu")            // CSS セレクターで最初の 1 つを探す
el.querySelectorAll("li")                  // 当てはまる全部
el.append(子)                               // 子を最後に入れる
el.replaceChildren(子)                      // 中身を全部入れ替える
el.remove()                                // 自分を消す
el.addEventListener("click", f)            // イベントの処理を登録
el.classList.add("on") / .remove("on")     // クラスを付ける / 外す
el.setAttribute("aria-label", "メニュー")    // 属性を付ける
el.dataset.cmd                             // data-cmd 属性の値
el.getBoundingClientRect()                 // 画面上の位置と大きさ（メニューを出す位置の計算）
ev.preventDefault()                        // ブラウザの標準の動作を止める
ev.stopPropagation()                       // 親の要素にイベントを伝えない
```

---

## I. よく使う TypeScript の型の書き方

| 書き方 | 意味 |
|---|---|
| `x: number` | x は数 |
| `x?: number` | x はなくてもよい |
| `number[]` / `Array<number>` | 数の配列 |
| `[number, number]` | 数 2 つのタプル |
| `A \| B` | A か B |
| `"a" \| "b"` | 文字列 "a" か "b" |
| `(x: number) => string` | 数を受け取って文字列を返す関数 |
| `Record<K, V>` | キー K、値 V のオブジェクト |
| `Partial<T>` | T の項目が全部省略可 |
| `T \| undefined` | T か、なし |
| `x as T` | x を T だと言い切る |
| `x!` | null でないと言い切る |
| `(f): f is T => …` | 型ガード |

---

## J. Rust（デスクトップ版）でよく出るもの

| Rust | 意味 |
|---|---|
| `fn 名前(引数: 型) -> 戻り値の型 { … }` | 関数 |
| `let x = …;` / `let mut x = …;` | 変数（`mut` を付けると変更できる） |
| `String` / `&str` | 文字列（持ち主になる文字列 / 借りている文字列） |
| `Vec<T>` | 配列（伸び縮みする） |
| `Result<T, E>` | 成功（`Ok(T)`）か失敗（`Err(E)`） |
| `Option<T>` | ある（`Some(T)`）かない（`None`） |
| `?` | 失敗ならそこでエラーを返す |
| `\|x\| …` | クロージャー（無名関数） |
| `format!(…)`, `println!(…)` | `!` 付きはマクロ |
| `#[…]` | 属性（関数などに付ける印） |
| `&x` | x を借りる（コピーせずに参照する） |

---
[← 第 16 章](16-params-home.md) ｜ [目次へ](README.md)
