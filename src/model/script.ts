// スクリプト：パーツを作る操作を「コマンド（JSON）の並び」で表す。
// アプリの「スクリプト」と、AI から操作する仕組み（MCP）の両方が、ここのコマンドを使う。
// コマンドはドキュメント（CadDocument）を書き換えるだけなので、ブラウザでも Node.js でも同じように動く。
import type { AxisRef, BodyOp, BuildResult, CadDocument, EdgeInfo, EdgeRef, FaceInfo, FaceRef, Feature, PlaneDef, SketchData, SketchFeature, Vec3 } from "./types";
import { addArc, addCenterRectangle, addCircle, addConstraint, addLine, addPoint, addRectangle, emptySketch, STD_PLANES, uid } from "../sketch/ops";
import { ORIGIN_ID } from "../sketch/solver";
import { evaluate, namesIn, parse } from "./expr";
import { evalVariables, namedParams } from "./equations";
import { onRefPlane, syncSketchPlanes } from "../kernel/refplane";
import { addPolygon, addSlot } from "../sketch/shapes";
import { solveSketch } from "../sketch/solver";
import { applyEquations, setEquation } from "./equations";
import { listParams, getParam, setParam } from "./configs";
import { MATERIALS } from "./materials";

/** 数か、変数を使った式（"板厚 * 2" など） */
type N = number | string;
type P = [N, N];

/** スケッチに描く形（四角と円の数は、式で書ける。寸法も付く） */
export type ShapeSpec =
  | { line: [P, P] }
  | { rect: { corner?: P; center?: P; size: P } }
  | { circle: { center: P; r?: N; d?: N } }
  | { arc: { center: P; from: P; to: P } }
  | { polygon: { center: P; r: number; sides: number } }
  | { slot: { from: P; to: P; r: number } }
  | { polyline: { points: P[]; closed?: boolean } };

/** 平面：基準面の名前、平行にずらした基準面、モデルの平らな面（その近くの点）、または平面そのもの */
export type PlaneSpec = "XY" | "XZ" | "YZ" | { base: "XY" | "XZ" | "YZ"; offset: N } | { face: FaceSel } | PlaneDef;

/** エッジの選び方：すべて／近くの点／軸に平行なもの */
export type EdgeSel = "all" | { near: Vec3[] } | { parallel: "X" | "Y" | "Z" };
/** 面の選び方：近くの点／いちばん外側の面（"+Z" なら上の面） */
export type FaceSel = { near: Vec3 } | { side: "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z" };

export type ScriptCommand =
  | { do: "new_part"; name?: string }
  | { do: "sketch"; plane: PlaneSpec; shapes?: ShapeSpec[]; sketch?: SketchData; name?: string; dims?: boolean; coords?: "plane" | "world" }
  | { do: "edit_sketch"; sketch: string; shapes?: ShapeSpec[]; add?: ShapeSpec[]; dims?: boolean; coords?: "plane" | "world" }
  | { do: "extrude"; sketch: string; distance: N; op?: BodyOp; direction?: "normal" | "reverse" | "symmetric"; through?: boolean; name?: string }
  | { do: "revolve"; sketch: string; axis?: "X" | "Y"; angle?: number; op?: BodyOp; name?: string }
  | { do: "fillet"; radius: number; edges: EdgeSel; name?: string }
  | { do: "chamfer"; distance: number; edges: EdgeSel; name?: string }
  | { do: "shell"; thickness: number; faces: FaceSel[]; name?: string }
  | { do: "thread"; faces: FaceSel[]; size?: string; length?: number; modeled?: boolean; name?: string }
  | { do: "pattern"; kind: "linear" | "circular"; features: string[]; count: number; spacing?: number; axis?: "X" | "Y" | "Z"; reverse?: boolean; angle?: number; center?: Vec3; axisEdge?: { near: Vec3 }; name?: string }
  | { do: "mirror"; features: string[]; plane: "XY" | "XZ" | "YZ"; name?: string }
  | { do: "set"; param: string; value: number | string }
  | { do: "variable"; name: string; expr: string }
  | { do: "delete_variable"; name: string }
  | { do: "material"; id: string }
  | { do: "gear"; module: number; teeth: number; width: number; bore?: number; plane?: "XY" | "XZ" | "YZ"; center?: [number, number]; pressureAngle?: number; helix?: number; hand?: "right" | "left"; op?: BodyOp; name?: string }
  | { do: "delete"; feature: string }
  | { do: "rename"; feature: string; name: string }
  | { do: "feature"; feature: Feature; replace?: boolean }
  | { do: "help" };

export interface ScriptHost {
  /** モデルを計算する（エッジや面を選ぶとき、結果を確かめるときに使う） */
  build(doc: CadDocument): Promise<BuildResult>;
}

export interface CommandResult {
  ok: boolean;
  /** 何をしたか・なぜ失敗したか（日本語） */
  message: string;
  /** 作ったフィーチャーの名前 */
  feature?: string;
}

export class ScriptError extends Error {}

const clone = <T>(v: T): T => structuredClone(v);

/** 種類ごとの次の連番名（スケッチ3 など） */
/** フィーチャーの種類 → 名前（ツリーに出る、画面で作ったときと同じ名前） */
const TYPE_NAME: Partial<Record<string, string>> = {
  sketch: "スケッチ", extrude: "押し出し", revolve: "回転", loft: "ロフト", sweep: "スイープ", fillet: "フィレット", chamfer: "面取り", shell: "シェル",
  linpattern: "直線パターン", circpattern: "円形パターン", mirror: "ミラー", import: "インポート", hole: "穴", refplane: "参照平面", draft: "抜き勾配",
  rib: "リブ", gear: "歯車", flange: "フランジ", split: "分割", move: "移動", thread: "ねじ山",
};

export function nextName(doc: CadDocument, base: string): string {
  const names = new Set(doc.features.map((f) => f.name));
  let n = 1;
  while (names.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

/** 名前か id でフィーチャーを探す */
export function findFeature(doc: CadDocument, key: string): Feature {
  const f = doc.features.find((x) => x.name === key || x.id === key);
  if (!f) throw new ScriptError(`「${key}」というフィーチャーはありません。いまあるもの：${doc.features.map((x) => x.name).join("、") || "（なし）"}`);
  return f;
}

function planeOf(spec: PlaneSpec, num: (v: N) => number = Number): PlaneDef | null {
  if (typeof spec === "string") {
    const p = STD_PLANES[spec];
    if (!p) throw new ScriptError(`平面「${spec}」はありません（XY・XZ・YZ のどれか）。`);
    return clone(p);
  }
  if ("base" in spec) {
    const b = STD_PLANES[spec.base];
    if (!b) throw new ScriptError(`平面「${spec.base}」はありません（XY・XZ・YZ のどれか）。`);
    const off = num(spec.offset);
    return { label: `${b.label}から ${off}mm`, origin: b.normal.map((v) => v * off) as Vec3, xDir: b.xDir, normal: b.normal };
  }
  if ("face" in spec) return null; // モデルの面：計算してから決める
  return clone(spec);
}

/**
 * 世界座標（[x,y,z]）で書いた形を、平面の上の座標（[x,y]）に直す。点が平面から離れていればエラー。
 * 四角は {from:[x,y,z], to:[x,y,z]}（向かい合う角）か {center:[x,y,z], size:[a,b]}（size は、平面に沿った 2 つの軸の長さを X・Y・Z の順に）
 */
export function worldShapes(shapes: ShapeSpec[], pl: PlaneDef): ShapeSpec[] {
  const { origin: o, xDir: xd, normal: nm } = pl;
  const yd: Vec3 = [nm[1] * xd[2] - nm[2] * xd[1], nm[2] * xd[0] - nm[0] * xd[2], nm[0] * xd[1] - nm[1] * xd[0]];
  const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const to2 = (q: unknown): [number, number] => {
    if (!Array.isArray(q) || q.length !== 3 || !q.every((v) => typeof v === "number" && Number.isFinite(v))) throw new ScriptError(`coords:"world" では、点を [x,y,z]（数）で書いてください：${JSON.stringify(q)}`);
    const d: Vec3 = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
    const off = dot3(d, nm);
    if (Math.abs(off) > 1e-3) throw new ScriptError(`点 [${q.join(", ")}] は、スケッチの平面から ${Math.round(off * 1000) / 1000}mm 離れています（平面の上の点を書いてください）。`);
    const r = (v: number) => Math.round(v * 1e9) / 1e9 + 0;
    return [r(dot3(d, xd)), r(dot3(d, yd))];
  };
  // 平面に沿った軸が、世界のどの軸か（四角の size に使う）
  const axisOf = (v: Vec3) => {
    const k = [0, 1, 2].find((i) => Math.abs(Math.abs(v[i]) - 1) < 1e-9);
    return k;
  };
  return shapes.map((s): ShapeSpec => {
    const S = s as Record<string, any>;
    if ("line" in S) return { line: [to2(S.line[0]), to2(S.line[1])] };
    if ("rect" in S) {
      const R = S.rect;
      if (R.from || R.to) {
        const a = to2(R.from), b = to2(R.to);
        return { rect: { corner: [Math.min(a[0], b[0]), Math.min(a[1], b[1])], size: [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])] } };
      }
      if (!R.center || !Array.isArray(R.size)) throw new ScriptError('coords:"world" の四角は {from:[x,y,z], to:[x,y,z]} か {center:[x,y,z], size:[a,b]} で書いてください。');
      const ax = axisOf(xd), ay = axisOf(yd);
      if (ax === undefined || ay === undefined) throw new ScriptError('斜めの平面では、四角を {from, to}（向かい合う角）で書いてください。');
      // size は X・Y・Z の順（小さい番号の軸が先）
      const [sa, sb] = R.size as number[];
      const size: [number, number] = ax < ay ? [sa, sb] : [sb, sa];
      return { rect: { center: to2(R.center), size } };
    }
    if ("circle" in S) return { circle: { ...S.circle, center: to2(S.circle.center) } };
    if ("arc" in S) return { arc: { center: to2(S.arc.center), from: to2(S.arc.from), to: to2(S.arc.to) } };
    if ("polygon" in S) return { polygon: { ...S.polygon, center: to2(S.polygon.center) } };
    if ("slot" in S) return { slot: { ...S.slot, from: to2(S.slot.from), to: to2(S.slot.to) } };
    if ("polyline" in S) return { polyline: { ...S.polyline, points: (S.polyline.points as unknown[]).map(to2) } };
    throw new ScriptError(`知らない形です：${JSON.stringify(s)}`);
  });
}

/** 平らな面から、スケッチ平面を作る（アプリの planeFromFace と同じ決め方） */
function planeFromFaceInfo(center: Vec3, n: Vec3): PlaneDef {
  const ref: Vec3 = Math.abs(n[0]) > 0.9 ? [0, 0, -Math.sign(n[0])] : [1, 0, 0];
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
  const x: Vec3 = [ref[0] - d * n[0], ref[1] - d * n[1], ref[2] - d * n[2]];
  const len = Math.hypot(...x);
  return { label: "モデルの面", origin: center, xDir: [x[0] / len, x[1] / len, x[2] / len], normal: n };
}

/** 数か式を、いまの変数（と名前を付けた寸法）で数にする */
function numberIn(doc: CadDocument) {
  const vars = evalVariables(doc).values;
  const named = namedParams(doc);
  const lookup = (n: string) => vars.get(n) ?? (named.has(n) ? getParam(doc, named.get(n)!) : undefined);
  return {
    value(v: N): number {
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw new ScriptError(`数が正しくありません：${v}`);
        return v;
      }
      if (typeof v !== "string") throw new ScriptError(`数か式（文字）を書いてください：${JSON.stringify(v)}`);
      try {
        return evaluate(v, lookup);
      } catch (e) {
        throw new ScriptError(`式「${v}」を計算できません：${(e as Error).message}（使える変数：${[...vars.keys()].join("、") || "なし"}）`);
      }
    },
  };
}

/** 付けた寸法：拘束の id・何の寸法か・式（式で書いたとき） */
type MadeDim = { id: string; what: string; expr?: string };

function drawShapes(sk: SketchData, shapes: ShapeSpec[], num: { value(v: N): number }, dims: boolean): MadeDim[] {
  const out: MadeDim[] = [];
  const n = (v: N) => num.value(v);
  const exprOf = (v: N | undefined, f?: (e: string) => string) => (typeof v === "string" ? (f ? f(v) : v) : undefined);
  /** 点の位置を、原点からの水平・垂直の寸法で決める（0 なら原点と縦・横にそろえる） */
  const place = (pid: string, at: P, what: string) => {
    const [x, y] = [n(at[0]), n(at[1])];
    if (Math.abs(x) < 1e-9) addConstraint(sk, "vertical", [ORIGIN_ID, pid]);
    else out.push({ id: addConstraint(sk, "hdistance", [ORIGIN_ID, pid], Math.abs(x)).id, what: `${what}の x 位置`, expr: exprOf(at[0], (e) => (x < 0 ? `-(${e})` : e)) });
    if (Math.abs(y) < 1e-9) addConstraint(sk, "horizontal", [ORIGIN_ID, pid]);
    else out.push({ id: addConstraint(sk, "vdistance", [ORIGIN_ID, pid], Math.abs(y)).id, what: `${what}の y 位置`, expr: exprOf(at[1], (e) => (y < 0 ? `-(${e})` : e)) });
  };
  const pt = (q: P): [number, number] => [n(q[0]), n(q[1])];
  /** 点を作って、寸法を付けるなら原点からの位置を決める */
  const point = (q: P, what: string) => {
    const id = addPoint(sk, n(q[0]), n(q[1])).id;
    if (dims) place(id, q, what);
    return id;
  };
  let ri = 0, ci = 0, li = 0, pi = 0, si = 0, ai = 0, gi = 0;
  for (const s of shapes) {
    if ("line" in s) {
      const what = `線${++li}`;
      addLine(sk, point(s.line[0], `${what}の始点`), point(s.line[1], `${what}の終点`));
    }
    else if ("rect" in s) {
      const [w, h] = pt(s.rect.size);
      if (!(Math.abs(w) > 0 && Math.abs(h) > 0)) throw new ScriptError("四角の size は 0 でない [幅, 高さ] にしてください。");
      const what = `四角${++ri}`;
      let lines, anchor: string | null = null;
      if (s.rect.center) {
        const c = pt(s.rect.center);
        const before = sk.points.length;
        lines = addCenterRectangle(sk, c, [c[0] + w / 2, c[1] + h / 2]);
        anchor = sk.points[before].id;
      } else {
        const c = s.rect.corner ? pt(s.rect.corner) : ([0, 0] as [number, number]);
        const atOrigin = Math.hypot(c[0], c[1]) < 1e-12;
        lines = addRectangle(sk, atOrigin ? "o" : c, [c[0] + w, c[1] + h]);
        if (!atOrigin && lines[0].type === "line") anchor = lines[0].p1;
      }
      if (dims && lines[0].type === "line" && lines[1].type === "line") {
        out.push({ id: addConstraint(sk, "hdistance", [lines[0].id], Math.abs(w)).id, what: `${what}の幅`, expr: exprOf(s.rect.size[0], (e) => (w < 0 ? `-(${e})` : e)) });
        out.push({ id: addConstraint(sk, "vdistance", [lines[1].id], Math.abs(h)).id, what: `${what}の高さ`, expr: exprOf(s.rect.size[1], (e) => (h < 0 ? `-(${e})` : e)) });
        if (anchor) place(anchor, s.rect.center ?? s.rect.corner!, s.rect.center ? `${what}の中心` : `${what}の角`);
      }
    } else if ("circle" in s) {
      const rv = s.circle.r ?? s.circle.d;
      const r = s.circle.r !== undefined ? n(s.circle.r) : n(s.circle.d ?? 0) / 2;
      if (!(r > 0)) throw new ScriptError("円の半径 r（または直径 d）を指定してください。");
      const what = `円${++ci}`;
      const e = addCircle(sk, pt(s.circle.center), r);
      if (dims && e.type === "circle") {
        const dExpr = exprOf(rv, (x) => (s.circle.r !== undefined ? `(${x}) * 2` : x));
        out.push({ id: addConstraint(sk, "diameter", [e.id], r * 2).id, what: `${what}の直径`, expr: dExpr });
        place(e.c, s.circle.center, `${what}の中心`);
      }
    } else if ("arc" in s) {
      // 中心と始点の位置を決める（終点は、円の上で向きだけを使う）
      const what = `円弧${++ai}`;
      const e = addArc(sk, pt(s.arc.center), pt(s.arc.from), pt(s.arc.to));
      if (dims && e.type === "arc") {
        place(e.c, s.arc.center, `${what}の中心`);
        place(e.p1, s.arc.from, `${what}の始点`);
      }
    } else if ("polygon" in s) {
      const what = `多角形${++gi}`;
      const c = point(s.polygon.center, `${what}の中心`);
      const P0 = sk.points.find((x) => x.id === c)!;
      const r = n(s.polygon.r);
      const made = addPolygon(sk, c, [P0.x + r, P0.y], s.polygon.sides);
      if (dims && made.circle.type === "circle")
        out.push({ id: addConstraint(sk, "diameter", [made.circle.id], r * 2).id, what: `${what}の外接円の直径`, expr: exprOf(s.polygon.r, (x) => `(${x}) * 2`) });
    } else if ("slot" in s) {
      const what = `スロット${++si}`;
      const a = point(s.slot.from, `${what}の始点`), b = point(s.slot.to, `${what}の終点`);
      const r = n(s.slot.r);
      const made = addSlot(sk, a, b, r);
      if (dims) out.push({ id: addConstraint(sk, "radius", [made.right.id], r).id, what: `${what}の半径`, expr: exprOf(s.slot.r) });
    } else if ("polyline" in s) {
      const what = `折れ線${++pi}`;
      const ids = s.polyline.points.map((q, k) => point(q, `${what}の点${k + 1}`));
      for (let i = 0; i + 1 < ids.length; i++) addLine(sk, ids[i], ids[i + 1]);
      if (s.polyline.closed && ids.length > 2) addLine(sk, ids[ids.length - 1], ids[0]);
    } else throw new ScriptError(`知らない形です：${JSON.stringify(s)}`);
  }
  return out;
}

const AXIS: Record<string, Vec3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 点からエッジ（線分・円）までの距離。ほかの曲線は、曲線の上の点のいちばん近いものまで */
function edgeDist(e: EdgeInfo, p: Vec3): number {
  if (e.circle) {
    const { center: c, normal: nm, r } = e.circle;
    const v: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const h = v[0] * nm[0] + v[1] * nm[1] + v[2] * nm[2];
    const rad = Math.hypot(v[0] - h * nm[0], v[1] - h * nm[1], v[2] - h * nm[2]);
    const full = Math.hypot(h, rad - r);
    // 円弧は、円の上でも弧から外れた所は遠いとみなす（両端と真ん中の点までの距離も見る）
    if (dist(e.a, e.b) < 1e-6) return full;
    return Math.max(full, Math.min(dist(e.a, p), dist(e.b, p), dist(e.mid, p)) - e.length / 2);
  }
  if (e.type === "LINE") {
    const d: Vec3 = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]];
    const L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - e.a[0]) * d[0] + (p[1] - e.a[1]) * d[1] + (p[2] - e.a[2]) * d[2]) / L2));
    return dist([e.a[0] + d[0] * t, e.a[1] + d[1] * t, e.a[2] + d[2] * t], p);
  }
  return Math.min(dist(e.mid, p), dist(e.a, p), dist(e.b, p), ...(e.samples ?? []).map((q) => dist(q, p)));
}

const r2 = (v: number) => Math.round(v * 100) / 100 + 0;
const v2s = (v: Vec3) => `[${v.map(r2).join(", ")}]`;
/** エッジの説明（「円 Φ10 中心 [0, 5, 0]」「直線 長さ 20 中点 [10, 0, 0]」） */
function edgeText(e: EdgeInfo): string {
  if (e.circle) return `${dist(e.a, e.b) < 1e-6 ? "円" : "円弧"} Φ${r2(e.circle.r * 2)} 中心 ${v2s(e.circle.center)}`;
  if (e.type === "LINE") return `直線 長さ ${r2(e.length)} 中点 ${v2s(e.mid)}`;
  return `曲線 長さ ${r2(e.length)} 中点 ${v2s(e.mid)}`;
}

/** 式 expr が変数 name を使っているか */
function usesName(expr: string, name: string): boolean {
  try {
    return namesIn(parse(expr)).has(name);
  } catch {
    return false;
  }
}

async function pickEdges(doc: CadDocument, host: ScriptHost, sel: EdgeSel): Promise<{ ref: EdgeRef; text: string }[]> {
  const res = await host.build(doc);
  const edges = res.mesh?.edges ?? [];
  if (!edges.length) throw new ScriptError("エッジがありません（先に形を作ってください）。");
  const pick = (list: EdgeInfo[]) => list.map((e) => ({ ref: { a: e.a, b: e.b, mid: e.mid } as EdgeRef, text: edgeText(e) }));
  if (sel === "all") return pick(edges);
  if ("near" in sel) {
    if (!Array.isArray(sel.near) || !sel.near.length) throw new ScriptError("near は [[x,y,z], ...]（点の並び）にしてください。");
    const out: EdgeInfo[] = [];
    for (const p of sel.near) {
      const e = edges.reduce((best, x) => (edgeDist(x, p) < edgeDist(best, p) ? x : best));
      if (!out.includes(e)) out.push(e);
    }
    return pick(out);
  }
  const ax = AXIS[sel.parallel];
  const out = edges.filter((e) => {
    if (e.type !== "LINE") return false;
    const d: Vec3 = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]];
    const l = Math.hypot(...d) || 1;
    return Math.abs(Math.abs((d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / l) - 1) < 1e-6;
  });
  if (!out.length) throw new ScriptError(`${sel.parallel} 軸に平行なエッジがありません。`);
  return pick(out);
}

async function pickFaces(doc: CadDocument, host: ScriptHost, sels: FaceSel[]): Promise<{ ref: FaceRef; normal?: Vec3; center: Vec3 }[]> {
  const res = await host.build(doc);
  const faces = res.mesh?.faces ?? [];
  if (!faces.length) throw new ScriptError("面がありません（先に形を作ってください）。");
  return sels.map((s) => {
    let f;
    if ("near" in s) f = faces.reduce((best, x) => (dist(x.center, s.near) < dist(best.center, s.near) ? x : best));
    else {
      const ax = AXIS[s.side[1]], sg = s.side[0] === "+" ? 1 : -1;
      // 法線がその向き（"+Z" なら +Z）を向いている平らな面
      const nd = (x: (typeof faces)[number]) => (x.normal ? x.normal[0] * ax[0] + x.normal[1] * ax[1] + x.normal[2] * ax[2] : 0);
      const cand = faces.filter((x) => sg * nd(x) > 1 - 1e-6);
      const along = (x: (typeof faces)[number]) => sg * (x.center[0] * ax[0] + x.center[1] * ax[1] + x.center[2] * ax[2]);
      f = cand.sort((a, b) => along(b) - along(a))[0];
      if (!f) throw new ScriptError(`${s.side} の向きの平らな面がありません。`);
    }
    return { ref: { center: f.center, normal: f.normal ?? [0, 0, 0] }, normal: f.normal, center: f.center };
  });
}

/** コマンドを 1 つ実行する。doc を書き換えて、結果を返す */
export async function runCommand(doc: CadDocument, c: ScriptCommand, host: ScriptHost): Promise<CommandResult> {
  const add = (f: Feature) => {
    doc.features.push(f);
    return f.name;
  };
  switch (c.do) {
    case "new_part": {
      doc.features = [];
      doc.name = c.name ?? "無題のパーツ";
      delete doc.variables;
      delete doc.equations;
      delete doc.configs;
      delete doc.activeConfig;
      delete doc.material;
      return { ok: true, message: `新しいパーツ「${doc.name}」を作りました。` };
    }
    case "sketch": {
      const num = numberIn(doc);
      let plane = planeOf(c.plane, num.value);
      if (!plane) {
        const [f] = await pickFaces(doc, host, [(c.plane as { face: FaceSel }).face]);
        if (!f.normal) throw new ScriptError("選んだ面は平らではないので、スケッチできません。");
        plane = planeFromFaceInfo(f.center, f.normal);
      }
      const sk = c.sketch ? clone(c.sketch) : emptySketch();
      const shapes = c.shapes && c.coords === "world" ? worldShapes(c.shapes, plane) : c.shapes;
      const dims = shapes ? drawShapes(sk, shapes, num, c.dims !== false) : [];
      if (!sk.entities.length) throw new ScriptError("スケッチに形がありません（shapes に線や円を入れてください）。");
      solveSketch(sk);
      const f: SketchFeature = { id: uid("s"), type: "sketch", name: c.name ?? nextName(doc, "スケッチ"), plane, sketch: sk };
      // 参照平面と同じ平面なら、その参照平面を覚える（参照平面の距離を変えたら、ついてくる）
      const rp = doc.features.find((x) => x.type === "refplane" && !x.suppressed && onRefPlane(x, plane!));
      if (rp) f.planeRef = rp.id;
      const off = typeof c.plane === "object" && "base" in c.plane ? c.plane.offset : undefined;
      if (off !== undefined) f.planeOffset = num.value(off);
      add(f);
      // 式で書いた数は、寸法の式として残す（変数を変えると形も変わる）
      if (typeof off === "string") setEquation(doc, `${f.id}.planeOffset`, off);
      for (const d of dims) if (d.expr) setEquation(doc, `${f.id}/${d.id}`, d.expr);
      if (doc.equations && Object.keys(doc.equations).length) applyEquations(doc);
      const params = listParams(doc).filter((x) => x.featureId === f.id);
      const label = (key: string) => params.find((x) => x.key === key)?.label.split("@")[0];
      const dimText = dims.map((d) => `${label(`${f.id}/${d.id}`)} ${d.what}`);
      if (off !== undefined) dimText.unshift(`オフセット（平面の位置）`);
      return { ok: true, message: `${f.name}（${sk.entities.length} 個の線・円）を作りました。${dimText.length ? `寸法：${dimText.join("、")}（set で「D1@${f.name}」のように変えられる）` : ""}`, feature: f.name };
    }
    case "edit_sketch": {
      // スケッチの中身を描き直す（shapes：全部を描き直す／add：足す）。同じスケッチのままなので、押し出しなどはついてくる
      const f = findFeature(doc, c.sketch);
      if (f.type !== "sketch") throw new ScriptError(`「${c.sketch}」はスケッチではありません。`);
      if (!c.shapes && !c.add) throw new ScriptError("shapes（全部を描き直す）か add（足す）を書いてください。");
      const num = numberIn(doc);
      const conv = (list: ShapeSpec[]) => (c.coords === "world" ? worldShapes(list, f.plane) : list);
      if (c.shapes) {
        // 前の寸法の式は消す（寸法も描き直すので）。押し出しの「領域」の選び直しも外す
        for (const k of Object.keys(doc.equations ?? {})) if (k.startsWith(`${f.id}/`)) delete doc.equations![k];
        for (const x of doc.features) if ((x.type === "extrude" || x.type === "revolve") && x.sketchId === f.id) delete x.regions;
        f.sketch = emptySketch();
      }
      const dims = drawShapes(f.sketch, conv(c.shapes ?? c.add!), num, c.dims !== false);
      if (!f.sketch.entities.length) throw new ScriptError("スケッチに形がありません。");
      solveSketch(f.sketch);
      for (const d of dims) if (d.expr) setEquation(doc, `${f.id}/${d.id}`, d.expr);
      if (doc.equations && Object.keys(doc.equations).length) applyEquations(doc);
      const params = listParams(doc).filter((x) => x.featureId === f.id);
      const label = (key: string) => params.find((x) => x.key === key)?.label.split("@")[0];
      const dimText = dims.map((d) => `${label(`${f.id}/${d.id}`)} ${d.what}`);
      return { ok: true, message: `${f.name} を${c.shapes ? "描き直しました" : "描き足しました"}（${f.sketch.entities.length} 個の線・円）。${dimText.length ? `寸法：${dimText.join("、")}` : ""}`, feature: f.name };
    }
    case "extrude": {
      const sk = findFeature(doc, c.sketch);
      if (sk.type !== "sketch") throw new ScriptError(`「${c.sketch}」はスケッチではありません。`);
      const dist = c.distance === undefined ? 10 : numberIn(doc).value(c.distance);
      if (!(dist > 0) && !c.through) throw new ScriptError("距離（distance）は 0 より大きくしてください。");
      const op: BodyOp = c.op ?? (doc.features.some((f) => f.type !== "sketch") ? "join" : "new");
      const name = c.name ?? nextName(doc, op === "cut" ? "押し出しカット" : "押し出し");
      const direction = c.direction ?? (op === "cut" ? "reverse" : "normal");
      const f: Feature = { id: uid("f"), type: "extrude", name, sketchId: sk.id, distance: dist, direction, op, ...(c.through ? { through: true } : {}) };
      add(f);
      if (typeof c.distance === "string") {
        setEquation(doc, `${f.id}.distance`, c.distance);
        applyEquations(doc);
      }
      const range = c.through ? null : extrudeRange(sk as SketchFeature, dist, direction);
      return { ok: true, message: `${name}：${sk.name} を ${c.through ? "全貫通" : `${dist}mm`} ${op === "cut" ? "カット" : "押し出し"}${range ? `（範囲のめやす ${range}）` : ""}`, feature: name };
    }
    case "revolve": {
      const sk = findFeature(doc, c.sketch);
      if (sk.type !== "sketch") throw new ScriptError(`「${c.sketch}」はスケッチではありません。`);
      const op: BodyOp = c.op ?? (doc.features.some((f) => f.type !== "sketch") ? "join" : "new");
      const name = c.name ?? nextName(doc, "回転");
      return { ok: true, message: `${name}：${sk.name} を ${c.axis ?? "Y"} 軸のまわりに ${c.angle ?? 360}°`, feature: add({ id: uid("f"), type: "revolve", name, sketchId: sk.id, axis: c.axis ?? "Y", angle: c.angle ?? 360, op }) };
    }
    case "fillet":
    case "chamfer": {
      const edges = await pickEdges(doc, host, c.edges);
      const name = c.name ?? nextName(doc, c.do === "fillet" ? "フィレット" : "面取り");
      const refs = edges.map((e) => e.ref);
      const f: Feature = c.do === "fillet" ? { id: uid("f"), type: "fillet", name, edges: refs, faces: [], radius: c.radius } : { id: uid("f"), type: "chamfer", name, edges: refs, faces: [], distance: c.distance };
      const list = edges.length <= 12 ? `（${edges.map((e) => e.text).join("／")}）` : "";
      return { ok: true, message: `${name}：エッジ ${edges.length} 本${list}`, feature: add(f) };
    }
    case "shell": {
      const faces = await pickFaces(doc, host, c.faces);
      const name = c.name ?? nextName(doc, "シェル");
      return { ok: true, message: `${name}：厚み ${c.thickness}mm、面 ${faces.length} つを取り除く`, feature: add({ id: uid("f"), type: "shell", name, faces: faces.map((f) => f.ref), thickness: c.thickness }) };
    }
    case "thread": {
      const faces = await pickFaces(doc, host, c.faces);
      const name = c.name ?? nextName(doc, "ねじ山");
      return { ok: true, message: `${name}：${c.size ?? "自動"}、${c.modeled ? "本物の形" : "見た目だけ"}`, feature: add({ id: uid("f"), type: "thread", name, faces: faces.map((f) => f.ref), size: c.size ?? "auto", length: c.length ?? 0, modeled: !!c.modeled }) };
    }
    case "pattern": {
      const seeds = c.features.map((k) => findFeature(doc, k).id);
      const name = c.name ?? nextName(doc, c.kind === "linear" ? "直線パターン" : "円形パターン");
      if (c.kind === "linear") {
        // 間隔がマイナスなら、軸の反対向きに並べる（reverse と同じ）
        const sp = c.spacing ?? 20;
        const reverse = !!c.reverse !== sp < 0;
        const spacing = Math.abs(sp);
        return {
          ok: true,
          message: `${name}：${c.count} 個、間隔 ${spacing}mm${reverse ? `（${c.axis ?? "X"} の反対向き）` : ""}`,
          feature: add({ id: uid("f"), type: "linpattern", name, seeds, dir: { kind: "axis", axis: c.axis ?? "X" }, ...(reverse ? { reverse: true } : {}), spacing, count: c.count, dir2: null, spacing2: 20, count2: 2 }),
        };
      }
      if (c.center !== undefined && !(Array.isArray(c.center) && c.center.length === 3 && c.center.every((v) => typeof v === "number"))) throw new ScriptError("center は [x,y,z] にしてください。");
      let axis: AxisRef = { kind: "axis", axis: c.axis ?? "Z", ...(c.center ? { origin: c.center } : {}) };
      let where = c.center ? `、軸は [${c.center.join(", ")}] を通る ${c.axis ?? "Z"} 向き` : "";
      if (c.axisEdge) {
        // 円のエッジ（穴や軸のふち）を選ぶと、その中心軸のまわりに並べる。直線のエッジならその線のまわり
        const [e] = await pickEdges(doc, host, { near: [c.axisEdge.near] });
        axis = { kind: "edge", edge: e.ref };
        where = `、軸は ${e.text}`;
      }
      return { ok: true, message: `${name}：${c.count} 個、${c.angle ?? 360}°${where}`, feature: add({ id: uid("f"), type: "circpattern", name, seeds, axis, count: c.count, angle: c.angle ?? 360 }) };
    }
    case "mirror": {
      const seeds = c.features.map((k) => findFeature(doc, k).id);
      const name = c.name ?? nextName(doc, "ミラー");
      return { ok: true, message: `${name}：${c.plane} 平面で反転`, feature: add({ id: uid("f"), type: "mirror", name, seeds, plane: clone(STD_PLANES[c.plane]) }) };
    }
    case "set": {
      // 「距離@押し出し1」「D1@スケッチ1」のような名前、またはキー
      const p = listParams(doc).find((x) => x.label === c.param || x.key === c.param);
      const v = doc.variables?.find((x) => x.name === c.param);
      if (!p && v) {
        // 変数の名前なら、変数の式（数）を変える
        v.expr = String(c.value);
        applyEquations(doc);
        return { ok: true, message: `変数 ${v.name} = ${v.expr}${typeof c.value === "string" ? ` → ${evalVariables(doc).values.get(v.name)}` : ""}` };
      }
      if (!p)
        throw new ScriptError(
          `寸法「${c.param}」はありません。いまある寸法：${listParams(doc).map((x) => x.label).join("、") || "（なし）"}。変数：${(doc.variables ?? []).map((x) => x.name).join("、") || "（なし）"}（変数も set か variable で変えられる）`,
        );
      if (typeof c.value === "string") {
        setEquation(doc, p.key, c.value);
        applyEquations(doc);
        return { ok: true, message: `${p.label} = ${c.value}（式）→ ${getParam(doc, p.key)}` };
      }
      // 数で決めたら、前に付けた式は外す（あとで変数を変えても、この数のまま）
      if (doc.equations?.[p.key] !== undefined) delete doc.equations[p.key];
      const sid = setParam(doc, p.key, c.value);
      if (sid) solveSketch((doc.features.find((f) => f.id === sid) as SketchFeature).sketch);
      return { ok: true, message: `${p.label} を ${c.value} にしました。` };
    }
    case "variable": {
      const vars = (doc.variables ??= []);
      const v = vars.find((x) => x.name === c.name);
      if (v) v.expr = c.expr;
      else vars.push({ name: c.name, expr: c.expr });
      applyEquations(doc);
      return { ok: true, message: `変数 ${c.name} = ${c.expr}` };
    }
    case "delete_variable": {
      const vars = doc.variables ?? [];
      if (!vars.some((x) => x.name === c.name)) throw new ScriptError(`変数「${c.name}」はありません。いまある変数：${vars.map((x) => x.name).join("、") || "（なし）"}`);
      const users = [
        ...vars.filter((x) => x.name !== c.name && usesName(x.expr, c.name)).map((x) => `変数 ${x.name}`),
        ...Object.entries(doc.equations ?? {})
          .filter(([, e]) => usesName(e, c.name))
          .map(([k]) => listParams(doc).find((x) => x.key === k)?.label ?? k),
      ];
      if (users.length) throw new ScriptError(`変数「${c.name}」は、${users.join("、")} の式で使われているので消せません。先にそちらを数か別の式にしてください。`);
      doc.variables = vars.filter((x) => x.name !== c.name);
      if (!doc.variables.length) delete doc.variables;
      return { ok: true, message: `変数 ${c.name} を消しました。` };
    }
    case "gear": {
      const pos = (v: unknown, what: string) => {
        if (typeof v !== "number" || !(v > 0)) throw new ScriptError(`${what}は 0 より大きい数にしてください。`);
        return v;
      };
      const module = pos(c.module, "module（モジュール）");
      const teeth = Math.round(pos(c.teeth, "teeth（歯数）"));
      if (teeth < 6) throw new ScriptError("歯数は 6 以上にしてください。");
      const width = pos(c.width, "width（歯幅）");
      const bore = c.bore ?? 0;
      if (bore < 0 || bore >= module * (teeth - 2.5)) throw new ScriptError(`軸穴（bore）は 0 以上、歯底円の直径 ${+(module * (teeth - 2.5)).toFixed(2)}mm より小さくしてください。`);
      const plane = clone(STD_PLANES[c.plane ?? "XY"]);
      if (!plane) throw new ScriptError(`平面「${c.plane}」はありません（XY・XZ・YZ のどれか）。`);
      const op: BodyOp = c.op ?? (doc.features.some((f) => f.type !== "sketch") ? "join" : "new");
      const name = c.name ?? nextName(doc, "歯車");
      const f: Feature = { id: uid("f"), type: "gear", name, module, teeth, pressureAngle: c.pressureAngle ?? 20, width, helix: c.helix ?? 0, hand: c.hand ?? "right", bore, plane, center: c.center ?? [0, 0], op };
      return { ok: true, message: `${name}：モジュール ${module}・歯数 ${teeth}（ピッチ円直径 ${+(module * teeth).toFixed(3)}mm、歯先円直径 ${+(module * (teeth + 2)).toFixed(3)}mm）・歯幅 ${width}mm${bore ? `・軸穴 Φ${bore}` : ""}。かみ合う 2 つの歯車の中心距離は、モジュール ×（歯数 + 歯数）÷ 2`, feature: add(f) };
    }
    case "material": {
      const m = MATERIALS.find((x) => x.id === c.id || x.name === c.id);
      if (!m) throw new ScriptError(`材料「${c.id}」はありません。使えるもの：${MATERIALS.map((x) => `${x.id}（${x.name}）`).join("、")}`);
      doc.material = m.id;
      return { ok: true, message: `材料を ${m.name} にしました。` };
    }
    case "delete": {
      const f = findFeature(doc, c.feature);
      doc.features = doc.features.filter((x) => x.id !== f.id);
      return { ok: true, message: `${f.name} を削除しました。` };
    }
    case "rename": {
      const f = findFeature(doc, c.feature);
      const old = f.name;
      f.name = c.name;
      return { ok: true, message: `${old} の名前を ${c.name} にしました。` };
    }
    case "help":
      return { ok: true, message: SCRIPT_HELP };
    case "feature": {
      const f = clone(c.feature);
      if (!f || typeof f.type !== "string") throw new ScriptError("feature には、type のあるフィーチャーの JSON を渡してください。");
      // id や名前を書かずに足したときは付ける（id がないと、パラメータ・選択・参照が使えない）
      if (!f.id) f.id = uid(f.type === "sketch" ? "s" : "f");
      if (!f.name) f.name = nextName(doc, (f.type === "extrude" || f.type === "revolve") && f.op === "cut" ? `${TYPE_NAME[f.type]}カット` : (TYPE_NAME[f.type] ?? f.type));
      const i = doc.features.findIndex((x) => x.id === f.id);
      if (i >= 0 && c.replace) doc.features[i] = f;
      else if (i >= 0) throw new ScriptError(`id「${f.id}」のフィーチャーはもうあります（置き換えるなら replace: true）。`);
      else doc.features.push(f);
      return { ok: true, message: `${f.name} を${i >= 0 ? "置き換え" : "追加し"}ました。`, feature: f.name };
    }
  }
  throw new ScriptError(`知らないコマンドです：${JSON.stringify((c as { do?: string }).do)}`);
}

/**
 * コマンドを順に実行する。途中で失敗したら、そこで止める（それまでの変更は残る）。
 * 各コマンドのあとで形を計算し、エラーになったフィーチャーがあれば、その説明を結果に入れる
 */
export async function runScript(doc: CadDocument, cmds: ScriptCommand[], host: ScriptHost, check = true, atomic = false): Promise<{ results: CommandResult[]; ok: boolean }> {
  const results: CommandResult[] = [];
  // atomic：途中で失敗したら、始める前の状態に戻す（全部できたか、何もしないか）
  const snap = atomic ? clone(doc) : null;
  const fail = () => {
    if (snap) {
      for (const k of Object.keys(doc)) delete (doc as unknown as Record<string, unknown>)[k];
      Object.assign(doc, clone(snap));
      results.push({ ok: false, message: "atomic：途中で失敗したので、すべて取り消して始める前の状態に戻しました。" });
    }
    return { results, ok: false };
  };
  for (const [i, c] of cmds.entries()) {
    try {
      const r = await runCommand(doc, c, host);
      syncSketchPlanes(doc);
      if (check && r.feature) {
        const res = await host.build(doc);
        const f = doc.features.find((x) => x.name === r.feature);
        const st = f && res.status.find((s) => s.id === f.id);
        if (st && !st.ok) {
          results.push({ ok: false, message: `${i + 1} 番目（${c.do}）：${r.feature} がエラーです：${st.message}（${r.message}）`, feature: r.feature });
          return fail();
        }
      }
      results.push(r);
    } catch (e) {
      results.push({ ok: false, message: `${i + 1} 番目（${(c as { do?: string }).do}）：${(e as Error).message}` });
      return fail();
    }
  }
  return { results, ok: true };
}

/** パーツを、作り直せるスクリプトにする（フィーチャーをそのまま並べる。名前や id も同じになる） */
export function docToScript(doc: CadDocument, from = 0): ScriptCommand[] {
  const out: ScriptCommand[] = [];
  if (from === 0) {
    out.push({ do: "new_part", name: doc.name });
    if (doc.material) out.push({ do: "material", id: doc.material });
    for (const v of doc.variables ?? []) out.push({ do: "variable", name: v.name, expr: v.expr });
  }
  for (const f of doc.features.slice(from)) out.push({ do: "feature", feature: clone(f) });
  if (from === 0 && doc.equations)
    for (const [k, e] of Object.entries(doc.equations)) {
      const p = listParams(doc).find((x) => x.key === k);
      if (p) out.push({ do: "set", param: p.label, value: e });
    }
  return out;
}

/** モデルの要約（AI に今の状態を伝える） */
export function describeModel(doc: CadDocument, res: BuildResult, opts: { faces?: boolean } = {}) {
  const v = res.mesh?.vertices;
  let bbox: { min: Vec3; max: Vec3; size: Vec3 } | null = null;
  if (v && v.length) {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) ((min[k] = Math.min(min[k], v[i + k])), (max[k] = Math.max(max[k], v[i + k])));
    const r = (x: number) => Math.round(x * 1000) / 1000;
    bbox = { min: min.map(r) as Vec3, max: max.map(r) as Vec3, size: max.map((x, k) => r(x - min[k])) as Vec3 };
  }
  return {
    name: doc.name,
    features: doc.features.map((f) => {
      const st = res.status.find((s) => s.id === f.id);
      return { name: f.name, type: f.type, ok: st?.ok ?? true, ...(st?.message ? { message: st.message } : {}) };
    }),
    volume_mm3: res.volume !== undefined ? Math.round(res.volume * 1000) / 1000 : null,
    bbox_mm: bbox,
    faces: res.mesh?.faces.length ?? 0,
    edges: res.mesh?.edges.length ?? 0,
    threads: (res.threads ?? []).map((t) => `${t.size}${t.internal ? "（めねじ）" : "（おねじ）"} 長さ ${Math.round(t.length * 100) / 100}`),
    parameters: listParams(doc).map((p) => ({ name: p.label, value: getParam(doc, p.key), unit: p.unit })),
    variables: doc.variables ?? [],
    material: doc.material ?? null,
    ...(opts.faces ? { cylinders: cylinderList(res.mesh?.faces ?? []) } : {}),
  };
}

/**
 * 円筒面（穴・軸）の一覧：直径・半径、軸の向き、軸の上で面の真ん中にあたる点（穴の位置を確かめるのに使う）。
 * 半分ずつに分かれた円筒面は、1 つにまとめる
 */
export function cylinderList(faces: FaceInfo[]) {
  const out: { d: number; r: number; center: Vec3; dir: Vec3 }[] = [];
  const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
  for (const f of faces) {
    const ax = f.axis;
    if (!ax) continue;
    const L = Math.hypot(...ax.dir) || 1;
    let dir: Vec3 = [ax.dir[0] / L, ax.dir[1] / L, ax.dir[2] / L];
    // 向きをそろえる（いちばん大きい成分を正に）
    const big = [0, 1, 2].reduce((a, k) => (Math.abs(dir[k]) > Math.abs(dir[a]) ? k : a), 0);
    if (dir[big] < 0) dir = [-dir[0], -dir[1], -dir[2]];
    const t = (f.center[0] - ax.point[0]) * dir[0] + (f.center[1] - ax.point[1]) * dir[1] + (f.center[2] - ax.point[2]) * dir[2];
    const c: Vec3 = [ax.point[0] + dir[0] * t, ax.point[1] + dir[1] * t, ax.point[2] + dir[2] * t];
    const same = out.find((o) => Math.abs(o.r - ax.r) < 1e-6 && Math.abs(Math.abs(o.dir[0] * dir[0] + o.dir[1] * dir[1] + o.dir[2] * dir[2]) - 1) < 1e-6 && Math.hypot(o.center[0] - c[0], o.center[1] - c[1], o.center[2] - c[2]) < 1e-3);
    if (same) continue;
    out.push({ d: r3(ax.r * 2), r: r3(ax.r), center: c, dir });
  }
  return out.map((x) => ({ ...x, center: x.center.map(r3) as Vec3, dir: x.dir.map(r3) as Vec3 }));
}

/** コマンドの書き方（AI と、スクリプトの画面のヘルプに使う） */
export const SCRIPT_HELP = `コマンドは {"do": "名前", ...} の JSON。単位は mm と度。平面 "XY" は正面、"XZ" は平面（上）、"YZ" は右側面。
- new_part {name}
- help（このコマンドの一覧を返す）
- sketch {plane, shapes, name?, dims?}  plane: "XY" | {"base":"XY","offset":10} | {"face":{"side":"+Z"}} | {"face":{"near":[x,y,z]}}
  形には寸法が自動で付く（四角：幅・高さ、円：直径、線・折れ線・スロット・円弧の点：原点からの位置、スロット：半径。dims:false で付けない）。結果に D1… がどの寸法かを返す。offset で作った平面の位置は「オフセット@スケッチ1」
  形の数（座標・大きさ）と offset・押し出しの distance は、変数を使った式でも書ける（{"rect":{"center":[0,0],"size":["幅","板厚*2"]}}、{"polyline":{"points":[[0,0],["上径/2",0],["下径/2","高さ"]]}}）。式は寸法の式として残るので、変数を変えると形も変わる
  重なった閉じた形（四角と円が重なっているなど）は、合わせた形として押し出す・カットする
  shapes: {"rect":{"corner":[x,y],"size":[w,h]}} / {"rect":{"center":[x,y],"size":[w,h]}} / {"circle":{"center":[x,y],"d":直径}} / {"line":[[x,y],[x,y]]}
          / {"arc":{"center":[x,y],"from":[x,y],"to":[x,y]}}（反時計回り） / {"polygon":{"center":[x,y],"r":外接円の半径,"sides":6}} / {"slot":{"from":[x,y],"to":[x,y],"r":半径}} / {"polyline":{"points":[[x,y],...],"closed":true}}
  スケッチの座標：XY は (x, y)、XZ は (x, −z) を上から見た向き、YZ は (−z, y)。面の上では面の中心が原点。
  coords:"world" にすると、点を世界座標 [x,y,z] で書ける（平面の上の点。離れていればエラー）。四角は {"from":[x,y,z],"to":[x,y,z]}（向かい合う角）か {"center":[x,y,z],"size":[a,b]}（平面に沿った 2 軸の長さを X・Y・Z の順に。XZ なら [x の幅, z の幅]）
- edit_sketch {sketch, shapes?（全部を描き直す）| add?（描き足す）, dims?, coords?}  スケッチを直す。同じスケッチなので、押し出しやカットはついてくる（穴の位置を直すときなど）
- extrude {sketch, distance, op?: "new"|"join"|"cut"|"intersect", direction?: "normal"|"reverse"|"symmetric", through?}  結果に、できる形の範囲のめやす（x・y・z）を返す
  向きの既定：押し出しは "normal"（平面の法線の向き。XZ なら +Y＝上）、カットは "reverse"（法線の反対。面に描いたスケッチなら材料の側）。途中の高さの平面から上へ切るときは direction:"normal" を書く
- revolve {sketch, axis?: "X"|"Y", angle?, op?}
- fillet {radius, edges} / chamfer {distance, edges}  edges: "all" | {"near":[[x,y,z],...]}（その点にいちばん近いエッジ。円のエッジは円周までの距離で選ぶ） | {"parallel":"Z"}  結果に選んだエッジ（円 Φ・中心／直線の長さ・中点）を返す
- shell {thickness, faces:[{"side":"+Z"}]}
- thread {faces:[{"near":[x,y,z]}], size?: "M6"|"auto", length?, modeled?}
- pattern {kind:"linear"|"circular", features:[名前], count, spacing?, axis?, reverse?, angle?, center?, axisEdge?}  reverse:true（または spacing をマイナス）で軸の反対向きに並べる
  円形の軸は、既定で原点を通る。center:[x,y,z] でその点を通る axis 向きの軸、axisEdge:{"near":[x,y,z]} で近くの円のエッジ（穴・軸のふち）の中心軸のまわりに並べる
- mirror {features:[名前], plane:"XY"|"XZ"|"YZ"}
- gear {module, teeth, width, bore?, plane?:"XY"|"XZ"|"YZ"（既定 XY。歯幅は平面の法線の向き）, center?:[x,y], pressureAngle?（既定 20）, helix?（はすば歯車のねじれ角）, op?}  インボリュート歯形の歯車
- set {param:"距離@押し出し1" か 変数の名前, value: 数 | "式"}　variable {name, expr}（作る・変える）　delete_variable {name}　material {id:"a5052"}（new_part で材料は未設定に戻る）
- delete {feature}　rename {feature, name}　feature {feature: フィーチャーの JSON, replace?}（id・name を省くと自動で付ける）`;

/** 押し出してできる形の範囲のめやす（スケッチの線・円の外形を、平面から押し出した向きに伸ばした箱）。"x 26〜30、y 0〜10、z -5〜5" */
export function extrudeRange(sk: SketchFeature, dist: number, direction: "normal" | "reverse" | "symmetric"): string | null {
  const { origin: o, xDir: xd, normal: nm } = sk.plane;
  const yd: Vec3 = [nm[1] * xd[2] - nm[2] * xd[1], nm[2] * xd[0] - nm[0] * xd[2], nm[0] * xd[1] - nm[1] * xd[0]];
  const P = (id: string) => sk.sketch.points.find((p) => p.id === id);
  const pts2: [number, number][] = [];
  for (const e of sk.sketch.entities) {
    if (e.construction) continue;
    if (e.type === "line") for (const id of [e.p1, e.p2]) (P(id) && pts2.push([P(id)!.x, P(id)!.y]));
    else if (e.type === "circle" || e.type === "arc") {
      const c = P(e.c);
      const r = e.type === "circle" ? e.r : c && P(e.p1) ? Math.hypot(P(e.p1)!.x - c.x, P(e.p1)!.y - c.y) : 0;
      if (c) pts2.push([c.x - r, c.y - r], [c.x + r, c.y + r], [c.x - r, c.y + r], [c.x + r, c.y - r]);
    } else {
      for (const k of ["p1", "p2", "c"] as const) {
        const id = (e as unknown as Record<string, unknown>)[k];
        if (typeof id === "string" && P(id)) pts2.push([P(id)!.x, P(id)!.y]);
      }
    }
  }
  if (!pts2.length) return null;
  const [a, b] = direction === "symmetric" ? [-dist / 2, dist / 2] : direction === "reverse" ? [-dist, 0] : [0, dist];
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts2)
    for (const t of [a, b])
      for (let k = 0; k < 3; k++) {
        const v = o[k] + x * xd[k] + y * yd[k] + t * nm[k];
        lo[k] = Math.min(lo[k], v);
        hi[k] = Math.max(hi[k], v);
      }
  const r = (v: number) => String(Math.round(v * 100) / 100 + 0);
  return ["x", "y", "z"].map((ax, k) => `${ax} ${r(lo[k])}〜${r(hi[k])}`).join("、");
}
