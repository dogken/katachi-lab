// スケッチ要素を追加・削除する操作群
import type { ConstraintType, PlaneDef, SketchData, SkConstraint, SkEntity, SkPoint } from "../model/types";
import { ORIGIN_ID } from "./solver";

let counter = 0;
export function uid(prefix: string): string {
  counter++;
  return `${prefix}${Date.now().toString(36).slice(-4)}${counter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function emptySketch(): SketchData {
  return { points: [{ id: ORIGIN_ID, x: 0, y: 0 }], entities: [], constraints: [] };
}

/** SolidWorks / Fusion と同じ Y 軸が上の座標系 */
export const STD_PLANES: Record<"XY" | "XZ" | "YZ", PlaneDef> = {
  // 正面（Front）
  XY: { label: "正面（XY平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] },
  // 平面（Top）：上から見下ろす
  XZ: { label: "平面（XZ平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] },
  // 右側面（Right）
  YZ: { label: "右側面（YZ平面）", origin: [0, 0, 0], xDir: [0, 0, -1], normal: [1, 0, 0] },
};

export function addPoint(sk: SketchData, x: number, y: number): SkPoint {
  const p = { id: uid("p"), x, y };
  sk.points.push(p);
  return p;
}

export function addConstraint(sk: SketchData, type: ConstraintType, refs: string[], value?: number, extra?: Partial<SkConstraint>): SkConstraint {
  const c: SkConstraint = { id: uid("c"), type, refs, ...(value !== undefined ? { value } : {}), ...extra };
  sk.constraints.push(c);
  return c;
}

/** 既存の点 id か座標を受け取り、点 id を返す */
export function pointRef(sk: SketchData, p: string | [number, number]): string {
  if (typeof p === "string") return p;
  return addPoint(sk, p[0], p[1]).id;
}

export function addLine(sk: SketchData, a: string | [number, number], b: string | [number, number], construction = false) {
  const p1 = pointRef(sk, a);
  const p2 = pointRef(sk, b);
  const e: SkEntity = { id: uid("l"), type: "line", p1, p2, ...(construction ? { construction } : {}) };
  sk.entities.push(e);
  return e;
}

export function addCircle(sk: SketchData, c: string | [number, number], r: number, construction = false) {
  const cid = pointRef(sk, c);
  const e: SkEntity = { id: uid("ci"), type: "circle", c: cid, r, ...(construction ? { construction } : {}) };
  sk.entities.push(e);
  return e;
}

export function addArc(sk: SketchData, c: string | [number, number], a: string | [number, number], b: string | [number, number]) {
  const cid = pointRef(sk, c);
  const p1 = pointRef(sk, a);
  const p2 = pointRef(sk, b);
  const e: SkEntity = { id: uid("a"), type: "arc", c: cid, p1, p2 };
  sk.entities.push(e);
  return e;
}

export function addSpline(sk: SketchData, pts: (string | [number, number])[], construction = false) {
  const ids = pts.map((p) => pointRef(sk, p));
  const e: SkEntity = { id: uid("sp"), type: "spline", pts: ids, ...(construction ? { construction } : {}) };
  sk.entities.push(e);
  return e;
}

export function addText(sk: SketchData, at: string | [number, number], text: string, size: number, contours: number[][]) {
  const p = pointRef(sk, at);
  const e: SkEntity = { id: uid("tx"), type: "text", p, text, size, contours };
  sk.entities.push(e);
  return e;
}

/** 楕円：中心 c、軸の端 p、もう一方の半径 r */
export function addEllipse(sk: SketchData, c: string | [number, number], p: string | [number, number], r: number, construction = false) {
  const cid = pointRef(sk, c);
  const pid = pointRef(sk, p);
  const e: SkEntity = { id: uid("el"), type: "ellipse", c: cid, p: pid, r, ...(construction ? { construction } : {}) };
  sk.entities.push(e);
  return e;
}

/** 要素が使っている点の id */
export function entityPointIds(e: SkEntity): string[] {
  if (e.type === "circle") return [e.c];
  if (e.type === "ellipse") return [e.c, e.p];
  if (e.type === "line") return [e.p1, e.p2];
  if (e.type === "arc") return [e.c, e.p1, e.p2];
  if (e.type === "text") return [e.p];
  return e.pts;
}

/** コーナー指定の矩形（4本の線＋水平/垂直拘束） */
export function addRectangle(sk: SketchData, a: string | [number, number], b: [number, number]) {
  const pa = typeof a === "string" ? sk.points.find((p) => p.id === a)! : null;
  const ax = pa ? pa.x : (a as [number, number])[0];
  const ay = pa ? pa.y : (a as [number, number])[1];
  const p0 = pointRef(sk, a);
  const p1 = addPoint(sk, b[0], ay).id;
  const p2 = addPoint(sk, b[0], b[1]).id;
  const p3 = addPoint(sk, ax, b[1]).id;
  const l0 = addLine(sk, p0, p1);
  const l1 = addLine(sk, p1, p2);
  const l2 = addLine(sk, p2, p3);
  const l3 = addLine(sk, p3, p0);
  addConstraint(sk, "horizontal", [l0.id]);
  addConstraint(sk, "horizontal", [l2.id]);
  addConstraint(sk, "vertical", [l1.id]);
  addConstraint(sk, "vertical", [l3.id]);
  return [l0, l1, l2, l3];
}

/** 中心指定の矩形：中心点と対角の作図線を作り、中心を対角線の中点に拘束 */
export function addCenterRectangle(sk: SketchData, center: string | [number, number], corner: [number, number]) {
  const cid = pointRef(sk, center);
  const c = sk.points.find((p) => p.id === cid)!;
  const dx = corner[0] - c.x;
  const dy = corner[1] - c.y;
  const lines = addRectangle(sk, [c.x - dx, c.y - dy], [c.x + dx, c.y + dy]);
  const diag = addLine(sk, lines[0].type === "line" ? lines[0].p1 : "", lines[1].type === "line" ? lines[1].p2 : "", true);
  addConstraint(sk, "midpoint", [cid, diag.id]);
  // もう 1 本の対角線（補助線）。長方形の対角線はお互いの真ん中で交わるので、拘束はいらない
  addLine(sk, lines[0].type === "line" ? lines[0].p2 : "", lines[2].type === "line" ? lines[2].p2 : "", true);
  return lines;
}

/** 要素を削除（関連する拘束と、どこからも使われない点も削除） */
export function deleteItems(sk: SketchData, ids: Set<string>) {
  // 点が指定されたら、その点を使う要素も消す
  sk.entities = sk.entities.filter((e) => {
    if (ids.has(e.id)) return false;
    const pts = entityPointIds(e);
    if (pts.some((p) => ids.has(p))) {
      ids.add(e.id);
      return false;
    }
    return true;
  });
  sk.constraints = sk.constraints.filter((c) => !ids.has(c.id) && !c.refs.some((r) => ids.has(r)));
  const used = new Set<string>([ORIGIN_ID]);
  for (const e of sk.entities) entityPointIds(e).forEach((p) => used.add(p));
  for (const c of sk.constraints) c.refs.forEach((r) => used.add(r));
  sk.points = sk.points.filter((p) => used.has(p.id) && !(ids.has(p.id) && p.id !== ORIGIN_ID));
  sk.constraints = sk.constraints.filter((c) => c.refs.every((r) => sk.points.some((p) => p.id === r) || sk.entities.some((e) => e.id === r)));
}

export const CONSTRAINT_LABEL: Record<ConstraintType, string> = {
  coincident: "一致",
  horizontal: "水平",
  vertical: "垂直",
  parallel: "平行",
  perpendicular: "直交",
  equal: "等しい値",
  fix: "固定",
  tangent: "正接",
  concentric: "同心",
  midpoint: "中点",
  pointOnLine: "線上の点",
  pointOnCircle: "円上の点",
  symmetric: "対称",
  distance: "距離",
  hdistance: "水平距離",
  vdistance: "垂直距離",
  radius: "半径",
  diameter: "直径",
  angle: "角度",
};

/** 用語辞典の id との対応 */
export const CONSTRAINT_TERM: Partial<Record<ConstraintType, string>> = {
  coincident: "coincident",
  horizontal: "horizontal",
  vertical: "vertical",
  parallel: "parallel",
  perpendicular: "perpendicular",
  equal: "equal",
  fix: "fix",
  tangent: "tangent",
  concentric: "concentric",
  midpoint: "midpoint",
  symmetric: "symmetric-constraint",
  distance: "dimension-constraint",
  hdistance: "dimension-constraint",
  vdistance: "dimension-constraint",
  radius: "dimension-constraint",
  diameter: "dimension-constraint",
  angle: "dimension-constraint",
};

export const isDimension = (t: ConstraintType) => ["distance", "hdistance", "vdistance", "radius", "diameter", "angle"].includes(t);
