// 表示と操作の設定：マウス操作の型・ホイールの向き・画面の大きさ。ブラウザ（localStorage）に覚えておく。

export type NavPreset = "katachi" | "solidworks" | "fusion" | "blender" | "onshape";

export interface NavPresetInfo {
  id: NavPreset;
  label: string;
  /** 操作の説明（[操作, 動き]） */
  rows: [string, string][];
}

export const NAV_PRESETS: NavPresetInfo[] = [
  { id: "katachi", label: "カタチラボ（標準）", rows: [["中ボタン ドラッグ", "回転"], ["右ドラッグ", "移動"], ["ホイール", "ズーム"]] },
  { id: "solidworks", label: "SOLIDWORKS", rows: [["中ボタン ドラッグ", "回転"], ["Ctrl + 中ボタン ドラッグ", "移動"], ["ホイール", "ズーム"]] },
  { id: "fusion", label: "Fusion", rows: [["中ボタン ドラッグ", "移動"], ["Shift + 中ボタン ドラッグ", "回転"], ["ホイール", "ズーム"]] },
  { id: "blender", label: "Blender", rows: [["中ボタン ドラッグ", "回転"], ["Shift + 中ボタン ドラッグ", "移動"], ["ホイール", "ズーム"]] },
  { id: "onshape", label: "Onshape", rows: [["右ドラッグ", "回転"], ["中ボタン ドラッグ", "移動"], ["ホイール", "ズーム"]] },
];

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

/** 表示スタイル：シェーディング＋エッジ／シェーディングだけ／ワイヤーフレーム（線だけ） */
export type DisplayStyle = "shaded-edges" | "shaded" | "wireframe";
export const DISPLAY_STYLES: { id: DisplayStyle; label: string; icon: string; text: string }[] = [
  { id: "shaded-edges", label: "シェーディング＋エッジ", icon: "deployed_code", text: "面に色を塗り、エッジの線も描きます（ふつうの表示）。" },
  { id: "shaded", label: "シェーディング", icon: "view_in_ar", text: "面だけを塗り、エッジの線は描きません。形の丸みや陰が見やすくなります。" },
  { id: "wireframe", label: "ワイヤーフレーム", icon: "grid_view", text: "エッジの線だけで描きます。奥の形や穴の位置まで透けて見えます。" },
];

/** 画面の表示（プリセットでまとめて切り替えられる。最後の状態を覚えて、次に起動したときも同じにする） */
export interface DisplayPrefs {
  /** 基準面（正面・平面・右側面） */
  planes: boolean;
  /** 原点の座標軸（赤・緑・青の線） */
  axes: boolean;
  /** 3D 画面の床の方眼（XZ 平面） */
  grid: boolean;
  style: DisplayStyle;
  projection: "ortho" | "persp";
  /** 画面下の履歴（タイムライン） */
  timeline: boolean;
  /** ビューキューブ（右上の立方体） */
  viewCube: boolean;
}
export const DEFAULT_DISPLAY: DisplayPrefs = { planes: true, axes: true, grid: true, style: "shaded-edges", projection: "ortho", timeline: true, viewCube: true };

/** 用意してあるプリセット */
export const DISPLAY_PRESETS: { id: string; label: string; icon: string; text: string; display: DisplayPrefs }[] = [
  { id: "standard", label: "標準", icon: "tune", text: "基準面・座標軸・タイムラインを出す、ふつうの表示", display: { ...DEFAULT_DISPLAY } },
  { id: "clean", label: "すっきり", icon: "crop_free", text: "基準面・座標軸・タイムラインを隠して、形だけを大きく見る", display: { planes: false, axes: false, grid: false, style: "shaded-edges", projection: "ortho", timeline: false, viewCube: true } },
  { id: "wire", label: "線で見る", icon: "grid_view", text: "ワイヤーフレームで、中の形や穴の位置まで見る", display: { planes: true, axes: true, grid: true, style: "wireframe", projection: "ortho", timeline: true, viewCube: true } },
  { id: "show", label: "見せる", icon: "photo_camera", text: "透視投影・エッジなしで、写真のように見せる（発表やスクリーンショットに）", display: { planes: false, axes: false, grid: false, style: "shaded", projection: "persp", timeline: false, viewCube: false } },
];

export interface Prefs {
  nav: NavPreset;
  /** ホイールを手前に回したときに拡大する（SOLIDWORKS の「ズームの向きを逆にする」と同じ） */
  wheelInvert: boolean;
  /** 画面全体の大きさ（1 = 100%） */
  uiScale: number;
  /** 3D 画面の上に、操作のヒント（電球の吹き出し）を出す */
  hints: boolean;
  /** ヒントの吹き出しを、ふつうの位置からずらした量（px） */
  hintPos: [number, number];
  /** 画面の表示（基準面・表示スタイル など） */
  display: DisplayPrefs;
  /** 自分で保存したプリセット */
  userPresets: { name: string; display: DisplayPrefs }[];
  /** スケッチの最初の寸法で、スケッチ全体を拡大・縮小する（SOLIDWORKS と同じ） */
  scaleFirstDim: boolean;
  /** スケッチの方眼（グリッド）とマウスの座標を出す */
  sketchGrid: boolean;
  /** スケッチで、何もないところでは方眼の交点に吸い付く */
  gridSnap: boolean;
  /** 3D 画面の下の、視点のボタン（回転・移動・ズーム・全体表示など） */
  navBar: boolean;
  /** STL・3MF（3D プリンター用）は、画面の上（Y）がスライサーの上（Z）になるように書き出す */
  printZUp: boolean;
}

const DEFAULTS: Prefs = { nav: "katachi", wheelInvert: false, uiScale: 1, hints: true, hintPos: [0, 0], display: { ...DEFAULT_DISPLAY }, userPresets: [], scaleFirstDim: true, sketchGrid: true, gridSnap: false, navBar: true, printZUp: true };

/** 保存されていた表示の設定を、確かめてから使う（知らない値は既定に） */
export function cleanDisplay(v: unknown): DisplayPrefs {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const b = (k: keyof DisplayPrefs) => (typeof o[k] === "boolean" ? (o[k] as boolean) : (DEFAULT_DISPLAY[k] as boolean));
  return {
    planes: b("planes"),
    axes: b("axes"),
    grid: b("grid"),
    style: DISPLAY_STYLES.some((s) => s.id === o.style) ? (o.style as DisplayStyle) : DEFAULT_DISPLAY.style,
    projection: o.projection === "persp" ? "persp" : "ortho",
    timeline: b("timeline"),
    viewCube: b("viewCube"),
  };
}
export function sameDisplay(a: DisplayPrefs, b: DisplayPrefs) {
  return (Object.keys(DEFAULT_DISPLAY) as (keyof DisplayPrefs)[]).every((k) => a[k] === b[k]);
}
const KEY = "katachi-prefs";

export function loadPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      nav: NAV_PRESETS.some((p) => p.id === v.nav) ? v.nav : DEFAULTS.nav,
      wheelInvert: !!v.wheelInvert,
      uiScale: typeof v.uiScale === "number" && v.uiScale >= 0.5 && v.uiScale <= 2 ? v.uiScale : 1,
      hints: v.hints !== false,
      hintPos:
        Array.isArray(v.hintPos) && v.hintPos.length === 2 && v.hintPos.every((n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 5000)
          ? [v.hintPos[0], v.hintPos[1]]
          : [0, 0],
      display: cleanDisplay(v.display),
      scaleFirstDim: v.scaleFirstDim !== false,
      sketchGrid: v.sketchGrid !== false,
      gridSnap: v.gridSnap === true,
      navBar: v.navBar !== false,
      printZUp: v.printZUp !== false,
      userPresets: Array.isArray(v.userPresets)
        ? v.userPresets.filter((p: any) => p && typeof p.name === "string" && p.name.trim()).slice(0, 12).map((p: any) => ({ name: String(p.name).slice(0, 30), display: cleanDisplay(p.display) }))
        : [],
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* 保存できなくても、いまの画面では使える */
  }
}

/** 画面の大きさを 1 段大きく／小さくする（d = +1 / −1）。0 なら 100% に戻す */
export function stepScale(cur: number, d: number): number {
  if (d === 0) return 1;
  const i = UI_SCALES.findIndex((s) => s >= cur - 1e-6);
  const at = i < 0 ? UI_SCALES.length - 1 : i;
  return UI_SCALES[Math.max(0, Math.min(UI_SCALES.length - 1, at + d))];
}

/** 画面の大きさを変える（CSS の zoom。文字・ボタン・パネルがまとめて大きくなる） */
export function applyUiScale(s: number) {
  (document.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = s === 1 ? "" : String(s);
  window.dispatchEvent(new Event("resize"));
}
