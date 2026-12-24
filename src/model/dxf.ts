// DXF：レーザー加工機・ウォータージェットなどで使う 2D 図面のファイル形式（AutoCAD の交換用形式）。
// 中身は「グループコード（数字）」と「値」が 1 行ずつ交互に並ぶ、ただのテキスト。
// どのソフトでも読めるように、いちばん古くて単純な形式（R12）で、線・円・円弧だけを書く。
import type { SketchData } from "./types";
import { arcGeom } from "../sketch/profiles";
import { ellipsePoly } from "../sketch/geom2d";
import { sampleBeziers, splineBeziers } from "../sketch/spline";
import { contourPoly } from "../sketch/textgeom";

type P = [number, number];
/** DXF に書く図形。角度は度（反時計回りに a0 → a1） */
export type DxfEnt = ({ kind: "line"; a: P; b: P } | { kind: "circle"; c: P; r: number } | { kind: "arc"; c: P; r: number; a0: number; a1: number } | { kind: "poly"; pts: P[]; closed?: boolean }) & {
  /** 画層（レイヤー）。省略なら "0"。曲げ線は "BEND" */
  layer?: string;
};

const num = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e6) / 1e6).toString();

/** 図形の一覧 → DXF の文字列 */
export function toDxf(ents: DxfEnt[]): string {
  const out: string[] = [];
  const g = (code: number, value: string | number) => out.push(String(code), typeof value === "number" ? num(value) : value);
  // ヘッダー：形式の版（R12）と、単位（4 = mm）
  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  g(1, "AC1009");
  g(9, "$INSUNITS");
  g(70, "4");
  g(0, "ENDSEC");
  g(0, "SECTION");
  g(2, "ENTITIES");
  let layer = "0";
  const line = (a: P, b: P) => {
    g(0, "LINE");
    g(8, layer); // 画層（レイヤー）
    g(10, a[0]), g(20, a[1]), g(30, 0);
    g(11, b[0]), g(21, b[1]), g(31, 0);
  };
  for (const e of ents) {
    layer = e.layer ?? "0";
    if (e.kind === "line") line(e.a, e.b);
    else if (e.kind === "circle") {
      g(0, "CIRCLE");
      g(8, layer);
      g(10, e.c[0]), g(20, e.c[1]), g(30, 0);
      g(40, e.r);
    } else if (e.kind === "arc") {
      g(0, "ARC");
      g(8, layer);
      g(10, e.c[0]), g(20, e.c[1]), g(30, 0);
      g(40, e.r);
      g(50, e.a0);
      g(51, e.a1);
    } else {
      // 曲線（スプライン・楕円・文字）は短い線分の集まりにする
      for (let i = 0; i + 1 < e.pts.length; i++) line(e.pts[i], e.pts[i + 1]);
      if (e.closed && e.pts.length > 2) line(e.pts[e.pts.length - 1], e.pts[0]);
    }
  }
  g(0, "ENDSEC");
  g(0, "EOF");
  return out.join("\r\n") + "\r\n";
}

/** スケッチ → DXF の図形（作図線は書かない） */
export function sketchToDxf(sk: SketchData): DxfEnt[] {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const xy = (id: string): P => [pts.get(id)!.x, pts.get(id)!.y];
  const out: DxfEnt[] = [];
  for (const e of sk.entities) {
    if (e.construction) continue;
    if (e.type === "line") out.push({ kind: "line", a: xy(e.p1), b: xy(e.p2) });
    else if (e.type === "circle") out.push({ kind: "circle", c: xy(e.c), r: e.r });
    else if (e.type === "arc") {
      const g = arcGeom(e, pts);
      out.push({ kind: "arc", c: g.c, r: g.r, a0: (g.a0 * 180) / Math.PI, a1: (g.a1 * 180) / Math.PI });
    } else if (e.type === "spline") out.push({ kind: "poly", pts: sampleBeziers(splineBeziers(e.pts.map(xy)), 24) });
    else if (e.type === "ellipse") out.push({ kind: "poly", pts: ellipsePoly(xy(e.c), xy(e.p), e.r, 144) });
    else {
      const o = pts.get(e.p)!;
      for (const c of e.contours) out.push({ kind: "poly", pts: contourPoly(c, o.x, o.y, 12), closed: true });
    }
  }
  return out;
}

/** 図形全体の大きさ（確認の表示用） */
export function dxfBounds(ents: DxfEnt[]): { w: number; h: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: P) => ((x0 = Math.min(x0, p[0])), (y0 = Math.min(y0, p[1])), (x1 = Math.max(x1, p[0])), (y1 = Math.max(y1, p[1])));
  for (const e of ents) {
    if (e.kind === "line") (add(e.a), add(e.b));
    else if (e.kind === "circle" || e.kind === "arc") (add([e.c[0] - e.r, e.c[1] - e.r]), add([e.c[0] + e.r, e.c[1] + e.r]));
    else e.pts.forEach(add);
  }
  return Number.isFinite(x0) ? { w: x1 - x0, h: y1 - y0 } : null;
}
