// 数式曲線（SOLIDWORKS の「方程式駆動曲線」）：y = f(x)、または x = f(t), y = g(t) の式から、スケッチの曲線を作る。
// 曲線は、式の上の点を通るスプラインにする。点はすべて固定（式で決まるので、ドラッグでは動かない）。
// 式には変数（パラメータ）も使えるので、変数を変えたら点を計算し直す（regenEqCurves）。
import type { CadDocument, EqCurve, SketchData, SketchFeature } from "../model/types";
import { ExprError, evaluate } from "../model/expr";
import { addConstraint, addPoint, addSpline } from "./ops";

/** 点の数の範囲 */
export const EQ_MIN_N = 3;
export const EQ_MAX_N = 200;

/**
 * 式の上の点を計算する。lookup：変数の値。エラーなら ExprError を投げる。
 * x・t の範囲（t0・t1）も式で書ける（「0」「2*pi」「幅」など）
 */
export function sampleEqCurve(eq: EqCurve, lookup: (name: string) => number | undefined = () => undefined): [number, number][] {
  const ev = (src: string, what: string, extra?: Record<string, number>) => {
    if (!src.trim()) throw new ExprError(`${what}が空です`);
    try {
      return evaluate(src, (n) => extra?.[n] ?? lookup(n));
    } catch (e) {
      throw new ExprError(`${what}：${(e as Error).message}`);
    }
  };
  const v = eq.mode === "xy" ? "x" : "t";
  const t0 = ev(eq.t0, `${v} の始まり`), t1 = ev(eq.t1, `${v} の終わり`);
  if (!(Math.abs(t1 - t0) > 1e-9)) throw new ExprError(`${v} の始まりと終わりが同じです`);
  const n = Math.round(eq.n);
  if (!(n >= EQ_MIN_N && n <= EQ_MAX_N)) throw new ExprError(`点の数は ${EQ_MIN_N}〜${EQ_MAX_N} にしてください`);
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = t0 + ((t1 - t0) * i) / (n - 1);
    const x = eq.mode === "xy" ? t : ev(eq.x, "x の式", { t });
    const y = ev(eq.y, "y の式", eq.mode === "xy" ? { x: t } : { t });
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ExprError(`${v} = ${t} で計算できません`);
    out.push([x, y]);
  }
  // 同じ所に重なった点（閉じた曲線の最後の点など）は 1 つにする
  const dedup = out.filter((p, i) => i === 0 || Math.hypot(p[0] - out[i - 1][0], p[1] - out[i - 1][1]) > 1e-7);
  if (dedup.length < 2) throw new ExprError("曲線が点になってしまいます");
  return dedup;
}

/** スケッチに数式曲線を加える（点はすべて固定）。加えたスプラインの id */
export function addEqCurve(sk: SketchData, eq: EqCurve, pts: [number, number][]): string {
  const ids = pts.map((p) => {
    const pt = addPoint(sk, p[0], p[1]);
    addConstraint(sk, "fix", [pt.id], undefined, { at: [p[0], p[1]] });
    return pt.id;
  });
  const e = addSpline(sk, ids);
  (e as Extract<typeof e, { type: "spline" }>).eq = { ...eq };
  return e.id;
}

/** 数式曲線を消す（曲線の点と、その点に付いた拘束もいっしょに） */
export function removeEqCurve(sk: SketchData, id: string) {
  const e = sk.entities.find((x) => x.id === id);
  if (e?.type !== "spline") return;
  const pts = new Set(e.pts);
  // ほかの要素も使っている点は残す
  for (const o of sk.entities) if (o.id !== id) for (const p of entityPoints(o)) pts.delete(p);
  sk.entities = sk.entities.filter((x) => x.id !== id);
  sk.constraints = sk.constraints.filter((c) => !c.refs.some((r) => pts.has(r) || r === id));
  sk.points = sk.points.filter((p) => !pts.has(p.id));
}

function entityPoints(e: SketchData["entities"][number]): string[] {
  switch (e.type) {
    case "line":
    case "arc":
      return e.type === "line" ? [e.p1, e.p2] : [e.c, e.p1, e.p2];
    case "circle":
      return [e.c];
    case "spline":
      return e.pts;
    case "text":
      return [e.p];
    case "ellipse":
      return [e.c, e.p];
    default:
      return [];
  }
}

/** 数式曲線の点か（固定のアイコンを出さない・ドラッグしない） */
export function eqCurvePoints(sk: SketchData): Set<string> {
  const out = new Set<string>();
  for (const e of sk.entities) if (e.type === "spline" && e.eq) e.pts.forEach((p) => out.add(p));
  return out;
}

/**
 * 変数が変わったときなどに、数式曲線の点を計算し直す。点の数が同じなら点を動かし、
 * 違えば作り直す。計算できない曲線はそのまま（エラーは返す）
 */
export function regenEqCurves(doc: CadDocument, lookup: (name: string) => number | undefined): string[] {
  const errors: string[] = [];
  for (const f of doc.features) {
    if (f.type !== "sketch") continue;
    const sk = (f as SketchFeature).sketch;
    for (const e of sk.entities) {
      if (e.type !== "spline" || !e.eq) continue;
      let pts: [number, number][];
      try {
        pts = sampleEqCurve(e.eq, lookup);
      } catch (err) {
        errors.push(`${f.name}：${(err as Error).message}`);
        continue;
      }
      if (pts.length !== e.pts.length) continue; // 点の数が変わるときは、編集で作り直す
      e.pts.forEach((id, i) => {
        const p = sk.points.find((q) => q.id === id);
        if (p) [p.x, p.y] = pts[i];
        const fix = sk.constraints.find((c) => c.type === "fix" && c.refs[0] === id);
        if (fix) fix.at = [pts[i][0], pts[i][1]];
      });
    }
  }
  return errors;
}
