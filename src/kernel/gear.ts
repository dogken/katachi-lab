// インボリュート歯車の歯形（2D）。形状カーネルに依存しない純粋な計算。
// 標準の並歯（歯末のたけ = m、歯元のたけ = 1.25m、転位なし）。歯元の丸み（トロコイド）は省略して直線でつなぐ。
import type { Segment } from "../sketch/profiles";
import { splineBeziers } from "../sketch/spline";

type P = [number, number];
const inv = (a: number) => Math.tan(a) - a;
const pol = (r: number, t: number): P => [r * Math.cos(t), r * Math.sin(t)];

export interface GearDims {
  /** ピッチ円の直径 */
  pitch: number;
  /** 歯先円（外径） */
  outside: number;
  /** 歯底円 */
  root: number;
  /** 基礎円 */
  base: number;
}

export function gearDims(m: number, z: number, alphaDeg = 20): GearDims {
  const r = (m * z) / 2;
  return { pitch: 2 * r, outside: 2 * (r + m), root: 2 * (r - 1.25 * m), base: 2 * r * Math.cos((alphaDeg * Math.PI) / 180) };
}

/** 歯車の値のチェック。問題があれば利用者向けのメッセージ */
export function gearProblem(m: number, z: number, alphaDeg: number, bore: number): string | null {
  if (!(m > 0)) return "モジュールは 0 より大きい値にしてください（例：1、1.5、2）。";
  if (!Number.isInteger(z) || z < 6) return "歯数は 6 以上の整数にしてください。";
  if (z > 400) return "歯数が多すぎます（400 まで）。";
  if (!(alphaDeg >= 10 && alphaDeg <= 35)) return "圧力角は 10〜35° にしてください（ふつうは 20°）。";
  const d = gearDims(m, z, alphaDeg);
  if (bore < 0) return "軸穴径は 0 以上にしてください。";
  if (bore > 0 && bore >= d.root - 2 * m) return `軸穴が大きすぎます。歯底円 ⌀${d.root.toFixed(2)} より十分小さくしてください。`;
  return null;
}

/** 歯形の閉じた輪郭（反時計回り）。中心は原点 */
export function gearProfile(m: number, z: number, alphaDeg = 20): Segment[] {
  const al = (alphaDeg * Math.PI) / 180;
  const r = (m * z) / 2;
  const rb = r * Math.cos(al);
  const ra = r + m;
  const rf = r - 1.25 * m;
  // 基礎円上での歯の半角（歯の中心線から）。ピッチ円上の歯厚 = πm/2
  const psi = Math.PI / (2 * z) + inv(al);
  /** 半径 rho での、歯の中心線からの半角 */
  const half = (rho: number) => psi - inv(Math.acos(Math.min(1, rb / rho)));
  const rs = Math.max(rb, rf);
  // 歯先がとがる（半角が 0 以下）ときは、歯先円を小さくする
  let rTip = ra;
  while (half(rTip) <= 0.002 && rTip > rs + 1e-6) rTip -= m * 0.02;
  const N = 6;
  const flank = (sign: number, phi: number): P[] => {
    const pts: P[] = [];
    for (let k = 0; k <= N; k++) {
      const rho = rs + ((rTip - rs) * k) / N;
      pts.push(pol(rho, phi + sign * half(rho)));
    }
    return pts;
  };
  const segs: Segment[] = [];
  const line = (a: P, b: P) => segs.push({ kind: "line", a, b });
  const arc = (rr: number, t0: number, t1: number) => segs.push({ kind: "arc", a: pol(rr, t0), b: pol(rr, t1), mid: pol(rr, (t0 + t1) / 2), c: [0, 0], r: rr });
  const curve = (pts: P[]) => {
    const list = splineBeziers(pts);
    segs.push({ kind: "bezier", a: pts[0], b: pts[pts.length - 1], list });
  };
  const rootHalf = rf < rb ? psi : half(rf);
  for (let i = 0; i < z; i++) {
    const phi = (2 * Math.PI * i) / z;
    // 歯元：歯底円から基礎円まで（歯底円の方が小さいときだけ）半径方向の直線
    if (rf < rb) line(pol(rf, phi - psi), pol(rb, phi - psi));
    curve(flank(-1, phi)); // 片側の歯面（歯元 → 歯先）
    arc(rTip, phi - half(rTip), phi + half(rTip)); // 歯先
    curve(flank(1, phi).reverse()); // 反対側の歯面（歯先 → 歯元）
    if (rf < rb) line(pol(rb, phi + psi), pol(rf, phi + psi));
    // 歯底：次の歯まで
    const next = (2 * Math.PI * (i + 1)) / z;
    arc(rf, phi + rootHalf, next - rootHalf);
  }
  return segs;
}
