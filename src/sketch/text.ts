// スケッチの文字：フォントの輪郭を、線とベジェ曲線の閉じた輪郭に変換する。
// 輪郭はエンティティに保存するので、表示・形状計算（Worker）ではフォントを読まずに済む。
import opentype from "opentype.js";

import type { TextContour } from "./textgeom";
export type { TextContour } from "./textgeom";

let fontPromise: Promise<opentype.Font> | null = null;

/** ブラウザ：同梱フォント（Roboto Bold、英数字）を読み込む */
export function loadTextFont(): Promise<opentype.Font> {
  if (!fontPromise) {
    fontPromise = (async () => {
      const { default: url } = await import("@fontsource/roboto/files/roboto-latin-700-normal.woff?url");
      const buf = await (await fetch(url)).arrayBuffer();
      return opentype.parse(buf);
    })();
    fontPromise.catch(() => (fontPromise = null));
  }
  return fontPromise;
}

// ---- 日本語（Noto Sans JP Bold） ----
// 日本語のフォントは大きい（数 MB）ので、文字の範囲ごとに分けた小さなファイル（125 個）から、
// 使う文字が入っているものだけを読み込む。どの文字がどのファイルにあるかは、フォントの CSS の unicode-range に書いてある。
let cjkIndex: Promise<{ ranges: [number, number, number][]; urls: Record<string, string> }> | null = null;
const cjkFonts = new Map<number, Promise<opentype.Font>>();

function loadCjkIndex() {
  if (!cjkIndex) {
    cjkIndex = (async () => {
      const css: string = (await import("@fontsource/noto-sans-jp/700.css?raw")).default;
      const ranges: [number, number, number][] = [];
      // 「noto-sans-jp-[12]-700-normal」の 12 がファイルの番号
      for (const block of css.split("@font-face").slice(1)) {
        const n = /noto-sans-jp-(\d+)-700-normal/.exec(block);
        const r = /unicode-range:\s*([^;]+);/.exec(block);
        if (!n || !r) continue;
        for (const part of r[1].split(",")) {
          const m = /U\+([0-9a-f]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
          if (m) ranges.push([parseInt(m[1], 16), parseInt(m[2] ?? m[1], 16), Number(n[1])]);
        }
      }
      // eager：ファイルの場所（URL）の一覧だけを先に作る（中身は使うときに fetch で読む）
      const urls = import.meta.glob("/node_modules/@fontsource/noto-sans-jp/files/noto-sans-jp-*-700-normal.woff", { query: "?url", import: "default", eager: true }) as Record<string, string>;
      return { ranges, urls };
    })();
    cjkIndex.catch(() => (cjkIndex = null));
  }
  return cjkIndex;
}

/** 文字の入ったフォント（日本語）を読み込む。戻り値：文字 → フォント（見つからない文字は入らない） */
export async function loadCjkFor(chars: string[]): Promise<Map<string, opentype.Font>> {
  const out = new Map<string, opentype.Font>();
  if (!chars.length) return out;
  const { ranges, urls } = await loadCjkIndex();
  for (const ch of chars) {
    const cp = ch.codePointAt(0)!;
    const hit = ranges.find(([a, b]) => cp >= a && cp <= b);
    if (!hit) continue;
    const idx = hit[2];
    if (!cjkFonts.has(idx)) {
      const key = Object.keys(urls).find((k) => k.endsWith(`noto-sans-jp-${idx}-700-normal.woff`));
      if (!key) continue;
      const p = (async () => opentype.parse(await (await fetch(urls[key])).arrayBuffer()))();
      p.catch(() => cjkFonts.delete(idx));
      cjkFonts.set(idx, p);
    }
    const f = await cjkFonts.get(idx)!;
    if (f.charToGlyphIndex(ch) !== 0) out.set(ch, f);
  }
  return out;
}

export function parseFont(buf: ArrayBuffer): opentype.Font {
  return opentype.parse(buf);
}

/** フォントに無い文字（日本語など）。fallback にある文字は除く */
export function missingChars(font: opentype.Font, text: string, fallback?: Map<string, opentype.Font>): string[] {
  const out = new Set<string>();
  for (const ch of text) if (ch.trim() && font.charToGlyphIndex(ch) === 0 && !fallback?.has(ch)) out.add(ch);
  return [...out];
}

/**
 * 文字列の輪郭。size は大文字の高さ（mm）：「H」の高さがちょうど size になる。
 * fallback：font に無い文字（日本語など）に使うフォント
 */
export function textContours(font: opentype.Font, text: string, size: number, fallback?: Map<string, opentype.Font>): TextContour[] {
  const capRatio = (font.tables.os2?.sCapHeight || font.unitsPerEm * 0.7) / font.unitsPerEm;
  const em = size / capRatio;
  // 1文字ずつ並べる（opentype の文字の置き換え処理は、一部のフォントで失敗するため使わない）
  const path = new opentype.Path();
  let x = 0;
  let prev: { g: opentype.Glyph; f: opentype.Font } | null = null;
  for (const ch of text) {
    // 英数字はいつものフォント、無ければ日本語のフォント
    const f = font.charToGlyphIndex(ch) === 0 && fallback?.get(ch) ? fallback.get(ch)! : font;
    const scale = em / f.unitsPerEm;
    const g = f.charToGlyph(ch);
    if (prev && prev.f === f) {
      try {
        x += f.getKerningValue(prev.g, g) * scale;
      } catch {
        /* カーニング情報なし */
      }
    }
    path.extend(g.getPath(x, 0, em));
    x += (g.advanceWidth ?? 0) * scale;
    prev = { g, f };
  }
  const out: TextContour[] = [];
  let cur: number[] | null = null;
  let sx = 0, sy = 0, px = 0, py = 0;
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  const finish = () => {
    if (!cur) return;
    // 始点に戻っていなければ直線で閉じる
    if (Math.hypot(px - sx, py - sy) > 1e-6) cur.push(0, r(sx), r(sy));
    if (cur.length > 2) out.push(cur);
    cur = null;
  };
  for (const c of path.commands) {
    // opentype の座標は y が下向きなので反転する
    if (c.type === "M") {
      finish();
      sx = px = c.x;
      sy = py = -c.y;
      cur = [r(sx), r(sy)];
    } else if (c.type === "L" && cur) {
      const x = c.x, y = -c.y;
      if (Math.hypot(x - px, y - py) > 1e-6) cur.push(0, r(x), r(y));
      px = x;
      py = y;
    } else if (c.type === "Q" && cur) {
      // 2次ベジェ → 3次ベジェ
      const qx = c.x1, qy = -c.y1, x = c.x, y = -c.y;
      cur.push(1, r(px + (2 / 3) * (qx - px)), r(py + (2 / 3) * (qy - py)), r(x + (2 / 3) * (qx - x)), r(y + (2 / 3) * (qy - y)), r(x), r(y));
      px = x;
      py = y;
    } else if (c.type === "C" && cur) {
      cur.push(1, r(c.x1), r(-c.y1), r(c.x2), r(-c.y2), r(c.x), r(-c.y));
      px = c.x;
      py = -c.y;
    } else if (c.type === "Z") finish();
  }
  finish();
  return out;
}
