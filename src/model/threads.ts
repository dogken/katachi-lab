// メートルねじ（並目）の寸法：呼び径 d・ピッチ P・めねじの内径 D1（下穴の目安）
export interface MetricThread {
  size: string;
  d: number;
  pitch: number;
  /** めねじの内径（＝タップの下穴の目安） */
  d1: number;
}

export const METRIC_THREADS: MetricThread[] = [
  { size: "M2", d: 2, pitch: 0.4, d1: 1.6 },
  { size: "M2.5", d: 2.5, pitch: 0.45, d1: 2.05 },
  { size: "M3", d: 3, pitch: 0.5, d1: 2.5 },
  { size: "M4", d: 4, pitch: 0.7, d1: 3.3 },
  { size: "M5", d: 5, pitch: 0.8, d1: 4.2 },
  { size: "M6", d: 6, pitch: 1, d1: 5 },
  { size: "M8", d: 8, pitch: 1.25, d1: 6.8 },
  { size: "M10", d: 10, pitch: 1.5, d1: 8.5 },
  { size: "M12", d: 12, pitch: 1.75, d1: 10.2 },
  { size: "M16", d: 16, pitch: 2, d1: 14 },
  { size: "M20", d: 20, pitch: 2.5, d1: 17.5 },
];

/**
 * 面の直径から、ねじの呼びを選ぶ。
 * おねじは外径（呼び径）と、めねじは下穴（内径）か呼び径のどちらかと、いちばん近いもの（±0.3mm 以内）
 */
export function threadSizeFor(diameter: number, internal: boolean): MetricThread | undefined {
  let best: MetricThread | undefined;
  let bd = 0.3;
  for (const t of METRIC_THREADS) {
    const cands = internal ? [t.d1, t.d] : [t.d];
    for (const c of cands) {
      const e = Math.abs(c - diameter);
      if (e < bd) ((bd = e), (best = t));
    }
  }
  return best;
}
