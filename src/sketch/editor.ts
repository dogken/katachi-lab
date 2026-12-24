// スケッチエディタ：平面上での作図・拘束・寸法・ドラッグ
import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { ConstraintType, EdgeInfo, EqCurve, FaceInfo, SketchData, SketchFeature, SkConstraint, SkEntity, SkPoint, Vec3 } from "../model/types";
import { orientToPlane, type Viewport } from "../viewer/viewport";
import { color, themeVersion } from "../ui/theme";
import { addEllipse, addArc, addCenterRectangle, addCircle, addConstraint, addLine, addPoint, addRectangle, addSpline, addText, CONSTRAINT_LABEL, deleteItems, entityPointIds, isDimension } from "./ops";
import { sampleBeziers, splineBeziers } from "./spline";
import { addEqCurve, eqCurvePoints, removeEqCurve } from "./eqcurve";
import { loadCjkFor, loadTextFont, missingChars, textContours } from "./text";
import { applyOffset, convertEdge, entityChain, filletCorner, offPoly, offsetGeometry, projectToPlane, sideOf, type Chain, type OffGeo } from "./tools";
import type { Pick } from "../viewer/viewport";
import { arcGeom, findLoops, regions } from "./profiles";
import { ellipsePoly, entityPolys, polysToSegs } from "./geom2d";
import { dragPoint, ORIGIN_ID, solveSketch, type SolveResult } from "./solver";
import { extendEntity, trimEntity } from "./trim";
import { mergeSketch, parallelPlanes, transferSketch } from "./transfer";
import { emptySketch } from "./ops";
import type { PlaneDef } from "../model/types";

/** スケッチのコピー（Ctrl+C）。別のスケッチにも貼り付けられるよう、平面と一緒に覚える */
let sketchClip: { featureId: string; plane: PlaneDef; data: SketchData; ids: string[] } | null = null;
const v3dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
import { evaluate, hasNames } from "../model/expr";
import { circularPattern, linearPattern, mapContour, mirrorEntities, previewCopy } from "./copy";
import { addPolygon, addSlot, polygonPoints, slotPoly } from "./shapes";
import { addShapesToSketch, type Shape2D } from "./import2d";

export type SketchTool = "select" | "line" | "rect" | "crect" | "circle" | "arc" | "slot" | "polygon" | "ellipse" | "spline" | "text" | "centerline" | "dimension" | "trim" | "extend" | "skfillet" | "offset" | "convert" | "skmirror" | "sklinpat" | "skcircpat";

/** 図形を描かないツール（クリックで点を打たない） */
const NON_DRAW = new Set<SketchTool>(["select", "dimension", "trim", "extend", "skfillet", "offset", "convert", "skmirror", "sklinpat", "skcircpat"]);
/** 選んだ要素を複写するツール */
const COPY_TOOLS = new Set<SketchTool>(["skmirror", "sklinpat", "skcircpat"]);

export const TOOL_INFO: Record<SketchTool, { label: string; icon: string; key: string; term: string; steps: string[] }> = {
  select: { label: "選択", icon: "arrow_selector_tool", key: "Esc", term: "fully-defined", steps: ["要素をクリックで選択、ドラッグで移動。Shift+クリックで複数選択。何もない所からドラッグで範囲選択。"] },
  line: { label: "線", icon: "pen_size_2", key: "L", term: "line", steps: ["始点をクリック", "次の点をクリック（連続して描けます）。ダブルクリック／Esc で終了"] },
  rect: { label: "コーナー矩形", icon: "rectangle", key: "R", term: "rectangle", steps: ["1つ目の角をクリック", "対角の角をクリック"] },
  crect: { label: "中心矩形", icon: "center_focus_strong", key: "", term: "rectangle", steps: ["中心をクリック", "角をクリック"] },
  circle: { label: "円", icon: "circle", key: "C", term: "circle", steps: ["中心をクリック", "半径の位置をクリック"] },
  arc: { label: "3点円弧", icon: "line_curve", key: "A", term: "three-point-arc", steps: ["始点をクリック", "終点をクリック", "円弧が通る点をクリック"] },
  slot: { label: "長穴", icon: "pill", key: "", term: "slot", steps: ["片方の端の中心をクリック", "もう片方の端の中心をクリック", "幅の位置をクリック（中心線からの距離が半径になります）"] },
  polygon: { label: "多角形", icon: "hexagon", key: "", term: "polygon", steps: ["中心をクリック", "1 つ目の頂点をクリック", "辺の数を入力して Enter"] },
  ellipse: { label: "楕円", icon: "egg", key: "", term: "ellipse", steps: ["中心をクリック", "1 つ目の軸の端をクリック", "もう一方の軸の長さの位置をクリック"] },
  spline: { label: "スプライン", icon: "gesture", key: "", term: "spline", steps: ["始点をクリック", "曲線が通る点を順にクリック。ダブルクリック／Esc で確定（既存の点をクリックしても確定）"] },
  text: { label: "文字", icon: "title", key: "", term: "sketch-text", steps: ["文字を置く位置（文字列の左下）をクリック", "文字と高さを入力して Enter（英数字・記号・ひらがな・カタカナ・漢字が使えます）"] },
  centerline: { label: "中心線", icon: "horizontal_rule", key: "", term: "centerline", steps: ["始点をクリック", "終点をクリック（回転の軸などに使う作図線です）"] },
  trim: { label: "トリム", icon: "content_cut", key: "T", term: "trim", steps: ["切り取りたい部分をクリック（両隣の交点まで削除されます。交点がなければ要素ごと削除）"] },
  extend: { label: "延長", icon: "arrow_range", key: "", term: "extend", steps: ["伸ばしたい線・円弧の、伸ばしたい側の端の近くをクリック（その先でぶつかる線・円まで伸びます）"] },
  skfillet: { label: "スケッチフィレット", icon: "rounded_corner", key: "", term: "sketch-fillet", steps: ["丸めたい角（2本の線がつながった頂点）をクリック", "半径を入力して Enter（続けて別の角も丸められます）"] },
  offset: { label: "オフセット", icon: "select_all", key: "O", term: "offset-entities", steps: ["ずらしたい線・円弧・円か、モデルのエッジ（面の縁）をクリック（つながった輪郭は一周まとめて選ばれます）", "ずらす側をクリック（マウスの位置に合わせてプレビューが動きます）", "距離を入力して Enter"] },
  convert: { label: "エンティティ変換", icon: "move_down", key: "", term: "convert-entities", steps: ["スケッチに取り込みたいモデルのエッジをクリック（続けて何本でも選べます）。平らな面をクリックすると、その面の縁（穴の縁も）をまとめて取り込みます"] },
  skmirror: { label: "エンティティのミラー", icon: "flip", key: "", term: "sketch-mirror", steps: ["ミラーしたい要素をクリックで選ぶ（何個でも。もう一度クリックで外す）。選んだら Enter", "対称の軸にする線（中心線など）をクリック"] },
  sklinpat: { label: "直線スケッチパターン", icon: "view_week", key: "", term: "sketch-pattern", steps: ["並べたい要素をクリックで選ぶ（何個でも）。選んだら Enter", "個数・間隔・向きを入力して Enter（プレビューを見ながら調整できます）"] },
  skcircpat: { label: "円形スケッチパターン", icon: "motion_photos_on", key: "", term: "sketch-pattern", steps: ["並べたい要素をクリックで選ぶ（何個でも）。選んだら Enter", "回転の中心にする点をクリック（原点や円の中心など）", "個数と角度を入力して Enter（プレビューを見ながら調整できます）"] },
  dimension: { label: "スマート寸法", icon: "straighten", key: "D", term: "smart-dimension", steps: ["寸法を付けたい要素をクリック（線・円・点。モデルのエッジや、スケッチ平面に垂直な面も選べます）", "2つ目の要素をクリック（1 つだけの寸法なら、そのまま次へ）", "数字を置きたい所をクリックして、値を入力"] },
};

type Hit = { kind: "point"; id: string } | { kind: "entity"; id: string } | null;

interface Snap {
  pos: [number, number];
  pointId?: string;
  onEntity?: string;
  midOf?: string;
  hv?: "horizontal" | "vertical";
  label?: string;
  /** モデルの頂点に合わせた（固定の点にする） */
  modelVertex?: boolean;
  /** モデルのエッジの上（作図線の参照を作って、その上に載せる） */
  modelEdge?: RefEdge;
  /** モデルのエッジの中点 */
  modelMid?: RefEdge;
}

/** スケッチ平面の上にあるモデルのエッジ（2D に写したもの） */
type RefEdge = { kind: "line"; a: [number, number]; b: [number, number] } | { kind: "circle"; c: [number, number]; r: number; a: [number, number]; b: [number, number]; m: [number, number]; full: boolean };

const HIT_PX = 8;

export class SketchEditor {
  feature!: SketchFeature;
  sk!: SketchData;
  tool: SketchTool = "select";
  step = 0;
  selection = new Set<string>();
  result: SolveResult | null = null;
  showConstraints = true;
  /** 寸法の数字と寸法線を表示する */
  showDims = true;
  /** 点（線の端・円の中心など）を表示する */
  showPoints = true;
  /** 方眼（グリッド）を表示する */
  showGrid = true;
  /** 何もないところでは、方眼の交点に吸い付く */
  gridSnap = false;
  /** 方眼：いまの目の大きさ（mm）と、描いてある範囲 */
  private grid = { step: 0, bounds: [0, 0, 0, 0] as [number, number, number, number], theme: "" };
  private gridGroup = new THREE.Group();
  /** マウスの位置の座標（スケッチの座標、mm） */
  private coordEl: HTMLElement | null = null;
  /** 変更を確定するコールバック（store.commit を呼ぶ） */
  onCommit: (label: string, sk: SketchData, eq?: { cid: string; expr: string | null }) => void = () => {};
  /** 寸法の式（変数と式）。式で決まっている寸法なら、その式 */
  equationOf: (cid: string) => string | undefined = () => undefined;
  onChange: () => void = () => {};
  onMessage: (msg: string, kind?: "info" | "warn") => void = () => {};
  onTermHint: (termId: string) => void = () => {};
  /** 数式曲線のダイアログを開く（id があればその曲線を編集） */
  onEqCurve: (id?: string) => void = () => {};

  /** 数式曲線を加える／作り直す（replaceId の曲線と入れ替える） */
  putEqCurve(eq: EqCurve, pts: [number, number][], replaceId?: string): string {
    if (replaceId) removeEqCurve(this.sk, replaceId);
    const id = addEqCurve(this.sk, eq, pts);
    this.selection.clear();
    this.commit(replaceId ? "数式曲線の変更" : "数式曲線");
    this.onTermHint("equation-curve");
    return id;
  }

  private group = new THREE.Group();
  private temp: { start?: Snap; pts: Snap[]; chainFrom?: string } = { pts: [] };
  private snap: Snap | null = null;
  private hover: Hit = null;
  private drag: { kind: "point" | "line" | "circle" | "box" | "label"; id: string; start: [number, number]; orig?: SketchData; moved: boolean; startPx?: [number, number] } | null = null;
  private dimPick: string[] = [];
  private input: HTMLElement | null = null;
  private lineMats: LineMaterial[] = [];
  private active = false;

  constructor(private vp: Viewport) {
    vp.el.addEventListener("rendered", () => {
      this.updateResolution();
      // 視点が変わったら方眼を見直す（範囲と目の大きさが同じなら何もしない）
      if (this.active) this.updateGrid();
    });
    // ズームしたら描き直す（寸法の矢印・すき間などは画面の大きさで決めているため）
    vp.el.addEventListener("pointermove", (ev) => this.showCoord(ev));
    vp.el.addEventListener("pointerleave", () => this.coordEl?.classList.remove("on"));
    vp.controls.addEventListener("change", () => {
      if (this.active) this.updateGrid();
      if (!this.active || this.zoomTimer) return;
      const w = this.wpp();
      if (Math.abs(w - this.drawnWpp) / (this.drawnWpp || w) < 0.15) return;
      this.zoomTimer = window.setTimeout(() => {
        this.zoomTimer = 0;
        this.redraw();
      }, 80);
    });
  }
  private zoomTimer = 0;
  /** 最後に描いたときの 1 ピクセルの大きさ */
  private drawnWpp = 0;

  get isActive() {
    return this.active;
  }

  start(f: SketchFeature) {
    this.feature = f;
    this.sk = structuredClone(f.sketch);
    this.dimRefSnap = null;
    this.active = true;
    this.selection.clear();
    this.setTool("select");
    orientToPlane(this.group, f.plane);
    this.vp.overlay.add(this.group);
    orientToPlane(this.gridGroup, f.plane);
    this.vp.overlay.add(this.gridGroup);
    this.grid.step = 0;
    this.vp.setFloorGridSuppressed(true);
    if (!this.coordEl) {
      this.coordEl = document.createElement("div");
      this.coordEl.className = "sk-coord";
      this.vp.el.appendChild(this.coordEl);
    }
    this.vp.pointerHandler = {
      down: (ev) => this.onDown(ev),
      move: (ev) => this.onMove(ev),
      up: (ev) => this.onUp(ev),
      dbl: (ev) => this.onDbl(ev),
    };
    this.resolve();
  }

  /** 外部（Undo など）からスケッチが変わったとき */
  reload(f: SketchFeature) {
    this.feature = f;
    this.sk = structuredClone(f.sketch);
    this.dimRefSnap = null;
    this.dimPick = [];
    for (const id of [...this.selection]) if (!this.exists(id)) this.selection.delete(id);
    orientToPlane(this.group, f.plane);
    orientToPlane(this.gridGroup, f.plane);
    this.grid.step = 0;
    this.resolve(false);
  }

  stop() {
    this.active = false;
    this.closeInput();
    this.vp.pointerHandler = null;
    this.vp.overlay.remove(this.group);
    this.clearGroup();
    this.vp.overlay.remove(this.gridGroup);
    this.clearGrid();
    this.vp.setFloorGridSuppressed(false);
    this.coordEl?.classList.remove("on");
    this.vp.requestRender();
  }

  // ---------- 方眼（グリッド）とマウスの座標 ----------
  private clearGrid() {
    for (const o of [...this.gridGroup.children]) {
      this.gridGroup.remove(o);
      (o as THREE.LineSegments).geometry?.dispose();
      ((o as THREE.LineSegments).material as THREE.Material)?.dispose();
    }
    this.grid.step = 0;
  }

  /** いまの画面で見えている、スケッチ平面の範囲 [x0, y0, x1, y1]（求められなければ null） */
  private visibleBounds(): [number, number, number, number] | null {
    const r = this.vp.el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const pts = [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]]
      .map(([x, y]) => this.vp.planePoint({ clientX: x, clientY: y }, this.feature.plane))
      .filter((p): p is [number, number] => !!p);
    if (pts.length < 2) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  /** 目の大きさ：画面で 15 px 以上になる 1・2・5 × 10ⁿ（mm） */
  gridStep(): number {
    const want = this.wpp() * 15;
    const e = Math.pow(10, Math.floor(Math.log10(want)));
    for (const k of [1, 2, 5, 10]) if (k * e >= want) return k * e;
    return 10 * e;
  }

  /** 方眼を描き直す（目の大きさが変わったとき、見えている範囲が描いた範囲から出たときだけ） */
  updateGrid(force = false) {
    if (!this.active) return;
    if (!this.showGrid) {
      if (this.gridGroup.children.length) this.clearGrid();
      return;
    }
    const b = this.visibleBounds();
    if (!b) return;
    const step = this.gridStep();
    // 色が変わったら描き直す（ダーク・ライト、テーマの色）
    const theme = String(themeVersion());
    const [x0, y0, x1, y1] = this.grid.bounds;
    const inside = b[0] >= x0 && b[1] >= y0 && b[2] <= x1 && b[3] <= y1;
    if (!force && step === this.grid.step && inside && theme === this.grid.theme) return;
    this.clearGrid();
    // 見えている範囲の 3 倍を描いておく（少し動かしただけでは描き直さない）
    const w = b[2] - b[0], hgt = b[3] - b[1];
    let gx0 = b[0] - w, gx1 = b[2] + w, gy0 = b[1] - hgt, gy1 = b[3] + hgt;
    const major = step * (String(step).replace(/[0.]/g, "")[0] === "5" ? 2 : 5);
    gx0 = Math.floor(gx0 / major) * major;
    gy0 = Math.floor(gy0 / major) * major;
    gx1 = Math.ceil(gx1 / major) * major;
    gy1 = Math.ceil(gy1 / major) * major;
    // 斜めから見ていて範囲がとても広いときは、線を描きすぎない
    if ((gx1 - gx0) / step > 600 || (gy1 - gy0) / step > 600) return;
    const minor: number[] = [], maj: number[] = [];
    const isMajor = (v: number) => Math.abs(v / major - Math.round(v / major)) < 1e-6;
    for (let x = gx0; x <= gx1 + step / 2; x += step) (isMajor(x) ? maj : minor).push(x, gy0, 0, x, gy1, 0);
    for (let y = gy0; y <= gy1 + step / 2; y += step) (isMajor(y) ? maj : minor).push(gx0, y, 0, gx1, y, 0);
    // 不透明の色で、モデルより先に描く（モデルがあるところは、モデルで隠れる）
    const bg = new THREE.Color(color("surfaceContainerLowest") || "#ffffff");
    const ink = new THREE.Color(color("outline") || "#808080");
    for (const [segs, k] of [[minor, 0.18], [maj, 0.38]] as const) {
      if (!segs.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: bg.clone().lerp(ink, k), depthTest: false, depthWrite: false }));
      l.renderOrder = -10;
      l.raycast = () => {};
      this.gridGroup.add(l);
    }
    this.grid = { step, bounds: [gx0, gy0, gx1, gy1], theme };
    this.vp.requestRender();
  }

  /** マウスのそばに、いまの位置の座標を出す（線などを描いているときは、吸い付いた位置） */
  private showCoord(ev: PointerEvent) {
    const el = this.coordEl;
    if (!el) return;
    if (!this.active || !this.showGrid) return void el.classList.remove("on");
    const m = this.vp.planePoint(ev, this.feature.plane);
    if (!m) return void el.classList.remove("on");
    const p = this.isDrawTool() && this.snap ? this.snap.pos : m;
    const r = this.vp.el.getBoundingClientRect();
    el.textContent = `${p[0].toFixed(2)}, ${p[1].toFixed(2)} mm`;
    el.style.left = `${ev.clientX - r.left + 16}px`;
    el.style.top = `${ev.clientY - r.top + 18}px`;
    el.classList.add("on");
  }

  private exists(id: string) {
    return this.sk.points.some((p) => p.id === id) || this.sk.entities.some((e) => e.id === id) || this.sk.constraints.some((c) => c.id === id);
  }

  setTool(t: SketchTool) {
    this.dropModelOffset();
    this.tool = t;
    this.step = 0;
    this.temp = { pts: [] };
    this.snap = null;
    this.dimPick = [];
    this.offChain = null;
    this.offPreview = null;
    this.copyPreview = null;
    this.copyCenter = null;
    this.closeInput();
    // 複写ツールは、先に選んでおいた要素をそのまま使う
    const keep = COPY_TOOLS.has(t) ? [...this.selection].filter((id) => this.ent(id)) : [];
    if (t !== "select") this.selection = new Set(keep);
    // エンティティ変換のときだけ、モデルのエッジを選べるようにする
    // スマート寸法では、モデルのエッジ・面にも寸法を付けられる
    this.vp.pickable = new Set(t === "offset" ? ["edge"] : t === "dimension" || t === "convert" ? ["edge", "face"] : []);
    this.dropDimRefs();
    if (this.vp.hovered) {
      this.vp.hovered = null;
      this.vp.refreshHighlight();
    }
    this.vp.el.style.cursor = t === "select" ? "default" : "crosshair";
    this.onTermHint(TOOL_INFO[t].term);
    this.redraw();
    this.onChange();
    if (keep.length) this.enter();
  }

  hint(): string {
    const info = TOOL_INFO[this.tool];
    return info.steps[Math.min(this.step, info.steps.length - 1)];
  }

  // ---------- 解析・確定 ----------
  private resolve(commit = false, label = "", eq?: { cid: string; expr: string | null }) {
    this.result = solveSketch(this.sk);
    if (commit) {
      // 確定した内容を覚えておく（うまくいかなかった操作を取り消すときに、ここへ戻す）。
      // パーツの側で式などを計算し直したときは、そのあと reload で正しい内容に置き換わる
      this.feature = { ...this.feature, sketch: structuredClone(this.sk) };
      this.onCommit(label, structuredClone(this.sk), eq);
    }
    this.redraw();
    this.onChange();
  }

  private commit(label: string, eq?: { cid: string; expr: string | null }) {
    // 作図線モードで描いたものは、作図線にする（文字は除く）
    if (this.constructionMode && !NON_DRAW.has(this.tool) && this.drawBefore) {
      for (const e of this.sk.entities) if (!this.drawBefore.has(e.id) && e.type !== "text") e.construction = true;
    }
    if (!NON_DRAW.has(this.tool)) this.drawBefore = new Set(this.sk.entities.map((e) => e.id));
    this.resolve(true, label, eq);
  }

  // ---------- プロパティ（左の列）から使う ----------
  /** 要素・点・寸法の id から、種類 */
  kindOf(id: string): "point" | "entity" | "constraint" | null {
    if (this.sk.points.some((p) => p.id === id)) return "point";
    if (this.ent(id)) return "entity";
    if (this.sk.constraints.some((c) => c.id === id)) return "constraint";
    return null;
  }
  entity(id: string): SkEntity | undefined {
    return this.ent(id);
  }
  point(id: string): SkPoint | undefined {
    return this.sk.points.find((p) => p.id === id);
  }
  constraint(id: string): SkConstraint | undefined {
    return this.sk.constraints.find((c) => c.id === id);
  }
  /** その要素（と、要素の点）に付いている拘束・寸法 */
  constraintsOf(id: string): SkConstraint[] {
    const e = this.ent(id);
    const ids = new Set([id, ...(e ? entityPointIds(e) : [])]);
    return this.sk.constraints.filter((c) => c.refs.some((r) => ids.has(r)) && !(c.type === "fix" && eqCurvePoints(this.sk).has(c.refs[0])));
  }
  /** 点を動かす（拘束で決まっていれば、解き直すと戻ることがある） */
  movePoint(id: string, x: number, y: number) {
    const p = this.point(id);
    if (!p) return;
    p.x = x;
    p.y = y;
    // 固定の点なら、固定の位置もいっしょに動かす
    for (const c of this.sk.constraints) if (c.type === "fix" && c.refs[0] === id && c.at) c.at = [x, y];
    this.commit("点の位置");
  }
  setRadius(id: string, r: number) {
    const e = this.ent(id);
    if (!e || !(r > 0)) return;
    if (e.type === "circle") e.r = r;
    else if (e.type === "arc") {
      const c = this.pt(e.c);
      for (const pid of [e.p1, e.p2]) {
        const p = this.pt(pid);
        const L = Math.hypot(p.x - c.x, p.y - c.y) || 1;
        p.x = c.x + ((p.x - c.x) / L) * r;
        p.y = c.y + ((p.y - c.y) / L) * r;
      }
    } else return;
    this.commit("半径");
  }
  setConstruction(ids: string[], on: boolean) {
    let n = 0;
    for (const id of ids) {
      const e = this.ent(id);
      if (e && e.type !== "text" && !!e.construction !== on) ((e.construction = on), n++);
    }
    if (n) {
      this.commit(on ? "作図線にする" : "ふつうの線にする");
      this.onTermHint("construction-geometry");
    }
  }
  removeConstraint(cid: string) {
    this.sk.constraints = this.sk.constraints.filter((c) => c.id !== cid);
    this.selection.delete(cid);
    this.commit("拘束の削除");
  }
  /** 寸法の値を直接変える（形が成り立たなければ false） */
  setDimension(cid: string, v: number): boolean {
    const c = this.constraint(cid);
    if (!c || !(v > 0)) return false;
    const old = c.value;
    c.value = v;
    const r = solveSketch(structuredClone(this.sk));
    if (!r.ok) {
      c.value = old;
      this.onMessage("その値では形が成り立ちません（他の拘束と矛盾します）。", "warn");
      return false;
    }
    this.commit(`寸法 ${fmt(v)}`);
    return true;
  }
  /** いまのツールが、線や円を描くツールか */
  isDrawTool() {
    return !NON_DRAW.has(this.tool);
  }

  /** 何段階かで進むツール（ミラー・パターン・オフセット・フィレット・寸法など）か */
  isStepTool() {
    return NON_DRAW.has(this.tool) && this.tool !== "select";
  }

  /** 選んだ要素を「線 2・円 1」のように短く書く */
  describe(ids: string[]): string {
    const names: Record<string, string> = { line: "線", circle: "円", arc: "円弧", spline: "スプライン", text: "文字", ellipse: "楕円", point: "点" };
    const count = new Map<string, number>();
    for (const id of ids) {
      const e = this.ent(id);
      const k = e ? (e.type === "line" && e.construction ? "作図線" : names[e.type]) : this.sk.points.some((p) => p.id === id) ? (id === ORIGIN_ID ? "原点" : "点") : "";
      if (k) count.set(k, (count.get(k) ?? 0) + 1);
    }
    return [...count].map(([k, n]) => (n > 1 ? `${k} ${n}` : k)).join("・");
  }

  /**
   * いまのツールが、どの段階にいて、何を選んでいるか（左のプロパティに出す）。
   * fields：その操作で選ぶもの・決めるもの。state は done（決まった）／active（いま選ぶ）／todo（あとで）
   */
  toolStatus(): { steps: string[]; step: number; fields: { key: string; label: string; value: string; state: "done" | "active" | "todo" }[]; canNext: boolean } | null {
    if (!this.isStepTool()) return null;
    const info = TOOL_INFO[this.tool];
    const st = (i: number): "done" | "active" | "todo" => (this.step > i ? "done" : this.step === i ? "active" : "todo");
    const none = "まだ選んでいません";
    const fields: { key: string; label: string; value: string; state: "done" | "active" | "todo" }[] = [];
    const sel = this.copySel();
    const fmtP = (p: [number, number]) => `(${fmt(p[0])}, ${fmt(p[1])})`;
    switch (this.tool) {
      case "skmirror":
        fields.push({ key: "items", label: "ミラーする要素", value: sel.length ? this.describe(sel) : none, state: st(0) }, { key: "axis", label: "対称の軸", value: this.step >= 1 ? "線（中心線など）をクリック" : "要素を選んでから", state: st(1) });
        break;
      case "sklinpat":
        fields.push(
          { key: "items", label: "並べる要素", value: sel.length ? this.describe(sel) : none, state: st(0) },
          { key: "params", label: "個数・間隔・向き", value: this.step >= 1 ? "画面の入力欄で調整（プレビューつき）" : `前回：${this.lastLinPat.count} 個・${fmt(this.lastLinPat.spacing)} mm・${fmt(this.lastLinPat.angle)}°`, state: st(1) },
        );
        break;
      case "skcircpat":
        fields.push(
          { key: "items", label: "並べる要素", value: sel.length ? this.describe(sel) : none, state: st(0) },
          { key: "center", label: "回転の中心", value: this.copyCenter ? fmtP(this.copyCenter) : this.step >= 1 ? "点をクリック（原点・円の中心など）" : "要素を選んでから", state: st(1) },
          { key: "params", label: "個数・角度", value: this.step >= 2 ? "画面の入力欄で調整（プレビューつき）" : `前回：${this.lastCircPat.count} 個・${fmt(this.lastCircPat.total)}°`, state: st(2) },
        );
        break;
      case "offset": {
        const ch = this.offChain;
        const s = ch ? 1 : 0;
        fields.push(
          { key: "chain", label: "ずらす輪郭", value: ch ? (ch.circle ? "円" : `${this.describe(ch.segs.map((x) => x.id))}${ch.closed ? "（閉じた輪郭）" : ""}`) : none, state: s > 0 ? "done" : "active" },
          { key: "side", label: "ずらす側・距離", value: ch ? "マウスで側を決めてクリック → 距離を入力" : "輪郭を選んでから", state: s === 1 ? "active" : "todo" },
        );
        break;
      }
      case "skfillet":
        fields.push({ key: "corner", label: "丸める角", value: this.step >= 1 ? "選んだ頂点" : none, state: st(0) }, { key: "radius", label: "半径", value: this.step >= 1 ? "入力欄で入力して Enter" : `前回：${fmt(this.lastFilletR)} mm`, state: st(1) });
        break;
      case "dimension": {
        const [a, b] = this.dimPick;
        fields.push(
          { key: "first", label: "1 つ目", value: a ? this.describe([a]) || "モデルのエッジ" : none, state: a ? "done" : "active" },
          { key: "second", label: "2 つ目（なくてもよい）", value: b ? this.describe([b]) || "モデルのエッジ" : a ? "クリックで選ぶ（1 つだけの寸法なら、何もない所で配置）" : "—", state: b ? "done" : a ? "active" : "todo" },
          { key: "place", label: "数字の位置", value: b ? "置きたい所をクリック" : a ? "何もない所をクリックでも置けます" : "—", state: b ? "active" : "todo" },
        );
        break;
      }
      default:
        break;
    }
    const step = this.tool === "offset" ? (this.offChain ? 1 : 0) : this.tool === "dimension" ? this.dimPick.length : this.step;
    return { steps: info.steps, step: Math.min(step, info.steps.length - 1), fields, canNext: this.canAdvance() };
  }

  /** いまのツールを、最初の段階からやり直す */
  restartTool() {
    const t = this.tool;
    this.closeInput();
    // 選んだものを先に外す（複写ツールは、選んでいるものがあると次の段階へ進んでしまうため）
    this.selection.clear();
    this.setTool(t);
    this.redraw();
    this.onChange();
  }

  // ---------- 座標 ----------
  private wpp() {
    return this.vp.worldPerPixel();
  }
  private pt(id: string): SkPoint {
    return this.sk.points.find((p) => p.id === id)!;
  }
  private ent(id: string): SkEntity | undefined {
    return this.sk.entities.find((e) => e.id === id);
  }

  private hitTest(m: [number, number], exclude: Set<string> = new Set()): Hit {
    const tol = HIT_PX * this.wpp();
    let best: Hit = null;
    let bd = tol;
    for (const p of this.sk.points) {
      if (exclude.has(p.id)) continue;
      // 円・円弧の中心点や原点も選べる
      const d = Math.hypot(p.x - m[0], p.y - m[1]);
      if (d < bd) {
        bd = d;
        best = { kind: "point", id: p.id };
      }
    }
    if (best) return best;
    bd = tol;
    for (const e of this.sk.entities) {
      if (exclude.has(e.id)) continue;
      const d = this.entityDist(e, m);
      if (d < bd) {
        bd = d;
        best = { kind: "entity", id: e.id };
      }
    }
    return best;
  }

  private entityDist(e: SkEntity, m: [number, number]): number {
    if (e.type === "line") {
      const a = this.pt(e.p1), b = this.pt(e.p2);
      return segDist(m, [a.x, a.y], [b.x, b.y]);
    }
    if (e.type === "circle") {
      const c = this.pt(e.c);
      return Math.abs(Math.hypot(m[0] - c.x, m[1] - c.y) - e.r);
    }
    if (e.type === "text") {
      // 文字は、文字列を囲む四角の中なら当たり
      const [x0, y0, x1, y1] = this.textBox(e);
      const dx = Math.max(x0 - m[0], 0, m[0] - x1), dy = Math.max(y0 - m[1], 0, m[1] - y1);
      return Math.hypot(dx, dy);
    }
    if (e.type === "spline") {
      const poly = this.splinePoly(e);
      let d = Infinity;
      for (let i = 0; i + 1 < poly.length; i++) d = Math.min(d, segDist(m, poly[i], poly[i + 1]));
      return d;
    }
    if (e.type === "ellipse") {
      const c = this.pt(e.c), p = this.pt(e.p);
      const poly = ellipsePoly([c.x, c.y], [p.x, p.y], e.r, 72);
      let d = Infinity;
      for (let i = 0; i + 1 < poly.length; i++) d = Math.min(d, segDist(m, poly[i], poly[i + 1]));
      return d;
    }
    const g = arcGeom(e, new Map(this.sk.points.map((p) => [p.id, p])));
    let ang = Math.atan2(m[1] - g.c[1], m[0] - g.c[0]);
    while (ang < g.a0) ang += Math.PI * 2;
    if (ang > g.a1) return Infinity;
    return Math.abs(Math.hypot(m[0] - g.c[0], m[1] - g.c[1]) - g.r);
  }

  /** 作図中の吸着（スナップ）と、自動で付ける拘束の推定 */
  private computeSnap(m: [number, number], from?: [number, number], exclude = new Set<string>()): Snap {
    const tol = HIT_PX * this.wpp();
    const hit = this.hitTest(m, exclude);
    if (hit?.kind === "point") {
      const p = this.pt(hit.id);
      return { pos: [p.x, p.y], pointId: p.id, label: p.id === ORIGIN_ID ? "原点に一致" : "点に一致" };
    }
    if (hit?.kind === "entity") {
      const e = this.ent(hit.id)!;
      if (e.type === "line") {
        const a = this.pt(e.p1), b = this.pt(e.p2);
        const mid: [number, number] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
        if (Math.hypot(mid[0] - m[0], mid[1] - m[1]) < tol) return { pos: mid, midOf: e.id, label: "中点" };
        const proj = projectOnSeg(m, [a.x, a.y], [b.x, b.y]);
        return { pos: proj, onEntity: e.id, label: "線上" };
      }
      if (e.type === "text") return { pos: m };
      if (e.type === "spline") {
        // スプライン上の点には拘束を付けない（位置だけ合わせる）
        const poly = this.splinePoly(e);
        let best: [number, number] = m, bd = Infinity;
        for (let i = 0; i + 1 < poly.length; i++) {
          const q = projectOnSeg(m, poly[i], poly[i + 1]);
          const d = Math.hypot(q[0] - m[0], q[1] - m[1]);
          if (d < bd) (bd = d), (best = q);
        }
        return { pos: best, label: "曲線の近く" };
      }
      if (e.type === "ellipse") return { pos: m }; // 楕円の上の点には拘束を付けない
      const c = this.pt(e.c);
      const r = e.type === "circle" ? e.r : Math.hypot(this.pt(e.p1).x - c.x, this.pt(e.p1).y - c.y);
      const ang = Math.atan2(m[1] - c.y, m[0] - c.x);
      return { pos: [c.x + r * Math.cos(ang), c.y + r * Math.sin(ang)], onEntity: e.id, label: "円上" };
    }
    // モデルの頂点・エッジ（面にスケッチしているとき、面の縁から描き始められるように）
    const ms = this.modelSnap(m, tol);
    if (ms) return ms;
    if (from) {
      const dx = m[0] - from[0], dy = m[1] - from[1];
      const ang = Math.abs(Math.atan2(dy, dx) * 180) / Math.PI;
      const len = Math.hypot(dx, dy);
      if (len > tol) {
        if (ang < 4 || ang > 176) return { pos: [this.onGrid(m[0]), from[1]], hv: "horizontal", label: "水平" };
        if (Math.abs(ang - 90) < 4) return { pos: [from[0], this.onGrid(m[1])], hv: "vertical", label: "垂直" };
      }
    }
    if (this.gridSnap && this.showGrid) return { pos: [this.onGrid(m[0]), this.onGrid(m[1])], label: "方眼" };
    return { pos: m };
  }

  /** 方眼に吸い付くとき：いちばん近い目の位置（吸い付かないときは、そのまま） */
  private onGrid(v: number) {
    if (!this.gridSnap || !this.showGrid) return v;
    const s = this.grid.step || this.gridStep();
    return Math.round(Math.round(v / s) * s * 1e6) / 1e6;
  }

  // ---------- モデルのエッジに合わせる ----------
  private refEdgeCache: { src: EdgeInfo[]; list: RefEdge[] } | null = null;
  /** スケッチ平面の上にある（＝面の縁などの）モデルのエッジ */
  private planeEdges(): RefEdge[] {
    const src = this.vp.modelEdges();
    if (this.refEdgeCache && this.refEdgeCache.src.length === src.length && this.refEdgeCache.src.every((e, i) => e === src[i])) return this.refEdgeCache.list;
    const pl = this.feature.plane;
    const n = pl.normal, o = pl.origin;
    const on = (v: Vec3) => Math.abs((v[0] - o[0]) * n[0] + (v[1] - o[1]) * n[1] + (v[2] - o[2]) * n[2]) < 1e-4;
    const P2 = (v: Vec3) => projectToPlane(pl, v);
    const list: RefEdge[] = [];
    for (const e of src) {
      if (!on(e.a) || !on(e.b) || !on(e.mid)) continue;
      if (e.type === "LINE") list.push({ kind: "line", a: P2(e.a), b: P2(e.b) });
      else if (e.circle && Math.abs(Math.abs(dot3(e.circle.normal, n)) - 1) < 1e-6) {
        const a = P2(e.a), b = P2(e.b);
        list.push({ kind: "circle", c: P2(e.circle.center), r: e.circle.r, a, b, m: P2(e.mid), full: Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 });
      }
    }
    this.refEdgeCache = { src, list };
    return list;
  }

  /** モデルの頂点・エッジの中点・エッジの上に、マウスが近いか */
  private modelSnap(m: [number, number], tol: number): Snap | null {
    const edges = this.planeEdges();
    if (!edges.length) return null;
    const near = (p: [number, number]) => Math.hypot(p[0] - m[0], p[1] - m[1]) < tol;
    // 頂点（線の端・円弧の端）と円の中心
    for (const e of edges) {
      for (const p of e.kind === "line" ? [e.a, e.b] : e.full ? [] : [e.a, e.b]) if (near(p)) return { pos: p, modelVertex: true, label: "モデルの頂点に一致" };
      if (e.kind === "circle" && near(e.c)) return { pos: e.c, modelVertex: true, label: "モデルの円の中心に一致" };
    }
    // 直線のエッジの中点
    for (const e of edges) {
      if (e.kind !== "line") continue;
      const mid: [number, number] = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
      if (near(mid)) return { pos: mid, modelMid: e, label: "モデルのエッジの中点" };
    }
    // エッジの上
    for (const e of edges) {
      if (e.kind === "line") {
        const q = projectOnSeg(m, e.a, e.b);
        if (near(q)) return { pos: q, modelEdge: e, label: "モデルのエッジ上" };
      } else {
        const d = Math.hypot(m[0] - e.c[0], m[1] - e.c[1]);
        if (Math.abs(d - e.r) > tol || d < 1e-9) continue;
        const q: [number, number] = [e.c[0] + ((m[0] - e.c[0]) / d) * e.r, e.c[1] + ((m[1] - e.c[1]) / d) * e.r];
        if (!e.full) {
          // 円弧の外側（弧がない所）には載せない
          const ang = (p: [number, number]) => Math.atan2(p[1] - e.c[1], p[0] - e.c[0]);
          const tw = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
          const ccw = tw(ang(e.m) - ang(e.a)) < tw(ang(e.b) - ang(e.a));
          const [s0, s1] = ccw ? [ang(e.a), ang(e.b)] : [ang(e.b), ang(e.a)];
          if (tw(ang(q) - s0) > tw(s1 - s0)) continue;
        }
        return { pos: q, modelEdge: e, label: "モデルのエッジ上" };
      }
    }
    return null;
  }

  /** モデルのエッジを写した参照（作図線・固定）。同じものがあれば使い回す */
  private refEntity(e: RefEdge): string {
    const P = (id: string) => this.pt(id);
    const same = (id: string, q: [number, number]) => Math.hypot(P(id).x - q[0], P(id).y - q[1]) < 1e-6;
    for (const x of this.sk.entities) {
      if (!x.construction) continue;
      if (e.kind === "line" && x.type === "line" && ((same(x.p1, e.a) && same(x.p2, e.b)) || (same(x.p1, e.b) && same(x.p2, e.a)))) return x.id;
      if (e.kind === "circle" && x.type === "circle" && same(x.c, e.c) && Math.abs(x.r - e.r) < 1e-6) return x.id;
    }
    const fixedPt = (q: [number, number]) => {
      const pt = addPoint(this.sk, q[0], q[1]);
      addConstraint(this.sk, "fix", [pt.id], undefined, { at: [q[0], q[1]] });
      return pt.id;
    };
    if (e.kind === "line") return addLine(this.sk, fixedPt(e.a), fixedPt(e.b), true).id;
    // 円弧のエッジも、参照は円にする（円の上に載せる）
    const c = addCircle(this.sk, fixedPt(e.c), e.r, true);
    addConstraint(this.sk, "fix", [c.id], e.r);
    return c.id;
  }

  /** スナップ位置に点を作る（既存点なら再利用）＋推定拘束を追加 */
  private materialize(s: Snap): string {
    if (s.pointId) return s.pointId;
    // モデルの頂点：その位置に固定した点（＝頂点と一致）
    if (s.modelVertex) {
      const same = this.sk.points.find((q) => Math.hypot(q.x - s.pos[0], q.y - s.pos[1]) < 1e-6 && this.sk.constraints.some((c) => c.type === "fix" && c.refs[0] === q.id));
      if (same) return same.id;
      const pv = addPoint(this.sk, s.pos[0], s.pos[1]);
      addConstraint(this.sk, "fix", [pv.id], undefined, { at: [s.pos[0], s.pos[1]] });
      this.onTermHint("coincident");
      return pv.id;
    }
    if (s.modelEdge || s.modelMid) {
      const e = (s.modelEdge ?? s.modelMid)!;
      const ref = this.refEntity(e);
      const pe = addPoint(this.sk, s.pos[0], s.pos[1]);
      addConstraint(this.sk, s.modelMid ? "midpoint" : e.kind === "line" ? "pointOnLine" : "pointOnCircle", [pe.id, ref]);
      this.onTermHint("convert-entities");
      return pe.id;
    }
    const p = addPoint(this.sk, s.pos[0], s.pos[1]);
    if (s.onEntity) {
      const e = this.ent(s.onEntity)!;
      addConstraint(this.sk, e.type === "line" ? "pointOnLine" : "pointOnCircle", [p.id, e.id]);
    }
    if (s.midOf) addConstraint(this.sk, "midpoint", [p.id, s.midOf]);
    return p.id;
  }

  // ---------- 入力 ----------
  private onDown(ev: PointerEvent): boolean {
    const m = this.vp.planePoint(ev, this.feature.plane);
    if (!m) return false;
    if (this.input) {
      this.closeInput();
      // 寸法の値を入れずに別の所をクリックした → 写した参照は消す
      if (this.tool === "dimension" && !this.dimPick.length) this.dropDimRefs();
    }
    if (this.tool === "select") {
      const hit = this.hitTest(m);
      const add = ev.shiftKey || ev.ctrlKey;
      if (hit) {
        if (!add && !this.selection.has(hit.id)) this.selection.clear();
        if (add && this.selection.has(hit.id)) this.selection.delete(hit.id);
        else this.selection.add(hit.id);
        const e = hit.kind === "entity" ? this.ent(hit.id) : undefined;
        // 楕円は、線と同じく要素の点をまとめて動かす（形を保ったまま移動）
        const kind = hit.kind === "point" ? "point" : e?.type === "circle" ? "circle" : e?.type === "line" || e?.type === "spline" || e?.type === "ellipse" ? "line" : "point";
        const id = e?.type === "arc" ? e.c : e?.type === "text" ? e.p : hit.id;
        // 数式曲線（とその点）は式で決まるので、ドラッグでは動かさない
        const eqPts = eqCurvePoints(this.sk);
        if ((e?.type === "spline" && e.eq) || (hit.kind === "point" && eqPts.has(hit.id))) {
          this.onTermHint("equation-curve");
          this.onMessage("数式曲線は式で決まるので、ドラッグでは動きません。ダブルクリックで式を変えられます。");
        } else this.drag = { kind, id, start: m, orig: structuredClone(this.sk), moved: false };
        if (e && !(e.type === "spline" && e.eq)) this.onTermHint(e.type === "arc" ? "arc" : e.type);
      } else {
        if (!add) this.selection.clear();
        this.drag = { kind: "box", id: "", start: m, moved: false, startPx: [ev.clientX, ev.clientY] };
      }
      this.redraw();
      this.onChange();
      return true;
    }
    if (this.tool === "dimension") {
      this.dimensionClick(m, ev);
      return true;
    }
    if (this.tool === "text") {
      const s = this.computeSnap(m);
      this.openTextInput(ev.clientX, ev.clientY, "", this.lastTextSize, (text, size, contours) => {
        addText(this.sk, this.materialize(s), text, size, contours);
        this.lastTextSize = size;
        this.commit(`文字「${text}」`);
        this.onTermHint("sketch-text");
      });
      return true;
    }
    if (this.tool === "skfillet") {
      const hit = this.hitTest(m);
      if (hit?.kind !== "point") {
        this.onMessage("丸めたい角（2本の線がつながった頂点）をクリックしてください。", "warn");
        return true;
      }
      const pid = hit.id;
      this.selection = new Set([pid]);
      this.step = 1;
      this.redraw();
      this.onChange();
      this.openInput(ev.clientX, ev.clientY, this.lastFilletR, "mm", (v) => {
        this.selection.clear();
        this.step = 0;
        const msg = filletCorner(this.sk, pid, v);
        if (msg) {
          this.onMessage(msg, "warn");
          this.redraw();
          this.onChange();
          return;
        }
        this.lastFilletR = v;
        this.commit(`スケッチフィレット R${fmt(v)}`);
        this.onTermHint("sketch-fillet");
      });
      return true;
    }
    if (this.tool === "offset") {
      if (!this.offChain) {
        const h = this.hitTest(m, new Set(this.sk.points.map((p) => p.id)));
        let ch = h ? entityChain(this.sk, h.id) : null;
        if (!ch) {
          // スケッチの線がなければ、モデルのエッジ（面の縁）から：縁を一周ぶん作図線にして、それをオフセットする
          const p = this.vp.pick(ev);
          if (p?.kind === "edge") {
            const r = this.chainFromModel(p.edge);
            if (typeof r === "string") {
              this.onMessage(r, "warn");
              return true;
            }
            ch = r;
            this.offFromModel = true;
            if (this.vp.hovered) {
              this.vp.hovered = null;
              this.vp.refreshHighlight();
            }
          }
        }
        if (!ch) {
          this.onMessage("ずらしたい線・円弧・円か、モデルのエッジ（面の縁）をクリックしてください。", "warn");
          return true;
        }
        this.offChain = ch;
        this.selection = new Set(ch.circle ? [ch.circle] : ch.segs.map((x) => x.id));
        this.step = 1;
        this.updateOffsetPreview(m);
        this.onChange();
        return true;
      }
      const ch = this.offChain;
      const { side, dist } = sideOf(this.sk, ch, m);
      const d0 = niceDist(dist);
      this.step = 2;
      this.onChange();
      this.openInput(ev.clientX, ev.clientY, d0, "mm", (v) => {
        const fromModel = this.offFromModel;
        const msg = applyOffset(this.sk, ch, side * v, fromModel ? false : undefined);
        this.offFromModel = false;
        this.offChain = null;
        this.offPreview = null;
        this.selection.clear();
        this.step = 0;
        if (msg) {
          this.onMessage(msg, "warn");
          this.sk = structuredClone(this.feature.sketch);
          this.resolve();
          return;
        }
        this.commit(fromModel ? `エッジからオフセット ${fmt(v)}mm` : `オフセット ${fmt(v)}mm`);
        this.onTermHint("offset-entities");
      });
      return true;
    }
    if (COPY_TOOLS.has(this.tool)) {
      this.copyClick(m, ev);
      return true;
    }
    if (this.tool === "convert") {
      const p = this.vp.pick(ev);
      if (p?.kind === "face") {
        // 面をクリック：その面の縁（穴の縁も）を、まとめて写す
        const msg = this.convertFace(p.face);
        if (msg) {
          this.sk = structuredClone(this.feature.sketch);
          this.onMessage(msg, "warn");
          return true;
        }
        this.commit("面の縁をエンティティ変換");
        this.onTermHint("convert-entities");
        return true;
      }
      if (p?.kind !== "edge") {
        this.onMessage("モデルのエッジ（輪郭の線）か、平らな面をクリックしてください。", "warn");
        return true;
      }
      const msg = convertEdge(this.sk, this.feature.plane, p.edge);
      if (msg) {
        this.sk = structuredClone(this.feature.sketch);
        this.onMessage(msg, "warn");
        return true;
      }
      this.commit("エンティティ変換");
      this.onTermHint("convert-entities");
      return true;
    }
    if (this.tool === "extend") {
      let hit = this.hitTest(m);
      if (hit?.kind === "point") hit = this.hitTest(m, new Set(this.sk.points.map((p) => p.id)));
      const id = hit?.kind === "entity" ? hit.id : null;
      if (!id) return true;
      const r = extendEntity(this.sk, id, m);
      if (r.done) {
        this.hover = null;
        this.commit("延長");
        this.onMessage(r.msg);
      } else if (r.msg) {
        this.sk = structuredClone(this.feature.sketch);
        this.onMessage(r.msg, "warn");
      }
      return true;
    }
    if (this.tool === "trim") {
      const hit = this.hitTest(m);
      const id = hit?.kind === "entity" ? hit.id : null;
      if (!id) return true;
      const msg = trimEntity(this.sk, id, m);
      if (msg) {
        this.hover = null;
        this.commit("トリム");
        this.onMessage(msg);
        this.onTermHint("power-trim");
      }
      return true;
    }
    this.drawClick(m);
    return true;
  }

  private onMove(ev: PointerEvent) {
    this.lastClient = [ev.clientX, ev.clientY];
    const m = this.vp.planePoint(ev, this.feature.plane);
    if (!m) return;
    if (COPY_TOOLS.has(this.tool) && !this.drag) {
      // 円形パターンの中心を選ぶときは点、それ以外は線・円などを強調
      const wantPoint = this.tool === "skcircpat" && this.step === 1;
      const h = wantPoint ? this.hitTest(m) : this.step === 0 || this.tool === "skmirror" ? this.hitTest(m, new Set(this.sk.points.map((p) => p.id))) : null;
      const hv = wantPoint && h?.kind !== "point" ? null : h;
      if (JSON.stringify(hv) !== JSON.stringify(this.hover)) {
        this.hover = hv;
        this.redraw();
      }
      return;
    }
    if (this.drag) {
      this.drag.moved = true;
      this.doDrag(m, ev);
      return;
    }
    if (this.tool === "convert") {
      const p = this.vp.pick(ev);
      const hp = p?.kind === "edge" || (p?.kind === "face" && p.face.normal) ? p : null;
      const key = (q: Pick | null) => (q?.kind === "edge" ? `e${q.edge.id}` : q?.kind === "face" ? `f${q.face.id}` : undefined);
      const cur = key(this.vp.hovered);
      if (key(hp) !== cur) {
        this.vp.hovered = hp;
        this.vp.refreshHighlight();
        this.vp.requestRender();
      }
      return;
    }
    if (this.tool === "offset" && this.offChain) {
      if (!this.input) this.updateOffsetPreview(m);
      return;
    }
    if (this.tool === "offset" && !this.offChain && !this.hitTest(m, new Set(this.sk.points.map((p) => p.id)))) {
      // スケッチの線の上でなければ、モデルのエッジを強調（クリックでそこからオフセット）
      const p = this.vp.pick(ev);
      const hp = p?.kind === "edge" ? p : null;
      const cur = this.vp.hovered?.kind === "edge" ? this.vp.hovered.edge.id : undefined;
      if (hp?.edge.id !== cur) {
        this.vp.hovered = hp;
        this.vp.refreshHighlight();
        this.vp.requestRender();
      }
    }
    if (this.tool === "select" || this.tool === "dimension" || this.tool === "trim" || this.tool === "extend" || this.tool === "skfillet" || this.tool === "offset") {
      let h = this.hitTest(m);
      if (this.tool === "offset" && h?.kind === "point") h = this.hitTest(m, new Set(this.sk.points.map((p) => p.id)));
      if (this.tool === "skfillet" && h?.kind !== "point") h = null;
      if ((this.tool === "trim" || this.tool === "extend") && h?.kind === "point") {
        // トリムは線・円・円弧が対象なので、点ではなく近くの要素を探す
        const pts = new Set(this.sk.points.map((p) => p.id));
        h = this.hitTest(m, pts);
      }
      if (JSON.stringify(h) !== JSON.stringify(this.hover)) {
        this.hover = h;
        this.redraw();
      }
      // スマート寸法：1 つ目を選んだあとは、寸法のプレビューをマウスに付いてこさせる
      if (this.tool === "dimension" && this.dimPick.length) {
        this.dimMouse = m;
        this.redraw();
      }
      // スマート寸法：スケッチの要素が無い所では、寸法を付けられるモデルのエッジ・面を強調
      if (this.tool === "dimension") {
        const mp = !h && this.dimPick.length < 2 ? this.refPick(ev) : null;
        const cur = this.vp.hovered;
        const same = (a: Pick | null, b: Pick | null) => (!a && !b) || (a?.kind === "edge" && b?.kind === "edge" && a.edge.id === b.edge.id) || (a?.kind === "face" && b?.kind === "face" && a.face.id === b.face.id);
        if (!same(mp, cur)) {
          this.vp.hovered = mp;
          this.vp.refreshHighlight();
          this.vp.requestRender();
        }
      }
      return;
    }
    const from = this.temp.pts.length ? this.temp.pts[this.temp.pts.length - 1].pos : undefined;
    this.snap = this.computeSnap(m, this.tool === "line" || this.tool === "centerline" ? from : undefined);
    this.redraw();
  }

  private onUp(_ev: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === "box") {
      this.redraw();
      this.onChange();
      return;
    }
    if (d.moved) this.commit("スケッチ要素の移動");
  }

  private onDbl(ev?: MouseEvent) {
    if (this.tool === "spline") return this.finishSpline();
    // 文字をダブルクリック → 文字・高さを変更
    const he = this.hover?.kind === "entity" ? this.ent(this.hover.id) : undefined;
    if (this.tool === "select" && he?.type === "spline" && he.eq) return this.onEqCurve(he.id);
    // 数式曲線の点をダブルクリックしても、その曲線の式を変える
    if (this.tool === "select" && this.hover?.kind === "point") {
      const pid = this.hover.id;
      const owner = this.sk.entities.find((e) => e.type === "spline" && e.eq && e.pts.includes(pid));
      if (owner) return this.onEqCurve(owner.id);
    }
    if (this.tool === "select" && he?.type === "text") {
      const t = he;
      this.openTextInput(ev?.clientX ?? 200, ev?.clientY ?? 200, t.text, t.size, (text, size, contours) => {
        Object.assign(t, { text, size, contours });
        this.commit(`文字の変更「${text}」`);
      });
      return;
    }
    if (this.tool === "line" && this.temp.pts.length) {
      this.temp = { pts: [] };
      this.step = 0;
      this.redraw();
      this.onChange();
    }
  }

  private doDrag(m: [number, number], ev: PointerEvent) {
    const d = this.drag!;
    if (d.kind === "box") {
      const [x0, y0] = d.start;
      const minX = Math.min(x0, m[0]), maxX = Math.max(x0, m[0]), minY = Math.min(y0, m[1]), maxY = Math.max(y0, m[1]);
      const inside = (p: SkPoint) => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
      if (!(ev.shiftKey || ev.ctrlKey)) this.selection.clear();
      for (const p of this.sk.points) if (inside(p) && p.id !== ORIGIN_ID) this.selection.add(p.id);
      for (const e of this.sk.entities) {
        const pts = e.type === "line" || e.type === "arc" ? [e.p1, e.p2] : e.type === "spline" ? e.pts : e.type === "text" ? [e.p] : e.type === "ellipse" ? [e.c, e.p] : [e.c];
        if (pts.every((id) => inside(this.pt(id))) && (e.type !== "circle" || e.r < Math.min(maxX - minX, maxY - minY) / 2)) this.selection.add(e.id);
      }
      this.boxRect = [d.start, m];
      this.redraw();
      return;
    }
    // 元の状態から解き直す（誤差の蓄積を防ぐ）
    this.sk = structuredClone(d.orig!);
    const dx = m[0] - d.start[0], dy = m[1] - d.start[1];
    if (d.kind === "point") {
      const p = this.pt(d.id);
      this.result = dragPoint(this.sk, d.id, [p.x + dx, p.y + dy]);
    } else if (d.kind === "line") {
      // 線・スプライン：要素の点をすべて同じだけ動かす
      const ids = entityPointIds(this.ent(d.id)!);
      const extra: SkConstraint[] = ids.map((id, i) => {
        const p = this.pt(id);
        return { id: `__d${i}`, type: "fix", refs: [id], at: [p.x + dx, p.y + dy] };
      });
      const r = solveSketch(this.sk, extra);
      const a = this.pt(ids[0]);
      this.result = r.ok ? solveSketch(this.sk) : dragPoint(this.sk, ids[0], [a.x + dx, a.y + dy]);
    } else if (d.kind === "circle") {
      const c = this.ent(d.id) as Extract<SkEntity, { type: "circle" }>;
      const cp = this.pt(c.c);
      const newR = Math.hypot(m[0] - cp.x, m[1] - cp.y);
      const r = solveSketch(this.sk, [{ id: "__r", type: "radius", refs: [c.id], value: newR }]);
      this.result = r.ok ? solveSketch(this.sk) : r;
      if (!r.ok) this.sk = structuredClone(d.orig!);
    }
    this.redraw();
    this.onChange();
  }

  private lastFilletR = 5;
  /** 多角形の辺の数（前回の値を覚えておく） */
  private polySides = 6;
  private polyVertex: [number, number] | null = null;
  private lastTextSize = 10;

  /** 文字列を囲む四角 [x0, y0, x1, y1] */
  private textBox(e: Extract<SkEntity, { type: "text" }>): [number, number, number, number] {
    const o = this.pt(e.p);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const acc = (x: number, y: number) => {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    };
    // 輪郭の形式：[始点x, 始点y, 種類(0:直線 1:ベジェ), 座標…]。ベジェは制御点も含めた大まかな範囲
    for (const c of e.contours) {
      acc(c[0], c[1]);
      for (let i = 2; i < c.length; ) {
        const n = c[i] === 0 ? 1 : 3;
        for (let j = 0; j < n; j++) acc(c[i + 1 + 2 * j], c[i + 2 + 2 * j]);
        i += 1 + 2 * n;
      }
    }
    if (!Number.isFinite(x0)) return [o.x, o.y, o.x + 1, o.y + 1];
    return [o.x + x0, o.y + y0, o.x + x1, o.y + y1];
  }

  /** 文字の入力欄：文字列と高さ。確定するとフォントから輪郭を作って done に渡す */
  private openTextInput(x: number, y: number, text: string, size: number, done: (text: string, size: number, contours: number[][]) => void) {
    this.closeInput();
    const box = document.createElement("div");
    box.className = "dim-input text-input";
    box.innerHTML = `<input type="text" class="tx" aria-label="文字" placeholder="文字（日本語も可）"><input type="text" inputmode="decimal" class="sz" aria-label="文字の高さ"><span>mm</span><button class="icon-btn small" title="確定 (Enter)"><span class="material-symbols-rounded">check</span></button>`;
    box.style.left = `${x + 8}px`;
    box.style.top = `${y - 20}px`;
    document.body.appendChild(box);
    const tx = box.querySelector<HTMLInputElement>(".tx")!;
    const sz = box.querySelector<HTMLInputElement>(".sz")!;
    tx.value = text;
    sz.value = fmt(size);
    setTimeout(() => (tx.focus(), tx.select()), 0);
    const ok = async () => {
      const t = tx.value.trim();
      const v = evalExpr(sz.value);
      if (!t) {
        tx.classList.add("error");
        return this.onMessage("文字を入力してください。", "warn");
      }
      if (v === null || !(v > 0)) {
        sz.classList.add("error");
        return this.onMessage("文字の高さに正の数値を入力してください。", "warn");
      }
      let font;
      try {
        font = await loadTextFont();
      } catch {
        return this.onMessage("フォントを読み込めませんでした。", "warn");
      }
      // 英数字のフォントに無い文字は、日本語のフォントから探す（必要な分だけ読み込む）
      let fb: Map<string, Awaited<ReturnType<typeof loadTextFont>>> | undefined;
      const need = missingChars(font, t);
      if (need.length) {
        try {
          fb = await loadCjkFor(need);
        } catch {
          return this.onMessage("日本語のフォントを読み込めませんでした。", "warn");
        }
      }
      const miss = missingChars(font, t, fb);
      if (miss.length) {
        tx.classList.add("error");
        return this.onMessage(`「${miss.join("")}」は使えない文字です（絵文字や一部の記号は使えません）。`, "warn");
      }
      const contours = textContours(font, t, v, fb);
      this.closeInput();
      done(t, v, contours);
    };
    for (const inp of [tx, sz])
      inp.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") ok();
        if (e.key === "Escape") this.closeInput();
      });
    box.querySelector("button")!.onclick = ok;
    this.input = box;
  }
  private offChain: Chain | null = null;
  private offPreview: OffGeo[] | null = null;
  private offLabel: { at: [number, number]; text: string } | null = null;

  private splinePoly(e: Extract<SkEntity, { type: "spline" }>): [number, number][] {
    return sampleBeziers(splineBeziers(e.pts.map((id) => [this.pt(id).x, this.pt(id).y] as [number, number])), 16);
  }

  /** スプラインを確定（通過点が2つ以上） */
  private finishSpline() {
    const pts = this.temp.pts;
    this.temp = { pts: [] };
    this.step = 0;
    if (pts.length >= 2) {
      addSpline(this.sk, pts.map((p) => this.materialize(p)));
      this.commit("スプライン");
      this.onTermHint("spline");
    } else {
      this.redraw();
      this.onChange();
    }
  }

  /** モデルのエッジからオフセットを始めた（縁を写した作図線は、やめたら消す） */
  private offFromModel = false;
  private dropModelOffset() {
    if (!this.offFromModel) return;
    this.offFromModel = false;
    this.sk = structuredClone(this.feature.sketch);
    this.selection.clear();
  }

  /**
   * クリックしたモデルのエッジと、同じ高さ（スケッチ平面からの距離が同じ）でつながったエッジを、
   * 作図線としてスケッチに写し、そのつながり（チェーン）を返す
   */
  private chainFromModel(edge: EdgeInfo): Chain | string {
    const plane = this.feature.plane;
    const n = plane.normal;
    const depth = (v: Vec3) => v3dot(v, n);
    const d0 = depth(edge.mid);
    const inLayer = (e: EdgeInfo) => [e.a, e.b, e.mid].every((v) => Math.abs(depth(v) - d0) < 1e-4);
    if (!inLayer(edge)) return "スケッチ平面と平行なエッジ（面の縁）をクリックしてください。斜めのエッジからはオフセットできません。";
    const same = (a: EdgeInfo, b: EdgeInfo) => a.id === b.id || (Math.hypot(a.mid[0] - b.mid[0], a.mid[1] - b.mid[1], a.mid[2] - b.mid[2]) < 1e-6 && a.type === b.type);
    const layer = [edge, ...this.vp.modelEdges().filter((e) => inLayer(e) && !same(e, edge))];
    // まず空のスケッチに全部写して、クリックしたエッジから、つながっているものをたどる
    const tmp = emptySketch();
    const owner = new Map<string, EdgeInfo>();
    let start: string | null = null;
    for (const e of layer) {
      const before = new Set(tmp.entities.map((x) => x.id));
      if (convertEdge(tmp, plane, e)) continue;
      for (const x of tmp.entities)
        if (!before.has(x.id)) {
          owner.set(x.id, e);
          if (e === edge && !start) start = x.id;
        }
    }
    if (!start) return "このエッジはスケッチに写せませんでした。";
    const tch = entityChain(tmp, start);
    if (!tch) return "このエッジからはオフセットできません。";
    const ids = tch.circle ? [tch.circle] : tch.segs.map((s) => s.id);
    const edges: EdgeInfo[] = [];
    for (const id of ids) {
      const e = owner.get(id);
      if (e && !edges.includes(e)) edges.push(e);
    }
    // 本物のスケッチに、作図線として写す（クリックしたエッジから）
    const before = new Set(this.sk.entities.map((x) => x.id));
    for (const e of edges) convertEdge(this.sk, plane, e);
    const added = this.sk.entities.filter((x) => !before.has(x.id));
    if (!added.length) return "このエッジはスケッチに写せませんでした。";
    for (const x of added) if (x.type !== "text") x.construction = true;
    const ch = entityChain(this.sk, added[0].id);
    if (!ch) {
      this.sk = structuredClone(this.feature.sketch);
      return "このエッジからはオフセットできません。";
    }
    return ch;
  }

  /** 平らな面の縁（外側の輪郭と穴）を、まとめてスケッチに写す。成功なら null */
  private convertFace(face: FaceInfo): string | null {
    const n = face.normal;
    if (!n) return "曲面の縁はまとめて写せません。平らな面か、エッジを 1 本ずつクリックしてください。";
    const on = (v: Vec3) => Math.abs(v3dot([v[0] - face.center[0], v[1] - face.center[1], v[2] - face.center[2]], n)) < 1e-4;
    const edges = this.vp.modelEdges().filter((e) => on(e.a) && on(e.b) && on(e.mid));
    if (!edges.length) return "この面の縁が見つかりませんでした。";
    let ok = 0;
    for (const e of edges) if (!convertEdge(this.sk, this.feature.plane, e)) ok++;
    if (!ok) return "この面の縁は、スケッチ平面に写すと線にならないので変換できません（スケッチ平面と直角の面です）。";
    this.onMessage(`面の縁を ${ok} 本、スケッチに写しました。`);
    return null;
  }

  // ---- 移動・回転（数字で）----
  /**
   * 選んでいる線・円などを、ずらす・回す。copy なら元を残して、動かしたコピーを足す。
   * 動かす要素と、動かさないもの（原点・ほかの線）をつなぐ拘束は外す（動かすと合わなくなるので）。成功なら null
   */
  moveSelection(o: { dx: number; dy: number; angle: number; pivot: "center" | "origin"; copy: boolean }): string | null {
    const ids = [...this.selection].filter((id) => this.ent(id));
    if (!ids.length) return "動かす線・円などを選んでください。";
    if (!o.dx && !o.dy && !o.angle && !o.copy) return "ずらす量か、回す角度を入れてください。";
    // 回す中心：選んだ要素の点の真ん中（外形の箱の中心）か、原点
    const pts0 = ids.flatMap((id) => entityPointIds(this.ent(id)!)).map((pid) => this.sk.points.find((p) => p.id === pid)!);
    const xs = pts0.map((p) => p.x), ys = pts0.map((p) => p.y);
    const c: [number, number] = o.pivot === "origin" ? [0, 0] : [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    let target = ids;
    if (o.copy) {
      const r = transferSketch(this.sk, this.feature.plane, this.feature.plane, "same", ids);
      mergeSketch(this.sk, r.data);
      target = r.entityIds;
    }
    const ents = target.map((id) => this.ent(id)!);
    // 原点を使っている要素（原点が中心の円など）は、原点を動かさないように、同じ位置の新しい点に付け替える
    let newOrigin: string | null = null;
    for (const e of ents) {
      const rec = e as unknown as Record<string, unknown>;
      for (const k of ["p1", "p2", "c", "p"]) if (rec[k] === ORIGIN_ID) rec[k] = newOrigin ??= addPoint(this.sk, 0, 0).id;
      if (e.type === "spline") e.pts = e.pts.map((p) => (p === ORIGIN_ID ? (newOrigin ??= addPoint(this.sk, 0, 0).id) : p));
    }
    const moved = new Set<string>(target);
    const ptIds = new Set(ents.flatMap((e) => entityPointIds(e)));
    ptIds.forEach((p) => moved.add(p));
    const a = (o.angle * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    const f = (q: [number, number]): [number, number] => {
      const x = q[0] - c[0], y = q[1] - c[1];
      return [c[0] + x * ca - y * sa + o.dx, c[1] + x * sa + y * ca + o.dy];
    };
    for (const p of this.sk.points) if (ptIds.has(p.id)) [p.x, p.y] = f([p.x, p.y]);
    // 文字の輪郭（基点からの相対座標）は、向きだけ回す
    for (const e of ents) if (e.type === "text" && o.angle) e.contours = e.contours.map((cn) => mapContour(cn, (q) => [q[0] * ca - q[1] * sa, q[0] * sa + q[1] * ca]));
    // 拘束：動かすものだけの拘束は残す。外とつながるもの・固定は外す。90° の倍数でない回転では、水平・垂直も外す
    const quarter = Math.abs(o.angle / 90 - Math.round(o.angle / 90)) < 1e-9;
    const odd = quarter && Math.round(o.angle / 90) % 2 !== 0;
    const AXIS = new Set(["horizontal", "vertical", "hdistance", "vdistance"]);
    const SWAP: Record<string, ConstraintType> = { horizontal: "vertical", vertical: "horizontal", hdistance: "vdistance", vdistance: "hdistance" };
    let dropped = 0;
    this.sk.constraints = this.sk.constraints.filter((k) => {
      const touches = k.refs.some((r) => moved.has(r));
      if (!touches) return true;
      const inside = k.refs.every((r) => moved.has(r));
      if (!inside || k.type === "fix" || (AXIS.has(k.type) && !quarter && o.angle)) {
        dropped++;
        return false;
      }
      return true;
    });
    for (const k of this.sk.constraints)
      if (odd && SWAP[k.type] && k.refs.every((r) => moved.has(r))) k.type = SWAP[k.type];
    for (const k of this.sk.constraints) {
      if (!k.refs.every((r) => moved.has(r))) continue;
      if (k.labelPos) k.labelPos = f(k.labelPos);
      if (k.at) k.at = f(k.at);
    }
    if (this.tool !== "select") this.setTool("select");
    this.selection = new Set(target);
    const what = o.copy ? "コピー" : "移動";
    this.commit(o.angle ? `${what}（回転 ${fmt(o.angle)}°）` : `${what}（${fmt(o.dx)}, ${fmt(o.dy)} mm）`);
    this.onMessage(`${target.length} 個を${o.copy ? "コピーして動かしました" : "動かしました"}。${dropped ? `ほかの要素や原点とつながる拘束を ${dropped} 個外しました。` : ""}`);
    return null;
  }

  // ---- コピー・貼り付け（Ctrl+C / Ctrl+V）----
  /** 選んでいる線・円などを覚える。別のスケッチ（別の面）にも貼り付けられる */
  copySelection(): boolean {
    const ids = [...this.selection].filter((id) => this.sk.entities.some((e) => e.id === id));
    if (!ids.length) {
      this.onMessage("コピーする線・円などを選んでください。", "warn");
      return false;
    }
    sketchClip = { featureId: this.feature.id, plane: structuredClone(this.feature.plane), data: structuredClone(this.sk), ids };
    this.onMessage(`${ids.length} 個の要素をコピーしました。別のスケッチでも Ctrl+V で貼り付けられます。`);
    return true;
  }
  get canPaste() {
    return !!sketchClip;
  }
  /** 覚えた要素を貼り付ける。平行な面なら真上から投影（3D で同じ位置）、斜めの面なら同じ座標で */
  paste(): boolean {
    const c = sketchClip;
    if (!c) {
      this.onMessage("先に、別のスケッチ（またはこのスケッチ）で線などを選んで Ctrl+C でコピーしてください。", "warn");
      return false;
    }
    const parallel = parallelPlanes(c.plane, this.feature.plane);
    // 同じスケッチに貼るときは、重ならないように少しずらす
    const shift: [number, number] = c.featureId === this.feature.id ? [10, -10] : [0, 0];
    const r = transferSketch(c.data, c.plane, this.feature.plane, parallel ? "project" : "same", c.ids, shift);
    if (!r.entityIds.length) {
      this.onMessage("貼り付けられる要素がありませんでした（斜めの面には、文字・楕円は貼れません）。", "warn");
      return false;
    }
    if (this.tool !== "select") this.setTool("select");
    mergeSketch(this.sk, r.data);
    this.selection = new Set(r.entityIds);
    this.commit("貼り付け");
    const how = c.featureId === this.feature.id ? "少しずらして" : parallel ? "真上から投影して（3D で同じ位置に）" : "同じ座標で";
    this.onMessage(`${r.entityIds.length} 個の要素を${how}貼り付けました。${r.skipped ? `写せなかった要素：${r.skipped} 個。` : ""}`);
    return true;
  }

  private updateOffsetPreview(m: [number, number]) {
    const ch = this.offChain;
    if (!ch) return;
    const { side, dist } = sideOf(this.sk, ch, m);
    const d = niceDist(dist);
    const g = offsetGeometry(this.sk, ch, side * d);
    this.offPreview = typeof g === "string" ? null : g;
    this.offLabel = { at: m, text: typeof g === "string" ? "距離が大きすぎます" : `${fmtDim(d)} mm` };
    this.redraw();
  }

  private boxRect: [[number, number], [number, number]] | null = null;
  private lastLabelDown: { id: string; t: number } | null = null;
  private labelEls = new Map<string, HTMLElement>();

  /** 作図線モード：描いた線・円などを、作図線（形にならない線）にする */
  constructionMode = false;
  /** 描く前にあった要素（作図線モードで、新しく描いたものだけを作図線にするため） */
  private drawBefore: Set<string> | null = null;
  setConstructionMode(on: boolean) {
    this.constructionMode = on;
    this.onTermHint("construction-geometry");
    this.redraw();
    this.onChange();
  }

  private drawClick(m: [number, number]) {
    if (!this.drawBefore || !this.temp.pts.length) this.drawBefore = new Set(this.sk.entities.map((e) => e.id));
    const from = this.temp.pts.length ? this.temp.pts[this.temp.pts.length - 1].pos : undefined;
    const s = this.computeSnap(m, this.tool === "line" || this.tool === "centerline" ? from : undefined);
    const t = this.tool;
    if (t === "line" || t === "centerline") {
      if (!this.temp.pts.length) {
        this.temp.pts = [s];
        this.temp.chainFrom = undefined;
        this.step = 1;
      } else {
        const prev = this.temp.pts[this.temp.pts.length - 1];
        if (Math.hypot(prev.pos[0] - s.pos[0], prev.pos[1] - s.pos[1]) < 1e-6) return;
        const a = this.temp.chainFrom ?? this.materialize(prev);
        const b = this.materialize(s);
        const l = addLine(this.sk, a, b, t === "centerline");
        if (s.hv) addConstraint(this.sk, s.hv, [l.id]);
        this.commit(t === "line" ? "線" : "中心線");
        if (t === "centerline" || s.pointId) {
          // 中心線は1本で終了。既存の点（始点など）に戻ったら輪郭が閉じたので終了
          this.temp = { pts: [] };
          this.step = 0;
          if (s.pointId && t === "line") this.onMessage("輪郭が閉じました。続けて描くには新しい始点をクリックしてください。");
        } else {
          this.temp.pts = [s];
          this.temp.chainFrom = b;
        }
      }
    } else if (t === "rect" || t === "crect") {
      if (!this.temp.pts.length) {
        this.temp.pts = [s];
        this.step = 1;
      } else {
        const a = this.temp.pts[0];
        if (Math.abs(a.pos[0] - s.pos[0]) < 1e-6 || Math.abs(a.pos[1] - s.pos[1]) < 1e-6) return;
        const first = this.materialize(a);
        if (t === "rect") addRectangle(this.sk, first, s.pos);
        else addCenterRectangle(this.sk, first, s.pos);
        this.temp = { pts: [] };
        this.step = 0;
        this.commit("矩形");
      }
    } else if (t === "circle") {
      if (!this.temp.pts.length) {
        this.temp.pts = [s];
        this.step = 1;
      } else {
        const c = this.temp.pts[0];
        const r = Math.hypot(s.pos[0] - c.pos[0], s.pos[1] - c.pos[1]);
        if (r < 1e-6) return;
        const cid = this.materialize(c);
        const circ = addCircle(this.sk, cid, r);
        if (s.pointId && s.pointId !== cid) addConstraint(this.sk, "pointOnCircle", [s.pointId, circ.id]);
        this.temp = { pts: [] };
        this.step = 0;
        this.commit("円");
      }
    } else if (t === "spline") {
      const last = this.temp.pts[this.temp.pts.length - 1];
      if (last && Math.hypot(last.pos[0] - s.pos[0], last.pos[1] - s.pos[1]) < 1e-6) return;
      this.temp.pts.push(s);
      this.step = 1;
      // 既存の点（始点など）をクリックしたら確定
      if (s.pointId && this.temp.pts.length >= 2) return this.finishSpline();
    } else if (t === "ellipse" || t === "slot") {
      // 3 回クリック：中心（端の中心）→ 軸の端（もう一方の端の中心）→ 幅・もう一方の半径
      if (this.temp.pts.length < 2) {
        if (this.temp.pts.length === 1 && Math.hypot(s.pos[0] - this.temp.pts[0].pos[0], s.pos[1] - this.temp.pts[0].pos[1]) < 1e-6) return;
        this.temp.pts.push(s);
        this.step = this.temp.pts.length;
      } else {
        const [a, b] = this.temp.pts;
        const r = distToLine(s.pos, a.pos, b.pos);
        if (r < 1e-6) return;
        const ca = this.materialize(a);
        const cb = this.materialize(b);
        if (t === "ellipse") addEllipse(this.sk, ca, cb, r);
        else addSlot(this.sk, ca, cb, r);
        this.temp = { pts: [] };
        this.step = 0;
        this.commit(t === "ellipse" ? "楕円" : "長穴");
        this.onTermHint(t);
      }
    } else if (t === "polygon") {
      if (!this.temp.pts.length) {
        this.temp.pts = [s];
        this.step = 1;
      } else {
        const c = this.temp.pts[0];
        if (Math.hypot(s.pos[0] - c.pos[0], s.pos[1] - c.pos[1]) < 1e-6) return;
        this.step = 2;
        const v = s.pos;
        const [x, y] = this.formAt();
        this.openInput(x, y, this.polySides, "辺", (n) => {
          if (!Number.isInteger(n) || n < 3 || n > 64) return this.onMessage("辺の数は 3〜64 の整数にしてください。", "warn");
          this.polySides = n;
          addPolygon(this.sk, this.materialize(c), v, n);
          this.temp = { pts: [] };
          this.step = 0;
          this.commit(`${n}角形`);
          this.onTermHint("polygon");
        });
        this.polyVertex = v;
      }
    } else if (t === "arc") {
      this.temp.pts.push(s);
      this.step = this.temp.pts.length;
      if (this.temp.pts.length === 3) {
        const [p1, p2, p3] = this.temp.pts;
        const c = circumcenter(p1.pos, p2.pos, p3.pos);
        if (!c) {
          this.onMessage("3点が一直線上にあるため円弧を作れません。", "warn");
          this.temp.pts.pop();
          this.step = 2;
          return;
        }
        const a = this.materialize(p1);
        const b = this.materialize(p2);
        const ccw = onCcwArc(c, p1.pos, p2.pos, p3.pos);
        addArc(this.sk, c, ccw ? a : b, ccw ? b : a);
        this.temp = { pts: [] };
        this.step = 0;
        this.commit("円弧");
      }
    }
    this.redraw();
    this.onChange();
  }

  // ---------- 寸法 ----------
  private dimensionClick(m: [number, number], ev: PointerEvent) {
    let hit = this.hitTest(m);
    // スケッチの要素が無い所なら、モデルのエッジ・面を探す（参照用の線をスケッチに写して、それに寸法を付ける）
    if (!hit && this.dimPick.length < 2) {
      const ref = this.modelRef(ev);
      if (ref) hit = ref;
    }
    if (hit && this.dimPick.length < 2 && !this.dimPick.includes(hit.id)) {
      this.dimPick.push(hit.id);
      this.step = this.dimPick.length;
      // 2 つ目を選んでも、すぐには置かない。数字はマウスに付いてきて、もう一度クリックした所に置く
      this.dimMouse = m;
      this.redraw();
      this.onChange();
      return;
    }
    if (this.dimPick.length) this.placeDimension(m, ev);
  }

  // ---------- 寸法の相手にする、モデルのエッジ・面 ----------
  /** 参照を写す前のスケッチ（寸法を付けずにやめたら、これに戻して参照を消す） */
  private dimRefSnap: SketchData | null = null;

  /** 寸法を付けられるモデルの要素か（スケッチ平面と平行な面は、平面上では広がりになるので除く） */
  private refPick(ev: { clientX: number; clientY: number }): Pick | null {
    const p = this.vp.pick(ev);
    if (p?.kind === "edge") return p;
    if (p?.kind === "face") {
      const n = this.feature.plane.normal;
      if (p.face.normal && Math.abs(dot3(p.face.normal, n)) < 1e-6) return p; // 平面に垂直な平らな面 → 線になる
      if (p.face.axis && Math.abs(Math.abs(dot3(p.face.axis.dir, n)) - 1) < 1e-6) return p; // 平面に垂直な円筒 → 円になる
    }
    return null;
  }

  /** モデルのエッジ・面を、スケッチ平面に写した参照（作図線・固定）にする。寸法の相手の id を返す */
  private modelRef(ev: PointerEvent): { kind: "point" | "entity"; id: string } | null {
    const p = this.refPick(ev);
    if (!p || p.kind === "plane") return null;
    const plane = this.feature.plane;
    const P2 = (v: Vec3) => projectToPlane(plane, v);
    if (!this.dimRefSnap) this.dimRefSnap = structuredClone(this.sk);
    // 写した点はすべて固定（モデルに合わせて動かない）。スケッチの既存の点とは共有しない
    const fixedPt = (q: [number, number]) => {
      const pt = addPoint(this.sk, q[0], q[1]);
      addConstraint(this.sk, "fix", [pt.id], undefined, { at: [pt.x, pt.y] });
      return pt.id;
    };
    const fixedCircle = (c: [number, number], r: number) => {
      const e = addCircle(this.sk, fixedPt(c), r, true);
      addConstraint(this.sk, "fix", [e.id], r);
      return e.id;
    };
    const fixedLine = (a: [number, number], b: [number, number]) => addLine(this.sk, fixedPt(a), fixedPt(b), true).id;
    let out: { kind: "point" | "entity"; id: string } | null = null;
    if (p.kind === "edge") {
      const e = p.edge;
      const a = P2(e.a), b = P2(e.b);
      const n = plane.normal;
      if (e.type === "LINE") {
        // 平面に垂直なエッジは、平面の上では点になる
        out = Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 ? { kind: "point", id: fixedPt(a) } : { kind: "entity", id: fixedLine(a, b) };
      } else if (e.circle && Math.abs(Math.abs(dot3(e.circle.normal, n)) - 1) < 1e-6) {
        out = { kind: "entity", id: fixedCircle(P2(e.circle.center), e.circle.r) };
      }
    } else {
      const f = p.face;
      if (f.axis) out = { kind: "entity", id: fixedCircle(P2(f.axis.point), f.axis.r) };
      else if (f.normal) {
        // 面とスケッチ平面の交わる向きに、面の大きさくらいの線を引く
        const d3 = cross3(plane.normal, f.normal);
        const o = P2([0, 0, 0]);
        const t = P2(d3);
        const dir: [number, number] = [t[0] - o[0], t[1] - o[1]];
        const L = Math.hypot(dir[0], dir[1]) || 1;
        const half = Math.max(5, Math.sqrt(f.area)) / 2;
        const c = P2(f.center);
        out = { kind: "entity", id: fixedLine([c[0] - (dir[0] / L) * half, c[1] - (dir[1] / L) * half], [c[0] + (dir[0] / L) * half, c[1] + (dir[1] / L) * half]) };
      }
    }
    if (!out) {
      this.onMessage("このエッジには寸法を付けられません（直線・平面に垂直な円や円弧、平面に垂直な面が使えます）。", "warn");
      return null;
    }
    this.onTermHint("convert-entities");
    return out;
  }

  /** 寸法を付けずにやめたとき、写した参照を消す */
  private dropDimRefs() {
    if (!this.dimRefSnap) return;
    this.sk = this.dimRefSnap;
    this.dimRefSnap = null;
    this.result = solveSketch(this.sk);
  }

  /** 選んだ要素の組み合わせから、付ける寸法の種類を決める（スマート寸法） */
  private dimensionFor(ids: string[]): { type: ConstraintType; refs: string[]; value: number; unit: string; extra?: Partial<SkConstraint> } | null {
    const isPt = (id: string) => this.sk.points.some((p) => p.id === id);
    const [a, b] = ids;
    if (ids.length === 1) {
      if (isPt(a)) return null;
      const e = this.ent(a)!;
      if (e.type === "line") {
        const p = this.pt(e.p1), q = this.pt(e.p2);
        return { type: "distance", refs: [a], value: Math.hypot(p.x - q.x, p.y - q.y), unit: "mm" };
      }
      if (e.type === "circle") return { type: "diameter", refs: [a], value: e.r * 2, unit: "mm" };
      // 楕円：もう一方の半径（短い方とは限らない）。1 つ目の半径は、中心と軸の端の点の距離で付ける
      if (e.type === "ellipse") return { type: "radius", refs: [a], value: Math.abs(e.r), unit: "mm" };
      if (e.type === "spline" || e.type === "text") return null;
      const c = this.pt(e.c), p = this.pt(e.p1);
      return { type: "radius", refs: [a], value: Math.hypot(p.x - c.x, p.y - c.y), unit: "mm" };
    }
    // 2要素
    const ptOf = (id: string): string | null => {
      if (isPt(id)) return id;
      const e = this.ent(id)!;
      if (e.type === "text") return e.p; // 文字は基点で測る
      return e.type === "line" || e.type === "spline" ? null : e.c; // 円は中心点で測る
    };
    const ea = this.ent(a), eb = this.ent(b);
    if (ea?.type === "line" && eb?.type === "line") {
      const d1 = dirOf(this, ea), d2 = dirOf(this, eb);
      const cross = Math.abs(d1[0] * d2[1] - d1[1] * d2[0]);
      if (cross < 1e-3) {
        const p = this.pt(ea.p1);
        const q1 = this.pt(eb.p1), q2 = this.pt(eb.p2);
        return { type: "distance", refs: [ea.p1, eb.id], value: segLineDist([p.x, p.y], [q1.x, q1.y], [q2.x, q2.y]), unit: "mm" };
      }
      // ふつうの CAD と同じく、鋭角（90° 以下）の側を測る。線を描いた向きで鈍角になるときは、2 本目の向きを逆にして測る
      const ang = (Math.acos(Math.min(1, Math.abs(d1[0] * d2[0] + d1[1] * d2[1]))) * 180) / Math.PI;
      const dot = d1[0] * d2[0] + d1[1] * d2[1];
      return { type: "angle", refs: [a, b], value: ang, unit: "°", ...(dot < 0 ? { extra: { supplement: true } } : {}) };
    }
    if (ea?.type === "line" || eb?.type === "line") {
      const [lid, other] = ea?.type === "line" ? [a, b] : [b, a];
      const pid = ptOf(other);
      if (!pid) return null;
      const l = this.ent(lid) as Extract<SkEntity, { type: "line" }>;
      const p = this.pt(pid), q1 = this.pt(l.p1), q2 = this.pt(l.p2);
      return { type: "distance", refs: [pid, lid], value: segLineDist([p.x, p.y], [q1.x, q1.y], [q2.x, q2.y]), unit: "mm" };
    }
    const pa = ptOf(a), pb = ptOf(b);
    if (!pa || !pb) return null;
    const p = this.pt(pa), q = this.pt(pb);
    return { type: "distance", refs: [pa, pb], value: Math.hypot(p.x - q.x, p.y - q.y), unit: "mm" };
  }

  /** 2点の距離は、マウスの置き場所で 水平/垂直/平行 を切り替える（SolidWorks と同じ） */
  private dimTypeAt(spec: { type: ConstraintType; refs: string[]; value: number }, m: [number, number]): { type: ConstraintType; value: number } {
    let type = spec.type;
    let value = spec.value;
    if (type === "distance" && spec.refs.every((r) => this.sk.points.some((p) => p.id === r))) {
      const p = this.pt(spec.refs[0]), q = this.pt(spec.refs[1]);
      const minX = Math.min(p.x, q.x), maxX = Math.max(p.x, q.x), minY = Math.min(p.y, q.y), maxY = Math.max(p.y, q.y);
      if (m[1] > maxY || m[1] < minY) {
        if (m[0] >= minX && m[0] <= maxX && maxX - minX > 1e-6) (type = "hdistance"), (value = maxX - minX);
      } else if (m[0] > maxX || m[0] < minX) {
        if (maxY - minY > 1e-6) (type = "vdistance"), (value = maxY - minY);
      }
    }
    return { type, value };
  }

  /** スマート寸法のプレビュー用：マウスの位置 */
  private dimMouse: [number, number] | null = null;
  /** 値を入力している間の、置く予定の寸法 */
  private pendingDim: SkConstraint | null = null;

  /**
   * いま付けようとしている寸法（プレビュー）。2 つ目の候補にマウスを乗せていれば、その組み合わせの寸法。
   * そうでなければ、1 つ目だけの寸法（線の長さ・円の直径など）
   */
  dimPreview(): SkConstraint | null {
    if (this.pendingDim) return this.input ? this.pendingDim : (this.pendingDim = null);
    if (this.tool !== "dimension" || !this.dimPick.length || !this.dimMouse) return null;
    const m = this.dimMouse;
    const h = this.hover && !this.dimPick.includes(this.hover.id) && this.dimPick.length < 2 ? this.hover.id : null;
    const spec = (h ? this.dimensionFor([...this.dimPick, h]) : null) ?? this.dimensionFor(this.dimPick);
    if (!spec) return null;
    const { type, value } = this.dimTypeAt(spec, m);
    return { id: "__dim-preview", type, refs: spec.refs, value, labelPos: m, ...(type === "angle" ? spec.extra : {}) };
  }

  private placeDimension(m: [number, number], ev: PointerEvent) {
    const spec = this.dimensionFor(this.dimPick);
    this.dimPick = [];
    this.step = 0;
    if (!spec) {
      this.dropDimRefs();
      this.onMessage("この組み合わせには寸法を付けられません。線・円・点を選んでください。", "warn");
      this.redraw();
      return;
    }
    const { type, value } = this.dimTypeAt(spec, m);
    // 値を入力している間も、置く寸法を見せておく
    this.pendingDim = { id: "__dim-preview", type, refs: spec.refs, value, labelPos: m, ...(type === "angle" ? spec.extra : {}) };
    this.openInput(ev.clientX, ev.clientY, value, spec.unit, (v, text) => {
      this.pendingDim = null;
      // スケッチの最初の寸法なら、スケッチ全体をその比率で拡大・縮小する（見た目の大きさは変えない）
      const k = this.scaleForFirstDim(type, value, v);
      const c = addConstraint(this.sk, type, spec.refs, v, { labelPos: k !== 1 ? [m[0] * k, m[1] * k] : m, ...(type === "angle" ? spec.extra : {}) });
      const r = solveSketch(structuredClone(this.sk));
      if (r.status === "over") {
        this.sk.constraints = this.sk.constraints.filter((x) => x.id !== c.id);
        this.dropDimRefs();
        this.onMessage("この寸法を追加すると「過剰定義」になります（すでに他の拘束で形が決まっています）。不要な拘束を消してから付け直してください。", "warn");
        this.onTermHint("over-defined");
        this.redraw();
        return;
      }
      // 変数を使った式なら、式ごと記録する（変数を変えると寸法も変わる）
      const linked = hasNames(text);
      this.dimRefSnap = null; // 参照は寸法と一緒に残す
      this.commit(`寸法 ${linked ? `= ${text.trim()}` : fmt(v) + spec.unit}`, linked ? { cid: c.id, expr: text } : undefined);
      this.onTermHint(linked ? "global-variable" : "dimension-constraint");
    });
  }

  /** 最初の寸法でスケッチ全体を拡大・縮小する機能（オフにもできる） */
  scaleOnFirstDim = true;

  /**
   * スケッチの最初の寸法なら、スケッチ全体を「入れた値 ÷ いまの値」倍にする（SOLIDWORKS と同じ）。
   * 描いたときの大きさのまま 1000 mm と入れると、その寸法だけが伸びて形がつぶれたり、画面から飛び出したりするため。
   * 画面の拡大率も同じだけ変えるので、見た目の大きさはほとんど変わらない。
   * 寸法がすでにある・モデルを写した参照（固定の点）がある・文字や数式曲線があるときは、しない。
   * 戻り値：拡大した倍率（しなかったら 1）
   */
  private scaleForFirstDim(type: ConstraintType, current: number, v: number): number {
    if (!this.scaleOnFirstDim || type === "angle" || !(current > 1e-9) || !(v > 0)) return 1;
    const k = v / current;
    if (Math.abs(k - 1) < 1e-6) return 1;
    const sk = this.sk;
    if (sk.constraints.some((c) => isDimension(c.type))) return 1;
    if (sk.constraints.some((c) => c.type === "fix" && c.refs[0] !== ORIGIN_ID)) return 1;
    if (sk.entities.some((e) => e.type === "text" || (e.type === "spline" && e.eq))) return 1;
    // 原点を中心に、点と半径を k 倍
    for (const p of sk.points) {
      if (p.id === ORIGIN_ID) continue;
      p.x *= k;
      p.y *= k;
    }
    for (const e of sk.entities) {
      if (e.type === "circle") e.r *= k;
      else if (e.type === "ellipse") e.r *= k;
    }
    for (const c of sk.constraints) if (c.labelPos) c.labelPos = [c.labelPos[0] * k, c.labelPos[1] * k];
    // 画面も同じだけ広げて、見た目を変えない
    this.vp.scaleViewAbout(this.feature.plane.origin, k);
    this.drawnWpp = this.wpp();
    this.onMessage(`最初の寸法なので、スケッチ全体を ${fmtDim(k)} 倍にしました（形は同じまま、見た目の大きさもそのまま）。`);
    this.onTermHint("dimension-constraint");
    return k;
  }

  editDimension(cid: string, x: number, y: number) {
    const c = this.sk.constraints.find((k) => k.id === cid);
    if (!c) return;
    const eq = this.equationOf(c.id);
    this.openInput(x, y, c.value ?? 0, c.type === "angle" ? "°" : "mm", (v, text) => {
      const old = c.value;
      c.value = v;
      const r = solveSketch(structuredClone(this.sk));
      if (!r.ok) {
        c.value = old;
        this.onMessage("その値では形が成り立ちません（他の拘束と矛盾します）。", "warn");
        return;
      }
      const linked = hasNames(text);
      // 式 → 式、または式をやめて数値にしたとき、記録を変える
      const change = linked ? { cid: c.id, expr: text } : eq ? { cid: c.id, expr: null } : undefined;
      this.commit(`寸法変更 ${linked ? `= ${text.trim()}` : fmt(v)}`, change);
    }, eq ? `= ${eq}` : undefined);
  }

  private openInput(x: number, y: number, value: number, unit: string, done: (v: number, text: string) => void, text?: string) {
    this.closeInput();
    const box = document.createElement("div");
    box.className = "dim-input";
    box.innerHTML = `<input type="text" inputmode="decimal" aria-label="寸法値"><span>${unit}</span><button class="icon-btn small" title="確定 (Enter)"><span class="material-symbols-rounded">check</span></button>`;
    box.style.left = `${x + 8}px`;
    box.style.top = `${y - 20}px`;
    document.body.appendChild(box);
    const inp = box.querySelector("input")!;
    inp.value = text ?? fmt(value);
    inp.select();
    setTimeout(() => inp.focus(), 0);
    let warned = false;
    const ok = () => {
      const v = evalExpr(inp.value);
      // 長さは 0.001 mm 〜 100 m まで（打ちまちがいで形が画面の外へ飛ばないように）
      if (v !== null && v > 0 && unit === "mm" && (v > MAX_LEN || v < MIN_LEN)) {
        inp.classList.add("error");
        warned = true;
        this.onMessage(v > MAX_LEN ? `${fmt(v)} mm は大きすぎます。${fmt(MAX_LEN)} mm（100 m）までの値にしてください。` : `${v} mm は小さすぎます。${MIN_LEN} mm 以上の値にしてください。`, "warn");
        return;
      }
      if (v === null || !(v > 0)) {
        warned = true;
        inp.classList.add("error");
        let why = "";
        try {
          evaluate(inp.value, () => undefined);
        } catch (e) {
          why = (e as Error).message;
        }
        this.onMessage(`正の数値を入力してください（四則演算や変数も使えます 例: 20/2+3、幅/2）。${why && !/変数はありません/.test(why) ? `（${why}）` : ""}`, "warn");
        return;
      }
      this.closeInput();
      // 直したあとに、さっきの警告が残らないように
      if (warned) this.onMessage("", "info");
      done(v, inp.value);
    };
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") ok();
      if (e.key === "Escape") this.closeInput();
    });
    box.querySelector("button")!.onclick = ok;
    this.input = box;
  }

  private closeInput() {
    this.input?.remove();
    this.input = null;
  }

  // ---------- ミラー・パターン ----------
  private copyPreview: { sk: SketchData; added: SkEntity[] } | null = null;
  private copyCenter: [number, number] | null = null;
  private lastClient: [number, number] | null = null;
  private lastLinPat = { count: 3, spacing: 20, angle: 0 };
  private lastCircPat = { count: 6, total: 360 };

  /** 選んでいる要素（点・拘束は除く） */
  private copySel(): string[] {
    return [...this.selection].filter((id) => this.ent(id));
  }

  /** DXF・SVG から読み込んだ図形を加える（scale 倍して dx, dy ずらす） */
  importShapes(shapes: Shape2D[], scale: number, dx: number, dy: number, label: string): number {
    const n = addShapesToSketch(this.sk, shapes, scale, dx, dy);
    if (n) this.commit(label);
    this.onTermHint("import-2d");
    return n;
  }

  /** 複写ツールで要素を選び終えていて、次へ進めるか */
  canAdvance(): boolean {
    return COPY_TOOLS.has(this.tool) && this.step === 0 && this.copySel().length > 0;
  }

  /** Enter：要素を選び終えて次の段階へ */
  enter() {
    if (!COPY_TOOLS.has(this.tool) || this.step !== 0) return;
    if (!this.copySel().length) {
      this.onMessage("先に、複写したい要素（線・円など）をクリックで選んでください。", "warn");
      return;
    }
    this.step = 1;
    this.hover = null;
    if (this.tool === "sklinpat") this.openLinPatForm();
    this.redraw();
    this.onChange();
  }

  private copyClick(m: [number, number], ev: PointerEvent) {
    const pts = new Set(this.sk.points.map((p) => p.id));
    if (this.step === 0) {
      const hit = this.hitTest(m, pts);
      if (hit?.kind !== "entity") return;
      if (this.selection.has(hit.id)) this.selection.delete(hit.id);
      else this.selection.add(hit.id);
      this.redraw();
      this.onChange();
      return;
    }
    if (this.tool === "skmirror") {
      const hit = this.hitTest(m, pts);
      const e = hit?.kind === "entity" ? this.ent(hit.id) : undefined;
      if (e?.type !== "line") return this.onMessage("対称の軸にする直線（中心線など）をクリックしてください。", "warn");
      const msg = mirrorEntities(this.sk, this.copySel(), e.id);
      if (msg) {
        this.sk = structuredClone(this.feature.sketch);
        return this.onMessage(msg, "warn");
      }
      this.selection.clear();
      this.step = 0;
      this.commit("エンティティのミラー");
      this.onTermHint("sketch-mirror");
      return;
    }
    if (this.tool === "skcircpat" && this.step === 1) {
      const hit = this.hitTest(m);
      const s = hit?.kind === "point" ? this.pt(hit.id) : null;
      this.copyCenter = s ? [s.x, s.y] : m;
      this.step = 2;
      this.hover = null;
      this.openCircPatForm(ev.clientX, ev.clientY);
      this.onChange();
    }
  }

  /** 入力欄の位置（クリックした所。なければ画面の中央） */
  private formAt(): [number, number] {
    if (this.lastClient) return this.lastClient;
    const r = this.vp.el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 3];
  }

  private openLinPatForm() {
    const [x, y] = this.formAt();
    const ids = this.copySel();
    const o = this.lastLinPat;
    this.openForm(
      x,
      y,
      [
        { key: "count", label: "個数", value: o.count, unit: "個", int: true },
        { key: "spacing", label: "間隔", value: o.spacing, unit: "mm" },
        { key: "angle", label: "向き", value: o.angle, unit: "°", any: true },
      ],
      (v) => {
        this.copyPreview = previewCopy(this.sk, (s) => linearPattern(s, ids, { count: v.count, spacing: v.spacing, angle: v.angle }, true));
        this.redraw();
      },
      (v) => {
        const msg = linearPattern(this.sk, ids, { count: v.count, spacing: v.spacing, angle: v.angle });
        if (msg) return msg;
        this.lastLinPat = { count: v.count, spacing: v.spacing, angle: v.angle };
        this.finishCopy(`直線スケッチパターン ×${v.count}`);
        return null;
      },
    );
  }

  private openCircPatForm(x: number, y: number) {
    const ids = this.copySel();
    const center = this.copyCenter!;
    const o = this.lastCircPat;
    this.openForm(
      x,
      y,
      [
        { key: "count", label: "個数", value: o.count, unit: "個", int: true },
        { key: "total", label: "角度", value: o.total, unit: "°" },
      ],
      (v) => {
        this.copyPreview = previewCopy(this.sk, (s) => circularPattern(s, ids, { center, count: v.count, total: v.total }, true));
        this.redraw();
      },
      (v) => {
        const msg = circularPattern(this.sk, ids, { center, count: v.count, total: v.total });
        if (msg) return msg;
        this.lastCircPat = { count: v.count, total: v.total };
        this.finishCopy(`円形スケッチパターン ×${v.count}`);
        return null;
      },
    );
  }

  private finishCopy(label: string) {
    this.copyPreview = null;
    this.copyCenter = null;
    this.selection.clear();
    this.step = 0;
    this.commit(label);
    this.onTermHint("sketch-pattern");
  }

  /**
   * いくつかの数値をまとめて入力する欄。値が変わるたびに preview、Enter で done（エラーなら文字列を返す）
   */
  private openForm(
    x: number,
    y: number,
    fields: { key: string; label: string; value: number; unit: string; int?: boolean; any?: boolean }[],
    preview: (v: Record<string, number>) => void,
    done: (v: Record<string, number>) => string | null,
  ) {
    this.closeInput();
    const box = document.createElement("div");
    box.className = "dim-input form-input";
    const inputs = fields.map((f) => {
      const lab = document.createElement("label");
      const inp = document.createElement("input");
      inp.type = "text";
      inp.inputMode = "decimal";
      inp.value = fmt(f.value);
      inp.dataset.key = f.key;
      inp.setAttribute("aria-label", f.label);
      lab.append(f.label, inp, f.unit);
      box.append(lab);
      return inp;
    });
    const btn = document.createElement("button");
    btn.className = "icon-btn small";
    btn.title = "確定 (Enter)";
    btn.innerHTML = '<span class="material-symbols-rounded">check</span>';
    box.append(btn);
    box.style.left = `${x + 8}px`;
    box.style.top = `${y - 20}px`;
    document.body.appendChild(box);
    const read = (): Record<string, number> | null => {
      const out: Record<string, number> = {};
      let ok = true;
      fields.forEach((f, i) => {
        const v = evalExpr(inputs[i].value);
        const bad = v === null || (!f.any && !(v > 0)) || (f.int && !Number.isInteger(v));
        inputs[i].classList.toggle("error", bad);
        if (bad) ok = false;
        else out[f.key] = v!;
      });
      return ok ? out : null;
    };
    const update = () => {
      const v = read();
      if (v) preview(v);
    };
    const ok = () => {
      const v = read();
      if (!v) return this.onMessage("数値を確かめてください（個数は 2 以上の整数）。", "warn");
      const msg = done(v);
      if (msg) this.onMessage(msg, "warn");
      else this.closeInput();
    };
    for (const inp of inputs) {
      inp.addEventListener("input", update);
      inp.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") ok();
        if (e.key === "Escape") this.cancel();
      });
    }
    btn.onclick = ok;
    this.input = box;
    setTimeout(() => (inputs[0].focus(), inputs[0].select()), 0);
    update();
  }

  // ---------- コマンド ----------
  cancel() {
    if (COPY_TOOLS.has(this.tool) && this.step > 0) {
      // 1つ前（要素を選ぶ段階）に戻る
      this.closeInput();
      this.step = 0;
      this.copyPreview = null;
      this.copyCenter = null;
      this.redraw();
      this.onChange();
      return;
    }
    if (this.input) {
      this.closeInput();
      if (this.dimRefSnap) {
        this.dropDimRefs();
        this.redraw();
      }
      return;
    }
    if (this.tool === "spline" && this.temp.pts.length >= 2) return this.finishSpline();
    if (this.offChain) {
      this.dropModelOffset();
      this.offChain = null;
      this.offPreview = null;
      this.selection.clear();
      this.step = 0;
      this.redraw();
      this.onChange();
      return;
    }
    if (this.temp.pts.length || this.dimPick.length) {
      this.temp = { pts: [] };
      this.dimPick = [];
      this.dropDimRefs();
      this.step = 0;
      this.redraw();
      this.onChange();
      return;
    }
    if (this.tool !== "select") this.setTool("select");
    else {
      this.selection.clear();
      this.redraw();
      this.onChange();
    }
  }

  /** すべて選択（Ctrl+A）。原点は除く */
  selectAll() {
    if (this.tool !== "select") this.setTool("select");
    this.selection = new Set([...this.sk.points.filter((p) => p.id !== ORIGIN_ID).map((p) => p.id), ...this.sk.entities.map((e) => e.id)]);
    this.redraw();
    this.onChange();
  }

  deleteSelection() {
    if (!this.selection.size) return;
    const ids = new Set(this.selection);
    ids.delete(ORIGIN_ID);
    deleteItems(this.sk, ids);
    this.selection.clear();
    this.commit("削除");
  }

  toggleConstruction() {
    let n = 0;
    for (const id of this.selection) {
      const e = this.ent(id);
      if (e) {
        e.construction = !e.construction;
        n++;
      }
    }
    if (n) {
      this.commit("作図線の切り替え");
      this.onTermHint("construction-geometry");
    }
  }

  /** 選択中の要素に付けられる幾何拘束 */
  availableConstraints(): ConstraintType[] {
    const ids = [...this.selection].filter((id) => !this.sk.constraints.some((c) => c.id === id));
    const pts = ids.filter((id) => this.sk.points.some((p) => p.id === id));
    const ents = ids.map((id) => this.ent(id)).filter((e): e is SkEntity => !!e);
    const lines = ents.filter((e) => e.type === "line");
    const curves = ents.filter((e) => e.type === "circle" || e.type === "arc");
    const out: ConstraintType[] = [];
    // スプラインには幾何拘束を付けない（通過点に付ける）
    if (ents.some((e) => e.type === "spline" || e.type === "text")) return out;
    const n = ids.length;
    if (n === 1 && lines.length === 1) out.push("horizontal", "vertical");
    if (n === 1 && pts.length === 1 && pts[0] !== ORIGIN_ID) out.push("fix");
    if (n === 2 && pts.length === 2) out.push("coincident", "horizontal", "vertical");
    if (n >= 2 && lines.length === n) {
      out.push("parallel", "equal");
      if (n === 2) out.push("perpendicular");
    }
    if (n === 2 && lines.length === 1 && curves.length === 1) out.push("tangent");
    if (n >= 2 && curves.length === n) out.push("equal", "concentric");
    if (n === 2 && curves.length === 2) out.push("tangent");
    if (n === 2 && pts.length === 1 && lines.length === 1) out.push("pointOnLine", "midpoint");
    if (n === 2 && pts.length === 1 && curves.length === 1) out.push("pointOnCircle");
    if (n === 3 && pts.length === 2 && lines.length === 1) out.push("symmetric");
    return [...new Set(out)];
  }

  applyConstraint(type: ConstraintType) {
    const ids = [...this.selection].filter((id) => !this.sk.constraints.some((c) => c.id === id));
    const before = structuredClone(this.sk);
    const ordered = (() => {
      // 点を先、線を後に並べる（midpoint / pointOnLine などの refs 順序）
      const pts = ids.filter((id) => this.sk.points.some((p) => p.id === id));
      return [...pts, ...ids.filter((id) => !pts.includes(id))];
    })();
    if ((type === "parallel" || type === "equal" || type === "concentric") && ordered.length > 2) {
      for (let i = 1; i < ordered.length; i++) addConstraint(this.sk, type, [ordered[0], ordered[i]]);
    } else if (type === "fix") {
      const p = this.pt(ordered[0]);
      addConstraint(this.sk, "fix", [p.id], undefined, { at: [p.x, p.y] });
    } else {
      addConstraint(this.sk, type, ordered);
    }
    const r = solveSketch(structuredClone(this.sk));
    if (!r.ok) {
      this.sk = before;
      this.onMessage(`「${CONSTRAINT_LABEL[type]}」を付けると矛盾します（過剰定義）。`, "warn");
      this.onTermHint("over-defined");
      return;
    }
    this.commit(`拘束：${CONSTRAINT_LABEL[type]}`);
    this.onTermHint(type === "pointOnLine" || type === "pointOnCircle" ? "coincident" : type);
  }

  selectConstraint(id: string, add: boolean) {
    const hadEntities = [...this.selection].some((s) => !this.sk.constraints.some((c) => c.id === s));
    if (!add) this.selection.clear();
    this.selection.add(id);
    const c = this.sk.constraints.find((k) => k.id === id);
    if (c) this.onTermHint(isDimension(c.type) ? "dimension-constraint" : c.type);
    // ラベル要素を作り直すとダブルクリックが効かなくなるので、クラスだけ更新する
    if (hadEntities) this.redraw();
    else for (const [cid, el] of this.labelEls) el.classList.toggle("selected", this.selection.has(cid));
    this.onChange();
  }

  // ---------- 描画 ----------
  private clearGroup() {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse((x) => {
        if (x instanceof CSS2DObject) x.element.remove();
        (x as any).geometry?.dispose?.();
      });
    }
    this.lineMats = [];
    this.labelEls.clear();
  }

  private updateResolution() {
    const w = this.vp.el.clientWidth, h = this.vp.el.clientHeight;
    for (const m of this.lineMats) m.resolution.set(w, h);
  }

  private lineObj(segs: number[], col: string, width: number, dashed = false, z = 0) {
    const g = new LineSegmentsGeometry();
    g.setPositions(segs.map((v, i) => (i % 3 === 2 ? z : v)));
    const mat = new LineMaterial({ color: new THREE.Color(col).getHex(), linewidth: width, dashed, dashSize: 3 * this.wpp(), gapSize: 2 * this.wpp(), depthTest: false, transparent: true });
    mat.resolution.set(this.vp.el.clientWidth, this.vp.el.clientHeight);
    this.lineMats.push(mat);
    const l = new LineSegments2(g, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 20;
    return l;
  }

  private entitySegs(e: SkEntity): number[] {
    return polysToSegs(entityPolys(this.sk, e));
  }

  redraw() {
    if (!this.active) return;
    this.drawnWpp = this.wpp();
    this.clearGroup();
    this.updateGrid();
    const sk = this.sk;
    const res = this.result;
    const cPrimary = color("primary") || "#3060c0";
    const cDefined = color("onSurface") || "#202020";
    const cError = color("error") || "#c00000";
    const cHover = "#ff8a00";
    const cSel = color("tertiary") || "#2a9d8f";
    const z = this.wpp() * 0.5;

    // 閉じた輪郭（プロファイル）を薄く塗る
    try {
      const loops = findLoops(sk);
      for (const reg of regions(loops)) {
        const shape = new THREE.Shape(loops[reg.outer].poly.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const h of reg.holes) shape.holes.push(new THREE.Path(loops[h].poly.map(([x, y]) => new THREE.Vector2(x, y))));
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: cPrimary, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
        mesh.renderOrder = 15;
        this.group.add(mesh);
      }
    } catch {
      /* 表示のみ */
    }

    const conflictEnts = new Set<string>();
    if (res) for (const cid of res.conflicting) sk.constraints.find((c) => c.id === cid)?.refs.forEach((r) => conflictEnts.add(r));

    for (const e of sk.entities) {
      const sel = this.selection.has(e.id) || this.dimPick.includes(e.id);
      const hov = this.hover?.id === e.id;
      const col = sel ? cSel : hov ? cHover : conflictEnts.has(e.id) ? cError : res?.fixedEntities.has(e.id) ? cDefined : cPrimary;
      this.group.add(this.lineObj(this.entitySegs(e), col, sel || hov ? 3.5 : 2.2, !!e.construction, z));
    }

    // 点
    const used = new Set<string>();
    for (const e of sk.entities) entityPointIds(e).forEach((p) => used.add(p));
    // 寸法・拘束が参照する点（スケッチフィレットの仮想の角など）も表示する
    for (const c of sk.constraints) c.refs.forEach((r) => used.add(r));
    // 数式曲線の途中の点は出さない（両端だけ。たくさん並ぶと線が見えにくい）
    for (const e of sk.entities) if (e.type === "spline" && e.eq) e.pts.slice(1, -1).forEach((p) => used.delete(p));
    const pos: number[] = [];
    const cols: number[] = [];
    for (const p of sk.points) {
      if (!used.has(p.id) && p.id !== ORIGIN_ID) continue;
      const sel = this.selection.has(p.id) || this.dimPick.includes(p.id);
      const hov = this.hover?.id === p.id;
      // 点を隠しているときも、選んでいる点・マウスの下の点・原点は出す
      if (!this.showPoints && !sel && !hov && p.id !== ORIGIN_ID) continue;
      pos.push(p.x, p.y, z * 2);
      const c = new THREE.Color(sel ? cSel : hov ? cHover : p.id === ORIGIN_ID ? cError : res?.fixedPoints.has(p.id) ? cDefined : cPrimary);
      cols.push(c.r, c.g, c.b);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    pg.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    const points = new THREE.Points(pg, new THREE.PointsMaterial({ size: 7, sizeAttenuation: false, vertexColors: true, depthTest: false, transparent: true }));
    points.renderOrder = 30;
    this.group.add(points);

    // 寸法と拘束アイコン
    for (const c of sk.constraints) {
      if (isDimension(c.type)) {
        if (this.showDims || this.selection.has(c.id)) this.addDimensionLabel(c, cPrimary, z);
      }
      else if (this.showConstraints) this.addConstraintGlyph(c);
    }
    // スマート寸法のプレビュー（クリックするまで、どこを測っているかを見せる）
    const pv = this.dimPreview();
    if (pv) this.addDimensionLabel(pv, cSel, z, true);

    // 作図中のプレビュー
    if (!NON_DRAW.has(this.tool) && this.snap && this.temp.pts.length) {
      const s = this.snap.pos;
      const a = this.temp.pts[0].pos;
      const segs: number[] = [];
      const t = this.tool;
      if (t === "line" || t === "centerline") {
        const p = this.temp.pts[this.temp.pts.length - 1].pos;
        segs.push(p[0], p[1], 0, s[0], s[1], 0);
      } else if (t === "rect" || t === "crect") {
        const [x0, y0, x1, y1] = t === "rect" ? [a[0], a[1], s[0], s[1]] : [2 * a[0] - s[0], 2 * a[1] - s[1], s[0], s[1]];
        segs.push(x0, y0, 0, x1, y0, 0, x1, y0, 0, x1, y1, 0, x1, y1, 0, x0, y1, 0, x0, y1, 0, x0, y0, 0);
        // 中心矩形は、対角線 2 本（作図線）も見せる
        if (t === "crect") this.group.add(this.lineObj([x0, y0, 0, x1, y1, 0, x1, y0, 0, x0, y1, 0], color("primary") || "#3060c0", 1.5, true, z));
      } else if (t === "circle") {
        const r = Math.hypot(s[0] - a[0], s[1] - a[1]);
        for (let i = 0; i < 96; i++) {
          const t0 = (i / 96) * Math.PI * 2, t1 = ((i + 1) / 96) * Math.PI * 2;
          segs.push(a[0] + r * Math.cos(t0), a[1] + r * Math.sin(t0), 0, a[0] + r * Math.cos(t1), a[1] + r * Math.sin(t1), 0);
        }
      } else if (t === "ellipse" || t === "slot") {
        if (this.temp.pts.length === 1) segs.push(a[0], a[1], 0, s[0], s[1], 0);
        else {
          const b = this.temp.pts[1].pos;
          const r = distToLine(s, a, b);
          const poly = t === "ellipse" ? ellipsePoly(a, b, r, 72) : slotPoly(a, b, r);
          for (let i = 0; i + 1 < poly.length; i++) segs.push(poly[i][0], poly[i][1], 0, poly[i + 1][0], poly[i + 1][1], 0);
          if (t === "slot") segs.push(a[0], a[1], 0, b[0], b[1], 0);
        }
      } else if (t === "polygon") {
        const v = this.step === 2 && this.polyVertex ? this.polyVertex : s;
        const ps = polygonPoints(a, v, this.polySides);
        ps.forEach((p, i) => segs.push(p[0], p[1], 0, ps[(i + 1) % ps.length][0], ps[(i + 1) % ps.length][1], 0));
      } else if (t === "spline") {
        const poly = sampleBeziers(splineBeziers([...this.temp.pts.map((p) => p.pos), s]), 12);
        for (let i = 0; i + 1 < poly.length; i++) segs.push(poly[i][0], poly[i][1], 0, poly[i + 1][0], poly[i + 1][1], 0);
      } else if (t === "arc") {
        if (this.temp.pts.length === 1) segs.push(a[0], a[1], 0, s[0], s[1], 0);
        else {
          const b = this.temp.pts[1].pos;
          const c = circumcenter(a, b, s);
          if (c) {
            const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
            const ccw = onCcwArc(c, a, b, s);
            const [from, to] = ccw ? [a, b] : [b, a];
            let a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
            let a1 = Math.atan2(to[1] - c[1], to[0] - c[0]);
            while (a1 <= a0) a1 += Math.PI * 2;
            for (let i = 0; i < 64; i++) {
              const t0 = a0 + ((a1 - a0) * i) / 64, t1 = a0 + ((a1 - a0) * (i + 1)) / 64;
              segs.push(c[0] + r * Math.cos(t0), c[1] + r * Math.sin(t0), 0, c[0] + r * Math.cos(t1), c[1] + r * Math.sin(t1), 0);
            }
          }
        }
      }
      if (segs.length) this.group.add(this.lineObj(segs, cHover, 2, t === "centerline" || this.constructionMode, z));
      // 作図中の長さ表示
      if (t === "line" || t === "centerline" || t === "circle") {
        const p = this.temp.pts[this.temp.pts.length - 1].pos;
        const len = Math.hypot(s[0] - p[0], s[1] - p[1]);
        this.addTag([(s[0] + p[0]) / 2, (s[1] + p[1]) / 2], `${t === "circle" ? "R " : ""}${fmtDim(len)}`, "sk-live");
      }
    }
    // オフセットのプレビュー
    if (this.tool === "offset" && this.offPreview) {
      const segs: number[] = [];
      for (const g of this.offPreview) {
        const poly = offPoly(g);
        for (let i = 0; i + 1 < poly.length; i++) segs.push(poly[i][0], poly[i][1], 0, poly[i + 1][0], poly[i + 1][1], 0);
      }
      this.group.add(this.lineObj(segs, cHover, 2, false, z));
    }
    if (this.tool === "offset" && this.offChain && this.offLabel) this.addTag(this.offLabel.at, this.offLabel.text, "sk-live");
    // ミラー・パターンのプレビュー
    if (this.copyPreview) {
      const segs: number[] = [];
      const pm = new Map(this.copyPreview.sk.points.map((p) => [p.id, p]));
      for (const e of this.copyPreview.added) polysToSegs(entityPolys(this.copyPreview.sk, e, pm), segs);
      if (segs.length) this.group.add(this.lineObj(segs, cHover, 2, false, z));
    }
    if (this.copyCenter) {
      const [x, y] = this.copyCenter;
      const r = 6 * this.wpp();
      this.group.add(this.lineObj([x - r, y, 0, x + r, y, 0, x, y - r, 0, x, y + r, 0], cHover, 2, false, z));
    }
    // スナップ表示
    const drawing = !NON_DRAW.has(this.tool);
    if (drawing && this.snap?.label) {
      this.addTag(this.snap.pos, this.snap.label, "sk-snap");
    }
    // 合わせようとしているモデルのエッジを光らせる
    const re = drawing ? (this.snap?.modelEdge ?? this.snap?.modelMid) : undefined;
    if (re) {
      const segs: number[] = [];
      if (re.kind === "line") segs.push(re.a[0], re.a[1], 0, re.b[0], re.b[1], 0);
      else for (let i = 0; i < 96; i++) {
        const t0 = (i / 96) * Math.PI * 2, t1 = ((i + 1) / 96) * Math.PI * 2;
        segs.push(re.c[0] + re.r * Math.cos(t0), re.c[1] + re.r * Math.sin(t0), 0, re.c[0] + re.r * Math.cos(t1), re.c[1] + re.r * Math.sin(t1), 0);
      }
      this.group.add(this.lineObj(segs, cHover, 3, false, z));
    }
    // 範囲選択の枠
    if (this.drag?.kind === "box" && this.boxRect) {
      const [[x0, y0], [x1, y1]] = this.boxRect;
      this.group.add(this.lineObj([x0, y0, 0, x1, y0, 0, x1, y0, 0, x1, y1, 0, x1, y1, 0, x0, y1, 0, x0, y1, 0, x0, y0, 0], cSel, 1.2, true, z));
    } else this.boxRect = null;
    this.vp.requestRender();
  }

  private addTag(p: [number, number], text: string, cls: string) {
    const div = document.createElement("div");
    div.className = cls;
    div.textContent = text;
    const o = new CSS2DObject(div);
    o.position.set(p[0], p[1], 0);
    o.center.set(-0.15, 1.3);
    this.group.add(o);
  }

  private anchorOf(id: string): [number, number] | null {
    const p = this.sk.points.find((q) => q.id === id);
    if (p) return [p.x, p.y];
    const e = this.ent(id);
    if (!e) return null;
    if (e.type === "line") {
      const a = this.pt(e.p1), b = this.pt(e.p2);
      return [(a.x + b.x) / 2, (a.y + b.y) / 2];
    }
    if (e.type === "circle") {
      const c = this.pt(e.c);
      return [c.x + e.r * Math.SQRT1_2, c.y + e.r * Math.SQRT1_2];
    }
    if (e.type === "spline") {
      const poly = this.splinePoly(e);
      return poly[Math.floor(poly.length / 2)];
    }
    if (e.type === "text") {
      const [x0, , x1, y1] = this.textBox(e);
      return [(x0 + x1) / 2, y1];
    }
    if (e.type === "ellipse") {
      // もう一方の軸の端
      const c = this.pt(e.c), p = this.pt(e.p);
      const a = Math.hypot(p.x - c.x, p.y - c.y) || 1;
      return [c.x - ((p.y - c.y) / a) * e.r, c.y + ((p.x - c.x) / a) * e.r];
    }
    const g = arcGeom(e, new Map(this.sk.points.map((q) => [q.id, q])));
    return g.mid;
  }

  /**
   * 長さの寸法（点と点・線の長さ・水平／垂直の距離・点と線）の、測る 2 点と測る向き。
   * 直径・半径・角度や、作れないときは null
   */
  linearDimGeom(c: SkConstraint): { p1: [number, number]; p2: [number, number]; u: [number, number] } | null {
    if (c.type !== "distance" && c.type !== "hdistance" && c.type !== "vdistance") return null;
    const P = (id: string): [number, number] | null => {
      const p = this.sk.points.find((q) => q.id === id);
      return p ? [p.x, p.y] : null;
    };
    const lineEnds = (id: string): [[number, number], [number, number]] | null => {
      const e = this.ent(id);
      if (e?.type !== "line") return null;
      const a = this.pt(e.p1), b = this.pt(e.p2);
      return [[a.x, a.y], [b.x, b.y]];
    };
    let p1: [number, number] | null = null, p2: [number, number] | null = null;
    if (c.refs.length === 1) [p1, p2] = lineEnds(c.refs[0]) ?? [null, null];
    else if (c.refs.length === 2) {
      p1 = P(c.refs[0]);
      p2 = P(c.refs[1]);
      // 点と直線の距離：直線へ下ろした垂線の足まで
      if (c.type === "distance" && (!p1 || !p2)) {
        const pt = p1 ?? p2, ln = lineEnds(p1 ? c.refs[1] : c.refs[0]);
        if (!pt || !ln) return null;
        const [a, b] = ln;
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
        const t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / L2;
        p1 = pt;
        p2 = [a[0] + dx * t, a[1] + dy * t];
      }
    }
    if (!p1 || !p2) return null;
    let u: [number, number];
    if (c.type === "hdistance") u = [1, 0];
    else if (c.type === "vdistance") u = [0, 1];
    else {
      const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (L < 1e-9) return null;
      u = [(p2[0] - p1[0]) / L, (p2[1] - p1[1]) / L];
    }
    return { p1, p2, u };
  }

  /**
   * ふつうの CAD と同じ長さの寸法の線：両端から測る向きに垂直な「寸法補助線」を 2 本引き、
   * その間に矢印つきの「寸法線」を引く。寸法線は数字の位置を通る（数字をドラッグすると平行に動く）
   */
  private linearDimSegments(g: { p1: [number, number]; p2: [number, number]; u: [number, number] }, pos: [number, number]): number[] {
    const { p1, p2, u } = g;
    const n: [number, number] = [-u[1], u[0]];
    const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];
    const wpp = this.vp.worldPerPixel();
    const gap = wpp * 3, over = wpp * 6, arrow = wpp * 10;
    const off = dot(pos, n);
    // 寸法線の両端（補助線との交点）
    const q1: [number, number] = [p1[0] + n[0] * (off - dot(p1, n)), p1[1] + n[1] * (off - dot(p1, n))];
    const q2: [number, number] = [p2[0] + n[0] * (off - dot(p2, n)), p2[1] + n[1] * (off - dot(p2, n))];
    const segs: number[] = [];
    const seg = (a: [number, number], b: [number, number]) => segs.push(a[0], a[1], 0, b[0], b[1], 0);
    // 寸法補助線：図形から少し離して始め、寸法線の少し先まで
    for (const [p, q] of [[p1, q1], [p2, q2]] as const) {
      const d = off - dot(p, n);
      const L = Math.abs(d);
      if (L < 1e-9) continue;
      const s = Math.sign(d);
      const from: [number, number] = [p[0] + n[0] * s * Math.min(gap, L / 2), p[1] + n[1] * s * Math.min(gap, L / 2)];
      seg(from, [q[0] + n[0] * s * over, q[1] + n[1] * s * over]);
    }
    // 寸法線（数字が補助線の外にあれば、数字まで延ばす）
    const t1 = dot(q1, u), t2 = dot(q2, u), tp = dot(pos, u);
    const lo = Math.min(t1, t2, tp), hi = Math.max(t1, t2, tp);
    const base: [number, number] = [q1[0] - u[0] * t1, q1[1] - u[1] * t1];
    const at = (t: number): [number, number] => [base[0] + u[0] * t, base[1] + u[1] * t];
    seg(at(lo), at(hi));
    // 矢印：寸法線の両端から内向き（間が狭いときは外向き）
    const span = Math.abs(t2 - t1);
    const inward = span > arrow * 2.5;
    for (const [q, other] of [[q1, q2], [q2, q1]] as const) {
      const dir: [number, number] = [other[0] - q[0], other[1] - q[1]];
      const L = Math.hypot(dir[0], dir[1]) || 1;
      let dx = dir[0] / L, dy = dir[1] / L;
      if (!inward) (dx = -dx), (dy = -dy);
      const back: [number, number] = [q[0] + dx * arrow, q[1] + dy * arrow];
      const w = arrow * 0.35;
      seg(q, [back[0] - dy * w, back[1] + dx * w]);
      seg(q, [back[0] + dy * w, back[1] - dx * w]);
      if (!inward) seg(q, back);
    }
    return segs;
  }

  /** 角度寸法の形：2 本の線（の延長）の交点と、測る 2 つの向き。平行なら null */
  private angleDimGeom(c: SkConstraint) {
    if (c.type !== "angle" || c.refs.length !== 2) return null;
    const ends = c.refs.map((id) => {
      const e = this.ent(id);
      if (e?.type !== "line") return null;
      const a = this.pt(e.p1), b = this.pt(e.p2);
      return [[a.x, a.y], [b.x, b.y]] as [[number, number], [number, number]];
    });
    const [A, B] = ends;
    if (!A || !B) return null;
    const unit = (p: [number, number], q: [number, number]): [number, number] => {
      const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      return [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
    };
    const d1 = unit(A[0], A[1]);
    let d2 = unit(B[0], B[1]);
    if (c.supplement) d2 = [-d2[0], -d2[1]];
    const cr = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(cr) < 1e-9) return null;
    // 交点 X = A0 + d1 * t
    const w: [number, number] = [B[0][0] - A[0][0], B[0][1] - A[0][1]];
    const t = (w[0] * d2[1] - w[1] * d2[0]) / cr;
    const X: [number, number] = [A[0][0] + d1[0] * t, A[0][1] + d1[1] * t];
    // 置き場所が決まっていないとき：線のある側の、2 つの向きのまん中
    const mid = (E: [[number, number], [number, number]]): [number, number] => [(E[0][0] + E[1][0]) / 2 - X[0], (E[0][1] + E[1][1]) / 2 - X[1]];
    const toward = [mid(A), mid(B)].reduce((s, m) => s + m[0] * (d1[0] + d2[0]) + m[1] * (d1[1] + d2[1]), 0);
    const sg = toward < 0 ? -1 : 1;
    const bis = unit([0, 0], [(d1[0] + d2[0]) * sg, (d1[1] + d2[1]) * sg]);
    const R0 = this.vp.worldPerPixel() * 60;
    return { X, d1, d2, ends: [A, B] as const, defaultPos: [X[0] + bis[0] * R0, X[1] + bis[1] * R0] as [number, number] };
  }

  /**
   * ふつうの CAD と同じ角度寸法の線：交点を中心に、数字の位置を通る円弧を 2 本の線の間に引き、両端に矢印。
   * 線が円弧まで届いていなければ、線の延長（寸法補助線）を引く
   */
  private angleDimSegments(g: NonNullable<ReturnType<SketchEditor["angleDimGeom"]>>, pos: [number, number]): number[] {
    const { X, d1, d2, ends } = g;
    const wpp = this.vp.worldPerPixel();
    const gap = wpp * 3, over = wpp * 6, arrow = wpp * 10;
    const segs: number[] = [];
    const seg = (a: [number, number], b: [number, number]) => segs.push(a[0], a[1], 0, b[0], b[1], 0);
    const v: [number, number] = [pos[0] - X[0], pos[1] - X[1]];
    const R = Math.max(Math.hypot(v[0], v[1]), wpp * 20);
    // 数字のある側の 2 つの向き（向かい合う 2 つの同じ角のうち、数字に近いほう）
    const s = v[0] * (d1[0] + d2[0]) + v[1] * (d1[1] + d2[1]) < 0 ? -1 : 1;
    const r1: [number, number] = [d1[0] * s, d1[1] * s], r2: [number, number] = [d2[0] * s, d2[1] * s];
    const norm = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const a1 = Math.atan2(r1[1], r1[0]);
    const delta = norm(Math.atan2(r2[1], r2[0]) - a1);
    // 数字が円弧の外にあれば、円弧を数字まで延ばす
    const tl = norm(Math.atan2(v[1], v[0]) - a1) / delta;
    const lo = Math.max(-1, Math.min(0, tl)), hi = Math.min(2, Math.max(1, tl));
    const at = (t: number): [number, number] => [X[0] + R * Math.cos(a1 + delta * t), X[1] + R * Math.sin(a1 + delta * t)];
    const n = Math.max(8, Math.ceil((Math.abs(delta) * (hi - lo) * 180) / Math.PI / 3));
    for (let i = 0; i < n; i++) seg(at(lo + ((hi - lo) * i) / n), at(lo + ((hi - lo) * (i + 1)) / n));
    // 矢印：円弧の両端（線に当たる所）。間が狭いときは外向き
    const inward = R * Math.abs(delta) > arrow * 2.5;
    for (const [t, sgn] of [[0, 1], [1, -1]] as const) {
      const ang = a1 + delta * t;
      const tip = at(t);
      // 円弧の内側へ向かう接線
      let dx = -Math.sin(ang) * Math.sign(delta) * sgn, dy = Math.cos(ang) * Math.sign(delta) * sgn;
      if (!inward) (dx = -dx), (dy = -dy);
      const back: [number, number] = [tip[0] + dx * arrow, tip[1] + dy * arrow];
      const w = arrow * 0.35;
      seg(tip, [back[0] - dy * w, back[1] + dx * w]);
      seg(tip, [back[0] + dy * w, back[1] - dx * w]);
      if (!inward) seg(tip, back);
    }
    // 寸法補助線：線が円弧まで届いていなければ延ばす
    for (const [r, E] of [[r1, ends[0]], [r2, ends[1]]] as const) {
      const ts = E.map((p) => (p[0] - X[0]) * r[0] + (p[1] - X[1]) * r[1]);
      const tmax = Math.max(...ts), tmin = Math.min(...ts);
      const P = (t: number): [number, number] => [X[0] + r[0] * t, X[1] + r[1] * t];
      if (tmax < R - 1e-9) seg(P(tmax > 0 ? tmax + gap : 0), P(R + over));
      else if (tmin > R + 1e-9) seg(P(R - over), P(tmin - gap));
    }
    return segs;
  }

  private addDimensionLabel(c: SkConstraint, col: string, z: number, preview = false) {
    const anchors = c.refs.map((r) => this.anchorOf(r)).filter((a): a is [number, number] => !!a);
    if (!anchors.length) return;
    const ax = anchors.reduce((s, a) => s + a[0], 0) / anchors.length;
    const ay = anchors.reduce((s, a) => s + a[1], 0) / anchors.length;
    const lin = this.linearDimGeom(c);
    const ang = lin ? null : this.angleDimGeom(c);
    // 置き場所が決まっていない長さの寸法は、測る向きの横（図形から少し離れた所）に置く
    const pos: [number, number] =
      c.labelPos ?? (lin ? [(lin.p1[0] + lin.p2[0]) / 2 - lin.u[1] * this.vp.worldPerPixel() * 30, (lin.p1[1] + lin.p2[1]) / 2 + lin.u[0] * this.vp.worldPerPixel() * 30] : ang ? ang.defaultPos : [ax + 5, ay + 5]);
    const shaped = (p: [number, number]) => (lin ? this.linearDimSegments(lin, p) : ang ? this.angleDimSegments(ang, p) : null);
    const dimLines = this.lineObj(shaped(pos) ?? anchors.flatMap((a) => [a[0], a[1], 0, pos[0], pos[1], 0]), col, 1, !lin && !ang, z);
    this.group.add(dimLines);
    const div = document.createElement("div");
    if (preview) {
      // プレビュー：さわれない、薄い寸法
      div.className = "sk-dim preview";
      div.dataset.dimPreview = c.type;
      const pre = c.type === "diameter" ? "⌀" : c.type === "radius" ? "R" : "";
      div.textContent = `${pre}${fmtDim(c.value ?? 0)}${c.type === "angle" ? "°" : ""}`;
      const o = new CSS2DObject(div);
      o.position.set(pos[0], pos[1], 0);
      this.group.add(o);
      return;
    }
    const conflict = this.result?.conflicting.has(c.id);
    div.className = `sk-dim${this.selection.has(c.id) ? " selected" : ""}${conflict ? " conflict" : ""}`;
    this.labelEls.set(c.id, div);
    const prefix = c.type === "diameter" ? "⌀" : c.type === "radius" ? "R" : "";
    const eqText = this.equationOf(c.id);
    div.textContent = `${eqText ? "Σ " : ""}${prefix}${fmtDim(c.value ?? 0)}${c.type === "angle" ? "°" : ""}`;
    div.title = eqText ? `${CONSTRAINT_LABEL[c.type]}寸法 = ${eqText}（式で決まっています。ダブルクリックで式を変更）` : `${CONSTRAINT_LABEL[c.type]}寸法（ダブルクリックで値を変更、ドラッグで移動）`;
    if (eqText) div.classList.add("driven");
    div.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      if (ev.button !== 0) return;
      // 再描画でラベル要素が作り直されるため、ダブルクリックは自前で判定する
      const now = performance.now();
      if (this.lastLabelDown?.id === c.id && now - this.lastLabelDown.t < 450) {
        this.lastLabelDown = null;
        this.editDimension(c.id, ev.clientX, ev.clientY);
        return;
      }
      this.lastLabelDown = { id: c.id, t: now };
      this.selectConstraint(c.id, ev.shiftKey || ev.ctrlKey);
      const start = this.vp.planePoint(ev, this.feature.plane);
      const orig = c.labelPos ?? pos;
      let cur: THREE.Object3D = dimLines;
      const mv = (e2: PointerEvent) => {
        const m = this.vp.planePoint(e2, this.feature.plane);
        if (!m || !start) return;
        c.labelPos = [orig[0] + m[0] - start[0], orig[1] + m[1] - start[1]];
        moved = true;
        o.position.set(c.labelPos[0], c.labelPos[1], 0);
        // 寸法線・補助線も、数字に合わせて動かす
        const segs = shaped(c.labelPos);
        if (segs) {
          const geo = this.lineObj(segs, col, 1, false, z);
          this.group.remove(cur);
          (cur as THREE.Object3D & { geometry?: THREE.BufferGeometry }).geometry?.dispose();
          cur = geo;
          this.group.add(cur);
        }
        this.vp.requestRender();
      };
      let moved = false;
      const up = () => {
        window.removeEventListener("pointermove", mv);
        window.removeEventListener("pointerup", up);
        if (moved) this.commit("寸法の移動");
      };
      window.addEventListener("pointermove", mv);
      window.addEventListener("pointerup", up);
    });
    const o = new CSS2DObject(div);
    o.position.set(pos[0], pos[1], 0);
    this.group.add(o);
  }

  private addConstraintGlyph(c: SkConstraint) {
    // 数式曲線の点の「固定」は、点ごとに出すと多すぎるので出さない
    if (c.type === "fix" && eqCurvePoints(this.sk).has(c.refs[0])) return;
    // 対称拘束は軸にたくさん付くので、写した側の点に表示する
    const at = c.type === "symmetric" ? c.refs[1] : c.refs[c.refs.length - 1];
    const anchor = this.anchorOf(at);
    if (!anchor) return;
    const glyph: Partial<Record<ConstraintType, string>> = {
      horizontal: "━", vertical: "┃", parallel: "∥", perpendicular: "⊥", equal: "＝", coincident: "●",
      tangent: "◠", concentric: "◎", midpoint: "△", fix: "📌", pointOnLine: "●", pointOnCircle: "●", symmetric: "⇆",
    };
    const div = document.createElement("div");
    div.className = `sk-glyph${this.selection.has(c.id) ? " selected" : ""}${this.result?.conflicting.has(c.id) ? " conflict" : ""}`;
    this.labelEls.set(c.id, div);
    div.textContent = glyph[c.type] ?? "?";
    div.title = `${CONSTRAINT_LABEL[c.type]}拘束（クリックで選択、Delete で削除）`;
    div.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      this.selectConstraint(c.id, ev.shiftKey || ev.ctrlKey);
    });
    // 作図・寸法ツール中はアイコンがクリックを邪魔しないようにする
    if (this.tool !== "select") div.style.pointerEvents = "none";
    const o = new CSS2DObject(div);
    o.position.set(anchor[0], anchor[1], 0);
    // 線から離して表示（線のクリックを妨げない）。同じ要素のアイコンは横に並べる
    const same = this.sk.constraints.filter((k) => !isDimension(k.type) && (k.type === "symmetric" ? k.refs[1] : k.refs[k.refs.length - 1]) === at);
    const idx = same.indexOf(c);
    o.center.set(-0.9 - idx * 1.15, 1.9);
    this.group.add(o);
  }
}

// ---------- 幾何ユーティリティ ----------
/** オフセット距離の候補：マウスまでの距離をきりのよい値に丸める */
function niceDist(d: number) {
  const step = d < 10 ? 0.5 : 1;
  return Math.max(step, Math.round(d / step) * step);
}
function segDist(p: [number, number], a: [number, number], b: [number, number]) {
  const q = projectOnSeg(p, a, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}
function projectOnSeg(p: [number, number], a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return [a[0] + t * dx, a[1] + t * dy];
}
function segLineDist(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / (Math.hypot(dx, dy) || 1);
}
function dirOf(ed: SketchEditor, l: Extract<SkEntity, { type: "line" }>): [number, number] {
  const a = (ed as any).pt(l.p1), b = (ed as any).pt(l.p2);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return [(b.x - a.x) / len, (b.y - a.y) / len];
}
export function circumcenter(a: [number, number], b: [number, number], c: [number, number]): [number, number] | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}
/** p が、中心 c で s→e へ反時計回りに進む円弧上にあるか */
export function onCcwArc(c: [number, number], s: [number, number], e: [number, number], p: [number, number]) {
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const as = Math.atan2(s[1] - c[1], s[0] - c[0]);
  return norm(Math.atan2(p[1] - c[1], p[0] - c[0]) - as) < norm(Math.atan2(e[1] - c[1], e[0] - c[0]) - as);
}
export function fmt(v: number) {
  return (Math.round(v * 1000) / 1000).toString();
}
/** 画面に出す寸法の値：小数第 2 位まで（それより下は四捨五入。40.00 は 40 と出す） */
export function fmtDim(v: number) {
  const r = Math.round(v * 100) / 100;
  return (Object.is(r, -0) ? 0 : r).toString();
}
/** 入力欄の式で使える変数（アプリが「変数と式」の値を渡す） */
let exprVars: (name: string) => number | undefined = () => undefined;
export function setExprVariables(fn: (name: string) => number | undefined) {
  exprVars = fn;
}
/** 入力欄の数式（四則演算・括弧・関数・変数）を計算する。計算できなければ null */
/** 長さとして受け付ける範囲（mm） */
export const MAX_LEN = 100000;
export const MIN_LEN = 0.001;

export function evalExpr(s: string): number | null {
  try {
    return evaluate(s, exprVars);
  } catch {
    return null;
  }
}

function dot3(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** 点 p と、a・b を通る直線との距離 */
function distToLine(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / (Math.hypot(dx, dy) || 1);
}
