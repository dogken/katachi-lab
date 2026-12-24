// スケッチの編集ツール：スケッチフィレット・オフセット・エンティティ変換。
// SketchData を直接書き換える純粋な関数（エディタとテストの両方から使う）
import type { EdgeInfo, PlaneDef, SketchData, SkConstraint, SkEntity, SkLine, Vec3 } from "../model/types";
import { addArc, addCircle, addConstraint, addLine, addPoint, addSpline, entityPointIds } from "./ops";
import { arcGeom } from "./profiles";
import { ORIGIN_ID, solveSketch } from "./solver";
import { splineBeziers } from "./spline";

type P = [number, number];
const EPS = 1e-6;
const len = (v: P) => Math.hypot(v[0], v[1]);
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
const unit = (v: P): P => mul(v, 1 / (len(v) || 1));
const crossP = (a: P, b: P) => a[0] * b[1] - a[1] * b[0];
const near = (a: P, b: P, tol = 1e-6) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;

function xy(sk: SketchData, id: string): P {
  const p = sk.points.find((q) => q.id === id)!;
  return [p.x, p.y];
}

/** 使われなくなった点を削除 */
function dropUnusedPoints(sk: SketchData) {
  const used = new Set<string>([ORIGIN_ID]);
  for (const e of sk.entities) entityPointIds(e).forEach((p) => used.add(p));
  for (const c of sk.constraints) c.refs.forEach((r) => used.add(r));
  sk.points = sk.points.filter((p) => used.has(p.id));
}

// =====================================================================
// スケッチフィレット：2本の線の角を、指定半径の円弧で丸める
// =====================================================================

/** 角の点 pointId を丸める。成功なら null、できなければ理由のメッセージ */
export function filletCorner(sk: SketchData, pointId: string, r: number): string | null {
  if (!(r > 0)) return "半径は 0 より大きくしてください。";
  const users = sk.entities.filter((e) => entityPointIds(e).includes(pointId));
  const lines = users.filter((e): e is SkLine => e.type === "line" && (e.p1 === pointId || e.p2 === pointId));
  if (lines.length !== 2 || users.length !== 2) return "スケッチフィレットは、2本の線がつながった角（頂点）をクリックしてください。";
  const P0 = xy(sk, pointId);
  const other = (l: SkLine) => (l.p1 === pointId ? l.p2 : l.p1);
  const A = xy(sk, other(lines[0])), B = xy(sk, other(lines[1]));
  const u1 = unit(sub(A, P0)), u2 = unit(sub(B, P0));
  const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
  if (th < 1e-3 || th > Math.PI - 1e-3) return "2本の線が一直線なので、丸められません。";
  const t = r / Math.tan(th / 2);
  if (t >= len(sub(A, P0)) - EPS || t >= len(sub(B, P0)) - EPS) return `半径 ${r} mm では線の長さが足りません。もっと小さい半径にしてください。`;
  const T1 = add(P0, mul(u1, t)), T2 = add(P0, mul(u2, t));
  const C = add(P0, mul(unit(add(u1, u2)), r / Math.sin(th / 2)));
  const before = structuredClone(sk);
  const t1 = addPoint(sk, T1[0], T1[1]).id;
  const t2 = addPoint(sk, T2[0], T2[1]).id;
  const repl = (l: SkLine, id: string) => (l.p1 === pointId ? (l.p1 = id) : (l.p2 = id));
  repl(lines[0], t1);
  repl(lines[1], t2);
  // 角の点は「仮想の角」として残す（2本の線の延長上）。角に付いていた寸法はそのまま使える
  addConstraint(sk, "pointOnLine", [pointId, lines[0].id]);
  addConstraint(sk, "pointOnLine", [pointId, lines[1].id]);
  // 線の長さの寸法は、短くなった線ではなく「反対の端〜仮想の角」の寸法にする
  for (const c of sk.constraints) {
    const l = lines.find((x) => c.refs.length === 1 && c.refs[0] === x.id);
    if (l && (c.type === "distance" || c.type === "hdistance" || c.type === "vdistance")) c.refs = [l.p1 === t1 || l.p1 === t2 ? l.p2 : l.p1, pointId];
  }
  const ccw = crossP(sub(T1, C), sub(T2, C)) > 0;
  const arc = addArc(sk, C, ccw ? t1 : t2, ccw ? t2 : t1);
  addConstraint(sk, "tangent", [lines[0].id, arc.id]);
  addConstraint(sk, "tangent", [lines[1].id, arc.id]);
  const mid = add(C, mul(unit(sub(P0, C)), r));
  addConstraint(sk, "radius", [arc.id], r, { labelPos: add(mid, mul(unit(sub(P0, C)), Math.max(4, r * 0.6))) });
  dropUnusedPoints(sk);
  const res = solveSketch(structuredClone(sk));
  if (!res.ok) {
    Object.assign(sk, before);
    return "丸めると他の拘束と矛盾します（過剰定義）。角に付いている拘束を見直してください。";
  }
  return null;
}

// =====================================================================
// オフセット：つながった線・円弧（輪郭）を、一定の距離だけ平行にずらしたコピー
// =====================================================================

export interface ChainSeg {
  id: string;
  /** たどる向きが要素の向き（線: p1→p2、円弧: 反時計回り、スプライン: 点の順）と逆か */
  rev: boolean;
}
export interface Chain {
  segs: ChainSeg[];
  closed: boolean;
  /** 円 1 つだけのとき */
  circle?: string;
}

function ends(sk: SketchData, e: SkEntity): [P, P] | null {
  if (e.type === "line") return [xy(sk, e.p1), xy(sk, e.p2)];
  if (e.type === "arc") return [xy(sk, e.p1), xy(sk, e.p2)];
  if (e.type === "spline") return [xy(sk, e.pts[0]), xy(sk, e.pts[e.pts.length - 1])];
  return null;
}

/** クリックした要素から、端点でつながっている要素を（枝分かれするまで）たどる */
export function entityChain(sk: SketchData, startId: string): Chain | null {
  const start = sk.entities.find((e) => e.id === startId);
  if (!start) return null;
  if (start.type === "circle") return { segs: [], closed: true, circle: start.id };
  if (start.type === "text" || start.type === "ellipse") return null; // 文字・楕円はオフセットできない
  const cands = sk.entities.filter((e) => (e.type === "line" || e.type === "arc" || e.type === "spline") && !!e.construction === !!start.construction);
  const endsOf = new Map(cands.map((e) => [e.id, ends(sk, e)!]));
  const touching = (p: P, except: string) => cands.filter((e) => e.id !== except && endsOf.get(e.id)!.some((q) => near(p, q)));
  const segs: ChainSeg[] = [{ id: startId, rev: false }];
  const used = new Set([startId]);
  // 前向き
  let cur = endsOf.get(startId)![1];
  let closed = false;
  for (let guard = 0; guard < 1000; guard++) {
    const t = touching(cur, segs[segs.length - 1].id);
    if (t.length !== 1) break;
    const n = t[0];
    if (used.has(n.id)) {
      closed = n.id === startId;
      break;
    }
    const [a, b] = endsOf.get(n.id)!;
    const rev = !near(a, cur);
    segs.push({ id: n.id, rev });
    used.add(n.id);
    cur = rev ? a : b;
  }
  if (!closed) {
    // 後ろ向き
    cur = endsOf.get(startId)![0];
    for (let guard = 0; guard < 1000; guard++) {
      const t = touching(cur, segs[0].id);
      if (t.length !== 1 || used.has(t[0].id)) break;
      const n = t[0];
      const [a, b] = endsOf.get(n.id)!;
      const rev = !near(b, cur);
      segs.unshift({ id: n.id, rev });
      used.add(n.id);
      cur = rev ? b : a;
    }
  }
  return { segs, closed };
}

/** オフセット後の図形（プレビュー表示と作成に使う） */
export type OffGeo =
  | { kind: "line"; a: P; b: P; src: string }
  | { kind: "arc"; c: P; r: number; a: P; b: P; ccw: boolean; src: string; center: string }
  | { kind: "circle"; c: P; r: number; src: string; center: string }
  | { kind: "spline"; pts: P[]; src: string };

/** たどる向きに対して左側を正として、距離 d だけずらした図形を求める */
export function offsetGeometry(sk: SketchData, ch: Chain, d: number): OffGeo[] | string {
  if (ch.circle) {
    const e = sk.entities.find((x) => x.id === ch.circle) as Extract<SkEntity, { type: "circle" }>;
    // 反時計回りにたどると左が内側 → 正の d で小さくなる
    const r = e.r - d;
    if (r <= EPS) return "距離が大きすぎて、円が無くなってしまいます。";
    return [{ kind: "circle", c: xy(sk, e.c), r, src: e.id, center: e.c }];
  }
  const out: OffGeo[] = [];
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  for (const s of ch.segs) {
    const e = sk.entities.find((x) => x.id === s.id)!;
    if (e.type === "line") {
      let a = xy(sk, e.p1), b = xy(sk, e.p2);
      if (s.rev) [a, b] = [b, a];
      const t = unit(sub(b, a));
      const n: P = [-t[1], t[0]];
      out.push({ kind: "line", a: add(a, mul(n, d)), b: add(b, mul(n, d)), src: e.id });
    } else if (e.type === "arc") {
      const g = arcGeom(e, pts);
      // 反時計回りにたどる（rev=false）と中心が左 → 半径が d だけ小さくなる
      const r = s.rev ? g.r + d : g.r - d;
      if (r <= EPS) return "距離が大きすぎて、円弧が無くなってしまいます。";
      const at = (p: P) => add(g.c, mul(unit(sub(p, g.c)), r));
      const st = at(g.start), en = at(g.end);
      out.push({ kind: "arc", c: g.c, r, a: s.rev ? en : st, b: s.rev ? st : en, ccw: !s.rev, src: e.id, center: e.c });
    } else if (e.type === "spline") {
      const ps = e.pts.map((id) => xy(sk, id));
      const zs = splineBeziers(ps);
      const tanAt = (i: number): P => (i < zs.length ? unit(sub(zs[i].c1, zs[i].a)) : unit(sub(zs[i - 1].b, zs[i - 1].c2)));
      let moved = ps.map((p, i) => {
        const t = tanAt(i);
        return add(p, mul([-t[1], t[0]], s.rev ? -d : d));
      });
      if (s.rev) moved = moved.reverse();
      out.push({ kind: "spline", pts: moved, src: e.id });
    }
  }
  // つなぎ目：隣どうしの交点（近い方）でつなぐ。接線でつながっていれば、もともと一致している
  const n = out.length;
  const startOf = (g: OffGeo): P => (g.kind === "spline" ? g.pts[0] : g.kind === "circle" ? g.c : g.a);
  const endOf = (g: OffGeo): P => (g.kind === "spline" ? g.pts[g.pts.length - 1] : g.kind === "circle" ? g.c : g.b);
  const setStart = (g: OffGeo, p: P) => (g.kind === "spline" ? (g.pts[0] = p) : g.kind !== "circle" && (g.a = p));
  const setEnd = (g: OffGeo, p: P) => (g.kind === "spline" ? (g.pts[g.pts.length - 1] = p) : g.kind !== "circle" && (g.b = p));
  for (let i = 0; i < (ch.closed ? n : n - 1); i++) {
    const g1 = out[i], g2 = out[(i + 1) % n];
    const e1 = endOf(g1), s2 = startOf(g2);
    if (near(e1, s2, 1e-6)) {
      setStart(g2, e1);
      continue;
    }
    const guess: P = [(e1[0] + s2[0]) / 2, (e1[1] + s2[1]) / 2];
    const cands = carrierIntersect(g1, g2);
    let best: P = guess;
    let bd = Infinity;
    for (const p of cands) {
      const dd = Math.hypot(p[0] - guess[0], p[1] - guess[1]);
      if (dd < bd) (bd = dd), (best = p);
    }
    setEnd(g1, best);
    setStart(g2, best);
  }
  for (const g of out) {
    if (g.kind === "line" && near(g.a, g.b, 1e-6)) return "距離が大きすぎて、線が無くなってしまいます。";
    if (g.kind === "line") {
      // 向きが反転した線（内側へずらしすぎ）
      const src = sk.entities.find((x) => x.id === g.src) as SkLine;
      const seg = ch.segs.find((s) => s.id === g.src)!;
      let a = xy(sk, src.p1), b = xy(sk, src.p2);
      if (seg.rev) [a, b] = [b, a];
      const t0 = sub(b, a), t1 = sub(g.b, g.a);
      if (t0[0] * t1[0] + t0[1] * t1[1] < 0) return "距離が大きすぎて、形が裏返ってしまいます。もっと小さい距離にしてください。";
    }
  }
  return out;
}

/** 線・円（円弧）の延長どうしの交点 */
function carrierIntersect(g1: OffGeo, g2: OffGeo): P[] {
  const asLine = (g: OffGeo) => (g.kind === "line" ? { a: g.a, b: g.b } : null);
  const asCirc = (g: OffGeo) => (g.kind === "arc" || g.kind === "circle" ? { c: g.c, r: g.r } : null);
  const L1 = asLine(g1), L2 = asLine(g2), C1 = asCirc(g1), C2 = asCirc(g2);
  if (L1 && L2) {
    const d1 = sub(L1.b, L1.a), d2 = sub(L2.b, L2.a);
    const den = crossP(d1, d2);
    if (Math.abs(den) < 1e-12) return [];
    const t = crossP(sub(L2.a, L1.a), d2) / den;
    return [add(L1.a, mul(d1, t))];
  }
  const L = L1 ?? L2, C = C1 ?? C2;
  if (L && C && (L1 ? C2 : C1)) {
    const d = sub(L.b, L.a), f = sub(L.a, C.c);
    const A = d[0] * d[0] + d[1] * d[1], B = 2 * (f[0] * d[0] + f[1] * d[1]), Cq = f[0] * f[0] + f[1] * f[1] - C.r * C.r;
    const disc = B * B - 4 * A * Cq;
    if (disc < 0) return [];
    const sq = Math.sqrt(disc);
    return [(-B - sq) / (2 * A), (-B + sq) / (2 * A)].map((t) => add(L.a, mul(d, t)));
  }
  if (C1 && C2) {
    const dd = len(sub(C2.c, C1.c));
    if (dd < EPS || dd > C1.r + C2.r || dd < Math.abs(C1.r - C2.r)) return [];
    const a = (C1.r * C1.r - C2.r * C2.r + dd * dd) / (2 * dd);
    const hh = Math.sqrt(Math.max(0, C1.r * C1.r - a * a));
    const u = unit(sub(C2.c, C1.c));
    const m = add(C1.c, mul(u, a));
    return [add(m, mul([-u[1], u[0]], hh)), add(m, mul([u[1], -u[0]], hh))];
  }
  return [];
}

/** マウス位置がチェーンのどちら側にあるか（左 +1 / 右 -1）と距離 */
export function sideOf(sk: SketchData, ch: Chain, m: P): { side: number; dist: number } {
  if (ch.circle) {
    const e = sk.entities.find((x) => x.id === ch.circle) as Extract<SkEntity, { type: "circle" }>;
    const dc = len(sub(m, xy(sk, e.c)));
    return { side: dc < e.r ? 1 : -1, dist: Math.abs(dc - e.r) };
  }
  // ずらした図形の折れ線で一番近い区間を探し、その向きに対する左右で判定
  const res = offsetGeometry(sk, ch, 0);
  if (typeof res === "string") return { side: 1, dist: 0 };
  let best = { side: 1, dist: Infinity };
  for (const g of res) {
    const poly = offPoly(g);
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i], b = poly[i + 1];
      const ab = sub(b, a);
      const t = Math.max(0, Math.min(1, ((m[0] - a[0]) * ab[0] + (m[1] - a[1]) * ab[1]) / (ab[0] * ab[0] + ab[1] * ab[1] || 1)));
      const q = add(a, mul(ab, t));
      const dd = len(sub(m, q));
      if (dd < best.dist) best = { side: crossP(ab, sub(m, a)) >= 0 ? 1 : -1, dist: dd };
    }
  }
  return best;
}

/** オフセット図形の折れ線（表示用） */
export function offPoly(g: OffGeo, n = 48): P[] {
  if (g.kind === "line") return [g.a, g.b];
  if (g.kind === "spline") {
    const zs = splineBeziers(g.pts);
    const out: P[] = [];
    zs.forEach((z, i) => {
      for (let k = i ? 1 : 0; k <= 12; k++) {
        const t = k / 12, u = 1 - t;
        out.push([u * u * u * z.a[0] + 3 * u * u * t * z.c1[0] + 3 * u * t * t * z.c2[0] + t * t * t * z.b[0], u * u * u * z.a[1] + 3 * u * u * t * z.c1[1] + 3 * u * t * t * z.c2[1] + t * t * t * z.b[1]]);
      }
    });
    return out;
  }
  if (g.kind === "circle") return Array.from({ length: n + 1 }, (_, i) => add(g.c, [g.r * Math.cos((i / n) * 2 * Math.PI), g.r * Math.sin((i / n) * 2 * Math.PI)]));
  const a0 = Math.atan2(g.a[1] - g.c[1], g.a[0] - g.c[0]);
  let a1 = Math.atan2(g.b[1] - g.c[1], g.b[0] - g.c[0]);
  if (g.ccw) while (a1 <= a0) a1 += 2 * Math.PI;
  else while (a1 >= a0) a1 -= 2 * Math.PI;
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a0 + ((a1 - a0) * i) / n;
    return add(g.c, [g.r * Math.cos(t), g.r * Math.sin(t)]);
  });
}

/** オフセットした図形をスケッチに追加する。線は元の線と平行、円弧は元と同じ中心を使う */
/** 2 つの要素（線と円弧、円弧と円弧）が、つながった点でなめらかに（正接で）つながっているか */
function geomTangent(sk: SketchData, a: SkEntity, b: SkEntity): boolean {
  const ea = ends(sk, a), eb = ends(sk, b);
  if (!ea || !eb) return false;
  const q = ea.find((p) => eb.some((r) => near(p, r, 1e-6)));
  if (!q) return false;
  const dirOf = (e: SkEntity): P | null => {
    if (e.type === "line") return unit(sub(xy(sk, e.p2), xy(sk, e.p1)));
    if (e.type === "arc") {
      const r = sub(q, xy(sk, e.c));
      return unit([-r[1], r[0]]); // 円弧の接線の向き（半径に直角）
    }
    return null;
  };
  if (a.type === "line" && b.type === "line") return false;
  const da = dirOf(a), db = dirOf(b);
  if (!da || !db) return false;
  return Math.abs(da[0] * db[1] - da[1] * db[0]) < 1e-6;
}

export function applyOffset(sk: SketchData, ch: Chain, d: number, asConstruction?: boolean): string | null {
  const geo = offsetGeometry(sk, ch, d);
  if (typeof geo === "string") return geo;
  // ふつうは元と同じ（作図線なら作図線）。モデルのエッジからのオフセットは、元が作図線でも実線にする
  const construction = asConstruction ?? !!sk.entities.find((e) => e.id === (ch.circle ?? ch.segs[0].id))?.construction;
  const made: string[] = [];
  // つなぎ目の点を共有する
  const ptAt = (p: P): string => {
    const hit = made.map((id) => sk.points.find((q) => q.id === id)!).find((q) => near([q.x, q.y], p, 1e-6));
    if (hit) return hit.id;
    const np = addPoint(sk, p[0], p[1]);
    made.push(np.id);
    return np.id;
  };
  // 形を決める拘束の候補。あとで 1 つずつ付けてみて、矛盾（過剰定義）になるものは外す
  const cands: { type: SkConstraint["type"]; refs: string[]; value?: number; labelPos?: [number, number] }[] = [];
  const dist = Math.round(Math.abs(d) * 1e6) / 1e6;
  /** 元の要素 id → オフセットで作った要素 id */
  const made2 = new Map<string, string>();
  const radii: typeof cands = [];
  const tangents = sk.constraints.filter((k) => k.type === "tangent");
  for (const g of geo) {
    if (g.kind === "circle") {
      const c = addCircle(sk, g.center, g.r, construction);
      // 円：半径（元の半径 ∓ オフセット距離）
      radii.push({ type: "radius", refs: [c.id], value: Math.round(g.r * 1e6) / 1e6, labelPos: [g.c[0] + g.r * 0.7 + 3, g.c[1] + g.r * 0.7 + 3] });
    } else if (g.kind === "line") {
      const l = addLine(sk, ptAt(g.a), ptAt(g.b), construction);
      made2.set(g.src, l.id);
      // 線：元の線と平行で、元の線から「オフセット距離」だけ離れている
      cands.push({ type: "parallel", refs: [g.src, l.id] });
      const src = sk.entities.find((x) => x.id === g.src) as SkLine;
      const sm = mul(add(xy(sk, src.p1), xy(sk, src.p2)), 0.5);
      const om = mul(add(g.a, g.b), 0.5);
      cands.push({ type: "distance", refs: [l.p1, g.src], value: dist, labelPos: mul(add(sm, om), 0.5) });
    } else if (g.kind === "arc") {
      const a = ptAt(g.a), b = ptAt(g.b);
      const arc = addArc(sk, g.center, g.ccw ? a : b, g.ccw ? b : a);
      if (construction) arc.construction = true;
      made2.set(g.src, arc.id);
      radii.push({ type: "radius", refs: [arc.id], value: Math.round(g.r * 1e6) / 1e6, labelPos: add(g.c, mul(unit(sub(mul(add(g.a, g.b), 0.5), g.c)), g.r + 4)) });
    } else {
      addSpline(sk, g.pts.map((p, i) => (i === 0 || i === g.pts.length - 1 ? ptAt(p) : p)), construction);
    }
  }
  // 元で正接だった（フィレットなど）ところは、オフセットした側も正接にする。
  // 半径の寸法だけだと、円弧と線が 1 点で接する所で式が重なり（重根）、自由度を正しく決められないため
  for (const t of tangents) if (t.refs.every((r) => made2.has(r))) cands.push({ type: "tangent", refs: t.refs.map((r) => made2.get(r)!) });
  // 拘束がなくても、形の上で正接につながっているところ（モデルのエッジを写した縁など）も、オフセットした側を正接にする
  const segIds = ch.segs.map((x) => x.id);
  for (let i = 0; i < segIds.length; i++) {
    if (!ch.closed && i === segIds.length - 1) break;
    const a = segIds[i], b = segIds[(i + 1) % segIds.length];
    if (a === b || !made2.has(a) || !made2.has(b)) continue;
    const ea = sk.entities.find((e) => e.id === a), eb = sk.entities.find((e) => e.id === b);
    if (!ea || !eb || !geomTangent(sk, ea, eb)) continue;
    const refs = [made2.get(a)!, made2.get(b)!];
    if (!cands.some((c) => c.type === "tangent" && c.refs.every((r) => refs.includes(r)))) cands.push({ type: "tangent", refs });
  }
  // 半径は最後に（正接などで決まっていれば、付けると矛盾するので外れる）
  cands.push(...radii);
  for (const c of cands) {
    const k = addConstraint(sk, c.type, c.refs, c.value, c.labelPos ? { labelPos: c.labelPos } : undefined);
    if (solveSketch(structuredClone(sk)).status === "over") sk.constraints = sk.constraints.filter((x) => x.id !== k.id);
  }
  return null;
}

// =====================================================================
// エンティティ変換：モデルのエッジをスケッチ平面に投影して、線・円・円弧・スプラインにする
// =====================================================================

export function projectToPlane(plane: PlaneDef, p: Vec3): P {
  const { origin: o, xDir: x, normal: n } = plane;
  const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  const d: Vec3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  return [d[0] * x[0] + d[1] * x[1] + d[2] * x[2], d[0] * y[0] + d[1] * y[1] + d[2] * y[2]];
}

/** モデルのエッジ 1 本をスケッチに変換する（点は固定）。成功なら null */
export function convertEdge(sk: SketchData, plane: PlaneDef, edge: EdgeInfo): string | null {
  const P2 = (v: Vec3) => projectToPlane(plane, v);
  // 既存の点（前に変換したエッジの端など）と重なれば共有して、輪郭がつながるようにする
  const pointAt = (p: P): string => {
    const hit = sk.points.find((q) => near([q.x, q.y], p, 1e-5));
    if (hit) return hit.id;
    return addPoint(sk, p[0], p[1]).id;
  };
  const fix = (id: string) => {
    if (id === ORIGIN_ID || sk.constraints.some((c) => c.type === "fix" && c.refs[0] === id)) return;
    const p = sk.points.find((q) => q.id === id)!;
    addConstraint(sk, "fix", [id], undefined, { at: [p.x, p.y] });
  };
  const a = P2(edge.a), b = P2(edge.b);
  if (edge.type === "LINE") {
    if (near(a, b, 1e-6)) return "スケッチ平面に垂直なエッジは、点になってしまうので変換できません。";
    const l = addLine(sk, pointAt(a), pointAt(b));
    fix(l.p1);
    fix(l.p2);
    return null;
  }
  const n = plane.normal;
  const ci = edge.circle;
  if (ci && Math.abs(ci.normal[0] * n[0] + ci.normal[1] * n[1] + ci.normal[2] * n[2]) > 0.9999) {
    const c = P2(ci.center);
    if (near(a, b, 1e-6)) {
      const e = addCircle(sk, pointAt(c), ci.r);
      fix(e.c);
      addConstraint(sk, "fix", [e.id], ci.r);
      return null;
    }
    const m = P2(edge.mid);
    // 中点が反時計回りの途中にあるかで、円弧の向きを決める
    const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const ccw = norm(ang(m) - ang(a)) < norm(ang(b) - ang(a));
    const pa = pointAt(a), pb = pointAt(b);
    const arc = addArc(sk, pointAt(c), ccw ? pa : pb, ccw ? pb : pa);
    [arc.c, arc.p1, arc.p2].forEach(fix);
    return null;
  }
  // その他の曲線（斜めの円・楕円・自由曲線）→ 通る点からスプラインにする
  const ps = (edge.samples ?? [edge.a, edge.mid, edge.b]).map(P2);
  const uniq: P[] = [];
  for (const p of ps) if (!uniq.length || !near(uniq[uniq.length - 1], p, 1e-4)) uniq.push(p);
  if (uniq.length < 2) return "このエッジはスケッチ平面に投影すると点になるため、変換できません。";
  const closed = near(uniq[0], uniq[uniq.length - 1], 1e-4);
  const ids = uniq.map((p, i) => (i === 0 || i === uniq.length - 1 ? pointAt(p) : addPoint(sk, p[0], p[1]).id));
  if (closed) {
    // 1本のスプラインで輪にすると始点と終点が同じになり輪郭にならないので、2本に分ける
    ids[ids.length - 1] = ids[0];
    if (ids.length < 5) return "このエッジは点が少なすぎて変換できません。";
    const h = Math.floor(ids.length / 2);
    addSpline(sk, ids.slice(0, h + 1));
    addSpline(sk, ids.slice(h));
  } else addSpline(sk, ids);
  [...new Set(ids)].forEach(fix);
  return null;
}
