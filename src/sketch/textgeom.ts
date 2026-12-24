// 文字の輪郭データ（フォントに依存しない部分）。プロファイル計算・表示で使う
/**
 * 1つの輪郭：[始点x, 始点y, ...区間]。
 * 区間は 0（直線）: x, y ／ 1（3次ベジェ）: c1x, c1y, c2x, c2y, x, y。座標は文字の基点からの mm（y は上向き）
 */
export type TextContour = number[];

/** 輪郭を区間の列にする（基点 (ox, oy) を足す） */
export function contourSegments(c: TextContour, ox: number, oy: number): ({ kind: "line"; a: [number, number]; b: [number, number] } | { kind: "bezier"; a: [number, number]; c1: [number, number]; c2: [number, number]; b: [number, number] })[] {
  const out: ReturnType<typeof contourSegments> = [];
  let p: [number, number] = [c[0] + ox, c[1] + oy];
  let i = 2;
  while (i < c.length) {
    if (c[i] === 0) {
      const b: [number, number] = [c[i + 1] + ox, c[i + 2] + oy];
      out.push({ kind: "line", a: p, b });
      p = b;
      i += 3;
    } else {
      const b: [number, number] = [c[i + 5] + ox, c[i + 6] + oy];
      out.push({ kind: "bezier", a: p, c1: [c[i + 1] + ox, c[i + 2] + oy], c2: [c[i + 3] + ox, c[i + 4] + oy], b });
      p = b;
      i += 7;
    }
  }
  return out;
}

/** 表示・当たり判定用の折れ線 */
export function contourPoly(c: TextContour, ox: number, oy: number, n = 6): [number, number][] {
  const out: [number, number][] = [[c[0] + ox, c[1] + oy]];
  for (const s of contourSegments(c, ox, oy)) {
    if (s.kind === "line") out.push(s.b);
    else
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t;
        out.push([
          u * u * u * s.a[0] + 3 * u * u * t * s.c1[0] + 3 * u * t * t * s.c2[0] + t * t * t * s.b[0],
          u * u * u * s.a[1] + 3 * u * u * t * s.c1[1] + 3 * u * t * t * s.c2[1] + t * t * t * s.b[1],
        ]);
      }
  }
  return out;
}
