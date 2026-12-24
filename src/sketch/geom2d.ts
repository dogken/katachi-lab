// スケッチの要素を折れ線（2D）にする。エディタと、スケッチ終了後の 3D 表示で共通に使う
import type { SketchData, SkEntity, SkPoint } from "../model/types";
import { arcGeom } from "./profiles";
import { sampleBeziers, splineBeziers } from "./spline";
import { contourPoly } from "./textgeom";

export type Poly2 = [number, number][];

/**
 * 楕円の折れ線。中心 c、1 つ目の軸の端 p、もう一方の半径 r。
 * 1 つ目の軸の向き u と、それに直交する v を使って、c + a·cos t·u + r·sin t·v で表す（a = |p − c|）
 */
export function ellipsePoly(c: [number, number], p: [number, number], r: number, n = 96): Poly2 {
  const a = Math.hypot(p[0] - c[0], p[1] - c[1]) || 1e-9;
  const u: [number, number] = [(p[0] - c[0]) / a, (p[1] - c[1]) / a];
  const v: [number, number] = [-u[1], u[0]];
  const out: Poly2 = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    const ca = a * Math.cos(t), sb = r * Math.sin(t);
    out.push([c[0] + ca * u[0] + sb * v[0], c[1] + ca * u[1] + sb * v[1]]);
  }
  return out;
}

/**
 * 楕円を 4 本の 3 次ベジェ曲線で表す（形状計算用。誤差は半径の 0.03% 以下）。
 * 円の 1/4 を表すベジェの「取っ手」の長さは半径 × 0.5523（κ）。楕円はそれを軸ごとに伸ばしたもの
 */
export function ellipseBeziers(c: [number, number], p: [number, number], r: number) {
  const K = 0.5522847498;
  const a = Math.hypot(p[0] - c[0], p[1] - c[1]) || 1e-9;
  const u: [number, number] = [(p[0] - c[0]) / a, (p[1] - c[1]) / a];
  const v: [number, number] = [-u[1], u[0]];
  const at = (x: number, y: number): [number, number] => [c[0] + x * u[0] + y * v[0], c[1] + x * u[1] + y * v[1]];
  const q = [at(a, 0), at(0, r), at(-a, 0), at(0, -r)];
  const h = [
    [at(a, K * r), at(K * a, r)],
    [at(-K * a, r), at(-a, K * r)],
    [at(-a, -K * r), at(-K * a, -r)],
    [at(K * a, -r), at(a, -K * r)],
  ];
  return [0, 1, 2, 3].map((i) => ({ a: q[i], c1: h[i][0], c2: h[i][1], b: q[(i + 1) % 4] }));
}

/** 要素 1 つ分の折れ線（文字は輪郭ごとに複数） */
export function entityPolys(sk: SketchData, e: SkEntity, pts?: Map<string, SkPoint>): Poly2[] {
  const map = pts ?? new Map(sk.points.map((p) => [p.id, p]));
  const pt = (id: string) => map.get(id)!;
  if (e.type === "line") {
    const a = pt(e.p1), b = pt(e.p2);
    return [[[a.x, a.y], [b.x, b.y]]];
  }
  if (e.type === "spline") return [sampleBeziers(splineBeziers(e.pts.map((id) => [pt(id).x, pt(id).y] as [number, number])), 16)];
  if (e.type === "text") {
    const o = pt(e.p);
    return e.contours.map((c) => contourPoly(c, o.x, o.y));
  }
  if (e.type === "ellipse") {
    const c = pt(e.c), p = pt(e.p);
    return [ellipsePoly([c.x, c.y], [p.x, p.y], e.r)];
  }
  if (e.type === "circle") {
    const c = pt(e.c);
    const out: Poly2 = [];
    for (let i = 0; i <= 96; i++) out.push([c.x + e.r * Math.cos((i / 96) * Math.PI * 2), c.y + e.r * Math.sin((i / 96) * Math.PI * 2)]);
    return [out];
  }
  const g = arcGeom(e, map);
  const out: Poly2 = [];
  const n = 64;
  for (let i = 0; i <= n; i++) {
    const t = g.a0 + ((g.a1 - g.a0) * i) / n;
    out.push([g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)]);
  }
  return [out];
}

/** 折れ線 → 線分の座標列（x, y, 0 の 6 個ずつ） */
export function polysToSegs(polys: Poly2[], out: number[] = []): number[] {
  for (const p of polys) for (let i = 0; i + 1 < p.length; i++) out.push(p[i][0], p[i][1], 0, p[i + 1][0], p[i + 1][1], 0);
  return out;
}

/** スケッチ全体を線分に（実線と作図線を分ける） */
export function sketchSegs(sk: SketchData): { solid: number[]; construction: number[] } {
  const map = new Map(sk.points.map((p) => [p.id, p]));
  const solid: number[] = [], construction: number[] = [];
  for (const e of sk.entities) {
    try {
      polysToSegs(entityPolys(sk, e, map), e.construction ? construction : solid);
    } catch {
      /* 壊れた要素は表示しない */
    }
  }
  return { solid, construction };
}
