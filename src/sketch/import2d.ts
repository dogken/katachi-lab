// DXF・SVG の 2D 図形を読み込んで、スケッチの線・円・円弧にする。
// 曲線（ベジェ・スプライン・楕円の一部）は、短い線分の集まりにする。
import type { SketchData } from "../model/types";
import { addArc, addCircle, addEllipse, addLine, addPoint } from "./ops";

type P = [number, number];
export type Shape2D =
  | { kind: "line"; a: P; b: P }
  | { kind: "circle"; c: P; r: number }
  /** 反時計回りに a0 → a1（ラジアン） */
  | { kind: "arc"; c: P; r: number; a0: number; a1: number }
  | { kind: "ellipse"; c: P; p: P; r: number }
  | { kind: "poly"; pts: P[]; closed: boolean };

export interface Import2D {
  shapes: Shape2D[];
  /** 読み込めなかった図形の種類と数（「ブロック 3 個」など） */
  skipped: Record<string, number>;
  /** ファイルに書いてあった単位からの換算（mm にする倍率） */
  unitScale: number;
  unitName: string;
}

// ================= DXF =================

/** 2 点と「ふくらみ（bulge）」から円弧を作る。bulge = tan(円弧の角度 / 4)、正なら反時計回り */
function bulgeArc(a: P, b: P, bulge: number): Shape2D {
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mid: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  // 弦の中点から、弦に垂直に「中心までの距離」だけ進んだ所が中心
  const h = r * Math.cos(Math.abs(theta) / 2);
  const ux = (b[0] - a[0]) / chord, uy = (b[1] - a[1]) / chord;
  const s = bulge > 0 ? 1 : -1;
  const c: P = [mid[0] - uy * h * s, mid[1] + ux * h * s];
  const ang = (p: P) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  // 反時計回りなら a → b、時計回りなら b → a
  const [s0, s1] = bulge > 0 ? [ang(a), ang(b)] : [ang(b), ang(a)];
  let a1 = s1;
  while (a1 <= s0) a1 += Math.PI * 2;
  return { kind: "arc", c, r, a0: s0, a1 };
}

/** de Boor のアルゴリズムで B スプラインを細かい点にする */
function bsplinePoints(ctrl: P[], degree: number, knots: number[], n = 64): P[] {
  const out: P[] = [];
  const lo = knots[degree], hi = knots[knots.length - degree - 1];
  for (let i = 0; i <= n; i++) {
    const t = lo + ((hi - lo) * i) / n - (i === n ? 1e-9 : 0);
    let k = degree;
    while (k < knots.length - degree - 2 && t >= knots[k + 1]) k++;
    const d = ctrl.slice(k - degree, k + 1).map((p) => [...p] as P);
    for (let r = 1; r <= degree; r++)
      for (let j = degree; j >= r; j--) {
        const den = knots[j + 1 + k - r] - knots[j + k - degree];
        const alpha = den === 0 ? 0 : (t - knots[j + k - degree]) / den;
        d[j] = [(1 - alpha) * d[j - 1][0] + alpha * d[j][0], (1 - alpha) * d[j - 1][1] + alpha * d[j][1]];
      }
    out.push(d[degree]);
  }
  return out;
}

const DXF_UNITS: Record<number, [number, string]> = { 1: [25.4, "インチ"], 2: [304.8, "フィート"], 4: [1, "mm"], 5: [10, "cm"], 6: [1000, "m"] };

/** DXF（テキスト）を読む。対応：LINE・CIRCLE・ARC・LWPOLYLINE・POLYLINE・SPLINE・ELLIPSE・POINT は無視 */
export function parseDxf(text: string): Import2D {
  const lines = text.replace(/\r/g, "").split("\n");
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i].trim()), lines[i + 1].trim()]);
  const shapes: Shape2D[] = [];
  const skipped: Record<string, number> = {};
  let unit = 4;
  let i = 0;
  // ヘッダーの単位
  for (let k = 0; k + 1 < pairs.length; k++) if (pairs[k][0] === 9 && pairs[k][1] === "$INSUNITS" && pairs[k + 1][0] === 70) unit = Number(pairs[k + 1][1]);
  // ENTITIES の区切りまで進む
  while (i < pairs.length && !(pairs[i][0] === 2 && pairs[i][1] === "ENTITIES")) i++;
  // 図形を 1 つずつ：「0 種類」から次の「0」までがその図形の値
  const ents: { type: string; v: [number, string][] }[] = [];
  for (i++; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0) {
      if (v === "ENDSEC") break;
      ents.push({ type: v, v: [] });
    } else ents[ents.length - 1]?.v.push([c, v]);
  }
  const num = (e: { v: [number, string][] }, code: number, d = 0) => {
    const f = e.v.find((x) => x[0] === code);
    return f ? Number(f[1]) : d;
  };
  const all = (e: { v: [number, string][] }, code: number) => e.v.filter((x) => x[0] === code).map((x) => Number(x[1]));
  for (let k = 0; k < ents.length; k++) {
    const e = ents[k];
    if (e.type === "LINE") shapes.push({ kind: "line", a: [num(e, 10), num(e, 20)], b: [num(e, 11), num(e, 21)] });
    else if (e.type === "CIRCLE") shapes.push({ kind: "circle", c: [num(e, 10), num(e, 20)], r: num(e, 40) });
    else if (e.type === "ARC") {
      const a0 = (num(e, 50) * Math.PI) / 180;
      let a1 = (num(e, 51) * Math.PI) / 180;
      while (a1 <= a0) a1 += Math.PI * 2;
      shapes.push({ kind: "arc", c: [num(e, 10), num(e, 20)], r: num(e, 40), a0, a1 });
    } else if (e.type === "LWPOLYLINE") {
      // 頂点ごとに 10・20（と、あれば次の辺のふくらみ 42）が並ぶ
      const verts: { p: P; bulge: number }[] = [];
      for (const [c, v] of e.v) {
        if (c === 10) verts.push({ p: [Number(v), 0], bulge: 0 });
        else if (c === 20 && verts.length) verts[verts.length - 1].p[1] = Number(v);
        else if (c === 42 && verts.length) verts[verts.length - 1].bulge = Number(v);
      }
      polyWithBulges(verts, (num(e, 70) & 1) === 1, shapes);
    } else if (e.type === "POLYLINE") {
      // 続く VERTEX が頂点、SEQEND で終わり
      const closed = (num(e, 70) & 1) === 1;
      const verts: { p: P; bulge: number }[] = [];
      while (k + 1 < ents.length && ents[k + 1].type === "VERTEX") {
        k++;
        verts.push({ p: [num(ents[k], 10), num(ents[k], 20)], bulge: num(ents[k], 42) });
      }
      if (ents[k + 1]?.type === "SEQEND") k++;
      polyWithBulges(verts, closed, shapes);
    } else if (e.type === "SPLINE") {
      const xs = all(e, 10), ys = all(e, 20), fx = all(e, 11), fy = all(e, 21);
      const knots = all(e, 40);
      const deg = num(e, 71, 3);
      let pts: P[];
      if (xs.length > deg && knots.length === xs.length + deg + 1) pts = bsplinePoints(xs.map((x, j) => [x, ys[j]] as P), deg, knots);
      else if (fx.length >= 2) pts = fx.map((x, j) => [x, fy[j]] as P);
      else continue;
      shapes.push({ kind: "poly", pts, closed: (num(e, 70) & 1) === 1 });
    } else if (e.type === "ELLIPSE") {
      const c: P = [num(e, 10), num(e, 20)];
      const ax: P = [num(e, 11), num(e, 21)];
      const ratio = num(e, 40, 1);
      const t0 = num(e, 41, 0), t1 = num(e, 42, Math.PI * 2);
      const a = Math.hypot(ax[0], ax[1]);
      if (Math.abs(t1 - t0 - Math.PI * 2) < 1e-6 || Math.abs(t1 - t0) < 1e-9) shapes.push({ kind: "ellipse", c, p: [c[0] + ax[0], c[1] + ax[1]], r: a * ratio });
      else {
        const u: P = [ax[0] / a, ax[1] / a], w: P = [-u[1], u[0]];
        let e1 = t1;
        while (e1 <= t0) e1 += Math.PI * 2;
        const pts: P[] = [];
        for (let j = 0; j <= 48; j++) {
          const t = t0 + ((e1 - t0) * j) / 48;
          pts.push([c[0] + a * Math.cos(t) * u[0] + a * ratio * Math.sin(t) * w[0], c[1] + a * Math.cos(t) * u[1] + a * ratio * Math.sin(t) * w[1]]);
        }
        shapes.push({ kind: "poly", pts, closed: false });
      }
    } else if (e.type !== "SEQEND" && e.type !== "VERTEX") {
      const name = e.type === "INSERT" ? "ブロック（INSERT）" : e.type === "TEXT" || e.type === "MTEXT" ? "文字" : e.type === "DIMENSION" ? "寸法" : e.type === "HATCH" ? "ハッチング" : e.type;
      skipped[name] = (skipped[name] ?? 0) + 1;
    }
  }
  const [unitScale, unitName] = DXF_UNITS[unit] ?? [1, "mm（単位の指定なし）"];
  return { shapes, skipped, unitScale, unitName };
}

/** 折れ線（ふくらみ付きの辺は円弧）を図形にする */
function polyWithBulges(verts: { p: P; bulge: number }[], closed: boolean, out: Shape2D[]) {
  const n = verts.length;
  for (let j = 0; j < (closed ? n : n - 1); j++) {
    const a = verts[j], b = verts[(j + 1) % n];
    if (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) < 1e-9) continue;
    out.push(Math.abs(a.bulge) > 1e-9 ? bulgeArc(a.p, b.p, a.bulge) : { kind: "line", a: a.p, b: b.p });
  }
}

// ================= SVG =================

type M = [number, number, number, number, number, number]; // [a b c d e f]：x' = a x + c y + e, y' = b x + d y + f
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const app = (m: M, p: P): P => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/** transform="translate(…) scale(…) rotate(…) matrix(…)" を行列にする */
function parseTransform(s: string | undefined): M {
  let m = I;
  if (!s) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(s))) {
    const v = r[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let t: M = I;
    if (r[1] === "matrix") t = v.slice(0, 6) as M;
    else if (r[1] === "translate") t = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (r[1] === "scale") t = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (r[1] === "rotate") {
      const a = (v[0] * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
      t = [cs, sn, -sn, cs, 0, 0];
      if (v.length >= 3) t = mul(mul([1, 0, 0, 1, v[1], v[2]], t), [1, 0, 0, 1, -v[1], -v[2]]);
    } else if (r[1] === "skewX") t = [1, 0, Math.tan((v[0] * Math.PI) / 180), 1, 0, 0];
    else t = [1, Math.tan((v[0] * Math.PI) / 180), 0, 1, 0, 0];
    m = mul(m, t);
  }
  return m;
}

/** 3 次ベジェを点にする */
const cubic = (a: P, b: P, c: P, d: P, n = 10): P[] =>
  Array.from({ length: n }, (_, i) => {
    const t = (i + 1) / n, u = 1 - t;
    return [u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0], u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1]];
  });

/** SVG の楕円弧（A コマンド）を、中心のある形に直して点にする（SVG 仕様の付録の式） */
function svgArc(p0: P, rx: number, ry: number, phiDeg: number, large: boolean, sweep: boolean, p1: P): P[] {
  if (rx === 0 || ry === 0) return [p1];
  const phi = (phiDeg * Math.PI) / 180, cs = Math.cos(phi), sn = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = cs * dx + sn * dy, y1 = -sn * dx + cs * dy;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) ((rx *= Math.sqrt(lam)), (ry *= Math.sqrt(lam)));
  const sign = large === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const co = sign * Math.sqrt(Math.max(0, num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
  const cx = cs * cx1 - sn * cy1 + (p0[0] + p1[0]) / 2, cy = sn * cx1 + cs * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dt > 0) dt -= Math.PI * 2;
  if (sweep && dt < 0) dt += Math.PI * 2;
  const n = Math.max(4, Math.ceil((Math.abs(dt) / (Math.PI * 2)) * 48));
  return Array.from({ length: n }, (_, i) => {
    const t = t1 + (dt * (i + 1)) / n;
    return [cx + rx * Math.cos(t) * cs - ry * Math.sin(t) * sn, cy + rx * Math.cos(t) * sn + ry * Math.sin(t) * cs];
  });
}

/** path の d 属性を、折れ線の集まりにする */
export function parsePathD(d: string): { pts: P[]; closed: boolean }[] {
  const toks = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? [];
  const out: { pts: P[]; closed: boolean }[] = [];
  let cur: P = [0, 0], start: P = [0, 0];
  let lastCtrl: P | null = null, lastQ: P | null = null;
  let sub = null as P[] | null;
  let i = 0, cmd = "";
  const num = () => Number(toks[i++]);
  const isNum = () => i < toks.length && !/[a-zA-Z]/.test(toks[i]);
  const begin = (p: P) => {
    if (sub && sub.length > 1) out.push({ pts: sub, closed: false });
    sub = [p];
    start = p;
  };
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++];
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const pt = (): P => {
      const x = num(), y = num();
      return rel ? [cur[0] + x, cur[1] + y] : [x, y];
    };
    if (C === "Z") {
      if (sub && sub.length > 1) out.push({ pts: sub, closed: true });
      sub = null;
      cur = start;
      lastCtrl = lastQ = null;
      continue;
    }
    if (!isNum()) break;
    if (C === "M") {
      cur = pt();
      begin(cur);
      cmd = rel ? "l" : "L"; // M のあとに続く数は L とみなす
    } else if (C === "L") {
      cur = pt();
      sub?.push(cur);
    } else if (C === "H") {
      const x = num();
      cur = [rel ? cur[0] + x : x, cur[1]];
      sub?.push(cur);
    } else if (C === "V") {
      const y = num();
      cur = [cur[0], rel ? cur[1] + y : y];
      sub?.push(cur);
    } else if (C === "C" || C === "S") {
      const c1: P = C === "C" ? pt() : lastCtrl ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur;
      const c2 = pt(), e = pt();
      sub?.push(...cubic(cur, c1, c2, e));
      lastCtrl = c2;
      cur = e;
      continue;
    } else if (C === "Q" || C === "T") {
      const q: P = C === "Q" ? pt() : lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur;
      const e = pt();
      // 2 次ベジェ → 3 次ベジェ
      sub?.push(...cubic(cur, [cur[0] + (2 / 3) * (q[0] - cur[0]), cur[1] + (2 / 3) * (q[1] - cur[1])], [e[0] + (2 / 3) * (q[0] - e[0]), e[1] + (2 / 3) * (q[1] - e[1])], e));
      lastQ = q;
      cur = e;
      continue;
    } else if (C === "A") {
      const rx = num(), ry = num(), rot = num(), large = num() !== 0, sw = num() !== 0;
      const e = pt();
      sub?.push(...svgArc(cur, rx, ry, rot, large, sw, e));
      cur = e;
    }
    lastCtrl = lastQ = null;
  }
  if (sub && sub.length > 1) out.push({ pts: sub, closed: false });
  return out;
}

const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? (m[2] ?? m[3]) : undefined;
};
const lenMm = (s: string | undefined): number | null => {
  if (!s) return null;
  const m = /^\s*([\d.]+)\s*(mm|cm|in|pt|px)?\s*$/.exec(s);
  if (!m) return null;
  const v = Number(m[1]);
  return { mm: v, cm: v * 10, in: v * 25.4, pt: (v * 25.4) / 72, px: (v * 25.4) / 96 }[m[2] ?? "px"] ?? v;
};

/**
 * SVG を読む。対応：path・line・rect・circle・ellipse・polyline・polygon と、g の transform。
 * SVG は y が下向きなので、上向き（CAD と同じ）に反転する。大きさは、width と viewBox から mm に直す（なければ 96 dpi）
 */
export function parseSvg(text: string): Import2D {
  const shapes: Shape2D[] = [];
  const skipped: Record<string, number> = {};
  const svgTag = /<svg\b[^>]*>/i.exec(text)?.[0] ?? "";
  const vb = attr(svgTag, "viewBox")?.split(/[\s,]+/).map(Number);
  const wmm = lenMm(attr(svgTag, "width"));
  let unitScale = 25.4 / 96, unitName = "px（96 dpi）";
  if (vb && vb.length === 4 && wmm) ((unitScale = wmm / vb[2]), (unitName = `${attr(svgTag, "width")} を viewBox に合わせて換算`));
  else if (/mm\s*$/.test(attr(svgTag, "width") ?? "")) ((unitScale = 1), (unitName = "mm"));
  // 上下を反転する（y → −y）
  const stack: M[] = [[1, 0, 0, -1, 0, 0]];
  const re = /<(\/?)([a-zA-Z]+)\b([^>]*?)(\/?)>/g;
  let r: RegExpExecArray | null;
  const ignore = new Set(["svg", "defs", "title", "desc", "metadata", "style", "clipPath", "mask", "linearGradient", "radialGradient", "stop", "pattern", "symbol"]);
  let inDefs = 0;
  while ((r = re.exec(text))) {
    const [, close, tagName, attrs, self] = r;
    const name = tagName;
    if (name === "defs" || name === "clipPath" || name === "mask" || name === "symbol") {
      if (close) inDefs = Math.max(0, inDefs - 1);
      else if (!self) inDefs++;
      continue;
    }
    if (inDefs) continue;
    if (name === "g") {
      if (close) stack.length > 1 && stack.pop();
      else if (!self) stack.push(mul(stack[stack.length - 1], parseTransform(attr(attrs, "transform"))));
      continue;
    }
    if (close || ignore.has(name)) continue;
    const m = mul(stack[stack.length - 1], parseTransform(attr(attrs, "transform")));
    const n = (k: string) => Number(attr(attrs, k) ?? 0);
    const poly = (pts: P[], closed: boolean) => shapes.push({ kind: "poly", pts: pts.map((p) => app(m, p)), closed });
    // 回転や斜めのない拡大・移動だけなら、円は円のまま（それ以外は楕円などになるので点にする）
    const uniform = Math.abs(m[1]) < 1e-12 && Math.abs(m[2]) < 1e-12 && Math.abs(Math.abs(m[0]) - Math.abs(m[3])) < 1e-12;
    if (name === "path") for (const s of parsePathD(attr(attrs, "d") ?? "")) poly(s.pts, s.closed);
    else if (name === "line") poly([[n("x1"), n("y1")], [n("x2"), n("y2")]], false);
    else if (name === "rect") {
      const x = n("x"), y = n("y"), w = n("width"), h = n("height");
      poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);
    } else if (name === "circle" || name === "ellipse") {
      const cx = n("cx"), cy = n("cy");
      const rx = name === "circle" ? n("r") : n("rx"), ry = name === "circle" ? n("r") : n("ry");
      if (uniform && Math.abs(rx - ry) < 1e-9) shapes.push({ kind: "circle", c: app(m, [cx, cy]), r: rx * Math.abs(m[0]) });
      else poly(Array.from({ length: 72 }, (_, i) => [cx + rx * Math.cos((i / 72) * Math.PI * 2), cy + ry * Math.sin((i / 72) * Math.PI * 2)] as P), true);
    } else if (name === "polyline" || name === "polygon") {
      const v = (attr(attrs, "points") ?? "").trim().split(/[\s,]+/).map(Number);
      const pts: P[] = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
      poly(pts, name === "polygon");
    } else if (name === "text" || name === "image" || name === "use") skipped[name === "text" ? "文字" : name === "image" ? "画像" : "use（参照）"] = (skipped[name === "text" ? "文字" : name === "image" ? "画像" : "use（参照）"] ?? 0) + 1;
  }
  return { shapes, skipped, unitScale, unitName };
}

// ================= スケッチへ =================

export function shapesBounds(shapes: Shape2D[]): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: P) => ((x0 = Math.min(x0, p[0])), (y0 = Math.min(y0, p[1])), (x1 = Math.max(x1, p[0])), (y1 = Math.max(y1, p[1])));
  for (const s of shapes) {
    if (s.kind === "line") (add(s.a), add(s.b));
    else if (s.kind === "circle" || s.kind === "arc") (add([s.c[0] - s.r, s.c[1] - s.r]), add([s.c[0] + s.r, s.c[1] + s.r]));
    else if (s.kind === "ellipse") {
      const a = Math.hypot(s.p[0] - s.c[0], s.p[1] - s.c[1]), r = Math.max(a, s.r);
      add([s.c[0] - r, s.c[1] - r]), add([s.c[0] + r, s.c[1] + r]);
    } else s.pts.forEach(add);
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

/**
 * 図形をスケッチに加える。scale 倍して、(dx, dy) ずらす。
 * 同じ位置の点は 1 つにまとめる（線どうしがつながって、閉じた輪郭になる）。戻り値：加えた要素の数
 */
export function addShapesToSketch(sk: SketchData, shapes: Shape2D[], scale: number, dx: number, dy: number): number {
  const key = (p: P) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  const ids = new Map<string, string>();
  const tr = (p: P): P => [p[0] * scale + dx, p[1] * scale + dy];
  const pid = (p: P) => {
    const q = tr(p);
    const k = key(q);
    let id = ids.get(k);
    if (!id) {
      id = addPoint(sk, q[0], q[1]).id;
      ids.set(k, id);
    }
    return id;
  };
  const before = sk.entities.length;
  for (const s of shapes) {
    if (s.kind === "line") {
      const a = pid(s.a), b = pid(s.b);
      if (a !== b) addLine(sk, a, b);
    } else if (s.kind === "circle") {
      if (s.r > 0) addCircle(sk, pid(s.c), s.r * scale);
    } else if (s.kind === "arc") {
      const at = (t: number): P => [s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)];
      if (Math.abs(s.a1 - s.a0 - Math.PI * 2) < 1e-9) addCircle(sk, pid(s.c), s.r * scale);
      else addArc(sk, pid(s.c), pid(at(s.a0)), pid(at(s.a1)));
    } else if (s.kind === "ellipse") addEllipse(sk, pid(s.c), pid(s.p), s.r * scale);
    else {
      const pts = s.pts.filter((p, i) => i === 0 || Math.hypot(p[0] - s.pts[i - 1][0], p[1] - s.pts[i - 1][1]) > 1e-9);
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pid(pts[i]), b = pid(pts[i + 1]);
        if (a !== b) addLine(sk, a, b);
      }
      if (s.closed && pts.length > 2) {
        const a = pid(pts[pts.length - 1]), b = pid(pts[0]);
        if (a !== b) addLine(sk, a, b);
      }
    }
  }
  return sk.entities.length - before;
}
