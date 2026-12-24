// Material You（Material 3）のダイナミックカラー。
// 1つの「シードカラー」から配色全体を生成し、CSS 変数 --md-sys-color-* に流し込む。
import { argbFromHex, hexFromArgb, Hct, MaterialDynamicColors, SchemeTonalSpot } from "@material/material-color-utilities";

const ROLES = [
  "primary", "onPrimary", "primaryContainer", "onPrimaryContainer",
  "secondary", "onSecondary", "secondaryContainer", "onSecondaryContainer",
  "tertiary", "onTertiary", "tertiaryContainer", "onTertiaryContainer",
  "error", "onError", "errorContainer", "onErrorContainer",
  "surface", "onSurface", "surfaceVariant", "onSurfaceVariant",
  "surfaceDim", "surfaceBright",
  "surfaceContainerLowest", "surfaceContainerLow", "surfaceContainer", "surfaceContainerHigh", "surfaceContainerHighest",
  "outline", "outlineVariant", "inverseSurface", "inverseOnSurface", "inversePrimary", "scrim", "shadow",
] as const;

const kebab = (s: string) => s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());

export type ThemeMode = "light" | "dark" | "system";
/** ダークモードの背景の色：ネイビー（紺）／ブラック（黒に近い灰色） */
export type DarkTone = "navy" | "black";

export const SEEDS = [
  { name: "カタチ（ティール）", hex: "#00a88f" },
  { name: "ブルー", hex: "#4a6fa5" },
  { name: "ティール", hex: "#2f7d74" },
  { name: "グリーン", hex: "#4f7a3a" },
  { name: "オレンジ", hex: "#b4652a" },
  { name: "ローズ", hex: "#a2476b" },
  { name: "パープル", hex: "#6b56a8" },
];

let current = { seed: SEEDS[0].hex, mode: "system" as ThemeMode, tone: "navy" as DarkTone };
const listeners = new Set<() => void>();
export const onThemeChange = (fn: () => void) => listeners.add(fn);
/** テーマ（色）を変えた回数。色に合わせて描いたものを、描き直すかどうかの判断に使う */
let themeVer = 0;
export const themeVersion = () => themeVer;

export function isDark(): boolean {
  if (current.mode === "system") return matchMedia("(prefers-color-scheme: dark)").matches;
  return current.mode === "dark";
}

/** 現在の配色から色を取り出す（Three.js のビューポート用） */
export function color(role: (typeof ROLES)[number]): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--md-sys-color-${kebab(role)}`).trim();
}

/**
 * ネイビーのダークモード：背景・面の色（surface 系）を、紺色の色相で作り直す。
 * Material の標準のダークは黒に近く、長く見ると強すぎることがあるので、少し明るく、青みを持たせる
 */
const NAVY_HUE = 255;
const NAVY: Partial<Record<(typeof ROLES)[number], [number, number]>> = {
  // 役割: [彩度, 明るさ（トーン）]
  surface: [16, 13],
  surfaceDim: [16, 11],
  surfaceBright: [16, 28],
  surfaceContainerLowest: [16, 9],
  surfaceContainerLow: [16, 16],
  surfaceContainer: [16, 19],
  surfaceContainerHigh: [16, 23],
  surfaceContainerHighest: [16, 28],
  surfaceVariant: [14, 32],
  outlineVariant: [14, 36],
  outline: [12, 62],
  inverseSurface: [10, 90],
  shadow: [10, 2],
};

export function applyTheme(seed = current.seed, mode = current.mode, tone = current.tone ?? "navy") {
  current = { seed, mode, tone };
  try {
    localStorage.setItem("theme", JSON.stringify(current));
  } catch {
    /* ignore */
  }
  const dark = isDark();
  const scheme = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seed)), dark, 0);
  const root = document.documentElement;
  for (const role of ROLES) {
    const dc = (MaterialDynamicColors as any)[role];
    const navy = dark && tone === "navy" ? NAVY[role] : undefined;
    const argb = navy ? Hct.from(NAVY_HUE, navy[0], navy[1]).toInt() : dc.getArgb(scheme);
    root.style.setProperty(`--md-sys-color-${kebab(role)}`, hexFromArgb(argb));
  }
  root.dataset.tone = dark ? tone : "light";
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
  themeVer++;
  listeners.forEach((l) => l());
}

export function initTheme() {
  try {
    const saved = JSON.parse(localStorage.getItem("theme") ?? "null");
    if (saved?.seed) current = { ...saved, tone: saved.tone === "black" ? "black" : "navy" };
  } catch {
    /* ignore */
  }
  applyTheme();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => current.mode === "system" && applyTheme());
}

export const themeState = () => ({ ...current });
