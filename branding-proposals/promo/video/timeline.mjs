// 動画と音楽で共有するタイムライン（秒）。拍（BPM）に合わせてカットを置く。
// 30 秒版（20 秒版は git タグ promo-20s に残してある）
export const FPS = 30;
export const W = 1920;
export const H = 1080;
export const BPM = 110;
export const T0 = 2.6; // BGM が始まる時刻（＝拍 0）
export const beat = (n) => T0 + (n * 60) / BPM;
export const DURATION = 30.0;
export const TOTAL_FRAMES = Math.round(DURATION * FPS);
export const OUT_NAME = "katachi-lab-promo-30s.mp4";

// 各セクションの開始・終了（秒）
export const SEG = {
  hook: { start: 0, end: T0 },
  sketch: { start: T0, end: beat(8) },
  extrude: { start: beat(8), end: beat(16) },
  cuts: { start: beat(16), end: beat(24) },
  drawing: { start: beat(24), end: beat(30) },
  exercise: { start: beat(30), end: beat(37) },
  terms: { start: beat(37), end: beat(43) },
  logo: { start: beat(43), end: DURATION },
};

// セクション内の細かい時刻
export const K = {
  typeStart: 0.45,
  typeStep: 0.065, // 1 文字あたり
  hookText: "3D CAD、何から始めればいい？",
  // スケッチ
  rectStart: beat(0.5),
  rectEnd: beat(2.25),
  dim1Place: beat(2.75),
  dim1Typed: beat(3.25),
  dim1Done: beat(3.75),
  dim2Typed: beat(4.5),
  fullDefined: beat(5.25), // 線が黒に＝完全定義「ポン」
  // 押し出し
  extrudeRiseStart: beat(8.75),
  extrudeRiseEnd: beat(12),
  tagline: beat(12.75),
  // 高速カット
  cutGears: beat(16),
  cutInterf: beat(18.75),
  interfRed: beat(19.25),
  cutExplode: beat(21.5),
  // 図面
  drawSheet: beat(25), // 3D → 図面に切り替わる
  drawSection: beat(26.75), // 断面 A-A
  drawDetailAim: beat(28.25),
  drawDetail: beat(28.75), // 詳細図
  // 演習
  exThreeHoles: beat(30),
  exFail: beat(31),
  exFourHoles: beat(33.25),
  exPass: beat(34.25),
  // 用語対応表
  termsZoom: beat(38),
  termsType: beat(39.25), // 「押し出し」を打つ
  termsHit: beat(40.5), // 行が絞り込まれる → SW / Fusion の名前
  // ロゴ
  logoWipe: beat(43),
  logoFloor: beat(43.5),
  logoCube: beat(44),
  logoArrow: beat(45),
  logoWord: beat(45.5),
  logoTagline: beat(46.25),
  logoChips: beat(47),
  logoNotice: beat(47.75), // 商標の注記
};
