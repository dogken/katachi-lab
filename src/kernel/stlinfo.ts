// STL の簡単な情報（画面側とワーカー側の両方で使う。OpenCascade には依存しない）

export const STL_MAX_TRIANGLES = 60000;

/** STL の三角形の数（バイナリはヘッダーから、テキストは facet の数から） */
export function stlTriangleCount(bytes: Uint8Array): number {
  if (bytes.length >= 84) {
    const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    if (84 + n * 50 === bytes.length) return n;
  }
  const text = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024 * 1024)));
  return (text.match(/facet\s+normal/gi) ?? []).length;
}
