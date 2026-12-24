// スケッチから「閉じた輪郭（プロファイル）」を見つける。
// カーネル（押し出し等）とスケッチエディタ（閉領域の塗りつぶし表示）の両方で使う純粋関数。
import type { SketchData, SkArc, SkPoint } from "../model/types";
import { ellipseBeziers } from "./geom2d";
import { reverseBezier, sampleBeziers, splineBeziers, type Bezier } from "./spline";
import { contourSegments } from "./textgeom";

export type P2 = [number, number];

export type Segment =
  | { kind: "line"; a: P2; b: P2 }
  | { kind: "arc"; a: P2; b: P2; mid: P2; c: P2; r: number }
  /** スプライン（ベジェ曲線の列） */
  | { kind: "bezier"; a: P2; b: P2; list: Bezier[] };

export interface Loop {
  /** circle の場合 segments は空で circle が入る */
  segments: Segment[];
  circle?: { c: P2; r: number };
  /** 多角形近似（CCW） */
  poly: P2[];
  area: number;
  /** 入れ子の深さ（0 = 一番外側） */
  depth: number;
  parent: number | null;
}

const EPS = 1e-6;

export function arcAngles(c: P2, a: P2, b: P2): [number, number] {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  while (a1 <= a0 + 1e-9) a1 += Math.PI * 2;
  return [a0, a1];
}

export function arcGeom(arc: SkArc, pts: Map<string, SkPoint>) {
  const c = pts.get(arc.c)!;
  const p1 = pts.get(arc.p1)!;
  const p2 = pts.get(arc.p2)!;
  const r = Math.hypot(p1.x - c.x, p1.y - c.y);
  const [a0, a1] = arcAngles([c.x, c.y], [p1.x, p1.y], [p2.x, p2.y]);
  const am = (a0 + a1) / 2;
  return {
    c: [c.x, c.y] as P2,
    r,
    a0,
    a1,
    start: [p1.x, p1.y] as P2,
    end: [c.x + r * Math.cos(a1), c.y + r * Math.sin(a1)] as P2,
    mid: [c.x + r * Math.cos(am), c.y + r * Math.sin(am)] as P2,
  };
}

function polyArea(poly: P2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

export function pointInPoly(p: P2, poly: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface HalfEdge {
  from: number; // node index
  to: number;
  seg: Segment; // from -> to 向き
  angle: number; // from での出発方向
  used: boolean;
}

function reverseSeg(s: Segment): Segment {
  if (s.kind === "line") return { kind: "line", a: s.b, b: s.a };
  if (s.kind === "bezier") return { kind: "bezier", a: s.b, b: s.a, list: s.list.map(reverseBezier).reverse() };
  return { ...s, a: s.b, b: s.a };
}

function segPoly(s: Segment): P2[] {
  if (s.kind === "line") return [s.a];
  if (s.kind === "bezier") return sampleBeziers(s.list, 12).slice(0, -1);
  // 円弧を分割（向きは a → mid → b）
  const n = 16;
  const a0 = Math.atan2(s.a[1] - s.c[1], s.a[0] - s.c[0]);
  const am = Math.atan2(s.mid[1] - s.c[1], s.mid[0] - s.c[0]);
  const a1 = Math.atan2(s.b[1] - s.c[1], s.b[0] - s.c[0]);
  // a0 から am を経由して a1 へ行く向きを決める
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const ccw = norm(am - a0) < norm(a1 - a0);
  const sweep = ccw ? norm(a1 - a0) : -norm(a0 - a1);
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const t = a0 + (sweep * i) / n;
    out.push([s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)]);
  }
  return out;
}

function startDir(s: Segment): number {
  if (s.kind === "line") return Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]);
  if (s.kind === "bezier") {
    const z = s.list[0];
    const t = Math.hypot(z.c1[0] - z.a[0], z.c1[1] - z.a[1]) > 1e-9 ? z.c1 : z.c2;
    return Math.atan2(t[1] - z.a[1], t[0] - z.a[0]);
  }
  // 円弧の始点での接線方向（mid 側へ向かう）
  const rx = s.a[0] - s.c[0];
  const ry = s.a[1] - s.c[1];
  const t1: P2 = [-ry, rx]; // CCW 接線
  const toMid: P2 = [s.mid[0] - s.a[0], s.mid[1] - s.a[1]];
  const sign = t1[0] * toMid[0] + t1[1] * toMid[1] >= 0 ? 1 : -1;
  // 接線方向に少し曲率を加味（同じ接線を持つ線と区別するため）
  const tx = t1[0] * sign;
  const ty = t1[1] * sign;
  const base = Math.atan2(ty, tx);
  const curl = ccwSign(s) * 1e-4;
  return base + curl;
}

function ccwSign(s: Segment & { kind: "arc" }): number {
  const cross = (s.mid[0] - s.a[0]) * (s.b[1] - s.a[1]) - (s.mid[1] - s.a[1]) * (s.b[0] - s.a[0]);
  return cross < 0 ? 1 : -1;
}

/** スケッチ中の閉じた輪郭（最小の閉領域）を列挙する */
export function findLoops(sk: SketchData): Loop[] {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const loops: Loop[] = [];

  // ノード（座標が一致する点は同一視）
  const nodes: P2[] = [];
  const nodeOf = (p: P2): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (Math.abs(nodes[i][0] - p[0]) < 1e-4 && Math.abs(nodes[i][1] - p[1]) < 1e-4) return i;
    }
    nodes.push(p);
    return nodes.length - 1;
  };

  // 1) 元の曲線（線・円弧・円）を集める
  type Raw = RawCurve;
  const raws: Raw[] = [];
  for (const e of sk.entities) {
    if (e.construction) continue;
    if (e.type === "circle") {
      const c = pts.get(e.c);
      if (!c || e.r <= EPS) continue;
      raws.push({ kind: "circle", c: [c.x, c.y], r: e.r });
    } else if (e.type === "line") {
      const a = pts.get(e.p1);
      const b = pts.get(e.p2);
      if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y) < EPS) continue;
      raws.push({ kind: "line", a: [a.x, a.y], b: [b.x, b.y] });
    } else if (e.type === "arc") {
      if (!pts.get(e.c) || !pts.get(e.p1) || !pts.get(e.p2)) continue;
      const g = arcGeom(e, pts);
      if (g.r < EPS) continue;
      raws.push({ kind: "arc", c: g.c, r: g.r, a0: g.a0, a1: g.a1 });
    } else if (e.type === "spline") {
      const ps = e.pts.map((id) => pts.get(id)).filter((p): p is SkPoint => !!p);
      if (ps.length < 2) continue;
      raws.push({ kind: "spline", list: splineBeziers(ps.map((p) => [p.x, p.y] as P2)) });
    }
  }

  // 2) 交点・T字の接続点で曲線を分割する（線の途中に別の線の端が来ても領域が分かれるように）
  const splits: number[][] = raws.map(() => []);
  for (let i = 0; i < raws.length; i++)
    for (let j = i + 1; j < raws.length; j++)
      for (const p of rawIntersect(raws[i], raws[j])) {
        splits[i].push(rawParam(raws[i], p));
        splits[j].push(rawParam(raws[j], p));
      }

  const segs: Segment[] = [];
  raws.forEach((r, i) => {
    if (r.kind === "spline") {
      // スプラインは途中では分割しない（端点でだけつながる）
      segs.push({ kind: "bezier", a: r.list[0].a, b: r.list[r.list.length - 1].b, list: r.list });
      return;
    }
    if (r.kind === "line") {
      const ts = [0, ...splits[i].filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((a, b) => a - b), 1];
      const at = (t: number): P2 => [r.a[0] + (r.b[0] - r.a[0]) * t, r.a[1] + (r.b[1] - r.a[1]) * t];
      for (let k = 0; k + 1 < ts.length; k++) if (ts[k + 1] - ts[k] > 1e-9) segs.push({ kind: "line", a: at(ts[k]), b: at(ts[k + 1]) });
      return;
    }
    const at = (th: number): P2 => [r.c[0] + r.r * Math.cos(th), r.c[1] + r.r * Math.sin(th)];
    const arcSeg = (t0: number, t1: number) => segs.push({ kind: "arc", a: at(t0), b: at(t1), mid: at((t0 + t1) / 2), c: r.c, r: r.r });
    if (r.kind === "arc") {
      const ths = [r.a0, ...splits[i].filter((t) => t > r.a0 + 1e-7 && t < r.a1 - 1e-7).sort((a, b) => a - b), r.a1];
      for (let k = 0; k + 1 < ths.length; k++) arcSeg(ths[k], ths[k + 1]);
      return;
    }
    // 円：交点が2つ以上あれば円弧に分割、なければ独立した輪郭
    const ths = [...new Set(splits[i].map((t) => Math.round(t * 1e9) / 1e9))].sort((a, b) => a - b);
    if (ths.length >= 2) {
      for (let k = 0; k < ths.length; k++) arcSeg(ths[k], k + 1 < ths.length ? ths[k + 1] : ths[0] + Math.PI * 2);
      return;
    }
    const poly: P2[] = [];
    for (let k = 0; k < 48; k++) poly.push(at((k / 48) * Math.PI * 2));
    loops.push({ segments: [], circle: { c: r.c, r: r.r }, poly, area: Math.PI * r.r * r.r, depth: 0, parent: null });
  });

  // ハーフエッジ構造
  const half: HalfEdge[] = [];
  for (const s of segs) {
    const from = nodeOf(s.a);
    const to = nodeOf(s.b);
    if (from === to) continue;
    half.push({ from, to, seg: s, angle: startDir(s), used: false });
    const r = reverseSeg(s);
    half.push({ from: to, to: from, seg: r, angle: startDir(r), used: false });
  }
  const outgoing = new Map<number, number[]>();
  half.forEach((h, i) => {
    if (!outgoing.has(h.from)) outgoing.set(h.from, []);
    outgoing.get(h.from)!.push(i);
  });
  // 次数1のノード（行き止まり）につながる辺は輪郭を作れないので除外を繰り返す
  const alive = half.map(() => true);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [n, list] of outgoing) {
      const live = list.filter((i) => alive[i]);
      if (live.length === 1) {
        const i = live[0];
        alive[i] = false;
        alive[i ^ 1] = false;
        changed = true;
      }
      void n;
    }
  }

  for (let i = 0; i < half.length; i++) {
    if (!alive[i] || half[i].used) continue;
    const cycle: number[] = [];
    let cur = i;
    let guard = 0;
    while (!half[cur].used && guard++ < 10000) {
      half[cur].used = true;
      cycle.push(cur);
      const h = half[cur];
      // 到着方向（逆向き）
      const back = half[cur ^ 1].angle;
      // to ノードから出る辺のうち、back から時計回りに最も近いもの = 左側の面をたどる
      const cands = (outgoing.get(h.to) ?? []).filter((j) => alive[j] && j !== (cur ^ 1));
      if (cands.length === 0) break;
      let best = cands[0];
      let bestA = Infinity;
      for (const j of cands) {
        let d = back - half[j].angle;
        while (d <= 1e-9) d += Math.PI * 2;
        while (d > Math.PI * 2 + 1e-9) d -= Math.PI * 2;
        if (d < bestA) {
          bestA = d;
          best = j;
        }
      }
      cur = best;
    }
    if (cur !== i || cycle.length < 1) continue;
    const segments = cycle.map((j) => half[j].seg);
    const poly = segments.flatMap(segPoly);
    const area = polyArea(poly);
    if (area > EPS) loops.push({ segments, poly, area, depth: 0, parent: null });
  }

  // 楕円：それだけで閉じた輪郭（ほかの線とは交差させない）。4 本のベジェ曲線で表す
  for (const e of sk.entities) {
    if (e.type !== "ellipse" || e.construction) continue;
    const c = pts.get(e.c), p = pts.get(e.p);
    if (!c || !p || e.r <= EPS || Math.hypot(p.x - c.x, p.y - c.y) <= EPS) continue;
    const list = ellipseBeziers([c.x, c.y], [p.x, p.y], Math.abs(e.r));
    const segments: Segment[] = [{ kind: "bezier", a: list[0].a, b: list[3].b, list }];
    const poly = segments.flatMap(segPoly);
    const area = polyArea(poly);
    if (area > EPS) loops.push({ segments, poly, area, depth: 0, parent: null });
  }

  // 文字：フォントの輪郭はそれぞれ閉じた輪郭（ほかの線とは交差させない）
  for (const e of sk.entities) {
    if (e.type !== "text" || e.construction) continue;
    const o = pts.get(e.p);
    if (!o) continue;
    for (const c of e.contours) {
      let segments: Segment[] = contourSegments(c, o.x, o.y).map((s) => (s.kind === "line" ? s : { kind: "bezier", a: s.a, b: s.b, list: [{ a: s.a, c1: s.c1, c2: s.c2, b: s.b }] }));
      if (!segments.length) continue;
      let poly = segments.flatMap(segPoly);
      let area = polyArea(poly);
      if (area < 0) {
        segments = segments.map(reverseSeg).reverse();
        poly = segments.flatMap(segPoly);
        area = -area;
      }
      if (area > EPS) loops.push({ segments, poly, area, depth: 0, parent: null });
    }
  }

  // 入れ子関係
  const interior = loops.map((l) => interiorPoint(l));
  for (let i = 0; i < loops.length; i++) {
    let parent: number | null = null;
    let depth = 0;
    for (let j = 0; j < loops.length; j++) {
      if (i === j) continue;
      if (loops[j].area <= loops[i].area) continue;
      if (pointInPoly(interior[i], loops[j].poly)) {
        depth++;
        if (parent === null || loops[j].area < loops[parent].area) parent = j;
      }
    }
    loops[i].depth = depth;
    loops[i].parent = parent;
  }
  return loops;
}

function interiorPoint(l: Loop): P2 {
  if (l.circle) return l.circle.c;
  // 最初の辺の中点から左（内側）へ少しずらす
  const a = l.poly[0];
  const b = l.poly[1 % l.poly.length];
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const d = Math.min(1e-3, len * 1e-3);
  return [mx - ((b[1] - a[1]) / len) * d, my + ((b[0] - a[0]) / len) * d];
}

/** 押し出しに使う領域：外側ループ（深さ偶数）と、その直下の穴（深さ奇数） */
export function regions(loops: Loop[]): { outer: number; holes: number[] }[] {
  const out: { outer: number; holes: number[] }[] = [];
  loops.forEach((l, i) => {
    if (l.depth % 2 === 0) {
      out.push({ outer: i, holes: loops.map((h, j) => (h.parent === i && h.depth === l.depth + 1 ? j : -1)).filter((j) => j >= 0) });
    }
  });
  return out;
}

export type Region = { outer: number; holes: number[] };

/**
 * すべての閉じた範囲（領域）：輪郭ごとに、そのすぐ内側の輪郭を穴にしたもの。
 * 四角の中に四角があると、「外側の四角から内側を抜いた枠」と「内側の四角の中」の 2 つになる。
 * （regions は、このうち一番外側から 1 つおき＝枠だけを返す。押し出しで領域を選ばないときの既定）
 */
export function allRegions(loops: Loop[]): Region[] {
  return loops.map((l, i) => ({ outer: i, holes: loops.map((h, j) => (h.parent === i && h.depth === l.depth + 1 ? j : -1)).filter((j) => j >= 0) }));
}

/** 点が領域の中か（外側の輪郭の中で、穴の外） */
export function pointInRegion(loops: Loop[], reg: Region, p: P2): boolean {
  return pointInPoly(p, loops[reg.outer].poly) && !reg.holes.some((h) => pointInPoly(p, loops[h].poly));
}

/** 点が入っている領域（いちばん内側のもの。なければ -1）。allRegions の番号 */
export function regionAt(loops: Loop[], p: P2): number {
  const all = allRegions(loops);
  let best = -1;
  all.forEach((r, i) => {
    if (pointInRegion(loops, r, p) && (best < 0 || loops[r.outer].depth > loops[all[best].outer].depth)) best = i;
  });
  return best;
}

/**
 * 押し出しなどで使う領域。pts（領域の中の点）を指定したら、その点を含む領域だけ。
 * 指定しなければ、これまでどおり外側から 1 つおきの領域（枠）
 */
export function selectRegions(loops: Loop[], pts?: P2[] | null): Region[] {
  if (!pts) return regions(loops);
  const all = allRegions(loops);
  const out: Region[] = [];
  for (const p of pts) {
    const i = regionAt(loops, p);
    if (i >= 0 && !out.includes(all[i])) out.push(all[i]);
  }
  return out;
}

/** 領域の中の 1 点（縁からなるべく離れた所）。領域を「点」で覚えておくのに使う */
export function regionPoint(loops: Loop[], reg: Region): P2 {
  const poly = loops[reg.outer].poly;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) (x0 = Math.min(x0, x)), (y0 = Math.min(y0, y)), (x1 = Math.max(x1, x)), (y1 = Math.max(y1, y));
  const segs: [P2, P2][] = [];
  for (const i of [reg.outer, ...reg.holes]) {
    const q = loops[i].poly;
    for (let k = 0; k < q.length; k++) segs.push([q[k], q[(k + 1) % q.length]]);
  }
  const distToEdges = (p: P2) => {
    let d = Infinity;
    for (const [a, b] of segs) {
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
      d = Math.min(d, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
    }
    return d;
  };
  let best: P2 = poly[0], bd = -1;
  const N = 24;
  for (let i = 0; i <= N; i++)
    for (let j = 0; j <= N; j++) {
      const p: P2 = [x0 + ((x1 - x0) * (i + 0.5)) / (N + 1), y0 + ((y1 - y0) * (j + 0.5)) / (N + 1)];
      if (!pointInRegion(loops, reg, p)) continue;
      const d = distToEdges(p);
      if (d > bd) (bd = d), (best = p);
    }
  return best;
}

// ---- 交点計算（輪郭の分割用） ----
type RawCurve =
  | { kind: "line"; a: P2; b: P2 }
  | { kind: "arc"; c: P2; r: number; a0: number; a1: number }
  | { kind: "circle"; c: P2; r: number }
  | { kind: "spline"; list: Bezier[] };

/** 曲線上のパラメータ：線は 0〜1、円・円弧は角度（円弧は a0〜a1 の範囲に合わせる） */
function rawParam(r: RawCurve, p: P2): number {
  if (r.kind === "line") {
    const dx = r.b[0] - r.a[0], dy = r.b[1] - r.a[1];
    return ((p[0] - r.a[0]) * dx + (p[1] - r.a[1]) * dy) / (dx * dx + dy * dy || 1);
  }
  if (r.kind === "spline") return 0;
  let th = Math.atan2(p[1] - r.c[1], p[0] - r.c[0]);
  if (r.kind === "circle") return ((th % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  while (th < r.a0 - 1e-9) th += Math.PI * 2;
  while (th > r.a0 + Math.PI * 2) th -= Math.PI * 2;
  return th;
}

function rawWithin(r: RawCurve, p: P2): boolean {
  if (r.kind === "line") {
    const t = rawParam(r, p);
    return t > -1e-7 && t < 1 + 1e-7;
  }
  if (r.kind === "arc") {
    const th = rawParam(r, p);
    return th <= r.a1 + 1e-7;
  }
  return true;
}

function rawIntersect(g1: RawCurve, g2: RawCurve): P2[] {
  if (g1.kind === "spline" || g2.kind === "spline") return [];
  let out: P2[] = [];
  const isLine = (g: RawCurve) => g.kind === "line";
  if (isLine(g1) && isLine(g2)) {
    const A = g1 as { a: P2; b: P2 }, B = g2 as { a: P2; b: P2 };
    const [a, b, c, d] = [A.a, A.b, B.a, B.b];
    const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
    if (Math.abs(den) < 1e-12) return [];
    const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den;
    out = [[a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]];
  } else if (isLine(g1) !== isLine(g2)) {
    const L = (isLine(g1) ? g1 : g2) as { a: P2; b: P2 };
    const C = (isLine(g1) ? g2 : g1) as { c: P2; r: number };
    const dx = L.b[0] - L.a[0], dy = L.b[1] - L.a[1];
    const fx = L.a[0] - C.c[0], fy = L.a[1] - C.c[1];
    const A = dx * dx + dy * dy, Bq = 2 * (fx * dx + fy * dy), Cq = fx * fx + fy * fy - C.r * C.r;
    const disc = Bq * Bq - 4 * A * Cq;
    if (disc < -1e-9) return [];
    const sq = Math.sqrt(Math.max(0, disc));
    for (const t of disc < 1e-9 ? [-Bq / (2 * A)] : [(-Bq - sq) / (2 * A), (-Bq + sq) / (2 * A)]) out.push([L.a[0] + t * dx, L.a[1] + t * dy]);
  } else {
    const A = g1 as { c: P2; r: number }, B = g2 as { c: P2; r: number };
    const d = Math.hypot(B.c[0] - A.c[0], B.c[1] - A.c[1]);
    if (d < EPS || d > A.r + B.r + 1e-9 || d < Math.abs(A.r - B.r) - 1e-9) return [];
    const a = (A.r * A.r - B.r * B.r + d * d) / (2 * d);
    const hh = Math.sqrt(Math.max(0, A.r * A.r - a * a));
    const mx = A.c[0] + (a * (B.c[0] - A.c[0])) / d, my = A.c[1] + (a * (B.c[1] - A.c[1])) / d;
    const ox = (-(B.c[1] - A.c[1]) * hh) / d, oy = ((B.c[0] - A.c[0]) * hh) / d;
    out = hh < 1e-9 ? [[mx, my]] : [[mx + ox, my + oy], [mx - ox, my - oy]];
  }
  return out.filter((p) => rawWithin(g1, p) && rawWithin(g2, p));
}
