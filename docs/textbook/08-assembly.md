# 第 8 章 アセンブリと歯車 ── 3D の位置と向きを計算する

アセンブリでは、部品（コンポーネント）を 3D 空間に置き、合致で位置関係を決め、歯車を回します。
ここでは 3D の「位置」と「向き」を扱うための道具（ベクトルとクォータニオン）と、
第 5 章のソルバーの考え方が 3D でもそのまま使えることを見ていきます。ファイルは `src/model/assembly.ts` と `src/ui/assembly.ts` です。

## 8-1 ベクトル：向きと大きさを持った矢印

3D の点や方向は `[x, y, z]` の 3 つの数（`Vec3`）で表します。`src/model/assembly.ts` の最初に、ベクトルの計算がまとめてあります。

```ts
// src/model/assembly.ts
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];   // 足し算
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];   // 引き算
export const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];         // 何倍か
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];        // 内積
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];   // 外積
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);                             // 長さ
export const unit = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));                        // 長さを 1 にする
```

1 行ずつの短い関数ですが、CAD の計算はほぼこれらの組み合わせでできています。特に大事なのが **内積** と **外積** です。

### 内積（dot）：「どれくらい同じ向きか」

長さ 1 のベクトルどうしの内積は、

| 内積 | 2 つの向き |
|---|---|
| 1 | まったく同じ向き |
| 0 | 直角 |
| −1 | 正反対 |

になります。例えば「垂直」合致のずれは、「2 つの面の向きの内積」です。0 になれば直角です。

```ts
// src/model/assembly.ts（mateResiduals の一部）
case "perpendicular":
  return same ? [dot(da, db) * W] : v3w(cross(da, db));
```

また、`dot(p, n)` は「点 p が、向き n の方向にどれだけ進んだ位置にあるか」も表します。
「一致」合致の「2 つの面の間の距離」は、この計算で求めています。

### 外積（cross）：「両方に垂直な向き」

2 つのベクトルの外積は、**両方に垂直なベクトル**になります（第 7 章で、平面の Y 方向を求めるのに使いました）。
また、平行な 2 つのベクトルの外積は 0 になるので、「平行かどうか」のずれにも使えます。

```ts
case "parallel":
  return same ? v3w(cross(da, db)) : [dot(da, db) * W];   // 平行なら外積が 0
```

## 8-2 向きを表す：クォータニオン

部品の **向き**（どれだけ回っているか）をどう表すかは、意外に難しい問題です。

「X 軸まわりに 30°、Y 軸まわりに 45°、…」と角度 3 つで表す方法（**オイラー角**）は直感的ですが、
回す順番で結果が変わったり、ある向きで 1 つの回転が効かなくなる（**ジンバルロック**）などの問題があります。

そこで 3D のプログラムでは、**クォータニオン**（四元数）という 4 つの数 `[x, y, z, w]` で向きを表すのが定番です。
中身の数学は難しいですが、使い方だけ覚えれば十分です。

```ts
// src/model/assembly.ts
export type Quat = [number, number, number, number]; // x, y, z, w
export const QI: Quat = [0, 0, 0, 1];                // 「回っていない」状態

/** 軸 axis のまわりに angleRad（ラジアン）回すクォータニオン */
export function qaxis(axis: Vec3, angleRad: number): Quat {
  const a = unit(axis);
  const s = Math.sin(angleRad / 2);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(angleRad / 2)];
}
```

使うのは 3 つの操作だけです。

| 関数 | 意味 |
|---|---|
| `qaxis(軸, 角度)` | 「この軸のまわりに、この角度回す」を作る |
| `qrot(q, v)` | ベクトル v を q で回す |
| `qmul(a, b)` | 「b で回してから a で回す」を 1 つにまとめる |

> 💡 角度の単位は **ラジアン** です。180° = π（約 3.14）ラジアン。`度 × Math.PI / 180` でラジアンになります。

### 部品の位置と向き

部品は「位置 `pos`」と「向き `rot`（クォータニオン）」を持っています。
部品の中の点（部品を作ったときの座標）を、アセンブリの空間の座標に直すには、**回してからずらす** だけです。

```ts
// src/model/assembly.ts
export const toWorld = (c: AsmComponent, p: Vec3): Vec3 => add(qrot(c.rot, p), c.pos);   // 点
export const dirWorld = (c: AsmComponent, d: Vec3): Vec3 => qrot(c.rot, d);               // 向き（ずらさない）
```

向き（方向ベクトル）はずらす必要がないので、回すだけです。この違いを区別するのが、3D の計算でよくある注意点です。

## 8-3 合致を解く：第 5 章と同じ考え方

合致の解き方は、スケッチの拘束ソルバー（第 5 章）とほとんど同じです。

| | スケッチ | アセンブリ |
|---|---|---|
| 変数 | 点ごとに x, y | 部品ごとに 移動 3 つ ＋ 回転 3 つ |
| ルール | 拘束（水平・寸法…） | 合致（一致・同心…） |
| ずれ | 残差の関数 | `mateResiduals` |
| 解き方 | LM 法・最小ノルム更新 | LM 法・最小ノルム更新 |
| 完全定義 | ヤコビ行列のランク | ヤコビ行列のランク（`assemblyDof`） |

例えば「一致」合致のずれはこうです。

```ts
// src/model/assembly.ts（mateResiduals の一部）
const pa = toWorld(A, m.a.point), da = unit(dirWorld(A, m.a.dir));   // 部品 A の面：位置と向き
const pb = toWorld(B, m.b.point), db = unit(dirWorld(B, m.b.dir));   // 部品 B の面
…
case "coincident":
case "distance": {
  // 平面どうし：法線を向かい合わせ（aligned なら同じ向き）、法線方向の間隔 = 0（距離合致はオフセット）
  const target = m.aligned ? da : mul(da, -1);
  return [...v3w(sub(db, target)), dot(sub(pb, pa), da) - (m.type === "distance" ? (m.offset ?? 0) : 0)];
}
```

- 1 つ目のずれ：B の面の向きが、A の面の **反対向き**（向かい合わせ）からどれだけずれているか（3 つの数）。
- 2 つ目のずれ：2 つの面の間の距離（A の向きの方向に測る＝内積）。距離合致なら、指定の距離との差。

`W = 10` は、向きのずれ（0〜2 くらいの小さな数）と距離のずれ（mm）の **重みをそろえる係数**です。
こうしないと、ソルバーが「距離ばかり合わせて、向きは後回し」になってしまいます。

回転の変数は「回転ベクトル」（向き × 角度）の 3 つで表し、少しずつ回すたびにクォータニオンに掛け合わせています（`applyDelta`）。

```ts
// src/model/assembly.ts
function applyDelta(comps: AsmComponent[], x: number[]) {
  comps.forEach((c, i) => {
    const t: Vec3 = [x[i * 6], x[i * 6 + 1], x[i * 6 + 2]];          // 移動
    const r: Vec3 = [x[i * 6 + 3], x[i * 6 + 4], x[i * 6 + 5]];      // 回転（向き × 角度）
    const ang = len(r);
    if (ang > 1e-15) c.rot = qnorm(qmul(qaxis(r, ang), c.rot));
    c.pos = add(c.pos, t);
  });
}
```

**同じアルゴリズムを、違う問題に使い回せる** のは、「ルールをずれの関数にそろえる」という設計のおかげです。

## 8-4 歯車を回す（v0.2.0）

### 歯車合致：位置ではなく「回転のつながり」

歯車合致は、ほかの合致と違って **位置を決めません**。決めるのは「片方が回ったら、もう片方がどれだけ回るか」だけです。
そのため、ソルバーに渡すずれは空っぽにしています。

```ts
// src/model/assembly.ts（mateResiduals の一部）
if (m.type === "gear") return []; // 歯車合致は回転の連動だけ（位置は決めない）
```

回転の比は、歯数から自動で決めます。歯数 12 と 24 なら、`ratio = 12 / 24 = 0.5`（A が 1 回転すると B は 0.5 回転）。

### つながった歯車を順番に回す：幅優先探索

歯車が 3 つ、4 つとつながっていても回せるように、**「回した歯車の隣の歯車を回す。その隣を回す…」** を繰り返します。

```ts
// src/model/assembly.ts（driveGears の一部）
turned.set(driverId, angle);        // 原動の歯車の回転角
const queue = [driverId];           // 「次に調べる歯車」の列
while (queue.length) {
  const id = queue.shift()!;        // 列の先頭を取り出す
  const th = turned.get(id)!;
  for (const m of doc.mates) {
    if (m.type !== "gear") continue;
    const other = m.a.comp === id ? m.b.comp : m.b.comp === id ? m.a.comp : null;   // 合致の相手
    if (!other || turned.has(other)) continue;                                        // もう回したものは飛ばす
    const r = m.ratio && m.ratio > 0 ? m.ratio : 1;
    // a が θ 回ると b は ratio·θ。外歯車なら逆向き
    const k = (m.a.comp === id ? r : 1 / r) * (m.aligned ? 1 : -1);
    turned.set(other, th * k);
    queue.push(other);              // 相手の、さらに隣も調べる
  }
}
```

- `queue`（キュー＝待ち行列）は、**先に入れたものから取り出す** 並びです（`push` で後ろに入れ、`shift` で前から取り出す）。
  これで原動の歯車から近い順に、波が広がるように回転が伝わります。この探し方を **幅優先探索** と言います。
- `turned.has(other)` で、すでに回した歯車をもう一度回さないようにしています（ぐるっと輪になっていても止まります）。
- 外歯車どうしは逆向きに回るので `-1` を掛けます。内歯車やベルトのように同じ向きに回るときは「向きを反転」（`aligned`）で `+1` にします。

### 歯をかみ合わせる：角度の計算

2 つの歯車をそのまま置くと、歯と歯がぶつかって重なってしまいます。
`phaseGears` は、片方の歯車を少し回して、**相手の歯が、こちらの歯と歯のすき間に入る**ようにします。

考え方：

1. 2 つの歯車の中心を結ぶ線を「基準の方向（角度 0）」にします。
2. 歯車 A の歯が、基準の方向からどれだけずれているか（`a0`）を測ります。歯は 360° ÷ 歯数 ごとに並んでいるので、そのいちばん近い 1 本で測ります。
3. 「A の歯がちょうど基準の方向を向いているとき、B は **すき間** を A の方へ向けている」のが正しいかみ合い方です。
4. A は実際には `a0` だけずれているので、B もその分（歯数の比で、逆向きに）ずらした位置が目標です。
5. B をその目標まで回します（いちばん近い歯で）。

```ts
// src/model/assembly.ts（phaseGears の一部）
const ang = (v: Vec3) => Math.atan2(dot(cross(u, v), n), dot(u, v));   // 基準の方向 u から見た、v の角度
const pA = (2 * Math.PI) / ga.teeth, pB = (2 * Math.PI) / gb.teeth;    // 歯の間隔（ラジアン）
const wrap = (x: number, p: number) => x - p * Math.round(x / p);      // 角度を「いちばん近い歯」基準に直す
const a0 = wrap(ang(dirWorld(A, toothOf(ga))), pA);
const target = Math.PI + pB / 2 - a0 * (ga.teeth / gb.teeth);
const delta = wrap(target - ang(dirWorld(B, toothOf(gb))), pB);
if (Math.abs(delta) > 1e-9) rotateAbout(B, qaxis(n, delta), cB);
```

- `Math.atan2(y, x)` は、点 (x, y) の角度を −π〜π で返す関数です。ここでは内積と外積を組み合わせて、**3D の中での 2 つの向きの角度**（どちら回りかも含めて）を求めています。
- `wrap` は、例えば歯の間隔が 30° のとき、47° を「いちばん近い歯（60° の歯）から −13°」、−20° を「（−30° の歯から）+10°」に直します。歯車は 1 歯分回すと同じ形に戻るので、この直し方で十分なのです。
- `Math.PI + pB / 2` は「A の方向（180° ＝ π）から、半歯分（すき間の中央）ずらした位置」です。

自動テスト（`scripts/e2e-motion.mjs`）では、かみ合わせたあとと、回したあとの両方で **干渉チェック（重なりの体積）がほぼ 0** になることを確かめています。

### アニメーション

モーションの再生は、第 7 章と同じ `requestAnimationFrame` で、1 コマごとに角度を進めます。

```ts
// src/ui/assembly.ts（tick の一部）
const dt = Math.min(0.1, (now - m.last) / 1000);              // 前のコマから何秒たったか（最大 0.1 秒）
m.last = now;
if (m.playing) m.angle += (m.rpm / 60) * 2 * Math.PI * dt;    // 毎分 rpm 回転 → この時間で進む角度
const turned = this.poseMotion();                             // その角度の姿勢にする
…
m.raf = requestAnimationFrame(this.tick);                     // 次のコマも
```

- 「前のコマから何秒たったか」で角度を進めるので、パソコンが速くても遅くても、**同じ速さ**で回ります。
- `Math.min(0.1, …)` は、タブを切り替えて戻ったときなどに、時間が飛びすぎて歯車が急に回るのを防ぐ工夫です。
- `poseMotion` は毎回「始める前の位置」に戻してから回します。少しずつ回すのを積み重ねると、計算の誤差がたまって位置がずれていくからです。
- 1 コマごとにメッシュを作り直すと重いので、Viewport に **位置と向きだけを変える** 関数（`setComponentPoses`）を足しました。

## まとめ

- 3D の計算は、足し算・内積・外積などの **ベクトル** の組み合わせ。内積は「どれくらい同じ向きか」、外積は「両方に垂直な向き」。
- 向きは **クォータニオン** で表す。使うのは「軸と角度から作る」「回す」「重ねる」の 3 つ。
- 合致は「ずれの関数」にすれば、スケッチと **同じ LM 法** で解ける。
- 歯車は「回転のつながり」を **幅優先探索** で伝える。かみ合わせは、角度を「いちばん近い歯」基準に直して計算する。

## やってみよう

1. コンソールで、内積と外積を試してみましょう。
   ```js
   const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
   const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
   dot([1,0,0], [0,1,0]);     // 直角 → 0
   dot([1,0,0], [-1,0,0]);    // 反対 → -1
   cross([1,0,0], [0,1,0]);   // X × Y → Z 方向 [0,0,1]
   ```
2. アセンブリで歯車を 3 つ並べ、A–B、B–C を歯車合致でつないでモーションを再生してみましょう。C は A と同じ向きに回るはずです（逆の逆）。
3. （発展）`src/ui/assembly.ts` のモーションの速さのスライダー（`min: "2", max: "120"`）の上限を 600 にして、高速回転させてみましょう。
   速くしすぎると、1 コマで歯が大きく進み、かえって止まって見えたり逆に回って見えたりします。映画で車輪が逆回りに見えるのと同じ現象です。

---
[← 前：第 7 章](07-viewport.md) ｜ [目次へ](README.md) ｜ [次：第 9 章 ファイルとデスクトップ版 →](09-files-desktop.md)
