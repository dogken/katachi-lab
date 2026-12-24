// 演習問題（自動採点）：お手本の図面を見て、自分でモデルを作る。
// 採点は「形の数値」（外形の大きさ・体積・表面積）で比べるので、作る手順や向き・位置は自由。
import type { CadDocument, Feature, PlaneDef, SketchData } from "../model/types";
import { addCircle, addLine, addRectangle, emptySketch, STD_PLANES } from "../sketch/ops";

export interface Exercise {
  id: string;
  title: string;
  level: "入門" | "基礎" | "応用";
  summary: string;
  /** 課題文（[[用語id|表示]] で用語辞典へリンク） */
  task: string;
  hints: string[];
  learn: string[];
  /** お手本のモデル */
  doc: () => CadDocument;
}

/** 採点に使う形の数値 */
export interface ShapeMetrics {
  volume: number;
  area: number;
  /** 外形の箱の大きさ（小さい順） */
  size: [number, number, number];
}

export interface GradeItem {
  label: string;
  ok: boolean;
  /** お手本の値・あなたの値 */
  target: string;
  yours: string;
}
export interface GradeResult {
  pass: boolean;
  items: GradeItem[];
  advice: string;
}

// ---- お手本の作り方（スケッチは座標だけで作る：拘束は採点に関係ない） ----
const sketch = (id: string, name: string, plane: PlaneDef, build: (sk: SketchData) => void): Feature => {
  const sk = emptySketch();
  build(sk);
  return { id, type: "sketch", name, plane, sketch: sk };
};
const polygon = (sk: SketchData, pts: [number, number][]) => {
  const first = addLine(sk, pts[0], pts[1]);
  let prev = first.type === "line" ? first.p2 : "";
  for (let i = 2; i < pts.length; i++) {
    const l = addLine(sk, prev, pts[i]);
    prev = l.type === "line" ? l.p2 : "";
  }
  addLine(sk, prev, first.type === "line" ? first.p1 : "");
};
const doc = (name: string, features: Feature[]): CadDocument => ({ version: 1, name, features });

export const EXERCISES: Exercise[] = [
  {
    id: "ex-plate",
    title: "穴あきプレート",
    level: "入門",
    summary: "四すみに穴のある板。スケッチに矩形と円を描いて押し出すだけで作れます。",
    task: "図面のとおり、60 × 40、厚さ 5 の板に、⌀6 の穴を 4 つあけてください。穴の中心は、板の中心から左右に 22、前後に 12 の位置です。",
    hints: ["「平面（上）」にスケッチを作り、中心矩形で 60 × 40 の矩形を描きます。", "円を 4 つ描き、直径 6 の寸法と位置の寸法を付けます。", "スケッチを終了して、距離 5 で押し出します（円の中は自動で穴になります）。"],
    learn: ["sketch", "circle", "extrude", "smart-dimension"],
    doc: () =>
      doc("穴あきプレート", [
        sketch("s1", "スケッチ1", STD_PLANES.XZ, (sk) => {
          addRectangle(sk, [-30, -20], [30, 20]);
          for (const [x, y] of [[-22, -12], [22, -12], [-22, 12], [22, 12]] as [number, number][]) addCircle(sk, [x, y], 3);
        }),
        { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
      ]),
  },
  {
    id: "ex-step",
    title: "段付きブロック",
    level: "基礎",
    summary: "L 字の断面を押し出す、段差のあるブロック。",
    task: "正面から見た形が L 字のブロックを作ります。全体の幅 50、高さ 25、奥行き 30。低い部分の高さは 10、高い部分の幅は 20 です。",
    hints: ["「正面」にスケッチを作り、線ツールで L 字の 6 本の線を一筆書きで描きます。", "幅 50・高さ 25・段の高さ 10・高い部分の幅 20 の寸法を付けます。", "奥行き 30 で押し出します。"],
    learn: ["line", "profile", "extrude", "fully-defined"],
    doc: () =>
      doc("段付きブロック", [
        sketch("s1", "スケッチ1", STD_PLANES.XY, (sk) =>
          polygon(sk, [
            [0, 0],
            [50, 0],
            [50, 10],
            [20, 10],
            [20, 25],
            [0, 25],
          ]),
        ),
        { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 30, direction: "normal", op: "new" },
      ]),
  },
  {
    id: "ex-flange",
    title: "フランジ",
    level: "基礎",
    summary: "回転で作る円盤と筒に、ボルト穴を円形に並べます。",
    task: "外径 ⌀60・厚さ 8 の円盤の中心に、外径 ⌀30・全体の高さ 20 の筒（ハブ）があり、中心に ⌀12 の貫通穴があります。円盤には ⌀6 のボルト穴が、直径 45 の円の上に 4 つ等間隔に並びます。",
    hints: ["「正面」に断面の半分（中心線の片側）を描き、Y 軸まわりに 360° 回転します。", "円盤の上面にスケッチを作り、ボルト穴を 1 つ描いて押し出しカット（全貫通）。", "円形パターンで 4 つに増やします（直接 4 つ描いてもかまいません）。"],
    learn: ["revolve", "centerline", "circular-pattern", "extrude-cut"],
    doc: () =>
      doc("フランジ", [
        sketch("s1", "スケッチ1", STD_PLANES.XY, (sk) =>
          polygon(sk, [
            [6, 0],
            [30, 0],
            [30, 8],
            [15, 8],
            [15, 20],
            [6, 20],
          ]),
        ),
        { id: "r1", type: "revolve", name: "回転1", sketchId: "s1", axis: "Y", angle: 360, op: "new" },
        sketch("s2", "スケッチ2", STD_PLANES.XZ, (sk) => {
          for (const [x, y] of [[22.5, 0], [-22.5, 0], [0, 22.5], [0, -22.5]] as [number, number][]) addCircle(sk, [x, y], 3);
        }),
        { id: "c1", type: "extrude", name: "ボルト穴", sketchId: "s2", distance: 8, direction: "normal", through: true, op: "cut" },
      ]),
  },
  {
    id: "ex-box",
    title: "薄肉の箱",
    level: "応用",
    summary: "直方体をシェルでくり抜き、上が開いた箱にします。",
    task: "外形 60 × 40、高さ 30 の箱を作ります。上面は開いていて、壁と底の厚さはすべて 2 です。",
    hints: ["60 × 40 の矩形を高さ 30 で押し出します。", "「シェル」で上面を選び、厚み 2 にします。"],
    learn: ["shell", "wall-thickness", "extrude"],
    doc: () =>
      doc("薄肉の箱", [
        sketch("s1", "スケッチ1", STD_PLANES.XZ, (sk) => void addRectangle(sk, [-30, -20], [30, 20])),
        { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 30, direction: "normal", op: "new" },
        { id: "sh", type: "shell", name: "シェル1", faces: [{ center: [0, 30, 0], normal: [0, 1, 0] }], thickness: 2 },
      ]),
  },
  {
    id: "ex-gear",
    title: "平歯車",
    level: "応用",
    summary: "歯車フィーチャーで、指定のモジュールと歯数の歯車を作ります。",
    task: "モジュール 2、歯数 16、圧力角 20°、歯幅 10 の平歯車を作ります。中心に ⌀8 の軸穴をあけてください。",
    hints: ["リボンの「機械要素」→「歯車」を使います。", "ピッチ円直径は モジュール × 歯数 ＝ 32 になります。外径は 36 です。"],
    learn: ["spur-gear", "gear-module"],
    doc: () => doc("平歯車", [{ id: "g1", type: "gear", name: "歯車1", module: 2, teeth: 16, pressureAngle: 20, width: 10, helix: 0, bore: 8, plane: STD_PLANES.XY, center: [0, 0], op: "new" }]),
  },
];

const fmt = (v: number, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString("ja-JP");

/** あなたのモデルとお手本を比べる。外形は 0.05mm、体積は 0.3%、表面積は 0.5% まで同じなら合格 */
export function grade(target: ShapeMetrics, yours: ShapeMetrics | null): GradeResult {
  if (!yours) return { pass: false, items: [], advice: "まだボディがありません。モデルを作ってから採点してください。" };
  const t = [...target.size].sort((a, b) => a - b), y = [...yours.size].sort((a, b) => a - b);
  const sizeOk = t.every((v, i) => Math.abs(v - y[i]) <= 0.05);
  const volOk = Math.abs(yours.volume - target.volume) <= target.volume * 0.003;
  const areaOk = Math.abs(yours.area - target.area) <= target.area * 0.005;
  const items: GradeItem[] = [
    { label: "外形の大きさ", ok: sizeOk, target: t.map((v) => fmt(v)).join(" × "), yours: y.map((v) => fmt(v)).join(" × ") },
    { label: "体積", ok: volOk, target: `${fmt(target.volume, 1)} mm³`, yours: `${fmt(yours.volume, 1)} mm³` },
    { label: "表面積", ok: areaOk, target: `${fmt(target.area, 1)} mm²`, yours: `${fmt(yours.area, 1)} mm²` },
  ];
  let advice = "";
  if (sizeOk && volOk && areaOk) advice = "合格です！ 図面どおりの形になっています。";
  else if (!sizeOk) advice = "外形の大きさが違います。図面の外形寸法（幅・高さ・奥行き）をもう一度確認しましょう。";
  else if (!volOk) {
    const diff = ((yours.volume - target.volume) / target.volume) * 100;
    advice = `外形は合っていますが、体積が ${diff > 0 ? "多く" : "少なく"}なっています（${fmt(Math.abs(diff), 1)}%）。${diff > 0 ? "穴や切り欠きが足りないか、小さい" : "穴が大きすぎるか、余分に削っている"}可能性があります。`;
  } else advice = "体積は合っていますが、表面積が違います。穴の位置や数、角の丸みなどを確認しましょう。";
  return { pass: sizeOk && volOk && areaOk, items, advice };
}

export function isExerciseDone(id: string): boolean {
  try {
    return JSON.parse(localStorage.getItem("exercises-done") ?? "[]").includes(id);
  } catch {
    return false;
  }
}
export function markExerciseDone(id: string) {
  try {
    const s = new Set<string>(JSON.parse(localStorage.getItem("exercises-done") ?? "[]"));
    s.add(id);
    localStorage.setItem("exercises-done", JSON.stringify([...s]));
  } catch {
    /* 保存できなくても続ける */
  }
}
