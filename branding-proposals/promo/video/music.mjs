// オリジナル BGM + 効果音を合成して music.wav（44.1kHz ステレオ 16bit）を書き出す。
// すべてサイン波・三角波・ノイズから作る（サンプル素材・既存曲は使っていない）。
// 実行：node branding-proposals/promo/video/music.mjs
import fs from "node:fs";
import path from "node:path";
import { DURATION, BPM, T0, beat, K, SEG } from "./timeline.mjs";

const SR = 44100;
const N = Math.ceil((DURATION + 0.05) * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const BEAT = 60 / BPM;
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

// ---------- 基本部品 ----------
const TAU = Math.PI * 2;
const note = (n) => 440 * Math.pow(2, (n - 69) / 12); // MIDI → Hz
/** 音を足す。env: attack/decay/sustain/release（秒）、wave: sine|tri|saw|pluck|bell */
function tone(t0, freq, dur, amp, { wave = "sine", a = 0.005, d = 0.1, s = 0.6, r = 0.15, pan = 0, detune = 0, vib = 0 } = {}) {
  const i0 = Math.floor(t0 * SR), n = Math.floor((dur + r) * SR);
  const gl = Math.min(1, 1 - pan) , gr = Math.min(1, 1 + pan);
  let ph = 0, ph2 = 0;
  for (let i = 0; i < n && i0 + i < N; i++) {
    const t = i / SR;
    let env;
    if (t < a) env = t / a;
    else if (t < a + d) env = 1 - (1 - s) * ((t - a) / d);
    else if (t < dur) env = s;
    else env = s * Math.max(0, 1 - (t - dur) / r);
    const f = freq * (1 + vib * Math.sin(TAU * 5 * t));
    ph += (TAU * f) / SR; ph2 += (TAU * f * (1 + detune)) / SR;
    let v;
    switch (wave) {
      case "tri": v = (2 / Math.PI) * Math.asin(Math.sin(ph)); break;
      case "saw": v = 2 * ((ph / TAU) % 1) - 1; v *= 0.5; break;
      case "pluck": { // 倍音が時間とともに減る、ピアノ／マリンバ風
        const k = Math.exp(-t * 6);
        v = Math.sin(ph) + 0.5 * k * Math.sin(2 * ph) + 0.25 * k * k * Math.sin(3 * ph) + 0.12 * k * k * Math.sin(4 * ph);
        v /= 1.5; break;
      }
      case "bell": { // 非整数倍音のベル
        v = Math.sin(ph) + 0.6 * Math.exp(-t * 3) * Math.sin(ph * 2.76) + 0.3 * Math.exp(-t * 5) * Math.sin(ph * 5.4);
        v /= 1.6; break;
      }
      case "pad": v = (Math.sin(ph) + Math.sin(ph2) + 0.3 * Math.sin(2 * ph)) / 2.3; break;
      default: v = Math.sin(ph);
    }
    L[i0 + i] += v * env * amp * gl;
    R[i0 + i] += v * env * amp * gr;
  }
}
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5; };
/** ノイズ（ハイハット・スウィープ用）。lp: 簡易ローパス係数 0..1（1 で生のノイズ） */
function noise(t0, dur, amp, { lp = 1, hp = 0, decay = 30, pan = 0, sweep = null } = {}) {
  const i0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let y = 0, yh = 0, prev = 0;
  for (let i = 0; i < n && i0 + i < N; i++) {
    const t = i / SR;
    const x = rnd() * 2;
    const k = sweep ? sweep(t / dur) : lp;
    y += k * (x - y);
    let v = y;
    if (hp > 0) { yh = hp * (yh + v - prev); prev = v; v = yh; }
    const env = Math.exp(-t * decay) * Math.min(1, t * 2000);
    L[i0 + i] += v * env * amp * (1 - pan);
    R[i0 + i] += v * env * amp * (1 + pan);
  }
}
function kick(t0, amp = 0.9) {
  const i0 = Math.floor(t0 * SR), n = Math.floor(0.35 * SR);
  let ph = 0;
  for (let i = 0; i < n && i0 + i < N; i++) {
    const t = i / SR;
    const f = 48 + 110 * Math.exp(-t * 28);
    ph += (TAU * f) / SR;
    const env = Math.exp(-t * 9) * Math.min(1, t * 400);
    const v = Math.tanh(Math.sin(ph) * 2.2) * env * amp;
    L[i0 + i] += v; R[i0 + i] += v;
  }
}
const hat = (t0, amp = 0.08, open = false) => noise(t0, open ? 0.25 : 0.07, amp, { hp: 0.6, decay: open ? 14 : 60, pan: 0.25 });
const snare = (t0, amp = 0.16) => { noise(t0, 0.18, amp, { lp: 0.5, hp: 0.3, decay: 22 }); tone(t0, 190, 0.08, amp * 0.6, { wave: "sine", d: 0.06, s: 0, r: 0.05 }); };

// ---------- 曲：D メジャー、I – V – vi – IV（ローファイ寄りのポップ） ----------
// 拍 0 から 2 拍ごとにコードが進む（1 小節 = 4 拍、コードは 2 拍ずつでテンポ良く）
const CH = {
  D: [62, 66, 69, 73], A: [57, 61, 64, 69], Bm: [59, 62, 66, 71], G: [55, 59, 62, 67],
};
const prog = ["D", "A", "Bm", "G"];
const chordAt = (b) => prog[Math.floor(b / 2) % 4];
const END_BEAT = 43; // ロゴのワイプで曲を締める（拍 43）
const INTRO = 8; // スケッチの間は控えめ
const lastBeat = Math.floor(END_BEAT);

// パッド（コードを薄く敷く）
for (let b = 0; b < lastBeat; b += 2) {
  const ch = CH[chordAt(b)];
  const t = beat(b), dur = BEAT * 2;
  for (const [i, n] of ch.entries()) tone(t, note(n - 12), dur, 0.045, { wave: "pad", a: 0.25, d: 0.3, s: 0.8, r: 0.5, detune: 0.004, pan: (i - 1.5) * 0.25, vib: 0.002 });
}
// ベース（ルートを 1 拍目と 3 拍目の裏に）
for (let b = 0; b < lastBeat; b++) {
  const root = CH[chordAt(b)][0] - 24;
  if (b % 2 === 0) tone(beat(b), note(root), BEAT * 0.9, 0.28, { wave: "tri", a: 0.004, d: 0.2, s: 0.5, r: 0.08 });
  if (b % 2 === 1) tone(beat(b) + BEAT * 0.5, note(root + (b % 4 === 3 ? 7 : 0)), BEAT * 0.4, 0.2, { wave: "tri", a: 0.004, d: 0.15, s: 0.4, r: 0.06 });
}
// プラック（アルペジオ：8 分音符で上下）。音楽の「動き」はここ
const arpPattern = [0, 1, 2, 3, 2, 1, 3, 2];
for (let b = 0; b < lastBeat; b++) {
  const ch = CH[chordAt(b)];
  for (let e = 0; e < 2; e++) {
    const idx = arpPattern[((b % 2) * 2 + e + Math.floor(b / 2)) % 8];
    const t = beat(b) + e * BEAT * 0.5;
    const n = ch[idx] + (b >= 16 ? 12 : 0); // 中盤からオクターブ上げて明るく
    const amp = b < INTRO ? 0.11 : 0.15;
    tone(t, note(n), BEAT * 0.45, amp, { wave: "pluck", a: 0.002, d: 0.25, s: 0.25, r: 0.25, pan: (idx - 1.5) * 0.3 });
  }
}
// メロディ（さびしくならない程度に。歯車〜合格で少し盛り上がる）
// 8 拍で 1 フレーズ（D – A – Bm – G）。A：呼びかけ、B：こたえ
const phraseA = [[0, 78, 0.5], [0.5, 81, 0.5], [1, 83, 1], [2, 81, 0.5], [2.5, 78, 0.5], [3, 76, 1], [4, 78, 0.5], [4.5, 81, 0.5], [5, 83, 1], [6, 86, 1.5]];
const phraseB = [[0, 86, 0.5], [0.5, 85, 0.5], [1, 83, 1], [2, 81, 0.5], [2.5, 83, 0.5], [3, 85, 1], [4, 86, 1], [5, 83, 1], [6, 79, 0.5], [6.5, 81, 0.5], [7, 83, 1]];
const at = (p, ph, up = 0) => ph.map(([b, n, l]) => [p + b, n + up, l]);
const melody = [
  // [拍, MIDI, 長さ(拍)]
  [4, 81, 0.5], [4.5, 78, 0.5], [5, 76, 1], [6, 74, 1],
  ...at(8, phraseA), // 押し出し
  ...at(16, phraseB), // 歯車・組み立て
  ...at(24, phraseA).filter(([b]) => b < 30), // 図面（少し間を空ける）
  ...at(32, phraseB), // 演習〜用語
  [40, 78, 0.5], [40.5, 81, 0.5], [41, 83, 1], [42, 88, 0.5], [42.5, 86, 0.5], // 締めへ
];
for (const [b, n, len] of melody) tone(beat(b), note(n), BEAT * len * 0.9, 0.13, { wave: "pluck", a: 0.004, d: 0.3, s: 0.35, r: 0.3, pan: 0.1 });
// ドラム：キックは 1・3 拍、スネアは 2・4 拍（やわらかく）、ハイハットは 8 分
for (let b = 0; b < lastBeat; b++) {
  const t = beat(b);
  if (b % 2 === 0) kick(t, b < INTRO ? 0.5 : 0.65);
  if (b % 4 === 3 && b >= INTRO) kick(t + BEAT * 0.5, 0.4);
  if (b % 2 === 1) snare(t, b < INTRO ? 0.08 : 0.14);
  hat(t, 0.05); hat(t + BEAT * 0.5, b % 4 === 3 ? 0.09 : 0.035, b % 4 === 3);
}
// 締め：拍 26（ロゴのワイプ）で D のコードをベルで鳴らし、余韻を残す
for (const [i, n] of [62, 69, 74, 78, 81].entries()) tone(beat(END_BEAT) + i * 0.03, note(n), 2.2, 0.12, { wave: "bell", a: 0.01, d: 1.2, s: 0.3, r: 1.6, pan: (i - 2) * 0.2 });
tone(beat(END_BEAT), note(38), 2.4, 0.22, { wave: "tri", a: 0.01, d: 1.0, s: 0.4, r: 1.2 });
kick(beat(END_BEAT), 0.8);
// ロゴの各ステップに小さな音：床（シュッ）、立方体（ポン）、矢印（ピッ）、ワードマーク（キラッ）
noise(K.logoFloor, 0.35, 0.12, { sweep: (p) => 0.05 + 0.6 * p, decay: 6 });
tone(K.logoCube, note(74), 0.5, 0.14, { wave: "pluck", d: 0.3, s: 0.3, r: 0.4 });
tone(K.logoCube + 0.35, note(78), 0.5, 0.12, { wave: "pluck", d: 0.3, s: 0.3, r: 0.4 });
tone(K.logoArrow, note(93), 0.25, 0.08, { wave: "sine", d: 0.1, s: 0.3, r: 0.2 });
for (const [i, n] of [86, 90, 93, 98].entries()) tone(K.logoWord + i * 0.06, note(n), 0.6, 0.06, { wave: "bell", d: 0.4, s: 0.3, r: 0.8, pan: (i - 1.5) * 0.3 });
// 最後の 1 音（拍 30：チップが出るところ）
tone(K.logoChips, note(86), 1.2, 0.09, { wave: "bell", d: 0.8, s: 0.3, r: 1.2 });

// ---------- 効果音（映像の出来事に合わせる） ----------
// つかみ：タイピング音（文字ごとに小さなカチッ）
for (let i = 0; i < K.hookText.length; i++) { noise(K.typeStart + i * K.typeStep, 0.03, 0.22 + (i % 3) * 0.03, { lp: 0.35, hp: 0.5, decay: 120 }); tone(K.typeStart + i * K.typeStep, 2200 + (i % 4) * 150, 0.02, 0.05, { d: 0.015, s: 0, r: 0.01 }); }
// 2 行目が出るところ：やわらかい「コツ」
tone(K.typeStart + K.hookText.length * K.typeStep + 0.4, 880, 0.08, 0.08, { d: 0.05, s: 0.2, r: 0.1 });
// ターミナルが消える：短いスウィープ（下→上）
noise(SEG.hook.end - 0.3, 0.3, 0.1, { sweep: (p) => 0.05 + 0.7 * p, decay: 5 });
// スケッチ：クリック（矩形の 2 点、寸法の配置）
for (const t of [K.rectStart, K.rectEnd, K.dim1Place, K.dim1Done, K.dim2Typed]) { noise(t, 0.025, 0.12, { lp: 0.3, hp: 0.6, decay: 150 }); tone(t, 1400, 0.03, 0.05, { d: 0.02, s: 0, r: 0.02 }); }
// 完全定義：やわらかい「ポン」（2 音で上がる）
tone(K.fullDefined, note(81), 0.18, 0.18, { wave: "pluck", d: 0.12, s: 0.3, r: 0.25 });
tone(K.fullDefined + 0.09, note(86), 0.35, 0.16, { wave: "bell", d: 0.3, s: 0.3, r: 0.5 });
// 押し出し：「シュッ」（上がるスウィープ）を、せり上がる区間の頭に
noise(K.extrudeRiseStart, 0.6, 0.16, { sweep: (p) => 0.03 + 0.5 * p * p, decay: 3.5, pan: -0.1 });
tone(K.extrudeRiseStart, 220, 0.6, 0.05, { wave: "sine", a: 0.2, d: 0.2, s: 0.6, r: 0.3 });
// キャッチコピー：キラッ
for (const [i, n] of [93, 98].entries()) tone(K.tagline + i * 0.08, note(n), 0.5, 0.07, { wave: "bell", d: 0.4, s: 0.2, r: 0.8, pan: 0.3 });
// 高速カット：「タッ」
for (const t of [K.cutGears, K.cutInterf, K.cutExplode]) { noise(t, 0.05, 0.22, { lp: 0.45, hp: 0.3, decay: 70 }); tone(t, 180, 0.06, 0.18, { d: 0.05, s: 0, r: 0.03 }); }
// 干渉の赤：低めの「ブッ」（やさしく）
tone(K.interfRed, 92, 0.22, 0.22, { wave: "tri", a: 0.01, d: 0.1, s: 0.5, r: 0.12 });
tone(K.interfRed, 138, 0.18, 0.1, { wave: "sine", a: 0.01, d: 0.1, s: 0.4, r: 0.1 });
// 図面：カット「タッ」、3D → 図面で紙をめくる「サッ」、断面・詳細図でクリック＋小さなベル
noise(SEG.drawing.start, 0.05, 0.22, { lp: 0.45, hp: 0.3, decay: 70 }); tone(SEG.drawing.start, 180, 0.06, 0.18, { d: 0.05, s: 0, r: 0.03 });
noise(K.drawSheet - 0.05, 0.35, 0.13, { sweep: (p) => 0.6 - 0.5 * p, hp: 0.2, decay: 9, pan: 0.2 });
for (const t of [K.drawSection, K.drawDetail]) { noise(t - 0.1, 0.025, 0.12, { lp: 0.3, hp: 0.6, decay: 150 }); tone(t - 0.1, 1400, 0.03, 0.05, { d: 0.02, s: 0, r: 0.02 }); tone(t + 0.05, note(90), 0.4, 0.06, { wave: "bell", d: 0.3, s: 0.2, r: 0.6, pan: 0.3 }); }
// 演習・用語：カット「タッ」
for (const t of [SEG.exercise.start, SEG.terms.start]) { noise(t, 0.05, 0.2, { lp: 0.45, hp: 0.3, decay: 70 }); tone(t, 180, 0.06, 0.16, { d: 0.05, s: 0, r: 0.03 }); }
// 用語：検索の打鍵（4 文字）→ 行がヒットで「ポン」、SW / Fusion の名前で小さく 2 音
for (let i = 0; i < 4; i++) { const t = K.termsType + (i * (K.termsHit - K.termsType)) / 4; noise(t, 0.03, 0.18, { lp: 0.35, hp: 0.5, decay: 120 }); tone(t, 2200 + (i % 3) * 150, 0.02, 0.04, { d: 0.015, s: 0, r: 0.01 }); }
tone(K.termsHit, note(81), 0.18, 0.13, { wave: "pluck", d: 0.12, s: 0.3, r: 0.25 });
tone(K.termsHit + 0.25, note(85), 0.25, 0.09, { wave: "pluck", d: 0.15, s: 0.3, r: 0.3, pan: -0.2 });
tone(K.termsHit + 0.5, note(88), 0.3, 0.09, { wave: "pluck", d: 0.15, s: 0.3, r: 0.3, pan: 0.2 });
// 採点ボタン：クリック
for (const t of [K.exFail - 0.12, K.exPass - 0.12]) { noise(t, 0.025, 0.12, { lp: 0.3, hp: 0.6, decay: 150 }); tone(t, 1400, 0.03, 0.05, { d: 0.02, s: 0, r: 0.02 }); }
// もう少し：「ん？」（2 音で下がる、責めない音）
tone(K.exFail + 0.1, note(76), 0.16, 0.13, { wave: "pluck", d: 0.12, s: 0.3, r: 0.2 });
tone(K.exFail + 0.26, note(73), 0.3, 0.11, { wave: "pluck", d: 0.2, s: 0.3, r: 0.3 });
// 合格！：この動画で一番目立つ「ピロン」（上がるアルペジオ＋ベル）
for (const [i, n] of [78, 81, 86, 90].entries()) tone(K.exPass + 0.1 + i * 0.07, note(n), 0.45, 0.14, { wave: "pluck", a: 0.002, d: 0.25, s: 0.3, r: 0.5, pan: (i - 1.5) * 0.25 });
tone(K.exPass + 0.38, note(93), 1.2, 0.14, { wave: "bell", d: 0.8, s: 0.3, r: 1.2 });
tone(K.exPass + 0.38, note(98), 1.0, 0.07, { wave: "bell", d: 0.6, s: 0.3, r: 1.0, pan: 0.4 });

// ---------- 空間：付点 8 分のディレイ（プラックの広がり） ----------
{
  const dl = Math.floor(BEAT * 0.75 * SR), fb = 0.28;
  const Lc = Float32Array.from(L), Rc = Float32Array.from(R);
  for (let i = dl; i < N; i++) { L[i] += Rc[i - dl] * fb * 0.6; R[i] += Lc[i - dl] * fb * 0.6; }
  for (let i = 2 * dl; i < N; i++) { L[i] += Lc[i - 2 * dl] * fb * fb * 0.6; R[i] += Rc[i - 2 * dl] * fb * fb * 0.6; }
}
// ---------- 全体の音量カーブ：つかみは静か、最後は余韻を残してフェード ----------
for (let i = 0; i < N; i++) {
  const t = i / SR;
  let g = 1;
  if (t < T0) g = 0.9;
  if (t > DURATION - 0.6) g *= Math.max(0, (DURATION - t) / 0.6);
  L[i] *= g; R[i] *= g;
}
// ---------- ソフトリミッター → 16bit WAV ----------
let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
const norm = 0.89 / peak;
const out = Buffer.alloc(44 + N * 4);
out.write("RIFF", 0); out.writeUInt32LE(36 + N * 4, 4); out.write("WAVE", 8);
out.write("fmt ", 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
out.write("data", 36); out.writeUInt32LE(N * 4, 40);
const soft = (v) => Math.tanh(v * 1.15) / Math.tanh(1.15);
for (let i = 0; i < N; i++) {
  out.writeInt16LE(Math.round(soft(L[i] * norm) * 32767), 44 + i * 4);
  out.writeInt16LE(Math.round(soft(R[i] * norm) * 32767), 46 + i * 4);
}
const file = path.join(here, "music.wav");
fs.writeFileSync(file, out);
console.log(`wrote ${file}  ${(N / SR).toFixed(2)}s  peak before norm=${peak.toFixed(2)}`);
