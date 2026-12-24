// フィーチャーリストからソリッドを構築する（OpenCascade / replicad）。
// Worker からも Node のテストからも使えるよう、DOM に依存しない。
import * as R from "replicad";
import type {
  AxisRef,
  BodyOp,
  BuildResult,
  CadDocument,
  DrawingResult,
  EdgeInfo,
  EdgeRef,
  ExtrudeFeature,
  FaceInfo,
  FaceRef,
  Feature,
  FeatureStatus,
  GearFeature,
  HoleFeature,
  MeasureRef,
  MeasureResult,
  PlaneDef,
  RevolveFeature,
  SectionSpec,
  SketchFeature,
  Vec3,
  DrawingView,
} from "../model/types";
import { arcGeom, findLoops, selectRegions, type Loop } from "../sketch/profiles";
import { linkSketchPlanes, refPlaneDef, syncSketchPlanes } from "./refplane";
import { reverseBezier, splineBeziers } from "../sketch/spline";
import { entityPointIds } from "../sketch/ops";
import { gearProblem, gearProfile } from "./gear";
import { STL_MAX_TRIANGLES, stlTriangleCount } from "./stlinfo";
import type { DxfEnt } from "../model/dxf";
import type { Appearance, FlangeFeature, MoveFeature, SplitFeature, ThreadFeature, ThreadInfo } from "../model/types";
import { METRIC_THREADS, threadSizeFor } from "../model/threads";

type Shape3D = R.Shape3D;

const v3 = (v: R.Vector): Vec3 => [v.x, v.y, v.z];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export function makePlane(p: PlaneDef): R.Plane {
  return new R.Plane(p.origin, p.xDir, p.normal);
}

function loopDrawing(l: Loop): R.Drawing {
  if (l.circle) return R.drawCircle(l.circle.r).translate(l.circle.c[0], l.circle.c[1]);
  const segs = l.segments;
  const pen = R.draw(segs[0].a);
  segs.forEach((s, i) => {
    const end = i === segs.length - 1 ? null : s.b;
    if (s.kind === "line") {
      if (end) pen.lineTo(end);
    } else if (s.kind === "bezier") {
      s.list.forEach((z, k) => pen.cubicBezierCurveTo(k === s.list.length - 1 && !end ? segs[0].a : z.b, z.c1, z.c2));
    } else {
      pen.threePointsArcTo(end ?? segs[0].a, s.mid);
    }
  });
  return pen.close();
}

/** スケッチの閉じた輪郭から面（Drawing）を作る */
export function sketchDrawing(f: SketchFeature, pts?: [number, number][] | null): R.Drawing | null {
  const loops = findLoops(f.sketch);
  const regs = selectRegions(loops, pts);
  if (regs.length === 0) {
    if (pts && loops.length) throw new Error("選んだ領域が見つかりません。スケッチを直したときは、押し出しの「領域」を選び直してください。");
    return null;
  }
  let result: R.Drawing | null = null;
  const parts: R.Drawing[] = [];
  for (const reg of regs) {
    let d = loopDrawing(loops[reg.outer]);
    for (const h of reg.holes) d = d.cut(loopDrawing(loops[h]));
    parts.push(d);
    result = result ? result.fuse(d) : d;
  }
  // 平面のままの合体は、図形が接している（四角の辺と同じ幅の円など）と、エラーを出さずに片方を落とすことがある。
  // 領域は線で区切られた別々の部分（重ならない）なので、合わせた形の面積は領域の面積の和になるはず。
  // 足りなければ失敗とみなす（呼び出し側は、領域ごとに立体を作ってから合わせる）
  if (result && parts.length > 1) {
    const whole = drawingArea(result);
    const sum = parts.reduce((a, d) => a + drawingArea(d), 0);
    if (!(whole >= sum * (1 - 1e-6) - 1e-9)) throw new Error("重なった図形を合わせられませんでした。図形どうしが接している所を少しずらしてください。");
  }
  return result;
}

/** 平面の形の面積（mm²） */
function drawingArea(dr: R.Drawing): number {
  const s = dr.sketchOnPlane("XY") as R.Sketch | R.Sketches;
  const list = s instanceof R.Sketches ? s.sketches : [s];
  return list.reduce((a, x) => a + R.measureArea(x.face()), 0);
}

/** 領域ごとの形（穴は抜いてある）。重なった図形で、平面のままの合体が計算の誤差で失敗するときに使う */
function regionDrawings(f: SketchFeature, pts?: [number, number][] | null): R.Drawing[] {
  const loops = findLoops(f.sketch);
  return selectRegions(loops, pts).map((reg) => {
    let d = loopDrawing(loops[reg.outer]);
    for (const h of reg.holes) d = d.cut(loopDrawing(loops[h]));
    return d;
  });
}

/**
 * スケッチから立体を作る。ふつうは領域をまとめた 1 つの形から作る。
 * 重なった四角と円のように、領域が接していて平面のまま合体できないときは、領域ごとに立体を作ってから合体させる
 */
function solidFromSketch(sk: SketchFeature, pts: [number, number][] | null | undefined, make: (dr: R.Drawing) => Shape3D): Shape3D {
  let dr: R.Drawing | null;
  try {
    dr = sketchDrawing(sk, pts);
  } catch (e) {
    const parts = safe(() => regionDrawings(sk, pts), [] as R.Drawing[]);
    if (parts.length < 2) throw e;
    let out: Shape3D | null = null;
    for (const d of parts) {
      const s = make(d);
      out = out ? (out.fuse(s) as Shape3D) : s;
    }
    return safe(() => out!.simplify() as Shape3D, out!);
  }
  if (!dr) throw new Error("スケッチに閉じた輪郭（プロファイル）がありません。");
  return make(dr);
}

/** ロフト・スイープ用：1つだけの閉じた輪郭（断面） */
function singleProfile(f: SketchFeature, role: string): R.Sketch {
  const loops = findLoops(f.sketch).filter((l) => l.depth === 0);
  if (loops.length === 0) throw new Error(`「${f.name}」に閉じた輪郭がありません（${role}には閉じた断面が必要です）。`);
  if (loops.length > 1) throw new Error(`「${f.name}」に閉じた輪郭が複数あります。${role}の断面は1つにしてください。`);
  const sk = loopDrawing(loops[0]).sketchOnPlane(makePlane(f.plane));
  if (!(sk instanceof R.Sketch)) throw new Error(`「${f.name}」の断面を作れませんでした。`);
  return sk;
}

function toSolid(s: R.SketchInterface | R.Sketches, fn: (sk: any) => Shape3D): Shape3D {
  return fn(s);
}

function applyOp(body: Shape3D | null, tool: Shape3D, op: BodyOp): Shape3D {
  if (op === "cut") {
    if (!body) throw new Error("カットする対象のボディがありません。先に押し出しなどでボディを作ってください。");
    return body.cut(tool);
  }
  if (op === "intersect") {
    if (!body) throw new Error("共通部分をとる相手のボディがありません。");
    return body.intersect(tool);
  }
  if (!body) return tool;
  // 新規ボディ：既存ボディと結合せず、別ボディとしてまとめて持つ
  // makeCompound は渡した形を消してしまうので、写しを渡す（道具の形はあとでパターン・ミラーに使う）
  if (op === "new") return R.makeCompound([body, tool.clone()]) as Shape3D;
  return body.fuse(tool);
}

function extrudeTool(f: ExtrudeFeature, sk: SketchFeature, body: Shape3D | null): Shape3D {
  const plane = makePlane(sk.plane);
  let len = f.distance;
  const through = !!f.through && f.op === "cut" && !!body;
  if (through && body) {
    const bb = body.boundingBox;
    len = Math.hypot(bb.width, bb.height, bb.depth) * 2 + Math.hypot(...bb.center) * 2 + 10;
  }
  if (!(len > 0)) throw new Error("距離は 0 より大きい値にしてください。");
  const n = sk.plane.normal;
  let dir: Vec3 = n;
  let origin: Vec3 = [0, 0, 0];
  let total = len;
  if (f.direction === "reverse") dir = [-n[0], -n[1], -n[2]];
  if (f.direction === "symmetric") {
    // 両側に半分ずつ（全貫通なら両側に len ずつ）
    const back = through ? len : len / 2;
    origin = [-n[0] * back, -n[1] * back, -n[2] * back];
    total = through ? len * 2 : len;
  }
  if (f.upTo && !through) {
    const dr = sketchDrawing(sk, f.regions);
    if (!dr) throw new Error("スケッチに閉じた輪郭（プロファイル）がありません。");
    return extrudeUpTo(f, sk, dr, body);
  }
  let tool = solidFromSketch(sk, f.regions, (dr) => toSolid(dr.sketchOnPlane(plane), (s) => s.extrude(total, { extrusionDirection: dir })));
  if (origin.some((v) => v !== 0)) tool = tool.translate(origin);
  return tool;
}

/**
 * 面まで押し出す。
 * - 止める面がスケッチと平行：ちょうどその面の高さまで（向きは面のある側）
 * - 斜めの面：面を越えるまで長く押し出してから、その面で切り落とす
 */
function extrudeUpTo(f: ExtrudeFeature, sk: SketchFeature, dr: R.Drawing, body: Shape3D | null): Shape3D {
  // 止める面：前に選んだ面を、いまのボディの中から探し直す（形が変わっても付いていく）
  let to = f.upTo!.plane;
  if (f.upTo!.face && body) {
    const [face] = pickFaces(body, [f.upTo!.face]);
    const n = face ? faceNormal(face) : undefined;
    if (face && n) to = { ...to, origin: v3(face.center), normal: n };
  }
  const sn = norm(sk.plane.normal), tn = norm(to.normal);
  const cos = dot(sn, tn);
  if (Math.abs(cos) < 0.02) throw new Error("スケッチ平面と直角の面までは、押し出せません。別の面を選んでください。");
  // スケッチの形の真ん中（3D）
  const bb2 = dr.boundingBox;
  const c2 = bb2.center as unknown as [number, number];
  const x = sk.plane.xDir, y = cross(sk.plane.normal, x), o = sk.plane.origin;
  const pc: Vec3 = [o[0] + x[0] * c2[0] + y[0] * c2[1], o[1] + x[1] * c2[0] + y[1] * c2[1], o[2] + x[2] * c2[0] + y[2] * c2[1]];
  // スケッチの法線にそって、形の真ん中から止める面までの距離（符号つき）
  const t = dot(sub(to.origin, pc), tn) / cos;
  if (Math.abs(t) < 1e-6) throw new Error("止める面が、スケッチと同じ高さにあります。別の面を選んでください。");
  const dir: Vec3 = t > 0 ? sn : scale(sn, -1);
  const plane = makePlane(sk.plane);
  if (Math.abs(cos) > 1 - 1e-9) return toSolid(dr.sketchOnPlane(plane), (s) => s.extrude(Math.abs(t), { extrusionDirection: dir }));
  // 斜めの面：形の大きさぶん余分に伸ばしてから、面の向こう側を切り落とす
  const extra = Math.hypot(bb2.width, bb2.height) * (Math.sqrt(1 - cos * cos) / Math.abs(cos) + 1) + 10;
  const long = toSolid(dr.sketchOnPlane(plane), (s) => s.extrude(Math.abs(t) + extra, { extrusionDirection: dir }));
  // スケッチの側（形の真ん中のある側）を残す
  const keep = dot(sub(pc, to.origin), tn) > 0 ? "front" : "back";
  const xd = Math.abs(tn[0]) < 0.9 ? norm(cross(tn, [1, 0, 0])) : norm(cross(tn, [0, 1, 0]));
  return splitBody(long, { id: "", name: "", type: "split", plane: { label: "", origin: to.origin, xDir: xd, normal: tn }, keep });
}

function revolveTool(f: RevolveFeature, sk: SketchFeature): Shape3D {
  const plane = makePlane(sk.plane);
  let a2: [number, number], b2: [number, number];
  if (f.axis === "X") {
    a2 = [0, 0];
    b2 = [1, 0];
  } else if (f.axis === "Y") {
    a2 = [0, 0];
    b2 = [0, 1];
  } else {
    const line = sk.sketch.entities.find((e) => e.id === f.axis);
    if (!line || line.type !== "line") throw new Error("回転軸が見つかりません。スケッチ内の線（中心線）を選んでください。");
    const p1 = sk.sketch.points.find((p) => p.id === line.p1)!;
    const p2 = sk.sketch.points.find((p) => p.id === line.p2)!;
    a2 = [p1.x, p1.y];
    b2 = [p2.x, p2.y];
  }
  const A = plane.toWorldCoords(a2);
  const B = plane.toWorldCoords(b2);
  const dir: Vec3 = [B.x - A.x, B.y - A.y, B.z - A.z];
  if (!(f.angle > 0 && f.angle <= 360)) throw new Error("角度は 0〜360° の範囲にしてください。");
  return solidFromSketch(sk, f.regions, (dr) => toSolid(dr.sketchOnPlane(plane), (s) => s.revolve(dir, { origin: v3(A), angle: f.angle })));
}

/** スケッチ内の線・円弧をつないで、スイープのパス（3D ワイヤー）を作る */
function sketchPath(f: SketchFeature): R.Wire {
  const plane = makePlane(f.plane);
  const pts = new Map(f.sketch.points.map((p) => [p.id, p]));
  const W = (x: number, y: number): Vec3 => v3(plane.toWorldCoords([x, y]));
  type Seg = { a: string; b: string; edge: (rev: boolean) => R.Edge[] };
  const key = (x: number, y: number) => `${x.toFixed(5)},${y.toFixed(5)}`;
  const segs: Seg[] = [];
  for (const e of f.sketch.entities) {
    if (e.construction) continue;
    if (e.type === "line") {
      const p = pts.get(e.p1)!, q = pts.get(e.p2)!;
      segs.push({ a: key(p.x, p.y), b: key(q.x, q.y), edge: (rev) => [rev ? R.makeLine(W(q.x, q.y), W(p.x, p.y)) : R.makeLine(W(p.x, p.y), W(q.x, q.y))] });
    } else if (e.type === "arc") {
      const g = arcGeom(e, pts);
      segs.push({
        a: key(g.start[0], g.start[1]),
        b: key(g.end[0], g.end[1]),
        edge: (rev) => [rev ? R.makeThreePointArc(W(...g.end), W(...g.mid), W(...g.start)) : R.makeThreePointArc(W(...g.start), W(...g.mid), W(...g.end))],
      });
    } else if (e.type === "spline") {
      const ps = e.pts.map((id) => pts.get(id)!);
      if (ps.length < 2) continue;
      const list = splineBeziers(ps.map((p) => [p.x, p.y] as [number, number]));
      const s0 = ps[0], s1 = ps[ps.length - 1];
      segs.push({
        a: key(s0.x, s0.y),
        b: key(s1.x, s1.y),
        edge: (rev) => {
          const zs = rev ? list.map(reverseBezier).reverse() : list;
          return zs.map((z) => R.makeBezierCurve([W(...z.a), W(...z.c1), W(...z.c2), W(...z.b)]));
        },
      });
    }
  }
  if (!segs.length) throw new Error(`「${f.name}」にパスになる線や円弧がありません。`);
  // 端点（1本だけにつながる点）から順にたどる
  const deg = new Map<string, number>();
  for (const s of segs) for (const k of [s.a, s.b]) deg.set(k, (deg.get(k) ?? 0) + 1);
  if ([...deg.values()].some((d) => d > 2)) throw new Error("パスが枝分かれしています。スイープのパスは一筆書きでつながった線にしてください。");
  let cur = [...deg.entries()].find(([, d]) => d === 1)?.[0] ?? segs[0].a;
  const used = new Set<number>();
  const edges: R.Edge[] = [];
  while (used.size < segs.length) {
    const i = segs.findIndex((s, j) => !used.has(j) && (s.a === cur || s.b === cur));
    if (i < 0) throw new Error("パスが途切れています。線の端点どうしをつなげてください。");
    used.add(i);
    const s = segs[i];
    const rev = s.b === cur;
    edges.push(...s.edge(rev));
    cur = rev ? s.a : s.b;
  }
  return R.assembleWire(edges);
}

/**
 * 参照エッジを、再構築後の形状から探す（いわゆる「トポロジー名前付け問題」への簡易対策）。
 * 1. 端点・中点が一致するエッジ
 * 2. 端点の片方が一致し、向きが平行なエッジ（押し出し量の変更などで伸び縮みした場合）
 * 3. 向きが平行で中点が最も近いエッジ（モデルの大きさに対して近ければ）
 */
function pickEdges(body: Shape3D, refs: EdgeRef[]): R.Edge[] {
  const all = body.edges.map((e) => ({ e, a: v3(e.startPoint), b: v3(e.endPoint), mid: v3(e.pointAt(0.5)) }));
  const bb = body.boundingBox;
  const tolFar = Math.hypot(bb.width, bb.height, bb.depth) * 0.08;
  const parallel = (r: EdgeRef, c: { a: Vec3; b: Vec3 }) => {
    if (dist(r.a, r.b) < 1e-6 || dist(c.a, c.b) < 1e-6) return true; // 円など閉じたエッジ
    return Math.abs(dot(norm(sub(r.b, r.a)), norm(sub(c.b, c.a)))) > 0.999;
  };
  const out: R.Edge[] = [];
  for (const r of refs) {
    let best: (typeof all)[number] | null = null;
    let bestScore = Infinity;
    for (const c of all) {
      const exact = Math.min(dist(r.a, c.a) + dist(r.b, c.b), dist(r.a, c.b) + dist(r.b, c.a)) + dist(r.mid, c.mid);
      let score: number;
      if (exact < 1e-3) score = 0;
      else if (parallel(r, c)) {
        const shared = Math.min(dist(r.a, c.a), dist(r.a, c.b), dist(r.b, c.a), dist(r.b, c.b));
        score = shared < 1e-3 ? 1 + dist(r.mid, c.mid) * 1e-3 : 2 + dist(r.mid, c.mid);
        if (score >= 2 && dist(r.mid, c.mid) > tolFar) continue;
      } else continue;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (best && !out.some((x) => x.isSame(best!.e))) out.push(best.e);
  }
  return out;
}

function faceNormal(f: R.Face): Vec3 | undefined {
  if (f.geomType !== "PLANE") return undefined;
  return v3(f.normalAt());
}

/**
 * 参照面を、再構築後の形状から探す。
 * 1. 中心が近く、向き（平面なら法線）が同じ面
 * 2. 見つからなければ、同じ向きの平面のうち「面に沿った向きのずれ」がいちばん小さい面。
 *    寸法を変えると、平らな面はたいてい法線の向きに動く（箱の高さ 35 → 23 で上の面が 12 mm 下がる など）ので、
 *    法線の向きの移動は大目に見る。ずれが同じくらいなら、法線の向きにも近いほうを選ぶ
 */
function pickFaces(body: Shape3D, refs: FaceRef[]): R.Face[] {
  const out: R.Face[] = [];
  const bb = body.boundingBox;
  const diag = Math.hypot(bb.width, bb.height, bb.depth);
  const tol = Math.max(0.5, diag * 0.05);
  const faces = body.faces.map((f) => ({ f, c: v3(f.center), n: faceNormal(f) }));
  for (const r of refs) {
    const hasN = !!r.normal && Math.hypot(...r.normal) > 0.5;
    let best: R.Face | null = null;
    let bd = Infinity;
    for (const { f, c, n } of faces) {
      let d = dist(c, r.center);
      // 平面なら法線の向きも合わせる
      if (n && hasN && dot(n, r.normal) < 0.99) d += 1000;
      if (d < bd) {
        bd = d;
        best = f;
      }
    }
    if (best && bd < tol) {
      out.push(best);
      continue;
    }
    // 2. 法線の向きに動いた平面を探す
    if (!hasN) continue;
    const rn = norm(r.normal);
    let best2: R.Face | null = null;
    let score2 = Infinity;
    for (const { f, c, n } of faces) {
      if (!n || dot(n, rn) < 0.99) continue;
      const d = sub(c, r.center);
      const along = dot(d, rn);
      const lateral = Math.hypot(...sub(d, scale(rn, along)));
      if (lateral > tol || Math.abs(along) > diag) continue;
      const s = lateral + Math.abs(along) * 1e-3;
      if (s < score2) {
        score2 = s;
        best2 = f;
      }
    }
    if (best2) out.push(best2);
  }
  return out;
}

/** 軸参照 → 原点と方向 */
function resolveAxis(body: Shape3D | null, a: AxisRef): { origin: Vec3; dir: Vec3 } {
  if (a.kind === "axis") return { origin: a.origin ?? [0, 0, 0], dir: a.axis === "X" ? [1, 0, 0] : a.axis === "Y" ? [0, 1, 0] : [0, 0, 1] };
  if (!body) throw new Error("ボディがありません。");
  const [e] = pickEdges(body, [a.edge]);
  if (!e) throw new Error("方向／軸に使うエッジが見つかりません。選び直してください。");
  if (e.geomType === "LINE") return { origin: v3(e.startPoint), dir: norm(sub(v3(e.endPoint), v3(e.startPoint))) };
  // 円・円弧：3点から中心と法線を求める（穴の中心軸など）
  const p1 = v3(e.pointAt(0)), p2 = v3(e.pointAt(0.33)), p3 = v3(e.pointAt(0.66));
  const n = norm(cross(sub(p2, p1), sub(p3, p1)));
  const a1 = sub(p2, p1), a2 = sub(p3, p1);
  const d = 2 * dot(cross(a1, a2), cross(a1, a2));
  if (d < 1e-12) throw new Error("このエッジからは軸を決められません。直線か円のエッジを選んでください。");
  const t = scale(cross(a2, cross(a1, a2)), dot(a1, a1));
  const u = scale(cross(cross(a1, a2), a1), dot(a2, a2));
  const c: Vec3 = [p1[0] + (t[0] + u[0]) / d, p1[1] + (t[1] + u[1]) / d, p1[2] + (t[2] + u[2]) / d];
  return { origin: c, dir: n };
}

// ---------------- 構築 ----------------

interface Ctx {
  sketches: Map<string, SketchFeature>;
  /** 形を作るフィーチャーの「ツール形状」と操作（パターン・ミラーで再利用） */
  /** フィーチャーごとの道具の形（パターン・ミラーの対象に使う）。パターン・ミラー自身はコピーした形の並び */
  tools: Map<string, { tool: Shape3D; op: BodyOp }[]>;
  body: Shape3D | null;
  /** 板金のフランジの記録（展開図に使う） */
  flanges: FlangeGeo[];
  /** ねじ山の記録（表示に使う） */
  threads?: ThreadInfo[];
}

export function buildModel(doc: CadDocument, upTo?: string, meshQuality = 1): BuildResult {
  const t0 = performance.now();
  // 参照平面の上のスケッチは、参照平面のいまの位置で作る（AI 連携やスクリプトで参照平面を変えたときも）
  linkSketchPlanes(doc);
  syncSketchPlanes(doc);
  const status: FeatureStatus[] = [];
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null, flanges: [] };
  let stop = false;
  for (const f of doc.features) {
    if (stop) {
      status.push({ id: f.id, ok: true, message: "ロールバック中（この位置より後は未計算）" });
      continue;
    }
    if (f.suppressed) {
      status.push({ id: f.id, ok: true, message: "抑制中" });
    } else {
      try {
        applyFeature(f, ctx);
        status.push({ id: f.id, ok: true });
      } catch (err) {
        status.push({ id: f.id, ok: false, message: humanizeError(err, f.type) });
      }
    }
    if (upTo && f.id === upTo) stop = true;
  }
  let mesh = null;
  let volume: number | undefined;
  if (ctx.body) {
    mesh = meshShape(ctx.body, meshQuality);
    volume = safe(() => R.measureVolume(ctx.body!), undefined);
  }
  return { mesh, status, volume, ms: performance.now() - t0, threads: ctx.threads ?? [] };
}

/** 各面がどのフィーチャーで作られたか。
 * 表示中のメッシュの面ごとの代表点 samples を受け取り、フィーチャーを順に適用しながら
 * 「その点がボディの表面に乗るようになった最後のフィーチャー」を持ち主とする（面 id → フィーチャー id） */
export function faceOwners(doc: CadDocument, samples: { faceId: number; p: Vec3 }[], upTo?: string): Record<number, string> {
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null, flanges: [] };
  const tol = 0.06; // メッシュの誤差（表示の許容差 0.02 の 2 回分）＋余裕
  let prevOn = samples.map(() => false);
  const owner: Record<number, string> = {};
  for (const f of doc.features) {
    if (!f.suppressed) {
      const before = ctx.body;
      try {
        applyFeature(f, ctx);
      } catch {
        /* エラーのフィーチャーは飛ばす */
      }
      if (ctx.body && ctx.body !== before) {
        const on = safe(() => pointsOnSurface(ctx.body!, samples.map((s) => s.p), tol), null);
        if (on) {
          on.forEach((v, i) => v && !prevOn[i] && (owner[samples[i].faceId] = f.id));
          prevOn = on;
        }
      }
    }
    if (upTo && f.id === upTo) break;
  }
  return owner;
}

/** 点がボディの表面（三角形分割）から tol 以内にあるか */
function pointsOnSurface(body: Shape3D, pts: Vec3[], tol: number): boolean[] {
  const m = body.mesh({ tolerance: 0.02, angularTolerance: 0.2 });
  const V = m.vertices, T = m.triangles;
  const res = pts.map(() => false);
  const left = new Set(pts.map((_, i) => i));
  for (let t = 0; t + 2 < T.length && left.size; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
    const minX = Math.min(V[a], V[b], V[c]) - tol, maxX = Math.max(V[a], V[b], V[c]) + tol;
    const minY = Math.min(V[a + 1], V[b + 1], V[c + 1]) - tol, maxY = Math.max(V[a + 1], V[b + 1], V[c + 1]) + tol;
    const minZ = Math.min(V[a + 2], V[b + 2], V[c + 2]) - tol, maxZ = Math.max(V[a + 2], V[b + 2], V[c + 2]) + tol;
    for (const i of left) {
      const p = pts[i];
      if (p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY || p[2] < minZ || p[2] > maxZ) continue;
      if (pointTriDist2(p, [V[a], V[a + 1], V[a + 2]], [V[b], V[b + 1], V[b + 2]], [V[c], V[c + 1], V[c + 2]]) <= tol * tol) {
        res[i] = true;
        left.delete(i);
      }
    }
  }
  return res;
}

/** 点と三角形の距離の 2 乗（Ericson の最近点） */
function pointTriDist2(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  let q: Vec3;
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) q = add(a, scale(ab, d1 / (d1 - d3)));
      else {
        const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) q = add(a, scale(ac, d2 / (d2 - d6)));
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) q = add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
            else {
              const den = 1 / (va + vb + vc);
              q = add(a, add(scale(ab, vb * den), scale(ac, vc * den)));
            }
          }
        }
      }
    }
  }
  const d = sub(p, q);
  return dot(d, d);
}

/** 最終形状だけを作る（エクスポート・計測・図面用） */
/** 移動・コピー */
function moveBody(body: Shape3D, f: MoveFeature): Shape3D {
  const [tx, ty, tz] = f.translate;
  const [rx, ry, rz] = f.rotate;
  for (const v of [tx, ty, tz, rx, ry, rz]) if (!Number.isFinite(v)) throw new Error("数を入れてください。");
  const count = f.copy ? Math.round(f.count) : 1;
  if (f.copy && !(count >= 1 && count <= 100)) throw new Error("コピーの数は 1〜100 にしてください。");
  if (!f.copy && !tx && !ty && !tz && !rx && !ry && !rz && !f.toFloor) throw new Error("ずらす量か、回す角度を入れてください。");
  const bb = body.boundingBox;
  const bc = bb.center as unknown as number[];
  const center: Vec3 = f.pivot === "origin" ? [0, 0, 0] : [bc[0], bc[1], bc[2]];
  if (!center.every(Number.isFinite)) throw new Error("ボディの中心を求められませんでした。");
  // 1 回ぶんの動かし方：中心のまわりに X → Y → Z の順に回してから、ずらす
  const once = (s: Shape3D, c: Vec3): Shape3D => {
    let r = s;
    if (rx) r = r.rotate(rx, c, [1, 0, 0]) as Shape3D;
    if (ry) r = r.rotate(ry, c, [0, 1, 0]) as Shape3D;
    if (rz) r = r.rotate(rz, c, [0, 0, 1]) as Shape3D;
    if (tx || ty || tz) r = r.translate([tx, ty, tz]) as Shape3D;
    return r;
  };
  let out: Shape3D;
  if (!f.copy) out = once(body.clone() as Shape3D, center);
  else {
    const parts: Shape3D[] = [body];
    let cur = body, c = center;
    for (let i = 0; i < count; i++) {
      cur = once(cur.clone() as Shape3D, c);
      c = [c[0] + tx, c[1] + ty, c[2] + tz];
      parts.push(cur);
    }
    // 別々のボディとしてまとめる（重なっていても結合しない）
    out = R.makeCompound(parts) as Shape3D;
  }
  if (f.toFloor) {
    const y0 = out.boundingBox.bounds[0][1];
    if (Math.abs(y0) > 1e-9) out = out.translate([0, -y0, 0]) as Shape3D;
  }
  return out;
}

function finalBody(doc: CadDocument): Shape3D | null {
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null, flanges: [] };
  for (const f of doc.features) {
    if (f.suppressed) continue;
    try {
      applyFeature(f, ctx);
    } catch {
      /* エラーのフィーチャーは飛ばす */
    }
  }
  return ctx.body;
}

const KERNEL_FAIL: Record<string, string> = {
  fillet: "フィレットを作れませんでした。半径が大きすぎるか、隣り合う面と干渉している可能性があります。半径を小さくしてみてください。",
  chamfer: "面取りを作れませんでした。距離が大きすぎる可能性があります。",
  shell: "シェルを作れませんでした。厚みが大きすぎるか、薄すぎる部分がある可能性があります。",
  extrude: "押し出しを計算できませんでした。スケッチの輪郭が自己交差していないか確認してください。",
  revolve: "回転を計算できませんでした。回転軸が輪郭を横切っていないか確認してください（軸は輪郭の辺上か外側に置きます）。",
  loft: "ロフトを作れませんでした。断面どうしが交差していないか、断面の頂点数や向きが極端に違わないか確認してください。",
  sweep: "スイープを作れませんでした。断面がパスの始点にあり、パスに対して垂直になっているか確認してください。また、パスの曲がりが断面に比べて急すぎないか確認してください。",
  linpattern: "直線パターンを作れませんでした。間隔や個数を見直してください。",
  circpattern: "円形パターンを作れませんでした。軸や個数を見直してください。",
  mirror: "ミラーを作れませんでした。ミラー平面を見直してください。",
  draft: "抜き勾配をつけられませんでした。角度が大きすぎるか、中立面と交わらない面を選んでいる可能性があります。中立面には、選んだ面と交わる（直角な）面を選んでください。",
  rib: "リブを作れませんでした。線の位置や厚みを見直してください。",
  gear: "歯車を作れませんでした。モジュール・歯数・ねじれ角を見直してください。",
};

function humanizeError(err: unknown, type: string): string {
  // OpenCascade 内部の例外（WebAssembly.Exception など）は利用者向けの文に置き換える
  // 日本語を含まない文（「This object has been deleted」など、ライブラリの英語のエラー）もそのまま見せない
  if (!(err instanceof Error) || /^\d+$/.test(err.message) || err.message === "" || /^Could not/.test(err.message) || !/[ぁ-んァ-ヶ一-龠]/.test(err.message)) {
    return KERNEL_FAIL[type] ?? "形状計算でエラーが発生しました。値を見直してください。";
  }
  return err.message;
}

function needSketch(ctx: Ctx, id: string, role = ""): SketchFeature {
  const sk = ctx.sketches.get(id);
  if (!sk) throw new Error(`参照している${role}スケッチが見つかりません（このフィーチャーより前にある必要があります）。`);
  return sk;
}

/** パターン・ミラーの対象（ツール形状）を集める */
function seedTools(ctx: Ctx, seeds: string[]): { tool: Shape3D; op: BodyOp }[] {
  const out: { tool: Shape3D; op: BodyOp }[] = [];
  for (const id of seeds) {
    const t = ctx.tools.get(id);
    if (!t) throw new Error("パターン化できるのは、押し出し・回転・ロフト・スイープ（およびそのカット）・パターン・ミラーです。対象のフィーチャーを見直してください。");
    out.push(...t);
  }
  return out;
}

/** 形状のコピーを、フィーチャー（ツール）単位またはボディ単位で適用
 * 注意：replicad の translate / rotate / mirror は元の形状を削除するので、変換関数側で clone() してから使う */
function applyCopies(ctx: Ctx, id: string, seeds: string[], transforms: ((s: Shape3D) => Shape3D)[]) {
  if (!ctx.body) throw new Error("ボディがありません。");
  // コピーした形は、このフィーチャーの道具として覚えておく（ミラーしたものを、さらにミラー・パターンできるように）
  const made: { tool: Shape3D; op: BodyOp }[] = [];
  if (seeds.length === 0) {
    // ボディ全体のコピー
    const base = ctx.body;
    let body = base;
    for (const t of transforms) {
      const c = t(base);
      made.push({ tool: c.clone() as Shape3D, op: "join" });
      body = body.fuse(c);
    }
    ctx.body = body;
  } else
    for (const s of seedTools(ctx, seeds)) {
      for (const t of transforms) {
        const c = t(s.tool);
        const op: BodyOp = s.op === "new" ? "join" : s.op;
        made.push({ tool: c.clone() as Shape3D, op });
        ctx.body = applyOp(ctx.body, c, op);
      }
    }
  ctx.tools.set(id, made);
}

// ---------- 参照平面 ----------
export { refPlaneDef };

// ---------- リブ ----------
function ribTool(f: { sketchId: string; thickness: number; flip?: boolean }, ctx: Ctx): Shape3D {
  const body = ctx.body;
  if (!body) throw new Error("リブを付けるボディがありません。");
  if (!(f.thickness > 0)) throw new Error("厚みは 0 より大きい値にしてください。");
  const sk = needSketch(ctx, f.sketchId, "リブの");
  const lines = sk.sketch.entities.filter((e) => e.type === "line" && !e.construction) as { p1: string; p2: string }[];
  if (!lines.length) throw new Error("リブのスケッチに線がありません。補強を入れたい位置に、ボディの面から面へ届く線を1本描いてください（閉じた形にする必要はありません）。");
  const plane = makePlane(sk.plane);
  const bb = body.boundingBox;
  const L = Math.hypot(bb.width, bb.height, bb.depth) * 2 + 10;
  const bodyBox = { min: bb.bounds[0] as Vec3, max: bb.bounds[1] as Vec3 };
  const P = (id: string) => sk.sketch.points.find((p) => p.id === id)!;
  let ribs: Shape3D | null = null;
  for (const ln of lines) {
    const a = P(ln.p1), b = P(ln.p2);
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const nrm: [number, number] = [-dy / len, dx / len]; // 線に垂直な向き（スケッチ平面内）
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const tryDir = (s: number): Shape3D | null => {
      const n2: [number, number] = [nrm[0] * s, nrm[1] * s];
      // 線から n2 の向きへ長く伸ばした帯（スケッチ平面の両側に厚みの半分ずつ）
      const poly = R.draw([a.x, a.y]).lineTo([b.x, b.y]).lineTo([b.x + n2[0] * L, b.y + n2[1] * L]).lineTo([a.x + n2[0] * L, a.y + n2[1] * L]).close();
      const slabPlane = makePlane({ ...sk.plane, origin: sub(sk.plane.origin, scale(norm(sk.plane.normal), f.thickness / 2)) });
      const slab = (poly.sketchOnPlane(slabPlane) as R.Sketch).extrude(f.thickness) as Shape3D;
      // ボディで切った残りのうち、線に接している部分がリブになる
      const rest = slab.cut(body.clone());
      const probe = v3(plane.toWorldCoords([mid.x + n2[0] * 0.01, mid.y + n2[1] * 0.01]));
      let piece: Shape3D | null = null;
      for (const s of R.iterTopo(rest.wrapped, "solid")) {
        const solid = R.cast(s) as Shape3D;
        const dist = new R.DistanceTool().distanceBetween(solid, R.makeVertex(probe));
        if (dist < 1e-3) piece = solid;
      }
      if (!piece) return null;
      // ボディの外まで抜けていたら、その向きは失敗（線の端が面に届いていない）
      const pb = piece.boundingBox.bounds;
      const tol = 1e-3;
      for (let i = 0; i < 3; i++) if (pb[0][i] < bodyBox.min[i] - tol || pb[1][i] > bodyBox.max[i] + tol) return null;
      return piece;
    };
    const order = f.flip ? [-1, 1] : [1, -1];
    let piece: Shape3D | null = null;
    for (const s of order) {
      piece = tryDir(s);
      if (piece) break;
    }
    if (!piece) throw new Error("リブで埋める範囲が見つかりません。線を、ボディの面と面のあいだ（たとえば壁と底板の角）に描いてください。線から片側へ伸ばしたときにボディに当たる位置にする必要があります。");
    ribs = ribs ? (ribs.fuse(piece) as Shape3D) : piece;
  }
  if (!ribs) throw new Error("リブを作れませんでした。");
  return ribs;
}

// ---------- 穴ウィザード ----------
/** 穴の位置（ワールド座標）と、穴をあける向き */
export function holePositions(f: HoleFeature, ctx: Ctx): { pts: Vec3[]; plane: PlaneDef } {
  let plane: PlaneDef;
  let pts2: [number, number][];
  if (f.sketchId) {
    const sk = needSketch(ctx, f.sketchId, "穴の位置の");
    plane = sk.plane;
    const used = new Set<string>();
    // 円の中心と、どの要素にも属さない点だけを穴の位置にする（スプラインの通過点や文字の基点は除く）
    for (const e of sk.sketch.entities) if (e.type !== "circle") entityPointIds(e).forEach((p) => used.add(p));
    const centers = sk.sketch.entities.filter((e) => e.type === "circle").map((e) => (e as { c: string }).c);
    const free = sk.sketch.points.filter((p) => !used.has(p.id) && !centers.includes(p.id) && p.id !== "o").map((p) => p.id);
    pts2 = [...new Set([...centers, ...free])].map((id) => {
      const p = sk.sketch.points.find((q) => q.id === id)!;
      return [p.x, p.y];
    });
    if (!pts2.length) throw new Error("位置のスケッチに点も円もありません。穴をあけたい場所に円か点を描いてください（円の大きさは関係ありません）。");
  } else {
    if (!f.plane || !f.points?.length) throw new Error("穴の位置がありません。穴をあけたい平らな面をクリックしてください。");
    plane = f.plane;
    pts2 = f.points;
  }
  const pl = makePlane(plane);
  return { pts: pts2.map((p) => v3(pl.toWorldCoords(p))), plane };
}

function holeTool(f: HoleFeature, ctx: Ctx): Shape3D {
  if (!(f.diameter > 0)) throw new Error("穴径は 0 より大きい値にしてください。");
  if (!f.through && !(f.depth > 0)) throw new Error("深さは 0 より大きい値にしてください。");
  const { pts, plane } = holePositions(f, ctx);
  const n = norm(plane.normal);
  const down: Vec3 = f.reverse ? n : scale(n, -1); // 穴をあける向き
  // 貫通の長さ：ボディの大きさから決める
  let through = 1000;
  if (ctx.body) {
    const bb = ctx.body.boundingBox;
    through = Math.hypot(bb.width, bb.height, bb.depth) * 2 + 10;
  }
  const r = f.diameter / 2;
  const depth = f.through ? through : f.depth;
  const e = 0.5; // 面より少し手前から削る（面と同じ高さの削り残しを防ぐ）
  // 断面（半径方向 x、深さ方向 y）。軸上から始めて、外形をたどり、軸に戻る
  const prof: [number, number][] = [[0, -e]];
  if (f.kind === "counterbore") {
    const cr = (f.cbDiameter ?? 0) / 2, cd = f.cbDepth ?? 0;
    if (!(cr > r)) throw new Error("ザグリ径は穴径より大きくしてください。");
    if (!(cd > 0)) throw new Error("ザグリ深さは 0 より大きくしてください。");
    if (!f.through && cd >= depth) throw new Error("ザグリ深さは穴の深さより浅くしてください。");
    prof.push([cr, -e], [cr, cd], [r, cd]);
  } else if (f.kind === "countersink") {
    const sr = (f.csDiameter ?? 0) / 2;
    const half = (((f.csAngle ?? 90) / 2) * Math.PI) / 180;
    if (!(sr > r)) throw new Error("皿の径は穴径より大きくしてください。");
    const coneDepth = (sr - r) / Math.tan(half);
    if (!f.through && coneDepth >= depth) throw new Error("皿の部分が穴の深さより深くなっています。皿の径を小さくするか、深さを大きくしてください。");
    prof.push([sr + e * Math.tan(half), -e], [r, coneDepth]);
  } else {
    prof.push([r, -e]);
  }
  prof.push([r, depth]);
  // 止まり穴はドリルの先端（118°）の円すいを付ける
  if (!f.through) prof.push([0, depth + r / Math.tan((59 * Math.PI) / 180)]);
  else prof.push([0, depth]);
  // 軸を含む平面に断面を描いて一周回す
  const ref: Vec3 = Math.abs(down[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(sub(ref, scale(down, dot(ref, down)))); // 半径方向
  const z = cross(u, down); // 断面の平面の法線（y 方向＝down になる）
  let tool: Shape3D | null = null;
  for (const p of pts) {
    const pl = new R.Plane(p, u, z);
    let d = R.draw(prof[0]);
    for (const q of prof.slice(1)) d = d.lineTo(q);
    const solid = (d.close().sketchOnPlane(pl) as R.Sketch).revolve(down, { origin: p }) as Shape3D;
    tool = tool ? (tool.fuse(solid) as Shape3D) : solid;
  }
  return tool!;
}

// ---------- STEP の読み込み（同じ内容は一度だけ解析してキャッシュ） ----------
const importCache = new Map<string, Shape3D>();
function hashText(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${s.length}:${(h >>> 0).toString(36)}`;
}
let importSeq = 0;
/** STEP を一部だけ読み込んだときの説明（ファイルの中身ごと） */
const stepNotes = new Map<string, string>();
/** STEP を読んだときの注意（一部だけ読み込んだなど）。なければ null */
export function stepNote(data: string): string | null {
  return stepNotes.get(hashText(data)) ?? null;
}
/** テスト用：まとめての変換が失敗したことにする（1：ルートごとの読み直しを試す、2：読み直しも失敗する） */
export const stepTest = { fail: 0 };

/** STEP の中のボディ（ソリッド）の一覧：番号・体積・外形の箱 */
export function stepBodies(data: string): { index: number; volume: number; min: Vec3; max: Vec3 }[] {
  const s = readStep(data);
  return [...R.iterTopo(s.wrapped, "solid")].map((w, index) => {
    const sol = R.cast(w) as Shape3D;
    const bb = sol.boundingBox.bounds as [Vec3, Vec3];
    return { index, volume: safe(() => R.measureVolume(sol), 0), min: bb[0], max: bb[1] };
  });
}

/** STEP の形から、番号 exclude のソリッドを除く */
function withoutBodies(s: Shape3D, exclude: number[]): Shape3D {
  const drop = new Set(exclude);
  const keep = [...R.iterTopo(s.wrapped, "solid")].map((w) => R.cast(w) as Shape3D).filter((_, i) => !drop.has(i));
  if (!keep.length) throw new Error("STEP のボディをすべて外しています。1 つ以上は残してください。");
  return keep.length === 1 ? keep[0] : (R.makeCompound(keep) as unknown as Shape3D);
}

/** STEP のテキストを形状に変換する */
export function readStep(data: string): Shape3D {
  const key = hashText(data);
  const hit = importCache.get(key);
  if (hit) return hit.clone() as Shape3D;
  const oc = R.getOC() as any;
  const name = `import_${++importSeq}.step`;
  oc.FS.writeFile(`/${name}`, data);
  const reader = new oc.STEPControl_Reader();
  let shape: Shape3D;
  try {
    const BAD = "STEP ファイルを読み込めませんでした。ファイルが壊れているか、STEP 形式ではない可能性があります。";
    const mb = Math.round((data.length / 1048576) * 10) / 10;
    const ocErr = (e: unknown) => (typeof e === "number" ? `OpenCascade の内部エラー ${e}` : String((e as Error)?.message ?? e));
    let st;
    try {
      st = reader.ReadFile(name);
    } catch (e) {
      throw new Error(`STEP ファイル（${mb} MB）を読む途中で失敗しました（${ocErr(e)}）。ファイルが大きすぎてメモリが足りないか、ファイルが壊れている可能性があります。`);
    }
    const done = oc.IFSelect_ReturnStatus?.IFSelect_RetDone;
    if (!st || (done !== undefined && st !== done)) throw new Error(BAD);
    try {
      if (stepTest.fail) throw new Error("テスト：まとめての変換に失敗");
      reader.TransferRoots();
    } catch (e) {
      // まとめて変換できないとき：部品のまとまり（ルート）ごとに変換して、読めた分だけ使う
      const why = ocErr(e);
      let got = 0, tried = 0;
      try {
        reader.ClearShapes?.();
        const n = reader.NbRootsForTransfer();
        for (let i = 1; i <= n; i++) {
          tried++;
          try {
            if (stepTest.fail < 2 && reader.TransferRoot(i)) got++;
          } catch {
            /* この部分は読めない */
          }
        }
      } catch {
        /* 読み直しもできなかった */
      }
      if (!reader.NbShapes())
        throw new Error(
          `STEP ファイル（${mb} MB）の形を変換する途中で失敗しました（${why}）。読めない形（壊れた面や、対応していない種類の形）が入っているか、メモリが足りない可能性があります。元の CAD で AP214 の STEP として保存し直すか、細かい部品（ケーブル・ねじ山など）を省いて書き出すと読めることがあります。`,
        );
      stepNotes.set(key, `まとめて変換できなかったので、部品のまとまりごとに読み込みました（${tried} 個のうち ${got} 個を読めました。読めなかった部分は表示されません）。`);
    }
    const one = reader.OneShape();
    if (!one || one.IsNull()) throw new Error(`${BAD}（ファイルの中に、形に変換できるものがありませんでした）`);
    const raw = R.cast(one) as Shape3D;
    // ソリッド（中身の詰まった立体）がなくても、面があれば表示用に使う（体積・重さは 0、干渉チェックの対象外）
    const solids = [...R.iterTopo(raw.wrapped, "solid")].length;
    const faces = solids ? 1 : [...R.iterTopo(raw.wrapped, "face")].length;
    if (solids === 0 && faces === 0) throw new Error("STEP ファイルに、ソリッド（中身の詰まった立体）も面も含まれていません（線や点だけのファイルです）。");
    shape = raw;
  } finally {
    try {
      oc.FS.unlink(`/${name}`);
    } catch {
      /* ignore */
    }
    reader.delete?.();
  }
  if (importCache.size > 8) importCache.clear();
  importCache.set(key, shape);
  return shape.clone() as Shape3D;
}

/** STL（base64）を形状に変換する。三角形を縫い合わせてソリッドにし、同じ平面の三角形は 1 つの面にまとめる */
export function readStl(base64: string): Shape3D {
  const key = "stl:" + hashText(base64);
  const hit = importCache.get(key);
  if (hit) return hit.clone() as Shape3D;
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const n = stlTriangleCount(bytes);
  if (n === 0) throw new Error("STL ファイルに三角形が見つかりませんでした。ファイルが壊れているか、STL 形式ではない可能性があります。");
  if (n > STL_MAX_TRIANGLES) throw new Error(`三角形が多すぎます（${n.toLocaleString()} 個、上限 ${STL_MAX_TRIANGLES.toLocaleString()} 個）。メッシュを間引いてから読み込んでください。`);
  const oc = R.getOC() as any;
  const name = `import_${++importSeq}.stl`;
  oc.FS.writeFile(`/${name}`, bytes);
  const gc: any[] = [];
  let shape: Shape3D;
  try {
    const reader = new oc.StlAPI_Reader();
    gc.push(reader);
    const shell = new oc.TopoDS_Shell();
    gc.push(shell);
    if (!reader.Read(shell, name)) throw new Error("STL ファイルを読み込めませんでした。ファイルが壊れている可能性があります。");
    // 読み込んだ直後はバラバラの三角形なので、辺を共有させて 1 つの殻（シェル）に縫い合わせる
    const sew = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
    gc.push(sew);
    sew.Add(shell);
    sew.Perform();
    // 相手のいない辺（すき間）があると中身の詰まった立体にならない
    const free = sew.NbFreeEdges?.() ?? 0;
    if (free > 0) throw new Error(`STL のメッシュが閉じていないため、中身の詰まった立体にできませんでした（すき間の辺が ${free} 本あります）。穴やすき間のないメッシュが必要です。`);
    const sewed = sew.SewedShape();
    // 同じ平面・同じ曲面の三角形をまとめる（平らな面を 1 枚の面として選べるように）
    const up = new oc.ShapeUpgrade_UnifySameDomain(sewed, true, true, false);
    gc.push(up);
    up.Build();
    const merged = up.Shape();
    const shells = [...R.iterTopo(merged, "shell")];
    if (!shells.length) throw new Error("STL から面を作れませんでした。");
    const mk = new oc.BRepBuilderAPI_MakeSolid();
    gc.push(mk);
    for (const s of shells) mk.Add(oc.TopoDS.Shell(s));
    let solid = R.cast(mk.Solid()) as Shape3D;
    // 三角形の向きが逆（内側向き）だと体積が負になるので向きを直す
    const vol = safe(() => R.measureVolume(solid), 0);
    if (vol < 0) {
      const rev = oc.TopoDS.Solid(solid.wrapped.Reversed());
      solid = R.cast(rev) as Shape3D;
    }
    if (!(Math.abs(vol) > 1e-9)) throw new Error("STL のメッシュが閉じていないため、中身の詰まった立体にできませんでした（穴やすき間のないメッシュが必要です）。");
    shape = solid;
  } finally {
    try {
      oc.FS.unlink(`/${name}`);
    } catch {
      /* ignore */
    }
    gc.forEach((o) => o.delete?.());
  }
  if (importCache.size > 8) importCache.clear();
  importCache.set(key, shape);
  return shape.clone() as Shape3D;
}

/** 歯車：歯形を平面の上で押し出す（はすば歯車はねじりながら押し出す） */
export function gearTool(f: GearFeature): Shape3D {
  const prob = gearProblem(f.module, f.teeth, f.pressureAngle, f.bore);
  if (prob) throw new Error(prob);
  if (!(f.width > 0)) throw new Error("歯幅は 0 より大きい値にしてください。");
  if (!(Math.abs(f.helix) < 45)) throw new Error("ねじれ角は 0〜45° の範囲にしてください（平歯車は 0）。");
  const segs = gearProfile(f.module, f.teeth, f.pressureAngle);
  let dr = loopDrawing({ segments: segs, poly: [], area: 0, depth: 0, parent: null });
  if (f.rotation) dr = dr.rotate(f.rotation, [0, 0]);
  const c = f.center ?? [0, 0];
  const o = makePlane(f.plane).toWorldCoords(c);
  const pl = new R.Plane([o.x, o.y, o.z], f.plane.xDir, f.plane.normal);
  const n = norm(f.plane.normal);
  const dir: Vec3 = f.reverse ? scale(n, -1) : n;
  const r = (f.module * f.teeth) / 2;
  // 歯幅 b のあいだに、ピッチ円上で b·tanβ だけ進む → 中心角 b·tanβ / r
  const twist = f.helix ? ((f.width * Math.tan((f.helix * Math.PI) / 180)) / r) * (180 / Math.PI) * (f.hand === "left" ? -1 : 1) * (f.reverse ? -1 : 1) : 0;
  let tool = dr.sketchOnPlane(pl).extrude(f.width, twist ? { extrusionDirection: dir, twistAngle: twist } : { extrusionDirection: dir }) as Shape3D;
  if (f.bore > 0) {
    const cyl = R.drawCircle(f.bore / 2).sketchOnPlane(pl).extrude(f.width, { extrusionDirection: dir }) as Shape3D;
    tool = tool.cut(cyl);
  }
  return tool;
}

function applyFeature(f: Feature, ctx: Ctx): void {
  const record = (tool: Shape3D, op: BodyOp) => {
    ctx.tools.set(f.id, [{ tool, op }]);
    ctx.body = applyOp(ctx.body, tool, op);
  };
  switch (f.type) {
    case "sketch":
      ctx.sketches.set(f.id, f);
      return;
    case "import":
      if (!f.data) throw new Error("読み込んだファイルの中身がありません。");
      if (f.format !== "stl" && f.exclude?.length) return record(withoutBodies(readStep(f.data), f.exclude), f.op);
      return record(f.format === "stl" ? readStl(f.data) : readStep(f.data), f.op);
    case "hole":
      if (!ctx.body) throw new Error("穴をあけるボディがありません。");
      return record(holeTool(f, ctx), "cut");
    case "gear":
      return record(gearTool(f), f.op);
    case "refplane":
      return; // 形は変えない（平面は UI 側で表示・利用する）
    case "rib":
      return record(ribTool(f, ctx), "join");
    case "flange":
      return record(flangeTool(f, ctx), "join");
    case "thread":
      applyThread(f, ctx);
      return;
    case "move": {
      if (!ctx.body) throw new Error("動かすボディがありません。先に形を作ってください。");
      ctx.body = moveBody(ctx.body, f);
      return;
    }
    case "split": {
      if (!ctx.body) throw new Error("分割するボディがありません。");
      ctx.body = splitBody(ctx.body, f);
      return;
    }
    case "draft": {
      const body = ctx.body;
      if (!body) throw new Error("ボディがありません。");
      const faces = pickFaces(body, f.faces);
      if (!faces.length) throw new Error("抜き勾配をつける面を1つ以上選んでください。");
      if (!(f.angle > 0 && f.angle < 45)) throw new Error("角度は 0〜45° の範囲にしてください。");
      ctx.body = body.draft(f.reverse ? -f.angle : f.angle, (finder) => finder.when((ff) => faces.some((x) => x.isSame(ff.element))), makePlane(f.neutral)) as Shape3D;
      return;
    }
    case "extrude":
      return record(extrudeTool(f, needSketch(ctx, f.sketchId), ctx.body), f.op);
    case "revolve":
      return record(revolveTool(f, needSketch(ctx, f.sketchId)), f.op);
    case "loft": {
      if (f.sketchIds.length < 2) throw new Error("ロフトには2つ以上の断面スケッチが必要です。");
      const profiles = f.sketchIds.map((id, i) => singleProfile(needSketch(ctx, id), `ロフト（断面${i + 1}）`));
      const [first, ...rest] = profiles;
      return record(first.loftWith(rest, { ruled: !!f.ruled }), f.op);
    }
    case "sweep": {
      const prof = singleProfile(needSketch(ctx, f.profileId, "断面の"), "スイープ");
      const path = sketchPath(needSketch(ctx, f.pathId, "パスの"));
      const tool = R.genericSweep(prof.wire, path, { frenet: true, transitionMode: "round" }, false) as Shape3D;
      return record(tool, f.op);
    }
    case "fillet":
    case "chamfer": {
      const body = ctx.body;
      if (!body) throw new Error("ボディがありません。");
      const edges = pickEdges(body, f.edges);
      // 面を選んだ場合はその面のエッジすべて
      for (const face of pickFaces(body, f.faces ?? [])) for (const e of face.edges) if (!edges.some((x) => x.isSame(e))) edges.push(e);
      if (edges.length === 0) throw new Error("対象のエッジや面が見つかりません（形状が変わった可能性があります）。編集して選び直してください。");
      const sel = (e: R.Edge) => edges.some((x) => x.isSame(e));
      if (f.type === "fillet") {
        if (!(f.radius > 0)) throw new Error("半径は 0 より大きい値にしてください。");
        ctx.body = body.fillet((e) => (sel(e) ? f.radius : null));
      } else {
        if (!(f.distance > 0)) throw new Error("距離は 0 より大きい値にしてください。");
        ctx.body = body.chamfer((e) => (sel(e) ? f.distance : null));
      }
      return;
    }
    case "shell": {
      const body = ctx.body;
      if (!body) throw new Error("ボディがありません。");
      const faces = pickFaces(body, f.faces);
      if (faces.length === 0) throw new Error("取り除く面を1つ以上選んでください。");
      if (!(f.thickness > 0)) throw new Error("厚みは 0 より大きい値にしてください。");
      // 厚みの向き（内側／外側）は符号だけでは決まらないので、外形の大きさで確かめる：
      // 内側なら外形の箱は変わらず、外側（outward）なら大きくなる
      const finder = (fd: R.FaceFinder) => fd.when((ff) => faces.some((x) => x.isSame(ff.element)));
      const diag = (s: Shape3D) => {
        const b = s.boundingBox;
        return Math.hypot(b.width, b.height, b.depth);
      };
      const d0 = diag(body);
      const want = (s: Shape3D) => (f.outward ? diag(s) > d0 + f.thickness * 0.5 : diag(s) < d0 + 1e-3);
      let res = body.shell(-f.thickness, finder);
      if (!want(res)) res = body.shell(f.thickness, finder);
      if (!want(res)) throw new Error("シェルの厚みの向きを決められませんでした。厚みを見直してください。");
      ctx.body = res;
      return;
    }
    case "linpattern": {
      if (!(f.count >= 2)) throw new Error("個数は 2 以上にしてください（元のフィーチャーも1個に数えます）。");
      if (!(f.spacing > 0)) throw new Error("間隔は 0 より大きい値にしてください。");
      const d1 = resolveAxis(ctx.body, f.dir).dir;
      const v1 = scale(d1, f.reverse ? -f.spacing : f.spacing);
      const n2 = f.dir2 ? Math.max(1, f.count2 ?? 1) : 1;
      const v2 = f.dir2 ? scale(resolveAxis(ctx.body, f.dir2).dir, (f.reverse2 ? -1 : 1) * (f.spacing2 ?? 10)) : ([0, 0, 0] as Vec3);
      const ts: ((s: Shape3D) => Shape3D)[] = [];
      for (let i = 0; i < f.count; i++)
        for (let j = 0; j < n2; j++) {
          if (i === 0 && j === 0) continue;
          const off: Vec3 = [v1[0] * i + v2[0] * j, v1[1] * i + v2[1] * j, v1[2] * i + v2[2] * j];
          ts.push((s) => s.clone().translate(off));
        }
      return applyCopies(ctx, f.id, f.seeds, ts);
    }
    case "circpattern": {
      if (!(f.count >= 2)) throw new Error("個数は 2 以上にしてください。");
      if (!(f.angle > 0 && f.angle <= 360)) throw new Error("角度は 0〜360° にしてください。");
      const ax = resolveAxis(ctx.body, f.axis);
      // 360° なら一周を等分、それ以外は最初と最後を含めて等分
      const step = f.angle >= 360 ? 360 / f.count : f.angle / (f.count - 1);
      const ts: ((s: Shape3D) => Shape3D)[] = [];
      for (let i = 1; i < f.count; i++) ts.push((s) => s.clone().rotate(step * i, ax.origin, ax.dir));
      return applyCopies(ctx, f.id, f.seeds, ts);
    }
    case "mirror": {
      const pl = makePlane(f.plane);
      return applyCopies(ctx, f.id, f.seeds, [(s) => s.clone().mirror(pl)]);
    }
  }
}

export function meshShape(body: Shape3D, quality = 1): BuildResult["mesh"] {
  const tol = 0.02 / quality;
  const m = body.mesh({ tolerance: tol, angularTolerance: 0.2 / quality });
  const e = body.meshEdges({ tolerance: tol, angularTolerance: 0.2 / quality });
  const faces: FaceInfo[] = body.faces.map((f) => ({
    id: f.hashCode,
    type: f.geomType,
    center: v3(f.center),
    normal: faceNormal(f),
    axis: f.geomType === "CYLINDRE" ? safe(() => cylAxis(f), undefined) : undefined,
    area: safe(() => R.measureArea(f), 0),
  }));
  const edges: EdgeInfo[] = body.edges.map((ed) => ({
    id: ed.hashCode,
    type: ed.geomType,
    a: v3(ed.startPoint),
    b: v3(ed.endPoint),
    mid: v3(ed.pointAt(0.5)),
    length: safe(() => R.measureLength(ed), 0),
    ...(ed.geomType === "LINE" ? {} : edgeCurve(ed)),
  }));
  return {
    vertices: Float32Array.from(m.vertices),
    normals: Float32Array.from(m.normals),
    triangles: Uint32Array.from(m.triangles),
    faceGroups: m.faceGroups,
    lines: Float32Array.from(e.lines),
    edgeGroups: e.edgeGroups,
    faces,
    edges,
  };
}

/** 直線以外のエッジの形：円なら中心・軸・半径、それ以外は曲線上の点（スケッチへのエンティティ変換用） */
function edgeCurve(ed: R.Edge): { circle?: { center: Vec3; normal: Vec3; r: number }; samples?: Vec3[] } {
  return safe<{ circle?: { center: Vec3; normal: Vec3; r: number }; samples?: Vec3[] }>(() => {
    const samples: Vec3[] = [];
    for (let i = 0; i <= 16; i++) samples.push(v3(ed.pointAt(i / 16)));
    if (ed.geomType !== "CIRCLE") return { samples };
    const p1 = v3(ed.pointAt(0)), p2 = v3(ed.pointAt(0.33)), p3 = v3(ed.pointAt(0.66));
    const a1 = sub(p2, p1), a2 = sub(p3, p1);
    const n = cross(a1, a2);
    const d = 2 * dot(n, n);
    if (d < 1e-12) return { samples };
    const t = scale(cross(a2, n), dot(a1, a1));
    const u = scale(cross(n, a1), dot(a2, a2));
    const c: Vec3 = [p1[0] + (t[0] + u[0]) / d, p1[1] + (t[1] + u[1]) / d, p1[2] + (t[2] + u[2]) / d];
    return { circle: { center: c, normal: norm(n), r: dist(c, p1) }, samples };
  }, {});
}

function safe<T>(fn: () => T, d: T): T {
  try {
    return fn();
  } catch {
    return d;
  }
}

/** 書き出しの色の既定（色を付けていない面） */
export const DEFAULT_FACE_COLOR = "#c3cad6";

/** 書き出し用のメッシュの、三角形ごとの色 */
export interface MeshColors {
  /** 使っている色（"#rrggbb"） */
  palette: string[];
  /** 三角形ごとの色の番号（palette の何番目か） */
  tri: number[];
}

/** 面ごとの色（面の hashCode → 色）。色を付けていなければ null */
function faceColorMap(body: Shape3D, ap: Appearance | undefined): Map<number, string> | null {
  if (!ap || (!ap.color && !ap.faces?.length)) return null;
  const out = new Map<number, string>();
  for (const fc of ap.faces ?? []) {
    const [f] = pickFaces(body, [fc.face]);
    if (f) out.set(f.hashCode, fc.color);
  }
  return out;
}

/**
 * 書き出し用の細かいメッシュ（OBJ・3MF・glTF）。
 * zUp：3D プリンター用。画面の上（Y）が、スライサーの上（Z）になるように回す（x, y, z）→（x, −z, y）
 */
export function exportMesh(doc: CadDocument, opts: { zUp?: boolean } = {}): { vertices: number[]; normals: number[]; triangles: number[]; colors?: MeshColors } | null {
  const body = finalBody(doc);
  if (!body) return null;
  const m = body.mesh({ tolerance: 0.01, angularTolerance: 0.1 });
  const vertices = Array.from(m.vertices), normals = Array.from(m.normals);
  if (opts.zUp)
    for (const a of [vertices, normals])
      for (let i = 0; i < a.length; i += 3) {
        const y = a[i + 1], z = a[i + 2];
        a[i + 1] = -z;
        a[i + 2] = y;
      }
  let colors: MeshColors | undefined;
  const fmap = faceColorMap(body, doc.appearance);
  if (fmap) {
    const base = doc.appearance?.color ?? DEFAULT_FACE_COLOR;
    const palette: string[] = [];
    const idx = (c: string) => {
      const k = palette.indexOf(c);
      return k >= 0 ? k : palette.push(c) - 1;
    };
    const tri = new Array<number>(m.triangles.length / 3).fill(idx(base));
    for (const g of m.faceGroups) {
      const c = fmap.get(g.faceId);
      if (!c) continue;
      const k = idx(c);
      for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) tri[t] = k;
    }
    colors = { palette, tri };
  }
  return { vertices, normals, triangles: Array.from(m.triangles), colors };
}

/** 現在のモデルをファイルにエクスポート（zUp：STL を 3D プリンター用に、画面の上が Z になるように回す） */
/** STL の書き出し方：binary（既定はテキスト）と、三角形の細かさ（tolerance：面からのずれの上限 mm、angularTolerance：角度 rad） */
export interface StlOptions {
  binary?: boolean;
  tolerance?: number;
  angularTolerance?: number;
}
function stlBlob(s: Shape3D, o: StlOptions = {}): Blob {
  // 細かさを決めたときは、前に表示などで作った三角形を消してから作り直す（残っていると、その細かさのまま書き出される）
  if (o.tolerance !== undefined || o.angularTolerance !== undefined) safe(() => (R.getOC() as any).BRepTools.Clean(s.wrapped, true), undefined);
  return s.blobSTL({ tolerance: o.tolerance ?? 0.01, angularTolerance: o.angularTolerance ?? 0.1, ...(o.binary ? { binary: true } : {}) } as any);
}

export function exportModel(doc: CadDocument, format: "step" | "stl", zUp = false, stl: StlOptions = {}): Blob | null {
  let body = finalBody(doc);
  if (!body) return null;
  if (format === "stl" && zUp) body = body.clone().rotate(90, [0, 0, 0], [1, 0, 0]) as Shape3D;
  return format === "step" ? body.blobSTEP() : stlBlob(body, stl);
}

// ---------------- 計測 ----------------

const fmtN = (v: number, d = 3) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString("ja-JP", { maximumFractionDigits: d });

// ---------------- 面の輪郭（DXF 用） ----------------

/**
 * 平らな面の輪郭（外形と穴）を、平面 plane の上の 2D 図形にする。
 * 直線 → 線、平面に垂直な円 → 円・円弧、そのほかの曲線 → 細かい折れ線
 */
export function faceOutline(doc: CadDocument, ref: FaceRef, plane: PlaneDef): DxfEnt[] | null {
  const body = finalBody(doc);
  const f = body ? pickFaces(body, [ref])[0] : null;
  if (!f) return null;
  const x = plane.xDir, n = plane.normal, y = cross(n, x), o = plane.origin;
  const P2 = (p: Vec3): [number, number] => {
    const d = sub(p, o);
    return [dot(d, x), dot(d, y)];
  };
  return edgesTo2D(f.edges, P2, n);
}

/**
 * エッジを 2D の図形にする。P2：3D の点 → 2D の点。n：面の法線（円がこの向きに垂直なら円・円弧として書く）。
 * 円弧の向きは、2D に写したあとの始点・途中・終点で決めるので、裏返しに写しても正しく書ける
 */
function edgesTo2D(edges: R.Edge[], P2: (p: Vec3) => [number, number], n: Vec3): DxfEnt[] {
  const out: DxfEnt[] = [];
  for (const e of edges) {
    const a = v3(e.startPoint), b = v3(e.endPoint);
    if (e.geomType === "LINE") {
      out.push({ kind: "line", a: P2(a), b: P2(b) });
      continue;
    }
    const ax = e.geomType === "CIRCLE" ? resolveAxisFromEdge(e) : null;
    if (ax && Math.abs(Math.abs(dot(ax.n, n)) - 1) < 1e-6) {
      const c = P2(ax.c);
      if (dist(a, b) < 1e-6) {
        out.push({ kind: "circle", c, r: ax.r });
        continue;
      }
      // 円弧：途中の点が、始点から反時計回りに進んだ側にあるかで向きを決める
      const ang = (p: [number, number]) => Math.atan2(p[1] - c[1], p[0] - c[0]);
      const tw = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const sa = ang(P2(a)), ea = ang(P2(b)), ma = ang(P2(v3(e.pointAt(0.5))));
      const ccw = tw(ma - sa) < tw(ea - sa);
      const [s0, s1] = ccw ? [sa, ea] : [ea, sa];
      const deg = (t: number) => (tw(t) * 180) / Math.PI;
      out.push({ kind: "arc", c, r: ax.r, a0: deg(s0), a1: deg(s1) });
      continue;
    }
    const pts: [number, number][] = [];
    for (let i = 0; i <= 48; i++) pts.push(P2(v3(e.pointAt(i / 48))));
    out.push({ kind: "poly", pts });
  }
  // 穴の円は、形状の中では 2 つの円弧に分かれていることがある → 同じ中心・半径で一周になる円弧は 1 つの円にまとめる
  const arcs = out.filter((e): e is Extract<DxfEnt, { kind: "arc" }> => e.kind === "arc");
  const merged = new Set<DxfEnt>();
  for (const a of arcs) {
    if (merged.has(a)) continue;
    const same = arcs.filter((b) => !merged.has(b) && Math.hypot(b.c[0] - a.c[0], b.c[1] - a.c[1]) < 1e-6 && Math.abs(b.r - a.r) < 1e-6);
    const span = same.reduce((sum, b) => sum + ((b.a1 - b.a0 + 360) % 360 || 360), 0);
    if (same.length > 1 && Math.abs(span - 360) < 1e-4) {
      same.forEach((b) => merged.add(b));
      out.push({ kind: "circle", c: a.c, r: a.r });
    }
  }
  return out.filter((e) => !merged.has(e));
}

type MShape = R.Face | R.Edge | R.Vertex;
function pickRef(body: Shape3D, r: MeasureRef): MShape | null {
  if (r.kind === "face") return pickFaces(body, [r.face])[0] ?? null;
  if (r.kind === "edge") return pickEdges(body, [r.edge])[0] ?? null;
  return R.makeVertex(r.point);
}

export function measure(doc: CadDocument, refs: MeasureRef[]): MeasureResult {
  const body = finalBody(doc);
  if (!body) return { items: [{ label: "エラー", value: "ボディがありません" }] };
  return describeShapes(refs.map((r) => pickRef(body, r)), refs);
}

/** アセンブリの計測：部品ごとの面・エッジを、部品の位置・向きに動かしてから測る */
export function measureAsm(items: (PlacedPart & { ref: MeasureRef })[]): MeasureResult {
  const bodies = new Map<string, Shape3D | null>();
  const shapes = items.map((it) => {
    const key = JSON.stringify(it.part);
    if (!bodies.has(key)) bodies.set(key, safe(() => finalBody(it.part), null));
    const body = bodies.get(key);
    const s = body ? pickRef(body, it.ref) : null;
    return s ? (placeShape(s as unknown as Shape3D, it.pos, it.rot) as unknown as MShape) : null;
  });
  return describeShapes(shapes, items.map((i) => i.ref));
}

function describeShapes(shapes: (MShape | null)[], refs: MeasureRef[]): MeasureResult {
  const items: MeasureResult["items"] = [];
  // 1つ目の情報
  const describe = (s: R.Face | R.Edge | R.Vertex) => {
    if (s instanceof R.Face) {
      items.push({ label: "面の種類", value: surfName(s.geomType) });
      items.push({ label: "面積", value: `${fmtN(R.measureArea(s), 2)} mm²` });
      if (s.geomType === "CYLINDRE") items.push({ label: "直径（円筒）", value: `${fmtN(cylDiameter(s))} mm` });
    } else if (s instanceof R.Edge) {
      items.push({ label: "エッジの種類", value: s.geomType === "LINE" ? "直線" : s.geomType === "CIRCLE" ? "円・円弧" : s.geomType });
      items.push({ label: "長さ", value: `${fmtN(R.measureLength(s))} mm` });
      if (s.geomType === "CIRCLE") {
        const ax = resolveAxisFromEdge(s);
        if (ax) items.push({ label: "直径", value: `${fmtN(ax.r * 2)} mm`, term: "circle" });
      }
    } else {
      const p = refs.find((r) => r.kind === "point") as { point: Vec3 } | undefined;
      if (p) items.push({ label: "座標", value: p.point.map((v) => fmtN(v, 2)).join(", ") });
    }
  };
  if (shapes.some((s) => !s)) return { items: [{ label: "エラー", value: "選んだ要素が見つかりません" }] };
  if (shapes.length === 1) {
    describe(shapes[0]!);
    return { items };
  }
  const [a, b] = shapes as (R.Face | R.Edge | R.Vertex)[];
  const tool = new R.DistanceTool();
  const d = tool.distanceBetween(a, b);
  items.push({ label: "最短距離", value: `${fmtN(d)} mm`, term: "measure" });
  // 平面どうし・直線どうしの角度
  const dirOf = (s: any): Vec3 | null => {
    if (s instanceof R.Face && s.geomType === "PLANE") return v3(s.normalAt());
    if (s instanceof R.Edge && s.geomType === "LINE") return norm(sub(v3(s.endPoint), v3(s.startPoint)));
    return null;
  };
  const da = dirOf(a), db = dirOf(b);
  if (da && db) {
    const bothFaces = a instanceof R.Face && b instanceof R.Face;
    const c = Math.min(1, Math.abs(dot(da, db)));
    const ang = (Math.acos(c) * 180) / Math.PI;
    items.push({ label: "角度", value: `${fmtN(ang, 2)}°` });
    if (bothFaces && ang < 0.01) items.push({ label: "面の間隔（平行）", value: `${fmtN(Math.abs(dot(sub(v3((b as R.Face).center), v3((a as R.Face).center)), da)))} mm` });
  }
  // 中心間距離（円筒・円エッジ）
  const centerOf = (s: any): Vec3 | null => {
    if (s instanceof R.Edge && s.geomType === "CIRCLE") return resolveAxisFromEdge(s)?.c ?? null;
    if (s instanceof R.Face && s.geomType === "CYLINDRE") return v3(s.center);
    return null;
  };
  const ca = centerOf(a), cb = centerOf(b);
  if (ca && cb) items.push({ label: "中心間距離", value: `${fmtN(dist(ca, cb))} mm` });
  const delta = ca && cb ? sub(cb, ca) : null;
  if (delta) items.push({ label: "ΔX / ΔY / ΔZ", value: delta.map((v) => fmtN(v, 2)).join(" / ") });
  return { items };
}

function resolveAxisFromEdge(e: R.Edge): { c: Vec3; n: Vec3; r: number } | null {
  const p1 = v3(e.pointAt(0)), p2 = v3(e.pointAt(0.33)), p3 = v3(e.pointAt(0.66));
  const a1 = sub(p2, p1), a2 = sub(p3, p1);
  const cr = cross(a1, a2);
  const d = 2 * dot(cr, cr);
  if (d < 1e-12) return null;
  const t = scale(cross(a2, cr), dot(a1, a1));
  const u = scale(cross(cr, a1), dot(a2, a2));
  const c: Vec3 = [p1[0] + (t[0] + u[0]) / d, p1[1] + (t[1] + u[1]) / d, p1[2] + (t[2] + u[2]) / d];
  return { c, n: norm(cr), r: dist(c, p1) };
}

/** 円筒面の軸（円形エッジの中心と法線から） */
function cylAxis(f: R.Face): { point: Vec3; dir: Vec3; r: number } | undefined {
  for (const e of f.edges) if (e.geomType === "CIRCLE") {
    const ax = resolveAxisFromEdge(e);
    if (ax) return { point: ax.c, dir: ax.n, r: ax.r };
  }
  return undefined;
}

function cylDiameter(f: R.Face): number {
  // 円筒面の円形エッジから半径を求める
  for (const e of f.edges) if (e.geomType === "CIRCLE") {
    const ax = resolveAxisFromEdge(e);
    if (ax) return ax.r * 2;
  }
  return NaN;
}

function surfName(t: string) {
  return ({ PLANE: "平面", CYLINDRE: "円筒面", CONE: "円すい面", SPHERE: "球面", TORUS: "トーラス面", BSPLINE_SURFACE: "自由曲面" } as Record<string, string>)[t] ?? t;
}

/** 質量特性（体積・表面積・重心） */
/** アセンブリの部品（形状データ・位置・回転クォータニオン） */
export interface PlacedPart {
  id: string;
  part: CadDocument;
  pos: Vec3;
  rot: [number, number, number, number];
}
export interface Interference {
  a: string;
  b: string;
  /** 重なっている部分の体積（mm³） */
  volume: number;
  /** 重なっている部分の形（表示用の三角形） */
  vertices: number[];
  triangles: number[];
}

function placeShape(s: Shape3D, pos: Vec3, q: [number, number, number, number]): Shape3D {
  let out = s.clone() as Shape3D;
  const w = Math.max(-1, Math.min(1, q[3]));
  const ang = 2 * Math.acos(w);
  const sn = Math.sqrt(1 - w * w);
  if (ang > 1e-9 && sn > 1e-9) out = out.rotate((ang * 180) / Math.PI, [0, 0, 0], [q[0] / sn, q[1] / sn, q[2] / sn]) as Shape3D;
  if (pos.some((v) => v !== 0)) out = out.translate(pos) as Shape3D;
  return out;
}

/**
 * 干渉チェック：部品どうしが重なっている部分（体積がある部分）を探す。
 * 面どうしが接しているだけ（一致合致など）は干渉にしない。
 */
export function interference(items: PlacedPart[], minVolume = 1e-3, skip?: (a: string, b: string) => boolean): Interference[] {
  const solids = new Map<string, Shape3D | null>();
  const placed = items.map((it) => {
    const key = JSON.stringify(it.part);
    if (!solids.has(key)) solids.set(key, safe(() => finalBody(it.part), null));
    const s = solids.get(key);
    if (!s) return null;
    const shape = placeShape(s, it.pos, it.rot);
    const bb = shape.boundingBox.bounds as [Vec3, Vec3];
    return { id: it.id, shape, bb };
  });
  const out: Interference[] = [];
  for (let i = 0; i < placed.length; i++)
    for (let j = i + 1; j < placed.length; j++) {
      const A = placed[i], B = placed[j];
      if (!A || !B || skip?.(A.id, B.id)) continue;
      // まず外形の箱が重なるかで、明らかに離れている組を除く
      if ([0, 1, 2].some((k) => A.bb[1][k] < B.bb[0][k] - 1e-6 || B.bb[1][k] < A.bb[0][k] - 1e-6)) continue;
      const common = safe(() => A.shape.intersect(B.shape) as Shape3D, null);
      if (!common) continue;
      const vol = safe(() => R.measureVolume(common), 0);
      if (!(vol > minVolume)) continue;
      const m = safe(() => common.mesh({ tolerance: 0.05, angularTolerance: 0.3 }), null);
      out.push({ a: A.id, b: B.id, volume: vol, vertices: m ? Array.from(m.vertices) : [], triangles: m ? Array.from(m.triangles) : [] });
    }
  return out;
}

/**
 * すき間のチェック：部品どうしのいちばん近い所の距離が limit mm 未満の組を探す（重なっている・接している組は除く）。
 * 距離と、いちばん近い 2 点を返す
 */
export function clearances(items: PlacedPart[], limit: number, skip?: (a: string, b: string) => boolean): { a: string; b: string; distance: number }[] {
  const shapes = placedShapes(items);
  const boxes = shapes.map((s) => (s ? (s.boundingBox.bounds as [Vec3, Vec3]) : null));
  const out: { a: string; b: string; distance: number }[] = [];
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) {
      const A = shapes[i], B = shapes[j], ba = boxes[i], bb = boxes[j];
      if (!A || !B || !ba || !bb || skip?.(items[i].id, items[j].id)) continue;
      // 外形の箱が limit 以上離れていれば、近くない
      if ([0, 1, 2].some((k) => ba[1][k] < bb[0][k] - limit || bb[1][k] < ba[0][k] - limit)) continue;
      const d = safe(() => R.measureDistanceBetween(A, B), NaN);
      if (Number.isFinite(d) && d > 1e-6 && d < limit) out.push({ a: items[i].id, b: items[j].id, distance: d });
    }
  return out.sort((x, y) => x.distance - y.distance);
}

/** 部品を置いた形（同じ部品は 1 回だけ作る）。作れない部品は null */
function placedShapes(items: PlacedPart[]): (Shape3D | null)[] {
  const solids = new Map<string, Shape3D | null>();
  return items.map((it) => {
    const key = JSON.stringify(it.part);
    if (!solids.has(key)) solids.set(key, safe(() => finalBody(it.part), null));
    const s = solids.get(key);
    return s ? placeShape(s, it.pos, it.rot) : null;
  });
}

/** 置いた部品ごとの外形の箱（アセンブリの座標）。作れない部品は null */
export function placedBounds(items: PlacedPart[]): ([Vec3, Vec3] | null)[] {
  return placedShapes(items).map((s) => (s ? (s.boundingBox.bounds as [Vec3, Vec3]) : null));
}

/** アセンブリ全体を 1 つのファイルに書き出す（部品をまとめた形）。zUp：STL をスライサーの向き（Z が上）に */
export function exportAssembly(items: PlacedPart[], format: "step" | "stl", zUp = false, stl: StlOptions = {}): Blob | null {
  const shapes = placedShapes(items).filter((s): s is Shape3D => !!s);
  if (!shapes.length) return null;
  let all = R.makeCompound(shapes) as unknown as Shape3D;
  if (format === "stl" && zUp) all = all.rotate(90, [0, 0, 0], [1, 0, 0]) as Shape3D;
  return format === "step" ? all.blobSTEP() : stlBlob(all, stl);
}

export function massProps(doc: CadDocument): { volume: number; area: number; center: Vec3; size: [number, number, number] } | null {
  const body = finalBody(doc);
  if (!body) return null;
  const vp = R.measureShapeVolumeProperties(body) as any;
  const c = vp.centerOfMass as Vec3 | undefined;
  const bb = body.boundingBox;
  return { volume: vp.volume, area: safe(() => R.measureArea(body), 0), center: c ?? [0, 0, 0], size: [bb.width, bb.height, bb.depth] };
}

// ---------------- 図面 ----------------

/** 円筒面の情報：軸・半径、穴（内側の面）か、ほぼ一周している（フィレットの丸みではない）か */
function cylInfo(f: R.Face): { point: Vec3; dir: Vec3; r: number; hole: boolean; full: boolean } | null {
  if (f.geomType !== "CYLINDRE") return null;
  const ax = cylAxis(f);
  if (!ax) return null;
  const d = norm(ax.dir);
  const radial = (p: Vec3) => {
    const v = sub(p, ax.point);
    return sub(v, scale(d, dot(v, d)));
  };
  // 面の重心が軸の近くにある＝半周以上ある円筒（四分円のフィレットなどは除く）
  const full = len3(radial(v3(f.center))) < 0.7 * ax.r;
  let hole = false;
  const e = f.edges.find((x) => x.geomType === "CIRCLE");
  if (e) {
    const p = v3(e.pointAt(0.25));
    const n = safe(() => v3(f.normalAt(p)), [0, 0, 0] as Vec3);
    hole = dot(n, radial(p)) < 0;
  }
  return { ...ax, dir: d, hole, full };
}
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** 値の一覧から、近いものをまとめて並べる */
function uniqSorted(vals: number[], tol = 1e-3): number[] {
  const out: number[] = [];
  for (const v of [...vals].sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1] > tol) out.push(v);
  return out;
}

/** エッジの列を、つながった閉じた折れ線にまとめる（断面のハッチング用） */
function chainLoops(polys: [number, number][][]): [number, number][][] {
  const rest = polys.filter((p) => p.length >= 2).map((p) => p.slice());
  const out: [number, number][][] = [];
  const same = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4;
  while (rest.length) {
    const loop = rest.shift()!;
    let grown = true;
    while (grown && !same(loop[0], loop[loop.length - 1])) {
      grown = false;
      for (let i = 0; i < rest.length; i++) {
        const p = rest[i];
        const end = loop[loop.length - 1];
        if (same(p[0], end)) loop.push(...p.slice(1));
        else if (same(p[p.length - 1], end)) loop.push(...p.slice(0, -1).reverse());
        else continue;
        rest.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (loop.length >= 3) out.push(loop);
  }
  return out;
}

/** 第三角法の三面図＋等角図を作る（各ビューの外形線・かくれ線を SVG パスで返す）。section で正面図か右側面図を断面にする */
export function makeDrawing(doc: CadDocument, section?: SectionSpec): DrawingResult | null {
  const body = finalBody(doc);
  if (!body) return null;
  const bb = body.boundingBox;
  const center = bb.center as Vec3;
  const far = Math.hypot(bb.width, bb.height, bb.depth) * 2 + 100;
  // dir: 物体から見る人の方へ向かう向き（OpenCascade の投影は -dir 方向に見る）、x: 図面の右方向
  // → 図面の上方向 = dir × x（正面図なら +Y が上）
  const cams: { name: string; dir: Vec3; x: Vec3 }[] = [
    { name: "正面図", dir: [0, 0, 1], x: [1, 0, 0] },
    { name: "平面図", dir: [0, 1, 0], x: [1, 0, 0] },
    { name: "右側面図", dir: [1, 0, 0], x: [0, 0, -1] },
    { name: "等角図", dir: norm([1, 1, 1]), x: norm([1, 0, -1]) },
  ];
  // ビュー座標：横 = x 軸方向、縦 = 上方向（dir × x）を下向きに（SVG と同じ）。原点は形状の中心
  const toView = (c: { dir: Vec3; x: Vec3 }, p: Vec3): [number, number] => {
    const up = cross(c.dir, c.x);
    const d = sub(p, center);
    return [dot(d, c.x), -dot(d, up)];
  };
  // 断面：見る人の側（dir の正の側）を切り取った形を、そのビューで使う
  let cutInfo: { cam: string; kept: Shape3D; hatch: string[]; s: number; dir: Vec3 } | null = null;
  if (section) {
    const c = cams.find((k) => k.name === section.view);
    if (c) {
      const k = c.dir.findIndex((v) => Math.abs(v) > 0.5);
      const lo = (bb.bounds as [Vec3, Vec3])[0][k], hi = (bb.bounds as [Vec3, Vec3])[1][k];
      const s = lo + Math.max(0.001, Math.min(0.999, section.at)) * (hi - lo);
      const big = far * 2;
      const boxLo: Vec3 = [center[0] - big, center[1] - big, center[2] - big];
      const boxHi: Vec3 = [center[0] + big, center[1] + big, center[2] + big];
      boxLo[k] = s;
      boxHi[k] = hi + 10;
      const cutter = R.makeBox(boxLo, boxHi);
      const kept = safe(() => body.cut(cutter) as Shape3D, null);
      if (kept) {
        // 切り口の面：切断面の上にある平らな面
        const loops: [number, number][][] = [];
        for (const f of kept.faces) {
          if (f.geomType !== "PLANE") continue;
          const n = faceNormal(f)!;
          if (Math.abs(Math.abs(n[k]) - 1) > 1e-6 || Math.abs(v3(f.center)[k] - s) > 1e-5) continue;
          const polys = f.edges.map((e) => {
            const nSeg = e.geomType === "LINE" ? 1 : 24;
            return Array.from({ length: nSeg + 1 }, (_, i) => toView(c, v3(e.pointAt(i / nSeg))));
          });
          loops.push(...chainLoops(polys));
        }
        const hatch = loops.map((l) => "M " + l.map((p) => `${p[0].toFixed(4)} ${p[1].toFixed(4)}`).join(" L ") + " Z");
        cutInfo = { cam: c.name, kept, hatch, s, dir: c.dir };
      }
    }
  }
  const views = cams.map((c) => {
    const pos: Vec3 = [center[0] + c.dir[0] * far, center[1] + c.dir[1] * far, center[2] + c.dir[2] * far];
    const cam = new R.ProjectionCamera(pos, c.dir, c.x);
    const isCut = cutInfo?.cam === c.name;
    const { visible, hidden } = R.drawProjection(isCut ? cutInfo!.kept : body, cam);
    const paths = (d: R.Drawing) => {
      const p = d.toSVGPaths() as any;
      return (Array.isArray(p[0]) ? (p as string[][]).flat() : (p as string[])) as string[];
    };
    const vb = visible.toSVGViewBox(0).split(" ").map(Number);
    // 寸法用の情報（等角図以外）
    let ann: DrawingView["ann"];
    if (c.name !== "等角図") {
      const up = cross(c.dir, c.x);
      const circles: { c: [number, number]; r: number; hole: boolean }[] = [];
      const us: number[] = [], vs: number[] = [];
      const axes: [number, number, number, number][] = [];
      for (const f of (isCut ? cutInfo!.kept : body).faces) {
        if (f.geomType === "PLANE") {
          const n = faceNormal(f)!;
          const p = toView(c, v3(f.center));
          if (Math.abs(Math.abs(dot(n, c.x)) - 1) < 1e-6) us.push(p[0]);
          if (Math.abs(Math.abs(dot(n, up)) - 1) < 1e-6) vs.push(p[1]);
          continue;
        }
        const ci = safe(() => cylInfo(f), null);
        if (ci?.full && Math.abs(dot(ci.dir, c.dir)) < 1e-6) {
          // 横から見た円筒：両端の円の中心を結ぶ線が中心線
          const ends = f.edges.filter((e) => e.geomType === "CIRCLE").map((e) => safe(() => resolveAxisFromEdge(e), null)).filter((x) => !!x).map((x) => toView(c, x!.c));
          if (ends.length >= 2) {
            const a = ends[0];
            const b = ends.reduce((m, p) => (Math.hypot(p[0] - a[0], p[1] - a[1]) > Math.hypot(m[0] - a[0], m[1] - a[1]) ? p : m), a);
            const seg: [number, number, number, number] = [a[0], a[1], b[0], b[1]];
            if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6 && !axes.some((s) => s.every((v, i) => Math.abs(v - seg[i]) < 1e-4))) axes.push(seg);
          }
          continue;
        }
        if (!ci || !ci.full || Math.abs(Math.abs(dot(ci.dir, c.dir)) - 1) > 1e-6) continue;
        const cc = toView(c, ci.point);
        if (!circles.some((x) => Math.hypot(x.c[0] - cc[0], x.c[1] - cc[1]) < 1e-4 && Math.abs(x.r - ci.r) < 1e-4)) circles.push({ c: cc, r: ci.r, hole: ci.hole });
      }
      ann = { circles, us: uniqSorted(us), vs: uniqSorted(vs), axes };
    }
    return {
      name: c.name,
      visible: paths(visible),
      hidden: c.name === "等角図" || isCut ? [] : safe(() => paths(hidden), []),
      box: [vb[0], vb[1], vb[0] + vb[2], vb[1] + vb[3]] as [number, number, number, number],
      ...(ann ? { ann } : {}),
      ...(isCut ? { hatch: cutInfo!.hatch } : {}),
    };
  });
  // 切断線：正面図の断面は平面図に、右側面図の断面は正面図に描く。矢印は見る向き（残した側へ）
  let cut: DrawingResult["cut"];
  if (cutInfo) {
    const onView = cutInfo.cam === "正面図" ? cams[1] : cams[0];
    const p0 = [...center] as Vec3;
    const k = cutInfo.dir.findIndex((v) => Math.abs(v) > 0.5);
    p0[k] = cutInfo.s;
    const a3 = [...p0] as Vec3, b3 = [...p0] as Vec3;
    const along = cutInfo.cam === "正面図" ? 0 : 1; // 線の向き：正面図断面は X 方向、右側面図断面は Y 方向
    const half = (along === 0 ? bb.width : bb.height) / 2 + 6;
    a3[along] -= half;
    b3[along] += half;
    const a = toView(onView, a3), b = toView(onView, b3);
    const o = toView(onView, p0), t = toView(onView, sub(p0, cutInfo.dir));
    const ar: [number, number] = [t[0] - o[0], t[1] - o[1]];
    cut = { view: onView.name, a, b, arrow: ar, label: cutInfo.cam === "正面図" ? "A" : "B" };
  }
  return { views, size: [bb.width, bb.height, bb.depth], ...(cut ? { cut } : {}) };
}

// ---------------- 板金（フランジ・展開図） ----------------

/** フランジ 1 つ分の形の情報（展開図を作るときに使う） */
interface FlangeGeo {
  /** つけ根のエッジの、押し出し方向の始点（板の表面の上） */
  start: Vec3;
  /** エッジの向き（押し出し方向）と長さ */
  pn: Vec3;
  len: number;
  /** 板の表面の法線（エッジがある面）、外向き（板から離れる向き） */
  n: Vec3;
  o: Vec3;
  /** 曲げる側の向き（n か −n） */
  v: Vec3;
  /** 断面の座標の原点（曲げる側が −n なら、板の厚み分ずらす） */
  origin: Vec3;
  t: number;
  r: number;
  k: number;
  theta: number;
  L: number;
}

/**
 * 板の縁のエッジから、フランジ（曲げ＋まっすぐな部分）の形を作る。
 * 断面（エッジに垂直な平面）で、曲げの部分（内側の半径 r・外側 r+t の扇形）と、まっすぐな部分（長さ L）を描き、
 * エッジの長さだけ押し出す。
 */
function flangeGeo(body: Shape3D, ref: EdgeRef, f: FlangeFeature): FlangeGeo {
  const e = pickEdges(body, [ref])[0];
  if (!e) throw new Error("選んだエッジが見つかりません（形状が変わった可能性があります）。編集して選び直してください。");
  if (e.geomType !== "LINE") throw new Error("フランジは、板の縁の「直線」のエッジにだけ付けられます。");
  const a = v3(e.startPoint), b = v3(e.endPoint);
  const len = dist(a, b);
  // エッジの両側の面：板の表面（広い）と側面（厚みの幅）
  const adj = body.faces.filter((fc) => fc.edges.some((x) => x.isSame(e)));
  if (adj.length !== 2 || adj.some((fc) => fc.geomType !== "PLANE")) throw new Error("板の縁（平らな表面と側面のあいだ）のエッジを選んでください。");
  const extentAlong = (fc: R.Face, dir: Vec3) => {
    const ds = fc.edges.flatMap((x) => [v3(x.startPoint), v3(x.endPoint)]).map((p) => dot(p, dir));
    return Math.max(...ds) - Math.min(...ds);
  };
  const nrm = adj.map((fc) => norm(v3(fc.normalAt())));
  // 側面＝相手の面の法線方向の幅（＝板の厚み）が小さいほう
  const w0 = extentAlong(adj[0], nrm[1]), w1 = extentAlong(adj[1], nrm[0]);
  const [top, side] = w0 >= w1 ? [0, 1] : [1, 0];
  const n = nrm[top], o = nrm[side];
  const t = extentAlong(adj[side], n);
  if (!(t > 1e-6)) throw new Error("板の厚みが分かりません。板の縁のエッジを選んでください。");
  if (Math.abs(dot(n, o)) > 1e-6) throw new Error("表面と側面が直角になっていない縁には、フランジを付けられません。");
  if (!(f.radius > 0)) throw new Error("曲げの半径は 0 より大きくしてください（板の厚みと同じくらいが目安）。");
  if (!(f.length > 0)) throw new Error("フランジの長さは 0 より大きくしてください。");
  if (!(f.angle > 0 && f.angle <= 180)) throw new Error("曲げる角度は 0〜180° にしてください。");
  // 曲げる側：ふつうは表面の法線の向き（上）、反転なら反対（下）。どちらの場合も、断面の座標で板は v = −t〜0 にある
  const v = f.flip ? scale(n, -1) : n;
  const pn = norm(cross(o, v));
  const start = dot(sub(b, a), pn) > 0 ? a : b;
  const origin = f.flip ? sub(start, scale(n, t)) : start;
  return { start, pn, len, n, o, v, origin, t, r: f.radius, k: f.kFactor ?? 0.4, theta: (f.angle * Math.PI) / 180, L: f.length };
}

/** 断面の点（u：外向き、v：曲げる側）を 3D に */
function flangePt(g: FlangeGeo, u: number, vv: number, s = 0): Vec3 {
  return add(add(add(g.origin, scale(g.o, u)), scale(g.v, vv)), scale(g.pn, s));
}

/** 断面の形の点（曲げの内側・外側の始めと終わり、まっすぐな部分の先） */
function flangeProfile(g: FlangeGeo) {
  const { r, t, theta, L } = g;
  const phi = -Math.PI / 2 + theta;
  const at = (rad: number, ang: number): [number, number] => [rad * Math.cos(ang), r + rad * Math.sin(ang)];
  const T: [number, number] = [-Math.sin(phi), Math.cos(phi)];
  const Is = at(r, -Math.PI / 2), Os = at(r + t, -Math.PI / 2);
  const Ie = at(r, phi), Oe = at(r + t, phi);
  const Im = at(r, -Math.PI / 2 + theta / 2), Om = at(r + t, -Math.PI / 2 + theta / 2);
  const IL: [number, number] = [Ie[0] + T[0] * L, Ie[1] + T[1] * L];
  const OL: [number, number] = [Oe[0] + T[0] * L, Oe[1] + T[1] * L];
  return { Is, Os, Ie, Oe, Im, Om, IL, OL, T, phi };
}

function flangeTool(f: FlangeFeature, ctx: Ctx): Shape3D {
  const body = ctx.body;
  if (!body) throw new Error("フランジを付ける板（ボディ）がありません。先に押し出しで板を作ります。");
  if (!f.edges.length) throw new Error("フランジを付ける、板の縁のエッジを選んでください。");
  let tool: Shape3D | null = null;
  for (const ref of f.edges) {
    const g = flangeGeo(body, ref, f);
    const p = flangeProfile(g);
    const dr = R.draw(p.Is).threePointsArcTo(p.Ie, p.Im).lineTo(p.IL).lineTo(p.OL).lineTo(p.Oe).threePointsArcTo(p.Os, p.Om).close();
    const solid = (dr.sketchOnPlane(new R.Plane(g.origin, g.o, g.pn)) as R.Sketch).extrude(g.len) as Shape3D;
    tool = tool ? (tool.fuse(solid) as Shape3D) : solid;
    ctx.flanges.push(g);
  }
  return tool!;
}


/** 点 p が、線分 ab の上にあるか（2D） */
function onSeg2(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L);
  const d = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
  return d < 1e-3 && t > -1e-6 && t < 1 + 1e-6;
}
const removeOnSeg = (list: DxfEnt[], a: [number, number], b: [number, number]) => list.filter((e) => !(e.kind === "line" && onSeg2(e.a, a, b) && onSeg2(e.b, a, b)));

/** フィーチャーを順に計算して、最後の状態（ボディ・フランジの記録）を返す */
function runAll(doc: CadDocument): Ctx {
  const ctx: Ctx = { sketches: new Map(), tools: new Map(), body: null, flanges: [] };
  for (const f of doc.features) {
    if (f.suppressed) continue;
    try {
      applyFeature(f, ctx);
    } catch {
      /* エラーのフィーチャーは飛ばす */
    }
  }
  return ctx;
}

/**
 * 展開図（板金を曲げる前の、平らな板の形）。
 * ・板の表面の輪郭（穴も含む）
 * ・フランジのまっすぐな部分の輪郭を、曲げを伸ばした位置に並べる
 * 曲げの部分を伸ばした長さ（曲げ代 BA）＝ 曲げる角度（ラジアン）×（内側の半径 ＋ K × 板の厚み）。
 * 曲げると内側は縮み、外側は伸びる。その間で長さが変わらない面（中立面）が、内側から K × 厚み の所にある。
 */
export function flatPattern(doc: CadDocument, bendLines = false): { ents: DxfEnt[]; flanges: number; bendAllowance: number[] } | null {
  const ctx = runAll(doc);
  const body = ctx.body;
  if (!body || !ctx.flanges.length) return null;
  const g0 = ctx.flanges[0];
  // 2D の向き：1 つ目のフランジが伸びる向きを横（x）に。表面の側から見た向き（x × y が表面の法線）で、裏返しにならない
  const x2 = g0.o, y2 = cross(g0.n, g0.o), O = g0.start;
  const P2 = (p: Vec3): [number, number] => {
    const d = sub(p, O);
    return [dot(d, x2), dot(d, y2)];
  };
  const dir2 = (v: Vec3): [number, number] => [dot(v, x2), dot(v, y2)];
  const nOf = (fc: R.Face) => norm(v3(fc.normalAt()));
  // 板の表面：法線が ±n で、最初のフランジのつけ根と同じ平面にある平らな面のうち、いちばん広いもの
  const base = body.faces
    .filter((fc) => fc.geomType === "PLANE" && Math.abs(Math.abs(dot(nOf(fc), g0.n)) - 1) < 1e-6 && Math.abs(dot(sub(v3(fc.center), O), g0.n)) < 1e-4)
    .sort((p, q) => R.measureArea(q) - R.measureArea(p))[0];
  if (!base) throw new Error("板の表面が見つかりません。");
  let ents = edgesTo2D(base.edges, P2, g0.n);
  const bas: number[] = [];
  for (const g of ctx.flanges) {
    if (Math.abs(Math.abs(dot(g.n, g0.n)) - 1) > 1e-6 || Math.abs(dot(sub(g.start, O), g0.n)) > g0.t + 1e-4)
      throw new Error("フランジの先にさらに付けたフランジ（2 段の曲げ）は、まだ展開図にできません。");
    const BA = g.theta * (g.r + g.k * g.t);
    bas.push(BA);
    const s2 = P2(g.start), D = dir2(g.pn), Ov = dir2(g.o);
    const e2: [number, number] = [s2[0] + D[0] * g.len, s2[1] + D[1] * g.len];
    // 板の表面の、曲げが始まる縁（つけ根）は切る線ではないので消す
    ents = removeOnSeg(ents, s2, e2);
    // フランジのまっすぐな部分の、内側の平らな面
    const p = flangeProfile(g);
    const Ie3 = flangePt(g, p.Ie[0], p.Ie[1]);
    const T3 = add(scale(g.o, p.T[0]), scale(g.v, p.T[1]));
    const fn = norm(scale(add(scale(g.o, Math.cos(p.phi)), scale(g.v, Math.sin(p.phi))), -1));
    const expC = add(add(Ie3, scale(T3, g.L / 2)), scale(g.pn, g.len / 2));
    const ff = body.faces
      .filter((fc) => fc.geomType === "PLANE" && dot(nOf(fc), fn) > 1 - 1e-6 && Math.abs(dot(sub(v3(fc.center), Ie3), fn)) < 1e-4)
      .sort((a, b) => dist(v3(a.center), expC) - dist(v3(b.center), expC))[0];
    if (!ff) throw new Error("フランジの平らな面が見つかりません。");
    // フランジの面の点 → 展開図：エッジ方向はそのまま、曲げの先からの距離は「曲げ代 + その距離」だけ外へ
    const F2 = (X: Vec3): [number, number] => {
      const sd = dot(sub(X, g.origin), g.pn);
      const st = dot(sub(X, Ie3), T3);
      return [s2[0] + D[0] * sd + Ov[0] * (BA + st), s2[1] + D[1] * sd + Ov[1] * (BA + st)];
    };
    const j0: [number, number] = [s2[0] + Ov[0] * BA, s2[1] + Ov[1] * BA];
    const j1: [number, number] = [e2[0] + Ov[0] * BA, e2[1] + Ov[1] * BA];
    ents.push(...removeOnSeg(edgesTo2D(ff.edges, F2, fn), j0, j1));
    // 曲げの部分（伸ばすと幅 BA の帯）の両脇
    ents.push({ kind: "line", a: s2, b: j0 }, { kind: "line", a: e2, b: j1 });
    if (bendLines) {
      const m0: [number, number] = [(s2[0] + j0[0]) / 2, (s2[1] + j0[1]) / 2];
      const m1: [number, number] = [(e2[0] + j1[0]) / 2, (e2[1] + j1[1]) / 2];
      ents.push({ kind: "line", a: m0, b: m1, layer: "BEND" });
    }
  }
  return { ents: mergeCollinear(ents), flanges: ctx.flanges.length, bendAllowance: bas };
}

/** 一直線に続く線分（板の側面 → 曲げ → フランジの側面）を、1 本の線にまとめる */
function mergeCollinear(ents: DxfEnt[]): DxfEnt[] {
  type L = Extract<DxfEnt, { kind: "line" }>;
  const lines = ents.filter((e): e is L => e.kind === "line");
  const others = ents.filter((e) => e.kind !== "line");
  const same = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
  const dirOf = (l: L) => {
    const dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1];
    const L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L];
  };
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < lines.length && !merged; i++)
      for (let j = i + 1; j < lines.length && !merged; j++) {
        const p = lines[i], q = lines[j];
        if ((p.layer ?? "0") !== (q.layer ?? "0")) continue;
        const dp = dirOf(p), dq = dirOf(q);
        if (Math.abs(dp[0] * dq[1] - dp[1] * dq[0]) > 1e-9) continue; // 平行でない
        // 端どうしがつながっていれば、残りの 2 つの端を結ぶ 1 本にする
        const ends: [[number, number], [number, number]] | null = same(p.b, q.a) ? [p.a, q.b] : same(p.b, q.b) ? [p.a, q.a] : same(p.a, q.a) ? [p.b, q.b] : same(p.a, q.b) ? [p.b, q.a] : null;
        if (!ends) continue;
        lines.splice(j, 1);
        lines[i] = { ...p, a: ends[0], b: ends[1] };
        merged = true;
      }
  }
  return [...lines, ...others];
}


// ---------------- 分割 ----------------

/**
 * 平面でボディを分ける。平面の両側に、ボディより十分大きい箱（半分の空間の代わり）を作り、
 * 「ボディと箱の共通部分」をとると、その側だけが残る。両側を残すときは、2 つを別々のボディとしてまとめる。
 */
function splitBody(body: Shape3D, f: SplitFeature): Shape3D {
  const bb = body.boundingBox;
  const size = Math.hypot(bb.width, bb.height, bb.depth) * 2 + 10;
  const pl = makePlane(f.plane);
  // 平面の上で、ボディの中心にいちばん近い点を中心にした大きな四角
  const c = bb.center as Vec3;
  const n = norm(f.plane.normal), x = norm(f.plane.xDir), y = cross(n, x);
  const d = sub(c, f.plane.origin);
  const cu = dot(d, x), cv = dot(d, y);
  const rect = R.drawRectangle(size, size).translate(cu, cv);
  const half = (dir: 1 | -1) => (rect.sketchOnPlane(pl) as R.Sketch).extrude(dir * size) as Shape3D;
  const front = () => body.intersect(half(1));
  const back = () => body.intersect(half(-1));
  if (f.keep === "front") return front();
  if (f.keep === "back") return back();
  return R.makeCompound([front(), back()]) as Shape3D;
}


// ---------------- ねじ山 ----------------

/**
 * ねじ山の山 1 本分を、らせん（ヘリックス）に沿って断面を動かして作る（スイープ）。
 * 断面は台形：根元の幅 0.875P、先の幅 0.125P（P はピッチ）。
 * inward：めねじ（穴の壁から内側へ山が出る）。z0 から len の長さ、軸は Z（あとで向きを合わせる）
 */
function threadRidge(rRoot: number, rTip: number, pitch: number, z0: number, len: number, inward: boolean): Shape3D {
  const wb = (0.875 * pitch) / 2, wt = (0.125 * pitch) / 2;
  const ra = inward ? rRoot + 0.1 : rRoot - 0.1; // 根元は少し本体に食い込ませる（すき間ができないように）
  const helix = R.makeHelix(pitch, len, rRoot, [0, 0, z0], [0, 0, 1]);
  const prof = R.draw([ra, z0 - wb]).lineTo([rTip, z0 - wt]).lineTo([rTip, z0 + wt]).lineTo([ra, z0 + wb]).close().sketchOnPlane("XZ") as R.Sketch;
  return R.genericSweep(prof.wire, helix, { frenet: true }, false) as Shape3D;
}

/** Z 軸の上の形を、点 p・向き d の軸の上に動かす */
function toAxis(s: Shape3D, p: Vec3, d: Vec3): Shape3D {
  const z: Vec3 = [0, 0, 1];
  const c = dot(z, d);
  let out = s;
  if (c < 1 - 1e-12) {
    const ax = Math.abs(c) > 1 - 1e-12 ? ([1, 0, 0] as Vec3) : norm(cross(z, d));
    out = out.rotate((Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI, [0, 0, 0], ax) as Shape3D;
  }
  return out.translate(p) as Shape3D;
}

function applyThread(f: ThreadFeature, ctx: Ctx) {
  const body = ctx.body;
  if (!body) throw new Error("ねじ山を付けるボディがありません。");
  if (!f.faces.length) throw new Error("ねじ山を付ける円筒の面（軸の外側の面か、穴の内側の面）を選んでください。");
  const faces = pickFaces(body, f.faces);
  if (faces.length < f.faces.length) throw new Error("選んだ面が見つかりません（形状が変わった可能性があります）。編集して選び直してください。");
  let out = body;
  for (const fc of faces) {
    if (fc.geomType !== "CYLINDRE") throw new Error("ねじ山は、円筒の面（軸の外側か、穴の内側）にだけ付けられます。");
    const ax = cylAxis(fc);
    if (!ax) throw new Error("円筒の軸が分かりません。");
    const d = norm(ax.dir);
    // 面の、軸に沿った範囲
    const ts = fc.edges.flatMap((e) => [v3(e.startPoint), v3(e.endPoint)]).map((p) => dot(sub(p, ax.point), d));
    const t0 = Math.min(...ts), t1 = Math.max(...ts);
    const faceLen = t1 - t0;
    // おねじかめねじか：面の法線が軸から外へ向いていればおねじ
    const c = v3(fc.center);
    const foot = add(ax.point, scale(d, dot(sub(c, ax.point), d)));
    const internal = dot(norm(v3(fc.normalAt())), sub(c, foot)) < 0;
    const spec = f.size === "auto" ? threadSizeFor(ax.r * 2, internal) : METRIC_THREADS.find((m) => m.size === f.size);
    if (!spec) throw new Error(`直径 ${(ax.r * 2).toFixed(2)}mm に合うねじの大きさが見つかりません。大きさを選んでください。`);
    const P = spec.pitch;
    const len = Math.min(f.length > 0 ? f.length : faceLen, faceLen);
    if (len < P * 1.5) throw new Error("ねじ山を付ける長さが短すぎます（ピッチの 1.5 倍以上にしてください）。");
    // ねじ山の範囲（面の片方の端から len）。向きは軸の正の向きにそろえる
    const start = f.fromOtherEnd ? t1 - len : t0;
    const rMajor = spec.d / 2;
    const rMinor = internal ? spec.d1 / 2 : rMajor - 0.6134 * P;
    const startPt = add(ax.point, scale(d, start));
    (ctx.threads ??= []).push({ start: startPt, dir: d, rMajor, rMinor, length: len, pitch: P, internal, modeled: f.modeled, size: spec.size });
    if (!f.modeled) continue;
    // 本物の形：その範囲を「谷の太さ」にしてから、山（らせん）を足す
    const tube = (r0: number, r1: number) => {
      const dr = R.drawCircle(r1).cut(R.drawCircle(r0));
      return (dr.sketchOnPlane("XY") as R.Sketch).extrude(len) as Shape3D;
    };
    if (internal) {
      // めねじ：穴を外径まで広げ、内側へ向かう山を足す
      const widen = (R.drawCircle(rMajor).sketchOnPlane("XY") as R.Sketch).extrude(len) as Shape3D;
      out = out.cut(toAxis(widen, startPt, d));
      out = out.fuse(toAxis(threadRidge(rMajor, rMinor, P, 0.5 * P, len - P, true), startPt, d));
    } else {
      // おねじ：外側の皮（谷より外）を削り、外へ向かう山を足す
      out = out.cut(toAxis(tube(rMinor + 0.02, rMajor + 1), startPt, d));
      out = out.fuse(toAxis(threadRidge(rMinor, rMajor, P, 0.5 * P, len - P, false), startPt, d));
    }
  }
  ctx.body = out;
}
