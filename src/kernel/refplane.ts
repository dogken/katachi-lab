// 参照平面の計算（形状カーネルに依存しないので、UI からも使える）
import type { PlaneDef, Vec3 } from "../model/types";

/** 参照平面フィーチャーの平面：基準の平面を、法線方向に offset だけ平行にずらす（flip で反対側） */
export function refPlaneDef(f: { base: PlaneDef; offset: number; flip?: boolean; name: string }): PlaneDef {
  const l = Math.hypot(...f.base.normal) || 1;
  const n: Vec3 = [f.base.normal[0] / l, f.base.normal[1] / l, f.base.normal[2] / l];
  const k = f.flip ? -f.offset : f.offset;
  return {
    label: f.name,
    origin: [f.base.origin[0] + n[0] * k, f.base.origin[1] + n[1] * k, f.base.origin[2] + n[2] * k],
    xDir: f.base.xDir,
    normal: f.flip ? [-n[0], -n[1], -n[2]] : n,
  };
}

/**
 * 平面 pl が、参照平面 rp そのものか（位置・向きと、名前も同じ）。
 * 名前も見るのは、距離 0 の参照平面があるとき、基準面（正面など）を参照平面と取り違えないため
 */
export function onRefPlane(rp: { base: PlaneDef; offset: number; flip?: boolean; name: string }, pl: PlaneDef): boolean {
  const p = refPlaneDef(rp);
  return p.label === pl.label && samePlane(p, pl);
}

/** 2 つの平面が同じか（位置・向き・x の向き） */
export function samePlane(a: PlaneDef, b: PlaneDef, eps = 1e-6): boolean {
  const d = (u: Vec3, v: Vec3) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
  return d(a.origin, b.origin) < eps && d(a.normal, b.normal) < eps && d(a.xDir, b.xDir) < eps;
}

type RefPlaneLike = { id: string; type: string; base: PlaneDef; offset: number; flip?: boolean; name: string; baseRef?: string; suppressed?: boolean };
type SyncItem = { id: string; type: string; planeRef?: string; plane?: PlaneDef; baseRef?: string; base?: PlaneDef; suppressed?: boolean };

/**
 * 参照平面につながっているものの位置を、いまの参照平面に合わせる（前のフィーチャーから順に）：
 * ・参照平面の上に描いたスケッチ（planeRef）の平面
 * ・別の参照平面を元にした参照平面（baseRef）の元の平面（元が動けば、その上の参照平面も、さらにその上のスケッチも動く）
 * つながっている参照平面が消えていたら、最後の位置のまま。変えたかどうかを返す
 */
export function syncSketchPlanes(doc: { features: { id: string; type: string }[] }): boolean {
  let changed = false;
  const fs = doc.features as SyncItem[];
  const refOf = (id: string | undefined) => (id ? (fs.find((x) => x.id === id && x.type === "refplane") as RefPlaneLike | undefined) : undefined);
  for (const f of fs) {
    if (f.type === "refplane" && f.baseRef && f.base) {
      const rp = refOf(f.baseRef);
      if (!rp || rp === (f as unknown)) continue;
      const p = refPlaneDef(rp);
      if (samePlane(p, f.base, 1e-9) && f.base.label === p.label) continue;
      f.base = p;
      changed = true;
    } else if (f.type === "sketch" && f.planeRef && f.plane) {
      const rp = refOf(f.planeRef);
      if (!rp) continue;
      const p = refPlaneDef(rp);
      if (samePlane(p, f.plane, 1e-9) && f.plane.label === p.label) continue;
      f.plane = p;
      changed = true;
    }
  }
  return changed;
}

/**
 * 参照平面とぴったり同じ平面の上にあるのに、つながっていないものをつなぐ：
 * スケッチ（planeRef）と、別の参照平面を元にした参照平面（baseRef）。そのフィーチャーより前にある参照平面だけを見る。
 * 前の版で保存したファイルを開いたときと、参照平面を作った・直したときに使う
 */
export function linkSketchPlanes(doc: { features: { id: string; type: string }[] }): void {
  const fs = doc.features as SyncItem[];
  const before = (i: number, pl: PlaneDef) => fs.slice(0, i).find((x) => x.type === "refplane" && !x.suppressed && onRefPlane(x as unknown as RefPlaneLike, pl));
  fs.forEach((f, i) => {
    if (f.type === "sketch" && !f.planeRef && f.plane) {
      const rp = before(i, f.plane);
      if (rp) f.planeRef = rp.id;
    } else if (f.type === "refplane" && !f.baseRef && f.base) {
      const rp = before(i, f.base);
      if (rp) f.baseRef = rp.id;
    }
  });
}
