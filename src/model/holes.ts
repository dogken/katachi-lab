// 穴ウィザードの規格データ（メートルねじ：JIS / ISO の代表値）
// 実際の設計では、使うねじや社内規格の表で確認してください。

export type HoleKind = "simple" | "counterbore" | "countersink" | "tapped";

export interface HoleSpec {
  size: string;
  /** タップ下穴径（タップ穴の下穴ドリル径） */
  tapDrill: number;
  /** ボルト・ねじを通す穴の径（通し穴・中級） */
  clearance: number;
  /** ザグリ径・ザグリ深さ（六角穴付きボルト用） */
  cbDiameter: number;
  cbDepth: number;
  /** 皿穴の径（皿小ねじ用・90°） */
  csDiameter: number;
}

export const HOLE_SPECS: HoleSpec[] = [
  { size: "M3", tapDrill: 2.5, clearance: 3.4, cbDiameter: 6.5, cbDepth: 3.3, csDiameter: 6.3 },
  { size: "M4", tapDrill: 3.3, clearance: 4.5, cbDiameter: 8, cbDepth: 4.4, csDiameter: 9.4 },
  { size: "M5", tapDrill: 4.2, clearance: 5.5, cbDiameter: 9.5, cbDepth: 5.4, csDiameter: 10.4 },
  { size: "M6", tapDrill: 5, clearance: 6.6, cbDiameter: 11, cbDepth: 6.5, csDiameter: 12.6 },
  { size: "M8", tapDrill: 6.8, clearance: 9, cbDiameter: 14, cbDepth: 8.6, csDiameter: 17.3 },
  { size: "M10", tapDrill: 8.5, clearance: 11, cbDiameter: 17.5, cbDepth: 10.8, csDiameter: 20 },
  { size: "M12", tapDrill: 10.2, clearance: 13.5, cbDiameter: 20, cbDepth: 13, csDiameter: 24 },
];

export const HOLE_KIND_LABEL: Record<HoleKind, string> = {
  simple: "単純穴",
  counterbore: "ザグリ穴",
  countersink: "皿穴",
  tapped: "タップ穴",
};

/** 規格サイズを選んだときの寸法 */
export function holeDims(kind: HoleKind, size: string) {
  const s = HOLE_SPECS.find((x) => x.size === size);
  if (!s) return null;
  return {
    diameter: kind === "tapped" ? s.tapDrill : s.clearance,
    cbDiameter: s.cbDiameter,
    cbDepth: s.cbDepth,
    csDiameter: s.csDiameter,
  };
}

/** 穴の説明文（ツリーや図面用）例：「M6 ザグリ穴 ⌀6.6 / ⌀11 深さ6.5」 */
export function holeCallout(h: { kind: HoleKind; size: string; diameter: number; through: boolean; depth: number; cbDiameter?: number; cbDepth?: number; csDiameter?: number; csAngle?: number }) {
  const d = h.through ? "貫通" : `深さ${h.depth}`;
  const sz = h.size !== "custom" ? `${h.size} ` : "";
  switch (h.kind) {
    case "simple":
      return `${sz}⌀${h.diameter} ${d}`;
    case "counterbore":
      return `${sz}ザグリ ⌀${h.diameter} ${d}、⌀${h.cbDiameter} 深さ${h.cbDepth}`;
    case "countersink":
      return `${sz}皿 ⌀${h.diameter} ${d}、⌀${h.csDiameter}×${h.csAngle ?? 90}°`;
    case "tapped":
      return `${h.size !== "custom" ? h.size : "タップ"} ${d}（下穴 ⌀${h.diameter}）`;
  }
}
