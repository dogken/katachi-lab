// スケッチを別の面（平面）へ写す：投影（真上から写して、3D で同じ位置に）と、同じ形で貼り付け
import type { PlaneDef, SketchData, SkConstraint, SkEntity, SkPoint, Vec3 } from "../model/types";
import { uid } from "./ops";
import { ORIGIN_ID } from "./solver";
import { arcAngles } from "./profiles";

type P = [number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulv = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const yDir = (p: PlaneDef) => cross(p.normal, p.xDir);

/** スケッチの 2D の点 → 3D の点 */
export function toWorld(p: PlaneDef, q: P): Vec3 {
  return addv(addv(p.origin, mulv(p.xDir, q[0])), mulv(yDir(p), q[1]));
}
/** 3D の点を、平面へ真上から写した 2D の点 */
export function toLocal(p: PlaneDef, v: Vec3): P {
  const d: Vec3 = [v[0] - p.origin[0], v[1] - p.origin[1], v[2] - p.origin[2]];
  return [dot(d, p.xDir), dot(d, yDir(p))];
}

/** 2 つの平面が平行か（向きが反対でも平行） */
export function parallelPlanes(a: PlaneDef, b: PlaneDef) {
  return Math.abs(dot(unit(a.normal), unit(b.normal))) > 1 - 1e-6;
}

/**
 * 投影の先の平面：元の平面の原点と X 方向を、先の平面へ真上から写したもの。
 * 平行な面なら、元のスケッチと同じ座標のまま、3D で真上（真下）の位置に重なる
 */
export function projectedPlane(src: PlaneDef, target: PlaneDef, label = target.label): PlaneDef {
  const n = unit(target.normal);
  const o = src.origin;
  const t = dot([o[0] - target.origin[0], o[1] - target.origin[1], o[2] - target.origin[2]], n);
  const origin: Vec3 = [o[0] - n[0] * t, o[1] - n[1] * t, o[2] - n[2] * t];
  let x: Vec3 = [src.xDir[0] - n[0] * dot(src.xDir, n), src.xDir[1] - n[1] * dot(src.xDir, n), src.xDir[2] - n[2] * dot(src.xDir, n)];
  if (Math.hypot(...x) < 1e-6) x = target.xDir; // 元の X が先の面に垂直なとき
  return { label, origin, xDir: unit(x), normal: n };
}

export interface TransferResult {
  data: SketchData;
  /** 写せなかった要素の数（斜めの面への文字など） */
  skipped: number;
  /** 拘束を外したか（斜めの面に投影したとき・原点の位置が変わったとき） */
  droppedConstraints: boolean;
  /** 写した要素の id（新しい id） */
  entityIds: string[];
}

/**
 * スケッチ（または、その一部）を、別の平面へ写す。
 * - project：真上から写す（3D で同じ位置）。平行な面なら形はそのまま。斜めの面では、円は楕円に、円弧はスプラインになる
 * - same：同じ 2D の座標のまま、先の平面に置く（形はそのまま）
 * ids を渡すと、その要素だけを写す。戻り値の data は、写した点・要素・拘束だけ（新しい id）
 */
export function transferSketch(src: SketchData, srcPlane: PlaneDef, dstPlane: PlaneDef, mode: "project" | "same", ids?: Iterable<string>, shift: P = [0, 0]): TransferResult {
  const pick = ids ? new Set(ids) : null;
  const ents = src.entities.filter((e) => !pick || pick.has(e.id));
  const same = mode === "same";
  const parallel = same || parallelPlanes(srcPlane, dstPlane);
  // 2D → 2D の写し方（same はそのまま）
  const f0 = (q: P): P => (same ? [q[0], q[1]] : toLocal(dstPlane, toWorld(srcPlane, q)));
  const f = (q: P): P => {
    const r = f0(q);
    return [r[0] + shift[0], r[1] + shift[1]];
  };
  // 原点がそのまま原点に写るなら、原点を使った拘束（原点からの距離など）も残せる
  const o2 = f([0, 0]);
  const originKept = Math.hypot(o2[0], o2[1]) < 1e-9;
  // 向きが裏返るか（平行で、法線が反対向きのとき）
  const a = f([1, 0]), b = f([0, 1]);
  const det = (a[0] - o2[0]) * (b[1] - o2[1]) - (a[1] - o2[1]) * (b[0] - o2[0]);
  const flipped = det < 0;
  // 向きが回るとき（X 軸がずれる）は、水平・垂直の拘束は意味が変わるので外す
  const axisAligned = Math.abs(Math.abs(a[0] - o2[0]) - 1) < 1e-6;
  const AXIS_TYPES = new Set(["horizontal", "vertical", "hdistance", "vdistance"]);

  const out: SketchData = { points: [], entities: [], constraints: [] };
  const pmap = new Map<string, string>();
  const pt = (id: string): string => {
    if (id === ORIGIN_ID && originKept) return ORIGIN_ID;
    let n = pmap.get(id);
    if (n) return n;
    const p = src.points.find((q) => q.id === id)!;
    const [x, y] = f([p.x, p.y]);
    const np: SkPoint = { id: uid("p"), x, y };
    out.points.push(np);
    pmap.set(id, np.id);
    return np.id;
  };
  const newPt = (q: P): string => {
    const np: SkPoint = { id: uid("p"), x: q[0], y: q[1] };
    out.points.push(np);
    return np.id;
  };
  const xy = (id: string): P => {
    const p = src.points.find((q) => q.id === id)!;
    return [p.x, p.y];
  };
  const emap = new Map<string, string>();
  let skipped = 0;
  for (const e of ents) {
    const id = uid(e.type[0]);
    const cons = e.type !== "text" && e.construction ? { construction: true } : {};
    if (e.type === "line") out.entities.push({ id, type: "line", p1: pt(e.p1), p2: pt(e.p2), ...cons });
    else if (e.type === "circle") {
      if (parallel) out.entities.push({ id, type: "circle", c: pt(e.c), r: e.r, ...cons });
      else {
        // 斜めの面への投影：円は楕円になる。長い軸は 2 つの面の交わる向き、短い軸は r × cos
        const n1 = unit(srcPlane.normal), n2 = unit(dstPlane.normal);
        const u = unit(cross(n1, n2));
        const k = Math.abs(dot(n1, n2));
        if (k < 1e-3) {
          skipped++;
          continue;
        }
        const c3 = toWorld(srcPlane, xy(e.c));
        out.entities.push({ id, type: "ellipse", c: pt(e.c), p: newPt(toLocal(dstPlane, addv(c3, mulv(u, e.r)))), r: e.r * k, ...cons });
      }
    } else if (e.type === "arc") {
      if (parallel) {
        // 裏返るときは、反時計回りの向きを保つために端を入れ替える
        const [p1, p2] = flipped ? [e.p2, e.p1] : [e.p1, e.p2];
        out.entities.push({ id, type: "arc", c: pt(e.c), p1: pt(p1), p2: pt(p2), ...cons });
      } else {
        // 斜めの面：円弧は、通る点からスプラインにする
        const c = xy(e.c), s = xy(e.p1);
        const [a0, a1] = arcAngles(c, s, xy(e.p2));
        const r = Math.hypot(s[0] - c[0], s[1] - c[1]);
        const n = 12;
        const ptsIds: string[] = [];
        for (let i = 0; i <= n; i++) {
          const t = a0 + ((a1 - a0) * i) / n;
          const q: P = [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
          ptsIds.push(i === 0 ? pt(e.p1) : i === n ? pt(e.p2) : newPt(f(q)));
        }
        out.entities.push({ id, type: "spline", pts: ptsIds, ...cons });
      }
    } else if (e.type === "spline") {
      out.entities.push({ id, type: "spline", pts: e.pts.map(pt), ...cons, ...(e.eq && parallel && !flipped ? { eq: e.eq } : {}) });
    } else if (e.type === "ellipse") {
      if (!parallel) {
        skipped++;
        continue;
      }
      out.entities.push({ id, type: "ellipse", c: pt(e.c), p: pt(e.p), r: e.r, ...cons });
    } else if (e.type === "text") {
      if (!parallel) {
        skipped++;
        continue;
      }
      // 文字の輪郭は基点からの相対座標なので、向き（回転・裏返し）だけ当てる
      const lin = (q: P): P => {
        const w = f(q);
        return [w[0] - o2[0], w[1] - o2[1]];
      };
      const contours = e.contours.map((c) => {
        const r = c.slice();
        const put = (i: number) => {
          const [x, y] = lin([c[i], c[i + 1]]);
          r[i] = Math.round(x * 1e4) / 1e4;
          r[i + 1] = Math.round(y * 1e4) / 1e4;
        };
        put(0);
        let i = 2;
        while (i < c.length) {
          if (c[i] === 0) {
            put(i + 1);
            i += 3;
          } else {
            put(i + 1), put(i + 3), put(i + 5);
            i += 7;
          }
        }
        return r;
      });
      out.entities.push({ ...e, id, p: pt(e.p), contours } as SkEntity);
    }
    emap.set(e.id, id);
  }

  // 拘束：写した要素どうしのものだけ。斜めの面では形が変わるので付けない
  let dropped = false;
  if (parallel) {
    for (const c of src.constraints) {
      const ok = c.refs.every((r) => emap.has(r) || pmap.has(r) || (r === ORIGIN_ID && originKept)) && (axisAligned || !AXIS_TYPES.has(c.type));
      if (!ok) {
        if (c.refs.some((r) => emap.has(r) || pmap.has(r))) dropped = true;
        continue;
      }
      const nc: SkConstraint = { ...c, id: uid("c"), refs: c.refs.map((r) => emap.get(r) ?? pmap.get(r) ?? r) };
      if (c.labelPos) nc.labelPos = f(c.labelPos);
      if (c.at) nc.at = f(c.at);
      out.constraints.push(nc);
    }
  } else dropped = src.constraints.some((c) => c.refs.some((r) => emap.has(r) || pmap.has(r)));
  return { data: out, skipped, droppedConstraints: dropped, entityIds: [...emap.values()] };
}

/** 写した点・要素・拘束を、スケッチに足す */
export function mergeSketch(into: SketchData, add: SketchData) {
  into.points.push(...add.points);
  into.entities.push(...add.entities);
  into.constraints.push(...add.constraints);
}
