// スプライン（自由曲線）：通過点をなめらかにつなぐ曲線。
// 通過点から 3 次ベジェ曲線の列を作る（Catmull-Rom 方式）。カーネル・表示・当たり判定で共通に使う。
export type P2 = [number, number];
export interface Bezier {
  a: P2;
  c1: P2;
  c2: P2;
  b: P2;
}

/** 通過点 → ベジェ曲線の列。各通過点での接線は、前後の点を結ぶ向き（端は隣の点へ向かう向き） */
export function splineBeziers(pts: P2[]): Bezier[] {
  const n = pts.length;
  if (n < 2) return [];
  const tan = (i: number): P2 => {
    if (n === 2) return [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]];
    if (i === 0) return [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]];
    if (i === n - 1) return [pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]];
    // 前後の区間の長さで重み付け（点の間隔が不揃いでも暴れにくい）
    const d0 = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) || 1;
    const d1 = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) || 1;
    const ux = (pts[i][0] - pts[i - 1][0]) / d0 + (pts[i + 1][0] - pts[i][0]) / d1;
    const uy = (pts[i][1] - pts[i - 1][1]) / d0 + (pts[i + 1][1] - pts[i][1]) / d1;
    const ul = Math.hypot(ux, uy) || 1;
    return [ux / ul, uy / ul];
  };
  const out: Bezier[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = pts[i], b = pts[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t0 = tan(i), t1 = tan(i + 1);
    // 端の接線は区間の向きそのもの（長さを正規化）
    const nz = (t: P2): P2 => {
      const l = Math.hypot(t[0], t[1]) || 1;
      return [t[0] / l, t[1] / l];
    };
    t0 = nz(t0);
    t1 = nz(t1);
    const k = len / 3;
    out.push({ a, c1: [a[0] + t0[0] * k, a[1] + t0[1] * k], c2: [b[0] - t1[0] * k, b[1] - t1[1] * k], b });
  }
  return out;
}

export function bezierAt(z: Bezier, t: number): P2 {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return [w0 * z.a[0] + w1 * z.c1[0] + w2 * z.c2[0] + w3 * z.b[0], w0 * z.a[1] + w1 * z.c1[1] + w2 * z.c2[1] + w3 * z.b[1]];
}

/** 曲線を折れ線で近似（始点〜終点を含む） */
export function sampleBeziers(list: Bezier[], perSeg = 16): P2[] {
  const out: P2[] = [];
  list.forEach((z, i) => {
    for (let k = i === 0 ? 0 : 1; k <= perSeg; k++) out.push(bezierAt(z, k / perSeg));
  });
  return out;
}

export function reverseBezier(z: Bezier): Bezier {
  return { a: z.b, c1: z.c2, c2: z.c1, b: z.a };
}
