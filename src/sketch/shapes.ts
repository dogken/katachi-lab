// まとまった形を一度に描くツール：長穴（スロット）・正多角形。
// 形を保つ拘束（正接・等しい値・円上の点）も一緒に付ける。矛盾（過剰定義）になる拘束は付けない。
import type { SketchData, SkConstraint } from "../model/types";
import { addArc, addCircle, addConstraint, addLine, addPoint } from "./ops";
import { solveSketch } from "./solver";

type P = [number, number];

/** 拘束の候補を 1 つずつ付けて解いてみて、矛盾したものは外す */
function addChecked(sk: SketchData, cands: { type: SkConstraint["type"]; refs: string[] }[]) {
  for (const c of cands) {
    const k = addConstraint(sk, c.type, c.refs);
    if (solveSketch(structuredClone(sk)).status === "over") sk.constraints = sk.constraints.filter((x) => x.id !== k.id);
  }
}

const ptOf = (sk: SketchData, id: string): P => {
  const p = sk.points.find((q) => q.id === id)!;
  return [p.x, p.y];
};

/** 長穴の輪郭の 4 つの角（上の線の両端・下の線の両端）。c1→c2 を中心線、r を半径（幅の半分）とする */
export function slotCorners(c1: P, c2: P, r: number) {
  const L = Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) || 1e-9;
  const u: P = [(c2[0] - c1[0]) / L, (c2[1] - c1[1]) / L];
  const n: P = [-u[1], u[0]]; // 中心線の左向き
  const off = (p: P, k: number): P => [p[0] + n[0] * k, p[1] + n[1] * k];
  return { a1: off(c1, r), a2: off(c2, r), b2: off(c2, -r), b1: off(c1, -r), u, n };
}

/** 長穴の折れ線（プレビュー用） */
export function slotPoly(c1: P, c2: P, r: number, m = 24): P[] {
  const { a1, a2, b2, b1, n } = slotCorners(c1, c2, r);
  const base = Math.atan2(n[1], n[0]);
  const arc = (c: P, from: number): P[] => Array.from({ length: m + 1 }, (_, i) => {
    const t = from + (Math.PI * i) / m;
    return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  });
  // 上の線 a1→a2 の逆向き…ではなく、反時計回りに一周：b1 → b2 →（右の半円）→ a2 → a1 →（左の半円）→ b1
  return [b1, b2, ...arc(c2, base - Math.PI), a2, a1, ...arc(c1, base), b1];
}

/**
 * 長穴（ストレートスロット）：2 つの中心 c1, c2 と半径 r。
 * 線 2 本と半円 2 つを、正接（なめらかにつながる）と等しい値（両端の半径が同じ）でつなぐ。
 * 中心どうしは作図線（中心線）で結ぶので、中心間の距離に寸法を付けられる。
 */
export function addSlot(sk: SketchData, c1: string, c2: string, r: number) {
  const { a1, a2, b2, b1 } = slotCorners(ptOf(sk, c1), ptOf(sk, c2), r);
  const [pa1, pa2, pb2, pb1] = [a1, a2, b2, b1].map((p) => addPoint(sk, p[0], p[1]).id);
  const top = addLine(sk, pa1, pa2);
  const bottom = addLine(sk, pb2, pb1);
  // 円弧は「始点から終点へ反時計回り」：右の半円は下 → 上、左の半円は上 → 下
  const right = addArc(sk, c2, pb2, pa2);
  const left = addArc(sk, c1, pa1, pb1);
  addLine(sk, c1, c2, true);
  addChecked(sk, [
    { type: "tangent", refs: [top.id, right.id] },
    { type: "tangent", refs: [top.id, left.id] },
    { type: "tangent", refs: [bottom.id, right.id] },
    { type: "tangent", refs: [bottom.id, left.id] },
    { type: "equal", refs: [left.id, right.id] },
  ]);
  return { top, bottom, left, right };
}

/** 正多角形の頂点。中心 c、最初の頂点 v、辺の数 n */
export function polygonPoints(c: P, v: P, n: number): P[] {
  const R = Math.hypot(v[0] - c[0], v[1] - c[1]);
  const t0 = Math.atan2(v[1] - c[1], v[0] - c[0]);
  return Array.from({ length: n }, (_, k) => {
    const t = t0 + (2 * Math.PI * k) / n;
    return [c[0] + R * Math.cos(t), c[1] + R * Math.sin(t)];
  });
}

/**
 * 正多角形：中心 c と最初の頂点の位置 v、辺の数 n。
 * 頂点は作図線の円（外接円）の上にあり、辺はすべて等しい長さ → 正多角形の形が保たれる。
 * 外接円の直径に寸法を付けると大きさが、辺に水平などを付けると向きが決まる。
 */
export function addPolygon(sk: SketchData, c: string, v: P, n: number) {
  const cp = ptOf(sk, c);
  const R = Math.hypot(v[0] - cp[0], v[1] - cp[1]);
  const circle = addCircle(sk, c, R, true);
  const ids = polygonPoints(cp, v, n).map((p) => addPoint(sk, p[0], p[1]).id);
  const lines = ids.map((id, k) => addLine(sk, id, ids[(k + 1) % n]));
  addChecked(sk, [
    ...ids.map((id) => ({ type: "pointOnCircle" as const, refs: [id, circle.id] })),
    ...lines.slice(1).map((l) => ({ type: "equal" as const, refs: [lines[0].id, l.id] })),
  ]);
  return { circle, lines };
}
