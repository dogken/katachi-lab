// 材料と密度（g/cm³）。質量 = 体積 × 密度。ロボコンでよく使う材料を中心に
export interface Material {
  id: string;
  name: string;
  /** 密度 g/cm³ */
  density: number;
  /** どんなところに使うか */
  note: string;
}

export const MATERIALS: Material[] = [
  { id: "a5052", name: "アルミニウム（A5052）", density: 2.68, note: "板金・フレーム。軽くて加工しやすい" },
  { id: "a2017", name: "アルミニウム（A2017 ジュラルミン）", density: 2.79, note: "強度が必要な削り出し部品" },
  { id: "a6063", name: "アルミニウム（A6063 アルミフレーム）", density: 2.69, note: "アルミフレーム（押し出し材）" },
  { id: "steel", name: "鋼（SS400・S45C）", density: 7.85, note: "シャフト・強度が必要な部品" },
  { id: "sus304", name: "ステンレス（SUS304）", density: 7.93, note: "さびにくい部品・ボルト" },
  { id: "brass", name: "真ちゅう（C3604）", density: 8.5, note: "スペーサー・ブッシュ" },
  { id: "pla", name: "PLA（3D プリンター）", density: 1.24, note: "3D プリント部品（中身 100% の場合）" },
  { id: "petg", name: "PETG（3D プリンター）", density: 1.27, note: "3D プリント部品（中身 100% の場合）" },
  { id: "abs", name: "ABS 樹脂", density: 1.05, note: "樹脂部品・3D プリント" },
  { id: "pom", name: "POM（ジュラコン）", density: 1.41, note: "ギア・すべる部品" },
  { id: "mcnylon", name: "MC ナイロン", density: 1.16, note: "ギア・ローラー" },
  { id: "acrylic", name: "アクリル板", density: 1.19, note: "レーザーカットの板" },
  { id: "pc", name: "ポリカーボネート板", density: 1.2, note: "割れにくい板・カバー" },
  { id: "mdf", name: "MDF", density: 0.75, note: "レーザーカットの試作" },
  { id: "plywood", name: "合板（ベニヤ）", density: 0.55, note: "土台・試作" },
];

export const DEFAULT_MATERIAL = "a5052";

export function materialOf(id: string | undefined): Material {
  return MATERIALS.find((m) => m.id === id) ?? MATERIALS.find((m) => m.id === DEFAULT_MATERIAL)!;
}

/** 体積 mm³ と材料から質量 g（1 cm³ = 1000 mm³） */
export function massOf(volumeMm3: number, materialId: string | undefined): number {
  return (volumeMm3 / 1000) * materialOf(materialId).density;
}

export function fmtMass(g: number): string {
  return g >= 1000 ? `${(Math.round(g) / 1000).toLocaleString("ja-JP", { maximumFractionDigits: 3 })} kg` : `${(Math.round(g * 10) / 10).toLocaleString("ja-JP")} g`;
}
