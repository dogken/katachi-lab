// 図面（2D）シート：第三角法の三面図＋等角図、外形寸法・詳細寸法、断面図、詳細図、表題欄
import type { DrawingResult, DrawingView, SectionSpec } from "../model/types";
import { h, icon, snackbar, tip } from "./components";
import { saveAs } from "./files";

const SHEET = { w: 420, h: 297 }; // A3 横（mm）
const STD_SCALES = [10, 5, 4, 2, 1, 1 / 2, 1 / 2.5, 1 / 5, 1 / 10, 1 / 20, 1 / 50, 1 / 100];
const scaleLabel = (s: number) => (s >= 1 ? `${Math.round(s * 10) / 10}:1` : `1:${Math.round((1 / s) * 10) / 10}`);

export interface DetailSpec {
  /** 元のビュー */
  view: string;
  /** 中心（ビュー座標）と半径（モデルの mm） */
  c: [number, number];
  r: number;
}

export interface DrawingOptions {
  title: string;
  hidden: boolean;
  dims: boolean;
  /** 詳細寸法（穴の径と位置・段差） */
  detailDims: boolean;
  iso: boolean;
  section: SectionSpec | null;
  detail: DetailSpec | null;
}

type Colors = { line: string; hidden: string; dim: string; frame: string; paper: string; center: string };

/** ビューの配置（シート上の左上の位置と尺度） */
export interface ViewPlace {
  name: string;
  x: number;
  y: number;
  s: number;
  v: DrawingView;
}

/** シート全体の SVG 文字列を作る（表示とダウンロードで共用） */
export function sheetSVG(dr: DrawingResult, o: DrawingOptions, colors: Colors = { line: "#111", hidden: "#555", dim: "#1a4fb5", frame: "#111", paper: "#fff", center: "#c0392b" }): string {
  return buildSheet(dr, o, colors).svg;
}

export function buildSheet(dr: DrawingResult, o: DrawingOptions, colors: Colors = { line: "#111", hidden: "#555", dim: "#1a4fb5", frame: "#111", paper: "#fff", center: "#c0392b" }): { svg: string; places: ViewPlace[] } {
  const byName = (n: string) => dr.views.find((v) => v.name === n)!;
  const front = byName("正面図"), top = byName("平面図"), right = byName("右側面図"), iso = byName("等角図");
  const W = (v: DrawingView) => v.box[2] - v.box[0];
  const H = (v: DrawingView) => v.box[3] - v.box[1];
  // 寸法を何段重ねるか（詳細寸法で、正面図の左・下などに寸法が増える）
  const fAnn = front.ann, rAnn = right.ann;
  const inner = (vals: number[] | undefined, lo: number, hi: number) => (vals ?? []).filter((x) => x > lo + 1e-3 && x < hi - 1e-3).slice(0, 3);
  const frontVs = o.detailDims ? inner(fAnn?.vs, front.box[1], front.box[3]) : [];
  const frontUs = o.detailDims ? inner(fAnn?.us, front.box[0], front.box[2]) : [];
  const rightUs = o.detailDims ? inner(rAnn?.us, right.box[0], right.box[2]) : [];
  const topCircles = o.detailDims ? (top.ann?.circles ?? []) : [];
  const topHoleUs = uniq(topCircles.map((c) => c.c[0]));
  const topHoleVs = uniq(topCircles.map((c) => c.c[1]));
  const DIM = 8; // 寸法の段の間隔（シート mm）
  const leftExtra = Math.max(frontVs.length, topHoleVs.length) * DIM;
  const belowExtra = Math.max(frontUs.length, rightUs.length) * DIM;
  const aboveExtra = topHoleUs.length ? topHoleUs.length * DIM : 0;

  // 使える領域：枠 10mm、表題欄の上、余白・寸法分を考慮
  const gap = 28;
  const availW = SHEET.w - 20 - 2 * gap - 30 - leftExtra;
  const availH = SHEET.h - 20 - 2 * gap - 40 - belowExtra - aboveExtra;
  const needW = W(front) + W(right);
  const needH = H(front) + H(top);
  const fit = Math.min(availW / Math.max(needW, 1e-6), availH / Math.max(needH, 1e-6));
  const scale = STD_SCALES.find((s) => s <= fit) ?? STD_SCALES[STD_SCALES.length - 1];

  // 第三角法の配置：正面図を左下、平面図をその上、右側面図をその右
  const x0 = 10 + gap + 10 + leftExtra;
  const frontX = x0;
  const frontY = 10 + gap + aboveExtra + H(top) * scale + gap; // 正面図の上端
  const pos = new Map<string, [number, number]>();
  pos.set("正面図", [frontX, frontY]);
  pos.set("平面図", [frontX, frontY - gap - H(top) * scale]);
  pos.set("右側面図", [frontX + W(front) * scale + gap, frontY]);
  // 右上の空き領域：等角図と詳細図
  const freeX = frontX + W(front) * scale + gap;
  const freeW = SHEET.w - 10 - freeX - 10;
  const freeH = frontY - gap - 10 - 10;
  const showIso = o.iso;
  const detailSrc = o.detail ? dr.views.find((v) => v.name === o.detail!.view) : undefined;
  const isoW = detailSrc && showIso ? freeW / 2 : freeW;
  const isoScale = Math.min(scale, (isoW / Math.max(W(iso), 1e-6)) * 0.9, (freeH / Math.max(H(iso), 1e-6)) * 0.85);
  pos.set("等角図", [freeX + (isoW - W(iso) * isoScale) / 2, 10 + 10 + (freeH - H(iso) * isoScale) / 2]);

  const lw = 0.5; // 外形線（太線）
  const thin = 0.18; // 細線
  const parts: string[] = [];
  const defs: string[] = [];
  const places: ViewPlace[] = [];
  parts.push(`<rect x="0" y="0" width="${SHEET.w}" height="${SHEET.h}" fill="${colors.paper}"/>`);
  parts.push(`<rect x="10" y="10" width="${SHEET.w - 20}" height="${SHEET.h - 20}" fill="none" stroke="${colors.frame}" stroke-width="0.7"/>`);

  /** ビューの線（外形線・かくれ線・断面のハッチング）。s は尺度 */
  let patN = 0;
  const viewContent = (v: DrawingView, s: number) => {
    const g: string[] = [];
    if (v.hatch?.length) {
      const id = `hatch${patN++}`;
      const w = 2.2 / s;
      defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${w}" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="${w}" stroke="${colors.line}" stroke-width="${(thin / s).toFixed(4)}"/></pattern>`);
      g.push(`<path d="${v.hatch.join(" ")}" fill="url(#${id})" fill-rule="evenodd" stroke="none"/>`);
    }
    if (o.hidden) for (const d of v.hidden) g.push(`<path d="${d}" fill="none" stroke="${colors.hidden}" stroke-width="${(0.25 / s).toFixed(4)}" stroke-dasharray="${(2 / s).toFixed(3)} ${(1 / s).toFixed(3)}"/>`);
    for (const d of v.visible) g.push(`<path d="${d}" fill="none" stroke="${colors.line}" stroke-width="${(lw / s).toFixed(4)}" stroke-linejoin="round"/>`);
    // 中心線（穴・軸の十字）：細い一点鎖線
    for (const c of v.ann?.circles ?? []) {
      const e = c.r + 2 / s;
      const da = `${(6 / s).toFixed(3)} ${(1 / s).toFixed(3)} ${(1 / s).toFixed(3)} ${(1 / s).toFixed(3)}`;
      g.push(`<path d="M ${c.c[0] - e} ${c.c[1]} L ${c.c[0] + e} ${c.c[1]} M ${c.c[0]} ${c.c[1] - e} L ${c.c[0]} ${c.c[1] + e}" stroke="${colors.center}" stroke-width="${(thin / s).toFixed(4)}" stroke-dasharray="${da}" fill="none"/>`);
    }
    // 横から見た穴・軸の中心線（両端を 2mm 延ばす）
    for (const [u1, v1, u2, v2] of v.ann?.axes ?? []) {
      const L = Math.hypot(u2 - u1, v2 - v1) || 1;
      const ex = ((u2 - u1) / L) * (2 / s), ey = ((v2 - v1) / L) * (2 / s);
      const da = `${(6 / s).toFixed(3)} ${(1 / s).toFixed(3)} ${(1 / s).toFixed(3)} ${(1 / s).toFixed(3)}`;
      g.push(`<path d="M ${u1 - ex} ${v1 - ey} L ${u2 + ex} ${v2 + ey}" stroke="${colors.center}" stroke-width="${(thin / s).toFixed(4)}" stroke-dasharray="${da}" fill="none" data-axis=""/>`);
    }
    return g.join("");
  };
  const viewName = (v: DrawingView) => (v.hatch ? `断面 ${dr.cut?.label}-${dr.cut?.label}` : v.name);
  const viewG = (v: DrawingView, s: number, labelBelow: number) => {
    const [px, py] = pos.get(v.name)!;
    const tx = px - v.box[0] * s;
    const ty = py - v.box[1] * s;
    places.push({ name: v.name, x: tx, y: ty, s, v });
    parts.push(`<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s})">${viewContent(v, s)}</g>`);
    parts.push(`<text x="${px + (W(v) * s) / 2}" y="${py + H(v) * s + labelBelow}" font-size="3.5" text-anchor="middle" fill="${colors.line}">${viewName(v)}</text>`);
    // クリックで詳細図の位置を決めるための当たり判定
    parts.push(`<rect class="view-hit" data-view="${v.name}" x="${px - 4}" y="${py - 4}" width="${W(v) * s + 8}" height="${H(v) * s + 8}" fill="transparent"/>`);
  };
  const belowOuter = o.dims ? 12 + belowExtra + 10 : 8;
  viewG(front, scale, belowOuter);
  viewG(top, scale, 8);
  viewG(right, scale, belowOuter);
  if (showIso) viewG(iso, isoScale, 8);

  /** ビュー座標 → シート座標 */
  const sheetPt = (name: string, p: [number, number]): [number, number] => {
    const pl = places.find((x) => x.name === name)!;
    return [pl.x + p[0] * pl.s, pl.y + p[1] * pl.s];
  };

  // ---- 寸法 ----
  const c = colors.dim;
  const dimH = (x1: number, x2: number, yBase: number, y: number, value: number) => {
    const sg = Math.sign(y - yBase) || 1;
    return (
      `<line x1="${x1}" y1="${yBase + sg}" x2="${x1}" y2="${y + sg * 2}" stroke="${c}" stroke-width="${thin}"/>` +
      `<line x1="${x2}" y1="${yBase + sg}" x2="${x2}" y2="${y + sg * 2}" stroke="${c}" stroke-width="${thin}"/>` +
      `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${c}" stroke-width="${thin}" marker-start="url(#arr)" marker-end="url(#arr)"/>` +
      `<text x="${(x1 + x2) / 2}" y="${y - 1.2}" font-size="3.5" text-anchor="middle" fill="${c}">${fmtDim(value)}</text>`
    );
  };
  const dimV = (y1: number, y2: number, xBase: number, x: number, value: number) => {
    const sg = Math.sign(x - xBase) || 1;
    const tx = x - 1.2;
    return (
      `<line x1="${xBase + sg}" y1="${y1}" x2="${x + sg * 2}" y2="${y1}" stroke="${c}" stroke-width="${thin}"/>` +
      `<line x1="${xBase + sg}" y1="${y2}" x2="${x + sg * 2}" y2="${y2}" stroke="${c}" stroke-width="${thin}"/>` +
      `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${c}" stroke-width="${thin}" marker-start="url(#arr)" marker-end="url(#arr)"/>` +
      `<text x="${tx}" y="${(y1 + y2) / 2}" font-size="3.5" text-anchor="middle" fill="${c}" transform="rotate(-90 ${tx} ${(y1 + y2) / 2})">${fmtDim(value)}</text>`
    );
  };
  const [fx, fy] = pos.get("正面図")!;
  const fw = W(front) * scale, fh = H(front) * scale;
  const [rx, ry] = pos.get("右側面図")!;
  const rw = W(right) * scale, rh = H(right) * scale;
  const [tpx, tpy] = pos.get("平面図")!;
  const th = H(top) * scale;
  if (o.dims) {
    parts.push(dimH(fx, fx + fw, fy + fh, fy + fh + 12 + belowExtra, W(front))); // 幅
    parts.push(dimV(fy, fy + fh, fx, fx - 10 - leftExtra, H(front))); // 高さ
    parts.push(dimH(rx, rx + rw, ry + rh, ry + rh + 12 + belowExtra, W(right))); // 奥行き
  }
  if (o.detailDims) {
    // 正面図：段差の高さ（下から）・壁の位置（左から）
    frontVs.forEach((v, i) => parts.push(dimV(fy + (v - front.box[1]) * scale, fy + fh, fx, fx - 10 - i * DIM, front.box[3] - v)));
    frontUs.forEach((u, i) => parts.push(dimH(fx, fx + (u - front.box[0]) * scale, fy + fh, fy + fh + 12 + i * DIM, u - front.box[0])));
    // 右側面図：奥行き方向の段差（左から）
    rightUs.forEach((u, i) => parts.push(dimH(rx, rx + (u - right.box[0]) * scale, ry + rh, ry + rh + 12 + i * DIM, u - right.box[0])));
    // 平面図：穴の位置（左端から・手前の端から）
    topHoleUs.forEach((u, i) => parts.push(dimH(tpx, tpx + (u - top.box[0]) * scale, tpy, tpy - 8 - i * DIM, u - top.box[0])));
    topHoleVs.forEach((v, i) => parts.push(dimV(tpy + (v - top.box[1]) * scale, tpy + th, tpx, tpx - 10 - i * DIM, top.box[3] - v)));
    // 穴・軸の直径（同じ大きさはまとめて「2×⌀8」）：すべての三面図
    for (const v of [front, top, right]) {
      const groups = new Map<string, { r: number; hole: boolean; list: [number, number][] }>();
      for (const ci of v.ann?.circles ?? []) {
        const k = `${ci.r.toFixed(4)}|${ci.hole}`;
        if (!groups.has(k)) groups.set(k, { r: ci.r, hole: ci.hole, list: [] });
        groups.get(k)!.list.push(ci.c);
      }
      let n = 0;
      for (const g of groups.values()) {
        // いちばん右上の円から引き出し線
        const cc = [...g.list].sort((a, b) => b[0] - a[0] || a[1] - b[1])[0];
        const [sx, sy] = sheetPt(v.name, cc);
        const rr = g.r * scale;
        const ax = sx + rr * Math.SQRT1_2, ay = sy - rr * Math.SQRT1_2;
        // 引き出し線は、ビューの外（右上）まで出す
        const [vx2, vy1] = sheetPt(v.name, [v.box[2], v.box[1]]);
        const bx = Math.max(ax + 8, vx2 + 4) + n * 2, by = Math.min(ay - 8, vy1 - 4) - n * 6;
        const label = `${g.list.length > 1 ? `${g.list.length}×` : ""}⌀${fmtDim(g.r * 2)}`;
        parts.push(`<path d="M ${bx} ${by} L ${ax} ${ay}" stroke="${c}" stroke-width="${thin}" marker-end="url(#arr)" fill="none"/>`);
        parts.push(`<line x1="${bx}" y1="${by}" x2="${bx + label.length * 2.1 + 2}" y2="${by}" stroke="${c}" stroke-width="${thin}"/>`);
        parts.push(`<text x="${bx + 1}" y="${by - 1}" font-size="3.5" fill="${c}" data-callout="${label}">${label}</text>`);
        n++;
      }
    }
  }

  // ---- 断面の切断線 ----
  if (dr.cut && places.some((p) => p.name === dr.cut!.view)) {
    const a = sheetPt(dr.cut.view, dr.cut.a), b = sheetPt(dr.cut.view, dr.cut.b);
    const ar = dr.cut.arrow;
    const al = Math.hypot(ar[0], ar[1]) || 1;
    const ux = ar[0] / al, uy = ar[1] / al;
    const da = "6 1 1 1";
    parts.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${colors.line}" stroke-width="${thin}" stroke-dasharray="${da}" data-cutline="${dr.cut.label}"/>`);
    for (const p of [a, b]) {
      // 端は太線、矢印は見る向き
      const dx = (b[0] - a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1), dy = (b[1] - a[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
      const sgn = p === a ? 1 : -1;
      parts.push(`<line x1="${p[0]}" y1="${p[1]}" x2="${p[0] + dx * 4 * sgn}" y2="${p[1] + dy * 4 * sgn}" stroke="${colors.line}" stroke-width="${lw}"/>`);
      parts.push(`<line x1="${p[0]}" y1="${p[1]}" x2="${p[0] + ux * 7}" y2="${p[1] + uy * 7}" stroke="${colors.line}" stroke-width="${thin * 1.5}" marker-end="url(#arrk)"/>`);
      parts.push(`<text x="${p[0] + ux * 10}" y="${p[1] + uy * 10 + 1.5}" font-size="4.5" text-anchor="middle" font-weight="700" fill="${colors.line}">${dr.cut.label}</text>`);
    }
  }

  // ---- 詳細図 ----
  if (o.detail && detailSrc && places.some((p) => p.name === detailSrc.name)) {
    const d = o.detail;
    const [cx, cy] = sheetPt(detailSrc.name, d.c);
    const rs = d.r * scale;
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${rs}" fill="none" stroke="${colors.line}" stroke-width="${thin * 1.5}" data-detail-circle="C"/>`);
    parts.push(`<text x="${cx - rs * 0.75 - 2}" y="${cy - rs * 0.75 - 1}" font-size="4.5" font-weight="700" text-anchor="end" fill="${colors.line}">C</text>`);
    // 置き場所：右上の空き（等角図があれば右半分）
    const areaX = showIso ? freeX + freeW / 2 : freeX;
    const areaW = showIso ? freeW / 2 : freeW;
    const fitK = Math.min(areaW, freeH - 10) / (2 * rs) * 0.85;
    const k = [10, 5, 4, 2.5, 2, 1.5].find((x) => x <= fitK) ?? Math.max(1, fitK);
    const ds = scale * k;
    const dcx = areaX + areaW / 2, dcy = 10 + 10 + (freeH - 10) / 2;
    const R = d.r * ds;
    defs.push(`<clipPath id="detC"><circle cx="${dcx}" cy="${dcy}" r="${R}"/></clipPath>`);
    const tx = dcx - d.c[0] * ds, ty = dcy - d.c[1] * ds;
    parts.push(`<g clip-path="url(#detC)"><g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${ds})">${viewContent(detailSrc, ds)}</g></g>`);
    parts.push(`<circle cx="${dcx}" cy="${dcy}" r="${R}" fill="none" stroke="${colors.line}" stroke-width="${thin}"/>`);
    parts.push(`<text x="${dcx}" y="${dcy + R + 7}" font-size="3.5" text-anchor="middle" fill="${colors.line}" data-detail-label="">詳細 C（${scaleLabel(ds)}）</text>`);
  }

  // 表題欄（右下）
  const tbW = 150, tbH = 32;
  const tx = SHEET.w - 10 - tbW, ty = SHEET.h - 10 - tbH;
  const today = new Date();
  const date = `${today.getFullYear()}/${String(today.getMonth() + 1).padStart(2, "0")}/${String(today.getDate()).padStart(2, "0")}`;
  parts.push(`<g stroke="${colors.frame}" stroke-width="0.35" fill="none">
    <rect x="${tx}" y="${ty}" width="${tbW}" height="${tbH}"/>
    <line x1="${tx}" y1="${ty + 14}" x2="${tx + tbW}" y2="${ty + 14}"/>
    <line x1="${tx + 50}" y1="${ty + 14}" x2="${tx + 50}" y2="${ty + tbH}"/>
    <line x1="${tx + 100}" y1="${ty + 14}" x2="${tx + 100}" y2="${ty + tbH}"/>
  </g>`);
  const t = (x: number, y: number, s: string, size = 3, anchor = "start") => `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="${colors.line}">${escapeXml(s)}</text>`;
  parts.push(t(tx + 3, ty + 4.5, "品名", 2.4), t(tx + tbW / 2, ty + 11, o.title, 5.5, "middle"));
  parts.push(t(tx + 3, ty + 18.5, "尺度", 2.4), t(tx + 25, ty + 27, scaleLabel(scale), 5, "middle"));
  parts.push(t(tx + 53, ty + 18.5, "投影法", 2.4), t(tx + 64, ty + 27, "第三角法", 3.2, "middle"));
  parts.push(projSymbol(tx + 86, ty + 24, colors.line));
  parts.push(t(tx + 103, ty + 18.5, "日付・単位", 2.4), t(tx + 125, ty + 25, date, 3, "middle"), t(tx + 125, ty + 29.5, "単位 mm", 2.6, "middle"));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SHEET.w} ${SHEET.h}" width="${SHEET.w}mm" height="${SHEET.h}mm" font-family="'Noto Sans JP','Yu Gothic UI',sans-serif">
<defs><marker id="arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0,1.5 L10,5 L0,8.5 z" fill="${colors.dim}"/></marker><marker id="arrk" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1.5 L10,5 L0,8.5 z" fill="${colors.line}"/></marker>${defs.join("")}</defs>
${parts.join("\n")}
</svg>`;
  return { svg, places };
}

function uniq(vals: number[]) {
  const out: number[] = [];
  for (const v of [...vals].sort((a, b) => a - b)) if (!out.length || v - out[out.length - 1] > 1e-3) out.push(v);
  return out;
}

/** 第三角法の投影記号（円すい台：左に側面図、右に正面図＝同心円） */
function projSymbol(cx: number, cy: number, c: string) {
  return `<g stroke="${c}" stroke-width="0.3" fill="none">
    <path d="M${cx - 12} ${cy - 3} L${cx - 4} ${cy - 5} L${cx - 4} ${cy + 5} L${cx - 12} ${cy + 3} Z"/>
    <circle cx="${cx + 4}" cy="${cy}" r="5"/><circle cx="${cx + 4}" cy="${cy}" r="3"/>
  </g>`;
}

function fmtDim(v: number) {
  return (Math.round(v * 100) / 100).toString();
}
function escapeXml(s: string) {
  return s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
}

/** 図面ビューア（全画面オーバーレイ）。refetch：断面の指定が変わったときに図面を作り直す */
export function openDrawingViewer(first: DrawingResult, title: string, openTerm: (id: string) => void, onClose: () => void, refetch?: (section: SectionSpec | null) => Promise<DrawingResult | null>) {
  let dr = first;
  const opts: DrawingOptions = { title, hidden: true, dims: true, detailDims: true, iso: true, section: null, detail: null };
  const holder = h("div", { class: "sheet-holder" });
  let placing = false;
  let places: ViewPlace[] = [];
  const render = () => {
    const r = buildSheet(dr, opts);
    places = r.places;
    holder.innerHTML = r.svg;
    holder.classList.toggle("placing", placing);
  };
  const toggle = (label: string, key: "hidden" | "dims" | "detailDims" | "iso", termId?: string) => {
    const b = h(
      "button",
      {
        class: `filter-chip${opts[key] ? " on" : ""}`,
        "data-opt": key,
        onclick: () => {
          opts[key] = !opts[key];
          b.classList.toggle("on", opts[key]);
          render();
        },
      },
      label,
    );
    return termId ? tip(b, { title: label, termId }) : b;
  };
  // 断面：なし / A-A（正面図）/ B-B（右側面図）と、切る位置
  const secSel = h(
    "select",
    { class: "sheet-select", "aria-label": "断面図", "data-opt": "section" },
    h("option", { value: "" }, "断面なし"),
    h("option", { value: "正面図" }, "断面 A-A（正面図）"),
    h("option", { value: "右側面図" }, "断面 B-B（右側面図）"),
  );
  const secPos = h("input", { type: "range", min: "2", max: "98", value: "50", class: "sheet-range", "aria-label": "切る位置", disabled: true });
  const refresh = async () => {
    if (!refetch) return;
    const v = secSel.value as "" | "正面図" | "右側面図";
    opts.section = v ? { view: v, at: Number(secPos.value) / 100 } : null;
    secPos.disabled = !v;
    holder.classList.add("busy");
    const nd = await refetch(opts.section).catch(() => null);
    holder.classList.remove("busy");
    if (!nd) return snackbar("断面図を作れませんでした。", { kind: "warn" });
    dr = nd;
    render();
  };
  secSel.addEventListener("change", refresh);
  secPos.addEventListener("change", refresh);
  // 詳細図：ボタンを押してから、拡大したい場所をクリック
  const detailBtn = h(
    "button",
    {
      class: "filter-chip",
      "data-opt": "detail",
      onclick: () => {
        if (opts.detail) {
          opts.detail = null;
          detailBtn.classList.remove("on");
          render();
          return;
        }
        placing = true;
        holder.classList.add("placing");
        snackbar("拡大したい場所（正面図・平面図・右側面図の中）をクリックしてください。");
      },
    },
    "詳細図",
  );
  holder.addEventListener("click", (e) => {
    if (!placing) return;
    const svg = holder.querySelector("svg");
    const m = svg?.getScreenCTM();
    if (!svg || !m) return;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const pl = places.find((p) => p.name !== "等角図" && pt.x >= p.x + p.v.box[0] * p.s - 4 && pt.x <= p.x + p.v.box[2] * p.s + 4 && pt.y >= p.y + p.v.box[1] * p.s - 4 && pt.y <= p.y + p.v.box[3] * p.s + 4);
    if (!pl) return snackbar("正面図・平面図・右側面図の中をクリックしてください。", { kind: "warn" });
    placing = false;
    // 囲む大きさ：ビューの短い辺の 1/5 くらい
    const span = Math.min(pl.v.box[2] - pl.v.box[0], pl.v.box[3] - pl.v.box[1]);
    opts.detail = { view: pl.name, c: [(pt.x - pl.x) / pl.s, (pt.y - pl.y) / pl.s], r: Math.max(span * 0.2, 1) };
    detailBtn.classList.add("on");
    render();
  });
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    onClose();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (placing) {
      placing = false;
      holder.classList.remove("placing");
      return;
    }
    close();
  };
  const download = async () => {
    const blob = new Blob([sheetSVG(dr, opts)], { type: "image/svg+xml" });
    try {
      const r = await saveAs("svg", `${title}_図面`, blob);
      if (r) snackbar(`図面を保存しました：${r.name}`);
    } catch (e) {
      snackbar(`保存できませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  };
  const print = () => {
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeXml(title)} 図面</title><style>@page{size:A3 landscape;margin:0}body{margin:0}svg{width:420mm;height:297mm}</style></head><body>${sheetSVG(dr, opts)}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  };
  const learnLink = (label: string, id: string) => h("button", { class: "btn text small", onclick: () => openTerm(id) }, icon("menu_book"), label);
  const overlay = h(
    "div",
    { class: "drawing-overlay", role: "dialog", "aria-label": "図面" },
    h(
      "div",
      { class: "drawing-bar" },
      h("button", { class: "icon-btn", title: "閉じる (Esc)", onclick: close }, icon("arrow_back")),
      h("strong", {}, `図面：${title}`),
      h(
        "div",
        { class: "filter-chips", style: { margin: "0 0 0 12px" } },
        toggle("かくれ線", "hidden", "hidden-line"),
        toggle("外形寸法", "dims"),
        toggle("詳細寸法", "detailDims", "dimension-constraint"),
        toggle("等角図", "iso", "isometric"),
        tip(detailBtn, { title: "詳細図", termId: "detail-view" }),
        ...(refetch ? [tip(secSel, { title: "断面図", termId: "section-view" }), tip(secPos, { title: "切る位置", text: "奥行き（右側面図の断面なら左右）のどこで切るかを選びます。" })] : []),
      ),
      h("div", { class: "spacer" }),
      learnLink("第三角法とは？", "third-angle-projection"),
      h("button", { class: "btn tonal small", onclick: download }, icon("download"), "SVG 保存"),
      h("button", { class: "btn filled small", onclick: print }, icon("print"), "印刷 / PDF"),
    ),
    h("div", { class: "drawing-body" }, holder),
    h("div", { class: "drawing-foot" }, icon("info"), "第三角法（JIS）：正面図の上に平面図、右に右側面図。破線はかくれ線、赤の一点鎖線は穴・軸の中心線です。断面図では切り口に斜線（ハッチング）を入れます。"),
  );
  render();
  document.body.appendChild(overlay);
  document.addEventListener("keydown", onKey);
}
