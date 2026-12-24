// 標準部品のライブラリ：ボルト・ナット・座金・ベアリング・アルミフレーム・スペーサー・モーター。
// 寸法表（JIS / ISO の代表値）から、スケッチと押し出しでできたパーツ（CadDocument）を作る。
// ふつうのパーツと同じなので、開いて寸法を直すこともできる。
import type { CadDocument, Feature, PlaneDef, SketchData } from "./types";
import { addCircle, addLine, addPoint, emptySketch, STD_PLANES } from "../sketch/ops";
import { addPolygon } from "../sketch/shapes";
import { solveSketch } from "../sketch/solver";

export type StdCategory = "bolt" | "nut" | "washer" | "bearing" | "frame" | "spacer" | "motor";

export interface StdOption {
  /** 選ぶ名前（例：M3、608、2020） */
  size: string;
  /** 長さを選べる部品の、長さの候補（mm） */
  lengths?: number[];
}

export interface StdCategoryInfo {
  id: StdCategory;
  label: string;
  icon: string;
  term: string;
  note: string;
  sizes: StdOption[];
  /** 長さの初期値 */
  defaultLength?: number;
  material: string;
}

// ---- 寸法表 ----
/** 六角穴付きボルト（JIS B 1176）：頭の直径・頭の高さ・六角穴の二面幅 */
const BOLT: Record<string, { d: number; dk: number; k: number; s: number }> = {
  M3: { d: 3, dk: 5.5, k: 3, s: 2.5 },
  M4: { d: 4, dk: 7, k: 4, s: 3 },
  M5: { d: 5, dk: 8.5, k: 5, s: 4 },
  M6: { d: 6, dk: 10, k: 6, s: 5 },
  M8: { d: 8, dk: 13, k: 8, s: 6 },
};
/** 六角ナット（JIS B 1181 1 種）：二面幅・高さ */
const NUT: Record<string, { d: number; s: number; m: number }> = {
  M3: { d: 3, s: 5.5, m: 2.4 },
  M4: { d: 4, s: 7, m: 3.2 },
  M5: { d: 5, s: 8, m: 4 },
  M6: { d: 6, s: 10, m: 5 },
  M8: { d: 8, s: 13, m: 6.5 },
};
/** 平座金（JIS B 1256 小形丸）：内径・外径・厚さ */
const WASHER: Record<string, { d1: number; d2: number; h: number }> = {
  M3: { d1: 3.2, d2: 7, h: 0.5 },
  M4: { d1: 4.3, d2: 9, h: 0.8 },
  M5: { d1: 5.3, d2: 10, h: 1 },
  M6: { d1: 6.4, d2: 12, h: 1.6 },
  M8: { d1: 8.4, d2: 16, h: 1.6 },
};
/** 深溝玉軸受：内径・外径・幅 */
const BEARING: Record<string, { d: number; D: number; B: number }> = {
  "683": { d: 3, D: 7, B: 3 },
  "695": { d: 5, D: 13, B: 4 },
  "625": { d: 5, D: 16, B: 5 },
  "608": { d: 8, D: 22, B: 7 },
  "6800": { d: 10, D: 19, B: 5 },
  "6000": { d: 10, D: 26, B: 8 },
  "6001": { d: 12, D: 28, B: 8 },
  "6200": { d: 10, D: 30, B: 9 },
};
/** アルミフレーム：断面の大きさ・溝の幅・溝の口の厚み・溝の中の幅と深さ・中心の穴 */
const FRAME: Record<string, { w: number; h: number; slot: number; lip: number; inner: number; depth: number; hole: number }> = {
  "2020": { w: 20, h: 20, slot: 6.2, lip: 1.8, inner: 11, depth: 6.1, hole: 4.2 },
  "2040": { w: 20, h: 40, slot: 6.2, lip: 1.8, inner: 11, depth: 6.1, hole: 4.2 },
  "3030": { w: 30, h: 30, slot: 8.2, lip: 2.2, inner: 16.5, depth: 9, hole: 6.8 },
};
/** 丸スペーサー（ねじの通る筒）：外径・内径 */
const SPACER: Record<string, { D: number; d: number }> = {
  M3: { D: 5, d: 3.2 },
  M4: { D: 7, d: 4.3 },
  M5: { D: 8, d: 5.3 },
};
/** DC モーター（代表的な形）：胴の直径・長さ、軸の直径・長さ、取り付け穴（ピッチ・径）、質量 g */
const MOTOR: Record<string, { D: number; L: number; sd: number; sl: number; boss: number; bossH: number; pitch: number; hole: number; mass: number }> = {
  "RS-380 形": { D: 27.7, L: 38, sd: 2.3, sl: 9, boss: 10, bossH: 1.6, pitch: 16, hole: 2.5, mass: 72 },
  "RS-540 形": { D: 35.8, L: 50, sd: 3.17, sl: 12, boss: 12.5, bossH: 2, pitch: 25, hole: 3.2, mass: 165 },
  "RS-775 形": { D: 42, L: 66.7, sd: 5, sl: 17, boss: 17.5, bossH: 4, pitch: 29, hole: 4.2, mass: 350 },
};

const lens = (...v: number[]) => v;

export const STD_CATEGORIES: StdCategoryInfo[] = [
  { id: "bolt", label: "六角穴付きボルト", icon: "hardware", term: "standard-parts", note: "キャップボルト。六角レンチで締めます（ねじ山は省略）", sizes: Object.keys(BOLT).map((size) => ({ size, lengths: lens(6, 8, 10, 12, 15, 20, 25, 30, 35, 40) })), defaultLength: 10, material: "sus304" },
  { id: "nut", label: "六角ナット", icon: "hexagon", term: "standard-parts", note: "ボルトと組み合わせて締めます（ねじ山は省略）", sizes: Object.keys(NUT).map((size) => ({ size })), material: "sus304" },
  { id: "washer", label: "平座金（ワッシャー）", icon: "radio_button_unchecked", term: "standard-parts", note: "ボルトの頭やナットの下に入れて、締める力を広げます", sizes: Object.keys(WASHER).map((size) => ({ size })), material: "sus304" },
  { id: "bearing", label: "ベアリング（深溝玉軸受）", icon: "trip_origin", term: "standard-parts", note: "回る軸を支えます。番号は「内径・外径・幅」の決まった組み合わせ", sizes: Object.keys(BEARING).map((size) => ({ size })), material: "steel" },
  { id: "frame", label: "アルミフレーム", icon: "view_column", term: "standard-parts", note: "溝付きの棒。溝に T ナットを入れて、どこにでも部品を留められます", sizes: Object.keys(FRAME).map((size) => ({ size, lengths: lens(50, 100, 150, 200, 250, 300, 400, 500) })), defaultLength: 200, material: "a6063" },
  { id: "spacer", label: "丸スペーサー", icon: "circle", term: "standard-parts", note: "板と板のすき間を一定に保ちます", sizes: Object.keys(SPACER).map((size) => ({ size, lengths: lens(5, 8, 10, 15, 20, 25, 30) })), defaultLength: 10, material: "a5052" },
  { id: "motor", label: "DC モーター", icon: "mode_fan", term: "standard-parts", note: "形と取り付け穴の位置の目安です。重さはカタログの値の目安を入れています", sizes: Object.keys(MOTOR).map((size) => ({ size })), material: "steel" },
];

// ---- パーツを作る道具 ----
let seq = 0;
const fid = (p: string) => `${p}${Date.now().toString(36).slice(-4)}${(++seq).toString(36)}`;
/** 高さ z の、XY と平行な平面 */
const planeZ = (z: number, label: string): PlaneDef => ({ label, origin: [0, 0, z], xDir: [1, 0, 0], normal: [0, 0, 1] });

class PartBuilder {
  features: Feature[] = [];
  private n = 0;
  sketch(plane: PlaneDef, draw: (sk: SketchData) => void, name?: string): string {
    const sk = emptySketch();
    draw(sk);
    solveSketch(sk);
    const id = fid("s");
    this.features.push({ id, type: "sketch", name: name ? `${name}のスケッチ` : `スケッチ${++this.n}`, plane, sketch: sk });
    return id;
  }
  extrude(sketchId: string, distance: number, op: "new" | "join" | "cut", name: string, direction: "normal" | "reverse" = "normal", through = false) {
    this.features.push({ id: fid("e"), type: "extrude", name, sketchId, distance, direction, op, ...(through ? { through } : {}) });
  }
  doc(name: string, material: string): CadDocument {
    return { version: 1, name, features: this.features, material };
  }
}

/** 正六角形（二面幅 s）を中心 (0,0) に。外接円の半径 = s / √3 */
const hexagon = (sk: SketchData, s: number) => addPolygon(sk, "o", [s / Math.sqrt(3), 0], 6);

/** アルミフレームの断面（溝つき）の外形。中心 (0,0)、幅 w × 高さ h。各辺の中央（20mm ごと）に T 溝 */
function frameOutline(sk: SketchData, f: (typeof FRAME)[string]) {
  const pts: [number, number][] = [];
  const hw = f.w / 2, hh = f.h / 2;
  // 1 つの辺を、反時計回りに進みながら描く。辺の上に溝を 1 つ（または 2 つ）入れる
  const side = (a: [number, number], b: [number, number], outward: [number, number], slots: number[]) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u: [number, number] = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const at = (t: number, depth: number): [number, number] => [a[0] + u[0] * t - outward[0] * depth, a[1] + u[1] * t - outward[1] * depth];
    pts.push(a);
    for (const c of slots) {
      // 口（幅 slot）→ 首（厚み lip）→ 中の広い部分（幅 inner、深さ depth）→ 戻る
      pts.push(at(c - f.slot / 2, 0), at(c - f.slot / 2, f.lip), at(c - f.inner / 2, f.lip), at(c - f.inner / 2 + (f.depth - f.lip) * 0.6, f.depth), at(c + f.inner / 2 - (f.depth - f.lip) * 0.6, f.depth), at(c + f.inner / 2, f.lip), at(c + f.slot / 2, f.lip), at(c + f.slot / 2, 0));
    }
  };
  const slotsOn = (len: number) => {
    const n = Math.round(len / f.w);
    return Array.from({ length: n }, (_, i) => (len / n) * (i + 0.5));
  };
  side([-hw, -hh], [hw, -hh], [0, -1], slotsOn(f.w));
  side([hw, -hh], [hw, hh], [1, 0], slotsOn(f.h));
  side([hw, hh], [-hw, hh], [0, 1], slotsOn(f.w));
  side([-hw, hh], [-hw, -hh], [-1, 0], slotsOn(f.h));
  const ids = pts.map((p) => addPoint(sk, p[0], p[1]).id);
  ids.forEach((id, i) => addLine(sk, id, ids[(i + 1) % ids.length]));
}

/** 標準部品のパーツを作る。length は長さを選べる部品だけ。戻り値の mass は、モーターなど質量を入れておく部品のみ */
export function makeStdPart(cat: StdCategory, size: string, length?: number): { doc: CadDocument; name: string; mass?: number } {
  const b = new PartBuilder();
  const info = STD_CATEGORIES.find((c) => c.id === cat)!;
  const L = length ?? info.defaultLength ?? 10;
  switch (cat) {
    case "bolt": {
      const t = BOLT[size];
      // 頭（z = 0〜k）、ねじ部（z = 0 から下へ L）、頭の六角穴
      const head = b.sketch(STD_PLANES.XY, (sk) => addCircle(sk, "o", t.dk / 2), "頭");
      b.extrude(head, t.k, "new", "頭");
      const shank = b.sketch(STD_PLANES.XY, (sk) => addCircle(sk, "o", t.d / 2), "ねじ部");
      b.extrude(shank, L, "join", "ねじ部", "reverse");
      const hex = b.sketch(planeZ(t.k, "頭の上面"), (sk) => hexagon(sk, t.s), "六角穴");
      b.extrude(hex, t.d * 0.55, "cut", "六角穴", "reverse");
      const name = `六角穴付きボルト ${size}×${L}`;
      return { doc: b.doc(name, info.material), name };
    }
    case "nut": {
      const t = NUT[size];
      const s = b.sketch(STD_PLANES.XY, (sk) => {
        hexagon(sk, t.s);
        addCircle(sk, "o", t.d / 2);
      }, "六角");
      b.extrude(s, t.m, "new", "ナット");
      const name = `六角ナット ${size}`;
      return { doc: b.doc(name, info.material), name };
    }
    case "washer": {
      const t = WASHER[size];
      const s = b.sketch(STD_PLANES.XY, (sk) => {
        addCircle(sk, "o", t.d2 / 2);
        addCircle(sk, "o", t.d1 / 2);
      }, "座金");
      b.extrude(s, t.h, "new", "座金");
      const name = `平座金 ${size}`;
      return { doc: b.doc(name, info.material), name };
    }
    case "bearing": {
      const t = BEARING[size];
      // 外輪と内輪（間はすき間の溝にして、ベアリングらしく見せる）
      const outer = b.sketch(STD_PLANES.XY, (sk) => {
        addCircle(sk, "o", t.D / 2);
        addCircle(sk, "o", t.d / 2);
      }, "輪");
      b.extrude(outer, t.B, "new", "外輪・内輪");
      const gap = (t.D - t.d) / 2;
      const groove = b.sketch(planeZ(t.B, "側面"), (sk) => {
        addCircle(sk, "o", t.d / 2 + gap * 0.72);
        addCircle(sk, "o", t.d / 2 + gap * 0.28);
      }, "シールの溝");
      b.extrude(groove, Math.min(0.4, t.B * 0.1), "cut", "シールの溝", "reverse");
      const name = `ベアリング ${size}（内径 ${t.d}・外径 ${t.D}・幅 ${t.B}）`;
      return { doc: b.doc(name, info.material), name };
    }
    case "frame": {
      const t = FRAME[size];
      const s = b.sketch(STD_PLANES.XY, (sk) => {
        frameOutline(sk, t);
        if (t.h > t.w) {
          addCircle(sk, [0, -t.h / 4], t.hole / 2);
          addCircle(sk, [0, t.h / 4], t.hole / 2);
        } else addCircle(sk, "o", t.hole / 2);
      }, "断面");
      b.extrude(s, L, "new", "フレーム");
      const name = `アルミフレーム ${size}×${L}`;
      return { doc: b.doc(name, info.material), name };
    }
    case "spacer": {
      const t = SPACER[size];
      const s = b.sketch(STD_PLANES.XY, (sk) => {
        addCircle(sk, "o", t.D / 2);
        addCircle(sk, "o", t.d / 2);
      }, "断面");
      b.extrude(s, L, "new", "スペーサー");
      const name = `丸スペーサー ${size}×${L}`;
      return { doc: b.doc(name, info.material), name };
    }
    case "motor": {
      const t = MOTOR[size];
      // 胴（z = 0 から下へ L）、取り付け面の出っ張り（ボス）、軸（上へ）、取り付けのねじ穴 2 つ
      const body = b.sketch(STD_PLANES.XY, (sk) => addCircle(sk, "o", t.D / 2), "胴");
      b.extrude(body, t.L, "new", "胴", "reverse");
      const boss = b.sketch(STD_PLANES.XY, (sk) => addCircle(sk, "o", t.boss / 2), "ボス");
      b.extrude(boss, t.bossH, "join", "ボス");
      const shaft = b.sketch(planeZ(t.bossH, "ボスの上"), (sk) => addCircle(sk, "o", t.sd / 2), "軸");
      b.extrude(shaft, t.sl, "join", "軸");
      const holes = b.sketch(STD_PLANES.XY, (sk) => {
        addCircle(sk, [t.pitch / 2, 0], t.hole / 2);
        addCircle(sk, [-t.pitch / 2, 0], t.hole / 2);
      }, "取り付け穴");
      b.extrude(holes, 6, "cut", "取り付け穴", "reverse");
      const name = `DC モーター ${size}`;
      return { doc: b.doc(name, info.material), name, mass: t.mass };
    }
  }
}
