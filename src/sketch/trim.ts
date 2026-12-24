// スケッチのトリム：クリックした部分を、両隣の交点で切り取る（SOLIDWORKS のパワートリム、Fusion のトリムに相当）
import type { SketchData, SkArc, SkEntity, SkLine } from "../model/types";
import { addConstraint, addPoint, entityPointIds, uid } from "./ops";
import { arcAngles } from "./profiles";
import { ORIGIN_ID } from "./solver";

type P = [number, number];
const EPS = 1e-6;
const TWO_PI = Math.PI * 2;
const normAng = (a: number) => ((a % TWO_PI) + TWO_PI) % TWO_PI;

interface Geo {
  kind: "line" | "circle" | "arc";
  a?: P;
  b?: P;
  c?: P;
  r?: number;
  a0?: number;
  a1?: number;
}

function geo(sk: SketchData, e: SkEntity): Geo {
  const pt = (id: string): P => {
    const p = sk.points.find((q) => q.id === id)!;
    return [p.x, p.y];
  };
  if (e.type === "line") return { kind: "line", a: pt(e.p1), b: pt(e.p2) };
  if (e.type === "circle") return { kind: "circle", c: pt(e.c), r: e.r };
  if (e.type === "spline" || e.type === "text" || e.type === "ellipse") throw new Error(e.type);
  const c = pt(e.c), p1 = pt(e.p1), p2 = pt(e.p2);
  const [a0, a1] = arcAngles(c, p1, p2);
  return { kind: "arc", c, r: Math.hypot(p1[0] - c[0], p1[1] - c[1]), a0, a1 };
}

/** 点 p がその図形の範囲内（線分上・円弧の角度範囲内）にあるか */
function within(g: Geo, p: P): boolean {
  if (g.kind === "line") {
    const t = lineParam(g, p);
    return t > -EPS && t < 1 + EPS;
  }
  if (g.kind === "arc") return arcParam(g, p) !== null;
  return true;
}
function lineParam(g: Geo, p: P) {
  const dx = g.b![0] - g.a![0], dy = g.b![1] - g.a![1];
  return ((p[0] - g.a![0]) * dx + (p[1] - g.a![1]) * dy) / (dx * dx + dy * dy || 1);
}
function arcParam(g: Geo, p: P): number | null {
  let ang = Math.atan2(p[1] - g.c![1], p[0] - g.c![0]);
  while (ang < g.a0! - 1e-9) ang += TWO_PI;
  while (ang > g.a0! + TWO_PI) ang -= TWO_PI;
  const u = (ang - g.a0!) / (g.a1! - g.a0!);
  return u > -EPS && u < 1 + EPS ? u : null;
}

/** 2つの図形の交点（無限直線・完全な円として計算し、範囲で絞る。only2：g2 の範囲だけで絞る＝g1 は延ばして考える） */
function intersect(g1: Geo, g2: Geo, only2 = false): P[] {
  let pts: P[] = [];
  const asCircle = (g: Geo) => g.kind !== "line";
  if (!asCircle(g1) && !asCircle(g2)) {
    const [a, b, c, d] = [g1.a!, g1.b!, g2.a!, g2.b!];
    const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
    if (Math.abs(den) < 1e-12) return [];
    const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
    pts = [[a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]];
  } else if (asCircle(g1) !== asCircle(g2)) {
    const L = asCircle(g1) ? g2 : g1, C = asCircle(g1) ? g1 : g2;
    const [a, b] = [L.a!, L.b!];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const fx = a[0] - C.c![0], fy = a[1] - C.c![1];
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), Cc = fx * fx + fy * fy - C.r! * C.r!;
    const disc = B * B - 4 * A * Cc;
    if (disc < -1e-9) return [];
    const sq = Math.sqrt(Math.max(0, disc));
    for (const t of disc < 1e-9 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) pts.push([a[0] + t * dx, a[1] + t * dy]);
  } else {
    const [c1, r1, c2, r2] = [g1.c!, g1.r!, g2.c!, g2.r!];
    const d = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]);
    if (d < EPS || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const hh = Math.sqrt(Math.max(0, r1 * r1 - a * a));
    const mx = c1[0] + (a * (c2[0] - c1[0])) / d, my = c1[1] + (a * (c2[1] - c1[1])) / d;
    const ox = (-(c2[1] - c1[1]) * hh) / d, oy = ((c2[0] - c1[0]) * hh) / d;
    pts = hh < 1e-9 ? [[mx, my]] : [[mx + ox, my + oy], [mx - ox, my - oy]];
  }
  return pts.filter((p) => (only2 || within(g1, p)) && within(g2, p));
}

/**
 * 延長：クリックした位置に近い方の端を、その先でぶつかる線・円・円弧まで伸ばす（SOLIDWORKS のエンティティ延長、Fusion の延長）。
 * 伸ばした端には、ぶつかった相手の上に乗る拘束を付ける。
 */
export function extendEntity(sk: SketchData, entityId: string, click: P): { done: boolean; msg: string } {
  const ent = sk.entities.find((e) => e.id === entityId);
  if (!ent) return { done: false, msg: "" };
  if (ent.type !== "line" && ent.type !== "arc") return { done: false, msg: "延長できるのは、線と円弧です。" };
  const e = ent as SkLine | SkArc;
  const pt = (id: string): P => {
    const p = sk.points.find((q) => q.id === id)!;
    return [p.x, p.y];
  };
  const P1 = pt(e.p1), P2 = pt(e.p2);
  const end: "p1" | "p2" = Math.hypot(click[0] - P1[0], click[1] - P1[1]) <= Math.hypot(click[0] - P2[0], click[1] - P2[1]) ? "p1" : "p2";
  const endId = e[end];
  if (sk.entities.some((o) => o.id !== e.id && entityPointIds(o).includes(endId)))
    return { done: false, msg: "この端は、ほかの線とつながっているので延長できません。反対側の端の近くをクリックしてください。" };
  const g = geo(sk, e);
  // 線は無限の直線、円弧は円として、相手との交点を探す
  const ext: Geo = g.kind === "line" ? g : { kind: "circle", c: g.c, r: g.r };
  let best: { d: number; p: P; by: string } | null = null;
  for (const o of sk.entities) {
    if (o.id === e.id || o.type === "spline" || o.type === "text" || o.type === "ellipse") continue;
    for (const p of intersect(ext, geo(sk, o), true)) {
      let d: number;
      if (g.kind === "line") {
        const t = lineParam(g, p);
        d = end === "p2" ? t - 1 : -t;
      } else {
        // 円弧は p1 → p2 が反時計回り。p2 の側は反時計回りに、p1 の側は時計回りに伸ばす
        const ang = Math.atan2(p[1] - g.c![1], p[0] - g.c![0]);
        d = end === "p2" ? normAng(ang - g.a1!) : normAng(g.a0! - ang);
        if (g.a1! - g.a0! + d > TWO_PI - 1e-6) continue; // 一周してしまう
      }
      if (d > 1e-6 && (!best || d < best.d)) best = { d, p, by: o.id };
    }
  }
  if (!best) return { done: false, msg: "伸ばした先に、ぶつかる線・円がありません。" };
  const np = addPoint(sk, best.p[0], best.p[1]);
  e[end] = np.id;
  const other = sk.entities.find((x) => x.id === best!.by)!;
  addConstraint(sk, other.type === "line" ? "pointOnLine" : "pointOnCircle", [np.id, other.id]);
  // 長さの寸法は意味が変わるので外す
  sk.constraints = sk.constraints.filter((c) => !(c.refs.length === 1 && c.refs[0] === e.id && ["distance", "hdistance", "vdistance"].includes(c.type)));
  cleanup(sk);
  return { done: true, msg: "延長しました" };
}

interface Cut {
  t: number; // 対象上のパラメータ（線・円弧は 0〜1、円は角度）
  p: P;
  by: string; // 交差した相手のエンティティ id
}

/**
 * entityId をクリック位置 click でトリムする。
 * 戻り値：何をしたかの説明（null なら何もしなかった）
 */
export function trimEntity(sk: SketchData, entityId: string, click: P): string | null {
  const ent = sk.entities.find((e) => e.id === entityId);
  if (!ent) return null;
  if (ent.type === "spline" || ent.type === "text" || ent.type === "ellipse") {
    // スプライン・文字・楕円は交点での分割に対応していないので、丸ごと削除する
    sk.entities = sk.entities.filter((e) => e.id !== entityId);
    sk.constraints = sk.constraints.filter((c) => !c.refs.includes(entityId));
    cleanup(sk);
    return ent.type === "text" ? "文字を削除しました" : ent.type === "ellipse" ? "楕円は途中で切れないため、全体を削除しました" : "スプラインは途中で切れないため、全体を削除しました";
  }
  const g = geo(sk, ent);
  const cuts: Cut[] = [];
  for (const o of sk.entities) {
    if (o.id === entityId || o.type === "spline" || o.type === "text" || o.type === "ellipse") continue;
    for (const p of intersect(g, geo(sk, o))) {
      const t = g.kind === "line" ? lineParam(g, p) : g.kind === "arc" ? arcParam(g, p)! : normAng(Math.atan2(p[1] - g.c![1], p[0] - g.c![0]));
      // 端点ちょうどの交点は切れ目にならない
      if (g.kind !== "circle" && (t < 1e-6 || t > 1 - 1e-6)) continue;
      if (!cuts.some((c) => Math.abs(c.t - t) < 1e-7)) cuts.push({ t, p, by: o.id });
    }
  }
  cuts.sort((a, b) => a.t - b.t);

  // 交点がなければ要素ごと削除
  const removeEntity = () => {
    sk.entities = sk.entities.filter((e) => e.id !== entityId);
    sk.constraints = sk.constraints.filter((c) => !c.refs.includes(entityId));
    cleanup(sk);
    return "交点がないため、要素全体を削除しました";
  };
  /** 交点に新しい点を作り、相手の図形の上に乗る拘束を付ける */
  const cutPoint = (c: Cut) => {
    const p = addPoint(sk, c.p[0], c.p[1]);
    const other = sk.entities.find((e) => e.id === c.by)!;
    addConstraint(sk, other.type === "line" ? "pointOnLine" : "pointOnCircle", [p.id, other.id]);
    return p.id;
  };
  /** 片側だけ切ったので寸法（長さ等）は意味が変わる → 単独寸法は外す */
  const dropDims = (id: string) => {
    sk.constraints = sk.constraints.filter((c) => !(c.refs.length === 1 && c.refs[0] === id && ["distance", "hdistance", "vdistance"].includes(c.type)));
  };

  if (g.kind === "circle") {
    if (cuts.length < 2) return removeEntity();
    const tc = normAng(Math.atan2(click[1] - g.c![1], click[0] - g.c![0]));
    // クリック位置の両隣の交点（円周方向）
    let lo = cuts[cuts.length - 1], hi = cuts[0];
    for (let i = 0; i < cuts.length; i++) {
      const a = cuts[i], b = cuts[(i + 1) % cuts.length];
      const inside = a.t < b.t ? tc > a.t && tc < b.t : tc > a.t || tc < b.t;
      if (inside) {
        lo = a;
        hi = b;
        break;
      }
    }
    // 残す部分：hi → lo（反時計回り）の円弧。id は円のまま引き継ぐ（直径寸法などが残る）
    const c = ent as Extract<SkEntity, { type: "circle" }>;
    const p1 = cutPoint(hi), p2 = cutPoint(lo);
    const arc: SkArc = { id: c.id, type: "arc", c: c.c, p1, p2, ...(c.construction ? { construction: true } : {}) };
    sk.entities = sk.entities.map((e) => (e.id === c.id ? arc : e));
    cleanup(sk);
    return "円をトリムして円弧にしました";
  }

  const tc = g.kind === "line" ? lineParam(g, click) : (arcParam(g, click) ?? 0.5);
  const lo = [...cuts].reverse().find((c) => c.t < tc) ?? null;
  const hi = cuts.find((c) => c.t > tc) ?? null;
  if (!lo && !hi) return removeEntity();

  const e = ent as SkLine | SkArc;
  if (!lo && hi) {
    e.p1 = cutPoint(hi);
    dropDims(e.id);
  } else if (lo && !hi) {
    e.p2 = cutPoint(lo);
    dropDims(e.id);
  } else {
    // 真ん中を切り取って2つに分ける
    const oldP2 = e.p2;
    e.p2 = cutPoint(lo!);
    const startOfSecond = cutPoint(hi!);
    const second: SkEntity =
      e.type === "line" ? { id: uid("l"), type: "line", p1: startOfSecond, p2: oldP2 } : { id: uid("a"), type: "arc", c: e.c, p1: startOfSecond, p2: oldP2 };
    if (e.construction) second.construction = true;
    sk.entities.push(second);
    // 同じ直線上なので、水平・垂直・平行・直交などは2本目にも引き継ぐ
    for (const c of [...sk.constraints]) {
      if (c.refs.length === 1 && c.refs[0] === e.id && (c.type === "horizontal" || c.type === "vertical")) addConstraint(sk, c.type, [second.id]);
      if (c.refs.length === 2 && c.refs.includes(e.id) && (c.type === "parallel" || c.type === "perpendicular")) addConstraint(sk, c.type, c.refs.map((r) => (r === e.id ? second.id : r)));
    }
    if (e.type === "line") addConstraint(sk, "parallel", [e.id, second.id]);
    else addConstraint(sk, "equal", [e.id, second.id]);
    dropDims(e.id);
  }
  cleanup(sk);
  return "トリムしました";
}

/** どの要素にも使われなくなった点と、それを参照する拘束を削除 */
function cleanup(sk: SketchData) {
  const used = new Set<string>([ORIGIN_ID]);
  for (const e of sk.entities) entityPointIds(e).forEach((p) => used.add(p));
  const ents = new Set(sk.entities.map((e) => e.id));
  sk.points = sk.points.filter((p) => used.has(p.id));
  sk.constraints = sk.constraints.filter((c) => c.refs.every((r) => used.has(r) || ents.has(r)));
}
