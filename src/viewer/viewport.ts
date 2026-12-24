// 3D ビューポート：表示・カメラ操作・選択（ピッキング）
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { Appearance, EdgeInfo, FaceInfo, MeshResult, PlaneDef, ThreadInfo, Vec3 } from "../model/types";
import { color, onThemeChange, themeVersion } from "../ui/theme";
import { STD_PLANES } from "../sketch/ops";

export type PickKind = "face" | "edge" | "plane";
export type Pick =
  | { kind: "face"; face: FaceInfo; point: Vec3; comp?: string }
  | { kind: "edge"; edge: EdgeInfo; point: Vec3; comp?: string }
  /** plane：基準面なら "XY" などのキー、参照平面ならフィーチャー id。def が平面の定義 */
  | { kind: "plane"; plane: string; def: PlaneDef; point: Vec3 };

/** アセンブリ表示用のコンポーネント */
export interface ViewComponent {
  id: string;
  mesh: MeshResult;
  /** 部品の色（パーツに付けた色） */
  appearance?: Appearance;
  pos: Vec3;
  rot: [number, number, number, number];
}

/** 印刷チェックの結果 */
export interface PrintCheckResult {
  /** オーバーハングの面積（mm²） */
  overhangArea: number;
  /** 床に接している面積（mm²） */
  bedArea: number;
  thinFound: boolean;
  /** 調べた三角形のうち、薄い壁だったものの割合 */
  thinRatio: number;
  /** 小さい穴の数 */
  smallHoles: number;
  height: number;
  /** 外形の大きさ（X・Y・Z、mm） */
  size: [number, number, number];
  /** 床に置いたときの外形の広さ（X × Z、mm²） */
  footprint: number;
}

export type ViewName = "front" | "back" | "top" | "bottom" | "right" | "left" | "iso";

export const VIEW_DIRS: Record<ViewName, { dir: Vec3; up: Vec3; label: string }> = {
  front: { dir: [0, 0, 1], up: [0, 1, 0], label: "正面" },
  back: { dir: [0, 0, -1], up: [0, 1, 0], label: "背面" },
  top: { dir: [0, 1, 0], up: [0, 0, -1], label: "平面（上）" },
  bottom: { dir: [0, -1, 0], up: [0, 0, 1], label: "底面" },
  right: { dir: [1, 0, 0], up: [0, 1, 0], label: "右側面" },
  left: { dir: [-1, 0, 0], up: [0, 1, 0], label: "左側面" },
  iso: { dir: [1, 1, 1], up: [0, 1, 0], label: "等角" },
};

const tv = (v: Vec3) => new THREE.Vector3(...v);

export class Viewport {
  readonly el: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly labelRenderer: CSS2DRenderer;
  readonly scene = new THREE.Scene();
  camera: THREE.OrthographicCamera | THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  private persp: THREE.PerspectiveCamera;
  controls: OrbitControls;
  private raycaster = new THREE.Raycaster();

  /** モデル（面・エッジ） */
  private modelGroup = new THREE.Group();
  private faceMeshes: THREE.Mesh[] = [];
  private edgeLines: THREE.LineSegments[] = [];
  private planeGroup = new THREE.Group();
  private planeMeshes = new Map<string, THREE.Mesh>();
  /** スケッチ・プレビューなど外部モジュールが描くレイヤー */
  readonly overlay = new THREE.Group();
  readonly preview = new THREE.Group();
  private axes = new THREE.Group();
  /** 選択・ハイライト中のエッジを太線で描くレイヤー */
  private edgeHi = new THREE.Group();
  /** パーツの色（外観）と、色ごとの面の材質 */
  private partAppearance: Appearance | undefined;
  private colorMats = new Map<string, THREE.MeshStandardMaterial>();
  /** 3D 画面の床の方眼（XZ 平面、Y = 0） */
  private floorGroup = new THREE.Group();
  private floorOn = true;
  private floorSuppressed = false;
  private floor = { step: 0, bounds: [0, 0, 0, 0] as number[], theme: "" };
  private fatMats = {
    hover: new LineMaterial({ color: 0xff8a00, linewidth: 4, depthTest: false, transparent: true }),
    sel: new LineMaterial({ color: 0x3080ff, linewidth: 4, depthTest: false, transparent: true }),
  };

  private mats = {
    face: new THREE.MeshStandardMaterial({ color: 0xb0b8c8, metalness: 0.15, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide }),
    /** 「ほかを選択」で隠れた面を指したとき：手前の面を透かして見せる */
    faceXray: new THREE.MeshBasicMaterial({ color: 0xff8a00, transparent: true, opacity: 0.55, depthTest: false, side: THREE.DoubleSide }),
    faceHover: new THREE.MeshStandardMaterial({ color: 0xffa040, metalness: 0.1, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide }),
    faceSel: new THREE.MeshStandardMaterial({ color: 0x3080ff, metalness: 0.1, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide }),
    faceFeat: new THREE.MeshStandardMaterial({ color: 0x40c0a0, metalness: 0.1, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide }),
    edge: new THREE.LineBasicMaterial({ color: 0x202020 }),
    edgeHover: new THREE.LineBasicMaterial({ color: 0xff8000, linewidth: 2 }),
    edgeSel: new THREE.LineBasicMaterial({ color: 0x2070ff, linewidth: 2 }),
    plane: new THREE.MeshBasicMaterial({ color: 0x6080c0, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }),
    planeHover: new THREE.MeshBasicMaterial({ color: 0xff9030, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false }),
    planeSel: new THREE.MeshBasicMaterial({ color: 0x3080ff, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }),
  };

  /** 選択できる種類 */
  pickable = new Set<PickKind>(["face", "edge", "plane"]);
  hovered: Pick | null = null;
  selection: Pick[] = [];
  onPick: (p: Pick | null, ev: PointerEvent) => void = () => {};
  /** 右クリック（ドラッグせずに離したとき）。p はその位置の要素 */
  onContext: (p: Pick | null, ev: PointerEvent) => void = () => {};
  /** ツリーで選んだフィーチャーが作った面（強調表示） */
  private featureFaces = new Set<number>();
  onHover: (p: Pick | null) => void = () => {};
  /** 左ボタン（タッチパッドのクリック）を動かさずに長押ししたとき */
  onLongPress: (ev: { clientX: number; clientY: number }) => void = () => {};
  private longTimer = 0;
  private hoverXray = false;
  /** スケッチモード等でポインタ操作を横取りする */
  pointerHandler: {
    down?: (ev: PointerEvent) => boolean;
    /** false を返したら「処理しなかった」：ふだんどおりマウスの下を強調する */
    move?: (ev: PointerEvent) => void | boolean;
    /** true なら、down が false を返したクリックは、ふだんどおり onPick に渡す（アセンブリのドラッグ） */
    passClicks?: boolean;
    up?: (ev: PointerEvent) => void;
    dbl?: (ev: MouseEvent) => void;
  } | null = null;

  private needsRender = true;
  private viewCube: ViewCube;
  private modelRadius = 50;
  private downAt: { x: number; y: number } | null = null;
  private rightDownAt: { x: number; y: number } | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    // 断面表示：材料ごとに指定した平面で切る
    this.renderer.localClippingEnabled = true;
    el.appendChild(this.renderer.domElement);
    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = "label-layer";
    el.appendChild(this.labelRenderer.domElement);

    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
    this.camera = this.ortho;
    this.camera.position.set(150, 120, 150);
    this.camera.up.set(0, 1, 0);
    this.ortho.zoom = 3;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.configureControls();

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8090a0, 1.6));
    const dl = new THREE.DirectionalLight(0xffffff, 1.4);
    dl.position.set(0.5, 1, 0.8);
    this.camera.add(dl);
    this.scene.add(this.camera);
    this.scene.add(this.floorGroup, this.modelGroup, this.planeGroup, this.overlay, this.preview, this.axes, this.edgeHi);
    this.buildPlanes();
    this.buildAxes();

    this.viewCube = new ViewCube(el, (v) => this.setView(v));

    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    this.bindPointer();
    onThemeChange(() => this.applyTheme());
    this.applyTheme();
    this.controls.addEventListener("change", () => this.requestRender());
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.controls.enabled) this.controls.update();
      if (this.needsRender) {
        this.needsRender = false;
        this.render();
      }
    };
    loop();
  }

  private configureControls() {
    const c = this.controls;
    // SolidWorks 風：中ボタンドラッグで回転、右ドラッグ（または Shift+中）で移動、ホイールでズーム
    c.mouseButtons = { LEFT: null as any, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
    c.enableDamping = false;
    c.zoomToCursor = true;
    c.screenSpacePanning = true;
    c.rotateSpeed = 0.9;
  }

  /** ホイールを手前に回したときに拡大する（マウスのホイールだけ。ピンチ・2本指は変えない） */
  wheelInvert = false;

  /**
   * マウス操作の型。OrbitControls は「回転」のボタンを Ctrl/Shift 付きで押すと移動、
   * 「移動」のボタンを Ctrl/Shift 付きで押すと回転になるので、それを使って各 CAD の操作に合わせる
   */
  setNavPreset(p: "katachi" | "solidworks" | "fusion" | "blender" | "onshape") {
    const M = THREE.MOUSE;
    const map = {
      katachi: { MIDDLE: M.ROTATE, RIGHT: M.PAN },
      solidworks: { MIDDLE: M.ROTATE, RIGHT: null },
      fusion: { MIDDLE: M.PAN, RIGHT: null },
      blender: { MIDDLE: M.ROTATE, RIGHT: null },
      onshape: { MIDDLE: M.PAN, RIGHT: M.ROTATE },
    }[p];
    this.controls.mouseButtons = { LEFT: null as any, MIDDLE: map.MIDDLE, RIGHT: map.RIGHT as any };
    this.navPreset = p;
  }
  navPreset = "katachi";

  /** Alt + 左ドラッグでも回転できるようにする（ノート PC 向け） */
  private altOrbit = false;

  private applyTheme() {
    const bg = new THREE.Color(color("surfaceContainerLowest") || "#ffffff");
    this.renderer.setClearColor(bg);
    const dark = document.documentElement.dataset.theme === "dark";
    this.mats.face.color.set(dark ? 0x8d97a8 : 0xc3cad6);
    this.mats.edge.color.set(dark ? 0xd8dde6 : 0x1d2330);
    this.mats.faceSel.color.set(color("primary") || "#3080ff");
    this.mats.edgeSel.color.set(color("primary") || "#3080ff");
    this.mats.planeSel.color.set(color("primary") || "#3080ff");
    this.fatMats.sel.color.set(color("primary") || "#3080ff");
    this.mats.plane.color.set(color("tertiary") || "#6080c0");
    // フィーチャーの強調はテーマの主色を淡くした色（選択の濃い色と区別する）
    const pc = new THREE.Color(color("primary") || "#3080ff");
    this.mats.faceFeat.color.copy(pc).lerp(new THREE.Color(0xffffff), dark ? 0.25 : 0.35);
    this.mats.faceFeat.emissive.copy(pc).multiplyScalar(0.45);
    // 切り口のハッチング：淡い地に斜線
    {
      const cv = this.hatchTex.image as HTMLCanvasElement;
      const g = cv.getContext("2d")!;
      g.fillStyle = color("tertiaryContainer") || "#ffd8cc";
      g.fillRect(0, 0, 64, 64);
      g.strokeStyle = color("onTertiaryContainer") || "#5a1a10";
      g.lineWidth = 5;
      g.beginPath();
      for (const o of [-64, 0, 64]) {
        g.moveTo(o, 64);
        g.lineTo(o + 64, 0);
      }
      g.stroke();
      this.hatchTex.needsUpdate = true;
    }
    this.viewCube.applyTheme();
    this.redrawSketches();
    this.requestRender();
  }

  requestRender() {
    this.needsRender = true;
  }

  private resize() {
    // 録画中は、決まった大きさのまま（画面の大きさが変わっても動画の大きさは変えない）
    if (this.capture) return;
    const w = this.el.clientWidth || 1;
    const h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
    this.fatMats.hover.resolution.set(w, h);
    this.fatMats.sel.resolution.set(w, h);
    for (const m of this.sketchMats ?? []) m.resolution.set(w, h);
    const a = w / h;
    this.ortho.left = -100 * a;
    this.ortho.right = 100 * a;
    this.ortho.top = 100;
    this.ortho.bottom = -100;
    this.ortho.updateProjectionMatrix();
    this.persp.aspect = a;
    this.persp.updateProjectionMatrix();
    this.requestRender();
  }

  /** 床の方眼を出すか（表示の設定） */
  setFloorGrid(on: boolean) {
    this.floorOn = on;
    this.updateFloorGrid();
    this.requestRender();
  }
  get floorGridShown() {
    return this.floorGroup.visible && this.floorGroup.children.length > 0;
  }
  /** スケッチ中はスケッチの方眼を出すので、床の方眼は隠す */
  setFloorGridSuppressed(v: boolean) {
    this.floorSuppressed = v;
    this.updateFloorGrid();
    this.requestRender();
  }

  private clearFloor() {
    for (const o of [...this.floorGroup.children]) {
      this.floorGroup.remove(o);
      (o as THREE.LineSegments).geometry.dispose();
      ((o as THREE.LineSegments).material as THREE.Material).dispose();
    }
    this.floor = { step: 0, bounds: [0, 0, 0, 0], theme: "" };
  }

  /** 床の方眼を描き直す（目の大きさが変わったとき、見えている範囲が描いた範囲から出たときだけ） */
  private updateFloorGrid() {
    const show = this.floorOn && !this.floorSuppressed;
    this.floorGroup.visible = show;
    if (!show) return;
    const wpp = this.worldPerPixel();
    if (!(wpp > 0) || !isFinite(wpp)) return;
    // 目の大きさ：画面で 15 px 以上になる 1・2・5 × 10ⁿ（mm）
    const want = wpp * 15;
    const e = Math.pow(10, Math.floor(Math.log10(want)));
    let step = 10 * e;
    for (const k of [1, 2, 5, 10]) if (k * e >= want) { step = k * e; break; }
    // 見えている範囲：注視点の真下（Y = 0）を中心に、画面の大きさの 1.5 倍
    const t = this.controls.target;
    const w = this.renderer.domElement.clientWidth || 1, h = this.renderer.domElement.clientHeight || 1;
    const half = Math.max(w, h) * wpp * 0.75;
    const b = [t.x - half, t.z - half, t.x + half, t.z + half];
    // 色が変わったら描き直す（ダーク・ライト、テーマの色）
    const theme = String(themeVersion());
    const [x0, z0, x1, z1] = this.floor.bounds;
    const inside = b[0] >= x0 && b[1] >= z0 && b[2] <= x1 && b[3] <= z1;
    if (step === this.floor.step && inside && theme === this.floor.theme && this.floorGroup.children.length) return;
    this.clearFloor();
    const major = step * (String(step).replace(/[0.]/g, "")[0] === "5" ? 2 : 5);
    const gx0 = Math.floor((b[0] - half) / major) * major, gx1 = Math.ceil((b[2] + half) / major) * major;
    const gz0 = Math.floor((b[1] - half) / major) * major, gz1 = Math.ceil((b[3] + half) / major) * major;
    if ((gx1 - gx0) / step > 800 || (gz1 - gz0) / step > 800) return;
    const minor: number[] = [], maj: number[] = [], axisX: number[] = [], axisZ: number[] = [];
    const isMajor = (v: number) => Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const isZero = (v: number) => Math.abs(v) < step * 1e-6;
    for (let x = gx0; x <= gx1 + step / 2; x += step) (isZero(x) ? axisZ : isMajor(x) ? maj : minor).push(x, 0, gz0, x, 0, gz1);
    for (let z = gz0; z <= gz1 + step / 2; z += step) (isZero(z) ? axisX : isMajor(z) ? maj : minor).push(gx0, 0, z, gx1, 0, z);
    // 不透明の色で、モデルより先に描く（モデルがあるところは、モデルで隠れる）
    const bg = new THREE.Color(color("surfaceContainerLowest") || "#ffffff");
    const ink = new THREE.Color(color("outline") || "#808080");
    const red = new THREE.Color("#e05050"), blue = new THREE.Color("#4070e0");
    for (const [segs, c] of [
      [minor, bg.clone().lerp(ink, 0.16)],
      [maj, bg.clone().lerp(ink, 0.34)],
      [axisX, bg.clone().lerp(red, 0.55)],
      [axisZ, bg.clone().lerp(blue, 0.55)],
    ] as const) {
      if (!segs.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: c, depthTest: false, depthWrite: false }));
      l.renderOrder = -10;
      l.raycast = () => {};
      this.floorGroup.add(l);
    }
    this.floor = { step, bounds: [gx0, gz0, gx1, gz1], theme };
  }

  private render() {
    this.updateFloorGrid();
    this.applyStyle();
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
    this.viewCube.sync(this.camera);
    this.el.dispatchEvent(new CustomEvent("rendered"));
  }

  /** いま表示しているモデルのエッジ（パーツのみ。スケッチで、エッジに合わせて描くときに使う） */
  modelEdges(): EdgeInfo[] {
    return this.edgeLines.filter((l) => l.userData.edge && l.userData.comp == null).map((l) => l.userData.edge as EdgeInfo);
  }

  /** いまの 3D 画面の写真（PNG、画面と同じ大きさ） */
  screenshotBlob(): Promise<Blob | null> {
    this.render();
    return new Promise((res) => this.renderer.domElement.toBlob((b) => res(b), "image/png"));
  }

  /** いまの 3D 画面を、小さな絵（data URL）にする。w×h に収まるよう、中央を切り取る */
  thumbnail(w = 240, h = 160): string | null {
    try {
      this.render();
      const src = this.renderer.domElement;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d");
      if (!g || !src.width || !src.height) return null;
      const k = Math.max(w / src.width, h / src.height);
      const sw = w / k, sh = h / k;
      g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, w, h);
      return c.toDataURL("image/webp", 0.75);
    } catch {
      return null;
    }
  }

  // ---- 原点・基準面 ----
  private buildPlanes() {
    // 3 つの基準面は、原点を 1 つの角として共有する四角にする（箱の角のように、+X・+Y・+Z の側に並ぶ）
    const size = 40;
    for (const key of ["XY", "XZ", "YZ"] as const) {
      const def = STD_PLANES[key];
      const geo = new THREE.PlaneGeometry(size, size);
      const m = new THREE.Mesh(geo, this.mats.plane);
      orientToPlane(m, def);
      // 面の中にある 2 つの座標軸の、プラスの向きへ半分ずつずらす
      const off = [0, 1, 2].map((k) => (Math.abs(def.normal[k]) > 0.5 ? 0 : size / 2));
      m.position.set(def.origin[0] + off[0], def.origin[1] + off[1], def.origin[2] + off[2]);
      m.userData = { plane: key, def };
      // 枠線
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x7088b0, transparent: true, opacity: 0.6 }));
      m.add(border);
      this.planeGroup.add(m);
      this.planeMeshes.set(key, m);
    }
  }
  private buildAxes() {
    const L = 20;
    const mk = (d: Vec3, c: number) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), tv(d).multiplyScalar(L)]);
      return new THREE.Line(g, new THREE.LineBasicMaterial({ color: c, depthTest: false, transparent: true }));
    };
    this.axes.add(mk([1, 0, 0], 0xe53935), mk([0, 1, 0], 0x43a047), mk([0, 0, 1], 0x1e88e5));
    this.axes.renderOrder = 10;
  }
  /** 参照平面（フィーチャー）を表示する。基準面と同じように選べる */
  setRefPlanes(list: { id: string; def: PlaneDef }[]) {
    for (const [k, m] of [...this.planeMeshes]) {
      if (k === "XY" || k === "XZ" || k === "YZ") continue;
      this.planeGroup.remove(m);
      m.geometry.dispose();
      this.planeMeshes.delete(k);
    }
    const size = Math.max(40, this.modelRadius * 1.4);
    for (const r of list) {
      const geo = new THREE.PlaneGeometry(size, size);
      const m = new THREE.Mesh(geo, this.mats.plane);
      orientToPlane(m, r.def);
      m.userData = { plane: r.id, def: r.def };
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x7088b0, transparent: true, opacity: 0.6 }));
      m.add(border);
      this.planeGroup.add(m);
      this.planeMeshes.set(r.id, m);
    }
    this.refreshHighlight();
  }

  setPlanesVisible(v: boolean) {
    this.planeGroup.visible = v;
    this.requestRender();
  }
  /** 基準面を 1 枚ずつ隠す（ツリーの目のアイコン）。隠した面は選べない */
  setHiddenPlanes(keys: Iterable<string>) {
    const hidden = new Set(keys);
    for (const [k, m] of this.planeMeshes) if (k === "XY" || k === "XZ" || k === "YZ") m.visible = !hidden.has(k);
    this.requestRender();
  }
  private visiblePlanes() {
    return [...this.planeMeshes.values()].filter((m) => m.visible);
  }
  /** ボディを隠す（ツリーの目のアイコン） */
  private bodiesHidden = false;
  private modelShown = true;
  setBodiesHidden(v: boolean) {
    this.bodiesHidden = v;
    this.modelGroup.visible = this.modelShown && !v;
    this.requestRender();
  }

  // ---- 表示スタイル・座標軸・ビューキューブ ----
  displayStyle: "shaded-edges" | "shaded" | "wireframe" = "shaded-edges";
  setDisplayStyle(s: "shaded-edges" | "shaded" | "wireframe") {
    this.displayStyle = s;
    this.requestRender();
  }
  /**
   * 表示スタイルを、面とエッジの見える・見えないに当てはめる（描くたびに呼ぶ）。
   * ワイヤーフレームでも、選んでいる面・マウスの下の面は見せる（何を選んだか分かるように）。
   * シェーディングだけでも、選んでいるエッジは見せる
   */
  private applyStyle() {
    const s = this.displayStyle;
    for (const m of this.faceMeshes) m.visible = s !== "wireframe" || !this.isBaseMat(m.material);
    for (const l of this.edgeLines) l.visible = s !== "shaded" || l.material !== this.mats.edge;
  }
  setAxesVisible(v: boolean) {
    this.axes.visible = v;
    this.requestRender();
  }
  get axesVisible() {
    return this.axes.visible;
  }
  setViewCubeVisible(v: boolean) {
    this.viewCube.setVisible(v);
  }
  get planesVisible() {
    return this.planeGroup.visible;
  }
  /** クリックできるモデルの面があるか（ボディが無い・隠しているときは false） */
  get hasModelFaces() {
    return this.faceMeshes.length > 0 && this.modelGroup.visible;
  }

  // ---- 色（外観） ----
  /** 面の色：面ごとの色 → パーツ全体の色 → なし（ふつうの灰色） */
  private colorOf(face: FaceInfo | undefined, ap: Appearance | undefined): string | undefined {
    if (!ap) return undefined;
    if (face && ap.faces?.length) {
      const hit = ap.faces.find((x) => {
        if (dist(x.face.center, face.center) > 0.01) return false;
        const a = x.face.normal, b = face.normal;
        if (a && b && Math.hypot(...a) > 0.5) return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0.99;
        return true;
      });
      if (hit) return hit.color;
    }
    return ap.color;
  }
  private colorMat(c: string) {
    let m = this.colorMats.get(c);
    if (!m) {
      m = this.mats.face.clone();
      m.color.set(c);
      this.colorMats.set(c, m);
    }
    return m;
  }
  /** 面のふだんの材質（色を付けていれば、その色） */
  private baseMat(m: THREE.Mesh): THREE.Material {
    const c = m.userData.color as string | undefined;
    return c ? this.colorMat(c) : this.mats.face;
  }
  private isBaseMat(mat: THREE.Material | THREE.Material[]) {
    return mat === this.mats.face || [...this.colorMats.values()].includes(mat as THREE.MeshStandardMaterial);
  }
  /** パーツの色を変える（形は作り直さない） */
  setAppearance(a: Appearance | undefined) {
    this.partAppearance = a;
    for (const m of this.faceMeshes) if (!m.userData.comp) m.userData.color = this.colorOf(m.userData.face, a);
    this.refreshHighlight();
  }
  /** 面の色（テスト・表示の確かめ用） */
  faceColorAt(center: Vec3): string | null {
    const m = this.faceMeshes.find((x) => !x.userData.comp && x.userData.face && dist(x.userData.face.center, center) < 1e-3);
    return m ? ((m.userData.color as string | undefined) ?? null) : null;
  }

  // ---- 印刷チェック ----
  private printGroup = new THREE.Group();
  /**
   * 3D プリンターで印刷するときに困りそうなところを調べて、色で示す（パーツのみ。上は Y＝画面の上）。
   * - オーバーハング：下を向いていて、垂直から overhang°より寝ている面（床に接している面は除く）
   * - 薄い壁：面から内側へ wall mm 以内に、反対側の面がある
   * - 小さい穴：直径 hole mm より小さい、円筒の穴（内側の面）
   */
  printCheck(o: { overhang: number; wall: number; hole: number; show: { overhang: boolean; wall: boolean; hole: boolean } }): PrintCheckResult | null {
    this.clearPrintCheck();
    const meshes = this.faceMeshes.filter((m) => !m.userData.comp);
    if (!meshes.length) return null;
    this.modelGroup.updateMatrixWorld(true);
    // 床（いちばん低いところ）
    let minY = Infinity, maxY = -Infinity;
    const box = new THREE.Box3();
    for (const m of meshes) box.expandByObject(m);
    minY = box.min.y;
    maxY = box.max.y;
    const sinLim = Math.sin(((90 - o.overhang) * Math.PI) / 180);
    const over: number[] = [], thin: number[] = [], small: number[] = [];
    let overArea = 0, bedArea = 0, thinCount = 0, triCount = 0;
    const holes = new Set<number>();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), ctr = new THREE.Vector3();
    const ray = new THREE.Raycaster();
    // 薄い壁は、三角形が多いと時間がかかるので、最大 6000 本だけ調べる
    let total = 0;
    for (const m of meshes) total += (m.geometry.getIndex()?.count ?? 0) / 3;
    const stride = Math.max(1, Math.ceil(total / 6000));
    let k = 0;
    const push = (arr: number[]) => arr.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (const m of meshes) {
      const face = m.userData.face as FaceInfo | undefined;
      const pos = m.geometry.getAttribute("position");
      const idx = m.geometry.getIndex();
      if (!idx) continue;
      // 小さい穴：円筒の面で、法線が軸の側を向いている（内側の面）
      let isSmallHole = false;
      if (face?.axis && 2 * face.axis.r < o.hole) {
        const p0 = new THREE.Vector3().fromBufferAttribute(pos, idx.getX(0));
        const nrm = m.geometry.getAttribute("normal");
        const n0 = new THREE.Vector3().fromBufferAttribute(nrm, idx.getX(0));
        const ax = tv(face.axis.dir).normalize();
        const rel = p0.clone().sub(tv(face.axis.point));
        const radial = rel.sub(ax.clone().multiplyScalar(rel.dot(ax)));
        if (radial.dot(n0) < 0) {
          isSmallHole = true;
          holes.add(face.id);
        }
      }
      for (let i = 0; i + 2 < idx.count; i += 3) {
        a.fromBufferAttribute(pos, idx.getX(i)).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(pos, idx.getX(i + 1)).applyMatrix4(m.matrixWorld);
        c.fromBufferAttribute(pos, idx.getX(i + 2)).applyMatrix4(m.matrixWorld);
        n.copy(c).sub(b).cross(a.clone().sub(b));
        const area = n.length() / 2;
        if (area < 1e-12) continue;
        n.normalize();
        // 三角形の向き（法線）は、面の頂点の法線にそろえる
        const vn = new THREE.Vector3().fromBufferAttribute(m.geometry.getAttribute("normal"), idx.getX(i));
        if (vn.dot(n) < 0) n.negate();
        triCount++;
        ctr.copy(a).add(b).add(c).divideScalar(3);
        const onBed = ctr.y < minY + 0.05 && n.y < -0.98;
        if (onBed) bedArea += area;
        else if (-n.y > sinLim) {
          overArea += area;
          push(over);
        }
        if (isSmallHole) push(small);
        if (k++ % stride === 0) {
          ray.set(ctr.clone().addScaledVector(n, -1e-4), n.clone().negate());
          ray.far = o.wall;
          const hit = ray.intersectObjects(meshes, false).find((h) => h.distance > 1e-3);
          if (hit) {
            thinCount++;
            push(thin);
          }
        }
      }
    }
    const add = (arr: number[], col: number, order: number) => {
      if (!arr.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.75, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 - order, depthWrite: false }));
      mesh.renderOrder = 5 + order;
      mesh.raycast = () => {};
      this.printGroup.add(mesh);
    };
    if (o.show.overhang) add(over, 0xff5722, 0);
    if (o.show.wall) add(thin, 0xd500f9, 1);
    if (o.show.hole) add(small, 0x2979ff, 2);
    if (!this.printGroup.parent) this.overlay.add(this.printGroup);
    this.requestRender();
    return { overhangArea: overArea, bedArea, thinRatio: thinCount / Math.max(1, Math.ceil(triCount / stride)), thinFound: thinCount > 0, smallHoles: holes.size, height: maxY - minY, size: [box.max.x - box.min.x, maxY - minY, box.max.z - box.min.z], footprint: (box.max.x - box.min.x) * (box.max.z - box.min.z) };
  }
  /** いま表示しているパーツの外形の箱（なければ null） */
  modelBounds(): { min: Vec3; max: Vec3 } | null {
    const b = new THREE.Box3();
    for (const m of this.faceMeshes) if (!m.userData.comp) b.expandByObject(m);
    return b.isEmpty() ? null : { min: b.min.toArray() as Vec3, max: b.max.toArray() as Vec3 };
  }
  clearPrintCheck() {
    for (const o of [...this.printGroup.children]) {
      this.printGroup.remove(o);
      (o as THREE.Mesh).geometry.dispose();
      ((o as THREE.Mesh).material as THREE.Material).dispose();
    }
    this.requestRender();
  }

  // ---- モデル ----
  setMesh(m: MeshResult | null) {
    this.clearModel();
    if (m) this.addMeshObjects(m, this.modelGroup);
    this.afterModelChange();
  }

  /** アセンブリ：複数の部品をそれぞれの位置・向きで表示 */
  private asmOv = new THREE.Group();
  /** アセンブリの重ね表示：干渉している部分（赤）と、分解図の移動線（点線） */
  setAsmOverlay(o: { meshes: { vertices: number[]; triangles: number[] }[]; lines: number[] } | null) {
    for (const ch of [...this.asmOv.children]) {
      this.asmOv.remove(ch);
      (ch as THREE.Mesh).geometry?.dispose();
    }
    if (!this.asmOv.parent) this.overlay.add(this.asmOv);
    for (const m of o?.meshes ?? []) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(m.vertices, 3));
      g.setIndex(m.triangles);
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xe53935, transparent: true, opacity: 0.8, depthTest: false, side: THREE.DoubleSide }));
      mesh.renderOrder = 50;
      this.asmOv.add(mesh);
    }
    if (o?.lines.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(o.lines, 3));
      const l = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color: 0x607d8b, dashSize: 3, gapSize: 2 }));
      l.computeLineDistances();
      this.asmOv.add(l);
    }
    this.requestRender();
  }

  setComponents(list: ViewComponent[]) {
    this.clearModel();
    for (const c of list) {
      const g = new THREE.Group();
      g.position.set(...c.pos);
      g.quaternion.set(...c.rot);
      g.userData = { comp: c.id };
      this.modelGroup.add(g);
      this.addMeshObjects(c.mesh, g, c.id, c.appearance);
    }
    this.modelGroup.updateMatrixWorld(true);
    this.afterModelChange();
  }

  /** 写真用の一時的な見た目（部品を隠す・半透明にする・この部品に合わせる）。null で元に戻す */
  private look: { focus: Set<string> | null } | null = null;
  private ghostMat: THREE.MeshStandardMaterial | null = null;
  setComponentLook(opts: { hide?: string[]; ghost?: string[]; focus?: string[] } | null) {
    // まず元に戻す
    for (const g of this.modelGroup.children) {
      g.visible = true;
      g.traverse((o) => {
        if (o.userData.lookMat) {
          (o as THREE.Mesh).material = o.userData.lookMat;
          delete o.userData.lookMat;
        }
      });
    }
    this.look = null;
    if (opts) {
      const hide = new Set(opts.hide ?? []), ghost = new Set(opts.ghost ?? []);
      this.ghostMat ??= new THREE.MeshStandardMaterial({ color: 0x9aa6b8, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide });
      for (const g of this.modelGroup.children) {
        const id = g.userData.comp;
        if (hide.has(id)) g.visible = false;
        else if (ghost.has(id))
          for (const m of this.faceMeshes)
            if (m.userData.comp === id && m.parent === g) {
              m.userData.lookMat = m.material;
              m.material = this.ghostMat;
            }
      }
      this.look = { focus: opts.focus?.length ? new Set(opts.focus) : null };
    }
    this.requestRender();
  }

  /** 部品の位置・向きだけを変える（形は作り直さない。モーションのアニメーション用） */
  setComponentPoses(poses: { id: string; pos: Vec3; rot: [number, number, number, number] }[]) {
    const byId = new Map(poses.map((p) => [p.id, p]));
    for (const g of this.modelGroup.children) {
      const p = byId.get(g.userData.comp);
      if (!p) continue;
      g.position.set(...p.pos);
      g.quaternion.set(...p.rot);
    }
    this.modelGroup.updateMatrixWorld(true);
    this.requestRender();
  }

  /** 表示中の部品の位置・向き（分解図のときは、離した位置） */
  componentPose(id: string): { pos: Vec3; rot: [number, number, number, number] } | null {
    const g = this.modelGroup.children.find((o) => o.userData.comp === id);
    if (!g) return null;
    return { pos: g.position.toArray() as Vec3, rot: g.quaternion.toArray() as [number, number, number, number] };
  }

  /** 選んだ平らな面の法線（ワールド座標。アセンブリの部品なら、部品の向きで回す） */
  worldNormal(p: Pick): Vec3 | null {
    if (p.kind !== "face" || !p.face.normal) return null;
    const n = tv(p.face.normal);
    if (p.comp) {
      const g = this.modelGroup.children.find((o) => o.userData.comp === p.comp);
      if (g) n.applyQuaternion(g.quaternion);
    }
    return n.normalize().toArray() as Vec3;
  }

  private clearModel() {
    for (const o of [...this.modelGroup.children]) {
      this.modelGroup.remove(o);
      o.traverse((x) => (x as THREE.Mesh).geometry?.dispose());
    }
    this.faceMeshes = [];
    this.edgeLines = [];
  }

  private afterModelChange() {
    const box = new THREE.Box3().setFromObject(this.modelGroup);
    if (!box.isEmpty()) this.modelRadius = Math.max(20, box.getBoundingSphere(new THREE.Sphere()).radius);
    // 以前の選択を新しいメッシュに引き継ぐ（同じ位置の要素）
    this.selection = this.selection.map((s) => this.rematch(s)).filter((s): s is Pick => !!s);
    this.hovered = null;
    // 断面表示中なら、切り口の板の大きさ・位置を合わせ直す
    if (this.sectionOn) this.setSection(this.section);
    this.refreshHighlight();
    this.el.dispatchEvent(new CustomEvent("modelchange"));
  }

  private addMeshObjects(m: MeshResult, parent: THREE.Object3D, comp?: string, ap: Appearance | undefined = comp ? undefined : this.partAppearance) {
    const faceById = new Map(m.faces.map((f) => [f.id, f]));
    for (const g of m.faceGroups) {
      const geo = new THREE.BufferGeometry();
      // 面ごとに頂点を詰め直す
      const idx = m.triangles.subarray(g.start, g.start + g.count);
      const remap = new Map<number, number>();
      const pos: number[] = [];
      const nor: number[] = [];
      const out: number[] = [];
      for (const i of idx) {
        let j = remap.get(i);
        if (j === undefined) {
          j = remap.size;
          remap.set(i, j);
          pos.push(m.vertices[i * 3], m.vertices[i * 3 + 1], m.vertices[i * 3 + 2]);
          nor.push(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
        }
        out.push(j);
      }
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
      geo.setIndex(out);
      const mesh = new THREE.Mesh(geo, this.mats.face);
      mesh.userData = { face: faceById.get(g.faceId), comp };
      mesh.userData.color = this.colorOf(mesh.userData.face, ap);
      mesh.material = this.baseMat(mesh) as THREE.MeshStandardMaterial;
      // 断面の切り口を塗るための「ステンシル」用の分身（色は書かない）。面と同じ形・同じ位置
      const back = new THREE.Mesh(geo, this.stencilBack);
      const front = new THREE.Mesh(geo, this.stencilFront);
      back.renderOrder = front.renderOrder = 1;
      back.visible = front.visible = this.sectionOn;
      back.raycast = front.raycast = () => {};
      mesh.add(back, front);
      parent.add(mesh);
      this.faceMeshes.push(mesh);
    }
    const edgeById = new Map(m.edges.map((e) => [e.id, e]));
    for (const g of m.edgeGroups) {
      const pts = m.lines.subarray(g.start * 3, (g.start + g.count) * 3);
      const segs: number[] = [];
      for (let i = 0; i + 5 < pts.length; i += 3) segs.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
      const line = new THREE.LineSegments(geo, this.mats.edge);
      line.userData = { edge: edgeById.get(g.edgeId), comp };
      parent.add(line);
      this.edgeLines.push(line);
    }
  }

  private rematch(p: Pick): Pick | null {
    if (p.kind === "plane") return p;
    if (p.kind === "face") {
      const m = this.faceMeshes.find((m) => (m.userData.comp ?? undefined) === p.comp && m.userData.face && dist(m.userData.face.center, p.face.center) < 1e-3);
      return m ? { ...p, face: m.userData.face as FaceInfo } : null;
    }
    const l = this.edgeLines.find((m) => (m.userData.comp ?? undefined) === p.comp && m.userData.edge && sameEdge(m.userData.edge, p.edge));
    return l ? { ...p, edge: l.userData.edge as EdgeInfo } : null;
  }

  // ---- 断面表示 ----
  /** 切る平面（three.js の Plane：法線・定数。n・p + 定数 ≥ 0 の側を残す） */
  private clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private sectionOn = false;
  /**
   * 切り口を塗る方法（ステンシル）：
   * 視線が、残した形の「裏面」を通るたびに +1、「表面」を通るたびに −1 する。
   * 切り口の上の点では、形の中から外へ出ていくので合計が 0 にならない → そこだけ切り口の色を塗る。
   */
  private stencilBack = new THREE.MeshBasicMaterial({ side: THREE.BackSide, colorWrite: false, depthWrite: false, depthTest: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp });
  private stencilFront = new THREE.MeshBasicMaterial({ side: THREE.FrontSide, colorWrite: false, depthWrite: false, depthTest: false, stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp });
  /** 切り口の模様（図面の断面と同じ斜線＝ハッチング）。色はテーマから */
  private hatchTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  })();
  private capMat = new THREE.MeshBasicMaterial({ map: this.hatchTex, side: THREE.DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc, stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp });
  private cap: THREE.Mesh | null = null;

  get section(): { normal: Vec3; offset: number } | null {
    if (!this.sectionOn) return null;
    const n = this.clip.normal.clone().negate();
    return { normal: n.toArray() as Vec3, offset: this.clip.constant };
  }

  /** 点が、断面表示で残している側にあるか */
  kept(p: THREE.Vector3 | Vec3): boolean {
    if (!this.sectionOn) return true;
    const v = Array.isArray(p) ? tv(p) : p;
    return this.clip.distanceToPoint(v) >= -1e-6;
  }

  /**
   * 断面表示。normal の向きに offset の位置（原点からの距離）の平面で切り、normal の側（手前）を取り除く。null で解除
   */
  setSection(s: { normal: Vec3; offset: number } | null) {
    this.sectionOn = !!s;
    if (s) {
      const n = tv(s.normal).normalize();
      // n・p ≤ offset の側を残す ⇔ (−n)・p + offset ≥ 0
      this.clip.set(n.clone().negate(), s.offset);
    }
    const planes = s ? [this.clip] : [];
    for (const m of [this.mats.face, ...this.colorMats.values(), this.mats.faceHover, this.mats.faceSel, this.mats.faceFeat, this.mats.edge, this.mats.edgeHover, this.mats.edgeSel, this.stencilBack, this.stencilFront, this.fatMats.hover, this.fatMats.sel]) {
      m.clippingPlanes = planes;
      m.needsUpdate = true;
    }
    this.modelGroup.traverse((o) => {
      if ((o as THREE.Mesh).material === this.stencilBack || (o as THREE.Mesh).material === this.stencilFront) o.visible = !!s;
    });
    // 切り口の板：モデルより十分大きい四角を、切る平面の上に置く
    if (s && !this.cap) {
      this.cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.capMat);
      this.cap.renderOrder = 1.1;
      this.cap.raycast = () => {};
      // 次の部品・次のフレームのために、ステンシルを 0 に戻しておく
      this.cap.onAfterRender = (r) => r.clearStencil();
      this.scene.add(this.cap);
    }
    if (this.cap) {
      this.cap.visible = !!s;
      if (s) {
        const n = tv(s.normal).normalize();
        const box = new THREE.Box3().setFromObject(this.modelGroup);
        const c = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
        const size = box.isEmpty() ? 100 : box.getSize(new THREE.Vector3()).length() * 2 + 10;
        // 平面上で、モデルの中心にいちばん近い点
        const at = c.clone().sub(n.clone().multiplyScalar(n.dot(c) - s.offset));
        this.cap.position.copy(at);
        this.cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        this.cap.scale.set(size, size, 1);
        // 斜線の間隔が、モデルの大きさによらず画面上でほぼ一定になるように（約 4mm ごと → 大きいモデルでは広げる）
        const pitch = Math.max(2, size / 60);
        this.hatchTex.repeat.set(size / pitch, size / pitch);
      }
    }
    this.requestRender();
  }

  // ---- ねじ山（コスメティック）の表示 ----
  private threadGroup = new THREE.Group();
  /** ねじ山を、面の上のらせんの線で表す（本物の形を作ったものは描かない） */
  setThreads(list: ThreadInfo[]) {
    for (const o of [...this.threadGroup.children]) {
      this.threadGroup.remove(o);
      (o as THREE.Line).geometry?.dispose();
    }
    if (!this.threadGroup.parent) this.overlay.add(this.threadGroup);
    const col = new THREE.Color(color("tertiary") || "#a0522d");
    for (const t of list) {
      if (t.modeled) continue;
      const d = tv(t.dir).normalize();
      const u = new THREE.Vector3(1, 0, 0);
      if (Math.abs(u.dot(d)) > 0.9) u.set(0, 1, 0);
      u.sub(d.clone().multiplyScalar(u.dot(d))).normalize();
      const w = d.clone().cross(u);
      // 面の少し外側（めねじは少し内側）に描いて、面に埋もれないようにする
      const r = t.internal ? t.rMinor * 0.985 : t.rMajor * 1.015;
      const turns = t.length / t.pitch;
      const n = Math.max(24, Math.ceil(turns * 28));
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * turns * Math.PI * 2;
        pts.push(tv(t.start).add(d.clone().multiplyScalar((i / n) * t.length)).add(u.clone().multiplyScalar(r * Math.cos(a))).add(w.clone().multiplyScalar(r * Math.sin(a))));
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: col }));
      line.raycast = () => {};
      this.threadGroup.add(line);
    }
    this.requestRender();
  }

  // ---- 重心の印 ----
  private cogGroup = new THREE.Group();
  /** 重心の印（球と、真下の床までの点線）。null で消す */
  setCogMarker(p: Vec3 | null) {
    for (const o of [...this.cogGroup.children]) {
      this.cogGroup.remove(o);
      (o as THREE.Mesh).geometry?.dispose();
    }
    if (!this.cogGroup.parent) this.overlay.add(this.cogGroup);
    if (p) {
      const box = new THREE.Box3().setFromObject(this.modelGroup);
      const size = box.isEmpty() ? 50 : box.getSize(new THREE.Vector3()).length();
      const col = new THREE.Color(color("tertiary") || "#c04030");
      // 前後の部品に隠れても見えるように、奥行きの判定をしない（いちばん手前に描く）
      const ball = new THREE.Mesh(new THREE.SphereGeometry(Math.max(1.5, size * 0.012), 20, 14), new THREE.MeshBasicMaterial({ color: col, depthTest: false, transparent: true }));
      ball.position.set(...p);
      ball.renderOrder = 60;
      ball.raycast = () => {};
      // 重心から真下（−Y）の、いちばん低い所までの線：この点が足（タイヤ）の範囲の外に出ると倒れる
      const floor = box.isEmpty() ? p[1] : box.min.y;
      const lg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...p), new THREE.Vector3(p[0], floor, p[2])]);
      const line = new THREE.Line(lg, new THREE.LineDashedMaterial({ color: col, dashSize: Math.max(1, size * 0.01), gapSize: Math.max(0.6, size * 0.006), depthTest: false, transparent: true }));
      line.computeLineDistances();
      line.renderOrder = 60;
      const r = Math.max(2, size * 0.02);
      const cross = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(p[0] - r, floor, p[2]), new THREE.Vector3(p[0] + r, floor, p[2]), new THREE.Vector3(p[0], floor, p[2] - r), new THREE.Vector3(p[0], floor, p[2] + r)]);
      const foot = new THREE.LineSegments(cross, new THREE.LineBasicMaterial({ color: col, depthTest: false, transparent: true }));
      foot.renderOrder = 60;
      this.cogGroup.add(ball, line, foot);
    }
    this.requestRender();
  }

  /** モデルの、向き n に沿った範囲（断面の位置のスライダー用） */
  extentAlong(n: Vec3): [number, number] {
    const box = new THREE.Box3().setFromObject(this.modelGroup);
    if (box.isEmpty()) return [-50, 50];
    const d = tv(n).normalize();
    let lo = Infinity, hi = -Infinity;
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const v = d.x * x + d.y * y + d.z * z;
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
    return [lo, hi];
  }

  setModelVisible(v: boolean, ghost = false) {
    this.modelShown = v;
    this.modelGroup.visible = v && !this.bodiesHidden;
    const op = ghost ? 0.25 : 1;
    for (const m of [this.mats.face, ...this.colorMats.values(), this.mats.faceHover, this.mats.faceSel, this.mats.faceFeat]) {
      m.transparent = ghost;
      m.opacity = op;
      m.depthWrite = !ghost;
    }
    this.requestRender();
  }

  // ---- フィーチャーの強調 ----
  /** ツリーで選んだフィーチャーが作った面を強調する（空で解除） */
  setFeatureFaces(ids: Iterable<number>) {
    this.featureFaces = new Set(ids);
    this.refreshHighlight();
  }
  /** 各面の上の代表点（面の中で一番大きい三角形の重心）。どのフィーチャーの面かを調べるのに使う */
  faceSamples(): { faceId: number; p: Vec3 }[] {
    const out: { faceId: number; p: Vec3 }[] = [];
    for (const m of this.faceMeshes) {
      if (m.userData.comp || !m.userData.face) continue;
      const pos = m.geometry.getAttribute("position");
      const idx = m.geometry.getIndex();
      if (!idx) continue;
      let best = -1, bp: Vec3 = [0, 0, 0];
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      for (let i = 0; i + 2 < idx.count; i += 3) {
        a.fromBufferAttribute(pos, idx.getX(i));
        b.fromBufferAttribute(pos, idx.getX(i + 1));
        c.fromBufferAttribute(pos, idx.getX(i + 2));
        const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length();
        if (area > best) (best = area), (bp = [(a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3]);
      }
      if (best > 0) out.push({ faceId: m.userData.face.id, p: bp });
    }
    return out;
  }

  // ---- スケッチの表示（スケッチ編集中以外） ----
  private sketchGroup = new THREE.Group();
  private sketchList: { id: string; plane: PlaneDef; solid: number[]; construction: number[]; highlight: boolean }[] = [];
  private sketchMats: LineMaterial[] = [];
  /** 表示するスケッチ（2D の線分と平面）。highlight はツリーで選択中 */
  setSketches(list: { id: string; plane: PlaneDef; solid: number[]; construction: number[]; highlight: boolean }[]) {
    this.sketchList = list;
    this.redrawSketches();
  }
  private redrawSketches() {
    if (!this.sketchGroup.parent) this.scene.add(this.sketchGroup);
    for (const o of [...this.sketchGroup.children]) {
      this.sketchGroup.remove(o);
      o.traverse((x) => (x as any).geometry?.dispose?.());
    }
    this.sketchMats.forEach((m) => m.dispose());
    this.sketchMats = [];
    if (!this.sketchList?.length) return this.requestRender();
    const dark = document.documentElement.dataset.theme === "dark";
    const normal = dark ? 0x9fb0c8 : 0x38506e;
    const hi = new THREE.Color(color("primary") || "#3080ff").getHex();
    const w = this.capture?.w ?? (this.el.clientWidth || 1), h = this.capture?.h ?? (this.el.clientHeight || 1);
    for (const s of this.sketchList) {
      const g = new THREE.Group();
      orientToPlane(g, s.plane);
      for (const [segs, dashed] of [[s.solid, false], [s.construction, true]] as const) {
        if (!segs.length) continue;
        const geo = new LineSegmentsGeometry().setPositions(segs);
        const mat = new LineMaterial({ color: s.highlight ? hi : normal, linewidth: s.highlight ? 3 : 1.6, dashed, dashSize: 2, gapSize: 1.5, transparent: true, depthTest: !s.highlight, opacity: s.highlight ? 1 : 0.9 });
        mat.resolution.set(w, h);
        this.sketchMats.push(mat);
        const l = new LineSegments2(geo, mat);
        if (dashed) l.computeLineDistances();
        l.renderOrder = s.highlight ? 45 : 12;
        g.add(l);
      }
      this.sketchGroup.add(g);
    }
    this.requestRender();
  }
  setSketchesVisible(v: boolean) {
    this.sketchGroup.visible = v;
    this.requestRender();
  }

  // ---- 選択 ----
  isSelected(p: Pick) {
    return this.selection.some((s) => samePick(s, p));
  }
  toggleSelect(p: Pick, additive: boolean) {
    if (!additive) {
      const was = this.isSelected(p) && this.selection.length === 1;
      this.selection = was ? [] : [p];
    } else if (this.isSelected(p)) {
      this.selection = this.selection.filter((s) => !samePick(s, p));
    } else {
      this.selection.push(p);
    }
    this.refreshHighlight();
  }
  clearSelection() {
    this.selection = [];
    this.refreshHighlight();
  }

  refreshHighlight() {
    for (const m of this.faceMeshes) {
      const p: Pick = { kind: "face", face: m.userData.face, point: [0, 0, 0], comp: m.userData.comp };
      const xr = this.hoverXray && !!this.hovered && samePick(this.hovered, p);
      m.renderOrder = xr ? 30 : 0;
      m.material = xr
        ? this.mats.faceXray
        : this.isSelected(p)
        ? this.mats.faceSel
        : this.hovered && samePick(this.hovered, p)
          ? this.mats.faceHover
          : !m.userData.comp && m.userData.face && this.featureFaces.has(m.userData.face.id)
            ? this.mats.faceFeat
            : this.baseMat(m);
    }
    for (const o of [...this.edgeHi.children]) {
      this.edgeHi.remove(o);
      (o as LineSegments2).geometry.dispose();
    }
    for (const l of this.edgeLines) {
      const p: Pick = { kind: "edge", edge: l.userData.edge, point: [0, 0, 0], comp: l.userData.comp };
      const sel = this.isSelected(p);
      const hov = !sel && !!this.hovered && samePick(this.hovered, p);
      l.material = sel ? this.mats.edgeSel : hov ? this.mats.edgeHover : this.mats.edge;
      if (sel || hov) {
        // 1px の線では見えにくいので太線を重ねる
        const g = new LineSegmentsGeometry().setPositions(Array.from(l.geometry.getAttribute("position").array as Float32Array));
        const fat = new LineSegments2(g, sel ? this.fatMats.sel : this.fatMats.hover);
        fat.renderOrder = 40;
        // アセンブリでは部品の位置・向きを反映
        l.updateWorldMatrix(true, false);
        fat.applyMatrix4(l.matrixWorld);
        this.edgeHi.add(fat);
      }
    }
    for (const [k, m] of this.planeMeshes) {
      const p: Pick = { kind: "plane", plane: k, def: m.userData.def, point: [0, 0, 0] };
      m.material = this.isSelected(p) ? this.mats.planeSel : this.hovered && samePick(this.hovered, p) ? this.mats.planeHover : this.mats.plane;
    }
    this.requestRender();
  }

  private ndc(ev: { clientX: number; clientY: number }) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }

  /** 1ピクセルあたりのワールド長 */
  worldPerPixel(): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.camera instanceof THREE.OrthographicCamera) return (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const d = this.camera.position.distanceTo(this.controls.target);
    return (2 * d * Math.tan((this.persp.fov * Math.PI) / 360)) / h;
  }

  pick(ev: { clientX: number; clientY: number }): Pick | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    this.raycaster.params.Line.threshold = this.worldPerPixel() * 6;
    const cands: { d: number; p: Pick }[] = [];
    if (this.modelGroup.visible) {
      if (this.pickable.has("edge")) {
        const hits = this.raycaster.intersectObjects(this.edgeLines, false).filter((x) => this.kept(x.point));
        if (hits[0]) cands.push({ d: hits[0].distance - this.worldPerPixel() * 4, p: { kind: "edge", edge: hits[0].object.userData.edge, point: hits[0].point.toArray() as Vec3, comp: hits[0].object.userData.comp } });
      }
      // 断面表示で切り取られている部分は選ばない
      const fh = this.raycaster.intersectObjects(this.faceMeshes, false).find((x) => this.kept(x.point));
      if (fh && this.pickable.has("face")) cands.push({ d: fh.distance, p: { kind: "face", face: fh.object.userData.face, point: fh.point.toArray() as Vec3, comp: fh.object.userData.comp } });
      // 面に隠れたエッジは選ばない
      if (fh && cands[0]?.p.kind === "edge" && cands[0].d > fh.distance + this.worldPerPixel() * 2) cands.shift();
    }
    if (this.planeGroup.visible && this.pickable.has("plane")) {
      const ph = this.raycaster.intersectObjects(this.visiblePlanes(), false)[0];
      // 基準面はモデルより後ろ扱い（モデルが無いところだけで選べる）
      if (ph) cands.push({ d: cands.length ? Infinity : ph.distance, p: { kind: "plane", plane: ph.object.userData.plane, def: ph.object.userData.def, point: ph.point.toArray() as Vec3 } });
    }
    cands.sort((a, b) => a.d - b.d);
    return cands[0]?.p ?? null;
  }

  /**
   * マウスの下にあるものを、隠れているものも含めて手前から順にすべて返す（「ほかを選択」用）。
   * 面は光線が通り抜ける面すべて、エッジはマウスの近くを通るものすべて
   */
  pickAll(ev: { clientX: number; clientY: number }): { p: Pick; d: number; hidden: boolean }[] {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    this.raycaster.params.Line.threshold = this.worldPerPixel() * 8;
    const out: { p: Pick; d: number; hidden: boolean }[] = [];
    const seen = new Set<string>();
    if (this.modelGroup.visible) {
      const faces = this.pickable.has("face") ? this.raycaster.intersectObjects(this.faceMeshes, false).filter((x) => this.kept(x.point)) : [];
      const front = faces[0]?.distance ?? Infinity;
      for (const x of faces) {
        const key = `f${x.object.userData.comp ?? ""}:${x.object.userData.face.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ p: { kind: "face", face: x.object.userData.face, point: x.point.toArray() as Vec3, comp: x.object.userData.comp }, d: x.distance, hidden: x.distance > front + 1e-6 });
      }
      if (this.pickable.has("edge"))
        for (const x of this.raycaster.intersectObjects(this.edgeLines, false).filter((y) => this.kept(y.point))) {
          const key = `e${x.object.userData.comp ?? ""}:${x.object.userData.edge.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          // エッジは面より少し手前に並べる（同じ所にある面より先に出す）
          const d = x.distance - this.worldPerPixel() * 4;
          out.push({ p: { kind: "edge", edge: x.object.userData.edge, point: x.point.toArray() as Vec3, comp: x.object.userData.comp }, d, hidden: d > front + this.worldPerPixel() * 2 });
        }
    }
    if (this.planeGroup.visible && this.pickable.has("plane"))
      for (const x of this.raycaster.intersectObjects(this.visiblePlanes(), false)) {
        const key = `p${x.object.userData.plane}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ p: { kind: "plane", plane: x.object.userData.plane, def: x.object.userData.def, point: x.point.toArray() as Vec3 }, d: x.distance + 1e6, hidden: false });
      }
    return out.sort((a, b) => a.d - b.d);
  }

  /** 一時的に強調する（「ほかを選択」の一覧でマウスを乗せたもの） */
  setHover(p: Pick | null, xray = false) {
    this.hoverXray = xray && !!p;
    this.hovered = p;
    this.refreshHighlight();
  }

  /** マウス位置から、指定平面上の 2D 座標（スケッチ座標）を求める */
  planePoint(ev: { clientX: number; clientY: number }, plane: PlaneDef): [number, number] | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const n = tv(plane.normal);
    const o = tv(plane.origin);
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, o);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(pl, hit)) {
      // 真横から見ているときなど
      return null;
    }
    const x = tv(plane.xDir);
    const y = n.clone().cross(x);
    const d = hit.sub(o);
    return [d.dot(x), d.dot(y)];
  }

  /** マウス位置の視線と、点 origin を通り法線 normal の平面との交点（ワールド座標）。ドラッグで使う */
  rayPoint(ev: { clientX: number; clientY: number }, origin: Vec3, normal: Vec3): Vec3 | null {
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(tv(normal).normalize(), tv(origin));
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(pl, hit) ? (hit.toArray() as Vec3) : null;
  }

  /** カメラの向き（画面の奥へ向かう向き） */
  viewDir(): Vec3 {
    return this.camera.getWorldDirection(new THREE.Vector3()).toArray() as Vec3;
  }

  /** ワールド座標 → 画面座標(px) */
  worldToScreen(v: Vec3): [number, number] {
    return this.toScreen(tv(v));
  }

  /** 平面上の 2D 座標 → 画面座標(px) */
  planeToScreen(p: PlaneDef, x: number, y: number): [number, number] {
    const X = tv(p.xDir), N = tv(p.normal), Y = N.clone().cross(X);
    return this.toScreen(tv(p.origin).add(X.multiplyScalar(x)).add(Y.multiplyScalar(y)));
  }

  /** 3D → 画面座標(px) */
  toScreen(p: THREE.Vector3): [number, number] {
    const v = p.clone().project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return [((v.x + 1) / 2) * r.width + r.left, ((1 - v.y) / 2) * r.height + r.top];
  }

  /** 直近のホイール操作の種類（1回のジェスチャー中は判定を固定する） */
  private wheelKind: "mouse" | "trackpad" | null = null;
  private wheelAt = 0;

  /** ホイールイベントがトラックパッドの2本指スクロールかどうか */
  static isTrackpadWheel(ev: { deltaMode: number; deltaX: number; deltaY: number }): boolean {
    if (ev.deltaMode !== 0) return false; // 行・ページ単位はマウスホイール
    // マウスホイールは縦方向だけ・1ノッチで大きく動く（Windows では 100 前後）。
    // トラックパッドは横成分があるか、細かい量で届く。
    return ev.deltaX !== 0 || Math.abs(ev.deltaY) < 50;
  }

  private pointerInside = false;
  /** スペース押下中：カーソル移動で回転・移動 */
  spaceNav = false;
  private setSpaceNav(on: boolean) {
    this.spaceNav = on;
    this.renderer.domElement.style.cursor = on ? "move" : "";
    this.onSpaceNav?.(on);
  }
  /** スペース操作の開始・終了の通知（UI のヒント表示用） */
  onSpaceNav?: (on: boolean) => void;

  /** 画面上のドラッグ量 (dx, dy) で回転（shift なら移動） */
  private navBy(dx: number, dy: number, pan: boolean) {
    const c = this.controls as any;
    const h = this.renderer.domElement.clientHeight || 1;
    if (pan) c._pan(dx, dy);
    else {
      c._rotateLeft(((2 * Math.PI * dx) / h) * c.rotateSpeed);
      c._rotateUp(((2 * Math.PI * dy) / h) * c.rotateSpeed);
    }
    this.controls.update();
    this.requestRender();
  }

  private onTrackpadWheel(ev: WheelEvent) {
    if (ev.ctrlKey || ev.metaKey) {
      this.controls.zoomSpeed = 1;
      return; // ピンチ（Ctrl 付きホイールとして届く）→ ズーム
    }
    if (!this.controls.enabled || ev.target !== this.renderer.domElement) return;
    const now = performance.now();
    if (now - this.wheelAt > 250 || !this.wheelKind) this.wheelKind = Viewport.isTrackpadWheel(ev) ? "trackpad" : "mouse";
    this.wheelAt = now;
    // マウスのホイールでズームするとき、設定で向きを逆にする（OrbitControls はこのあとで受け取る）
    this.controls.zoomSpeed = this.wheelInvert && this.wheelKind === "mouse" ? -1 : 1;
    if (this.wheelKind !== "trackpad") return;
    ev.preventDefault();
    ev.stopPropagation();
    // 指の動きと同じ向きに動かす（ドラッグ量 = スクロール量の逆）。Shift+ホイールは横に変換されることがあるので両方を使う
    this.navBy(-ev.deltaX, -ev.deltaY, ev.shiftKey);
  }

  private bindPointer() {
    const dom = this.renderer.domElement;
    // 3D 表示の上（寸法ラベル・ヒントなどの重ね表示を含む）では、ブラウザ標準の右クリックメニューを出さない
    dom.parentElement!.addEventListener("contextmenu", (e) => {
      if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault();
    });
    // トラックパッド：2本指スクロール → 回転、Shift+2本指 → 移動、ピンチ → ズーム（OrbitControls に任せる）
    // マウスホイールはこれまでどおりズーム。OrbitControls より先に受け取るため親要素のキャプチャで処理する。
    dom.parentElement!.addEventListener("wheel", (ev) => this.onTrackpadWheel(ev), { capture: true, passive: false });
    // スペースを押したままカーソルを動かす → 回転（Shift で移動）。
    // タッチパッドの2本指スクロールは、ブラウザが最初の向きに固定する（縦か横の一方しか届かない）ため、
    // 向きが固定されないカーソル移動で自由に回せるようにする。
    // 寸法ラベルなどの上を通っても途切れないよう、表示領域全体（親要素）で受け取る
    const area = dom.parentElement!;
    area.addEventListener("pointerenter", () => (this.pointerInside = true));
    area.addEventListener("pointerleave", () => (this.pointerInside = false));
    area.addEventListener(
      "pointermove",
      (ev) => {
        if (!this.spaceNav || ev.buttons !== 0) return;
        ev.stopPropagation(); // 作図ツールやハイライトには渡さない
        if (this.controls.enabled) this.navBy(ev.movementX, ev.movementY, ev.shiftKey);
      },
      { capture: true },
    );
    const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    window.addEventListener("keydown", (ev) => {
      if (ev.code !== "Space" || isTyping(ev.target)) return;
      if (!this.pointerInside && !this.spaceNav) return;
      ev.preventDefault(); // ボタンの押下やページのスクロールを防ぐ
      if (!this.spaceNav) this.setSpaceNav(true);
    });
    window.addEventListener("keyup", (ev) => {
      if (ev.code !== "Space" || !this.spaceNav) return;
      ev.preventDefault();
      this.setSpaceNav(false);
    });
    window.addEventListener("blur", () => this.spaceNav && this.setSpaceNav(false));
    dom.addEventListener("pointerdown", (ev) => {
      if (ev.button === 0 && this.leftNav) return;
      if (ev.button === 0 && ev.altKey) {
        // Alt+左ドラッグ → 回転
        this.altOrbit = true;
        this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
        return;
      }
      if (ev.button === 2) this.rightDownAt = { x: ev.clientX, y: ev.clientY };
      if (ev.button !== 0) return;
      this.downAt = { x: ev.clientX, y: ev.clientY };
      if (this.pointerHandler?.down?.(ev)) {
        dom.setPointerCapture(ev.pointerId);
        this.downAt = null;
        return;
      }
      // 長押し（動かさずに 0.6 秒）→「ほかを選択」
      clearTimeout(this.longTimer);
      const at = { clientX: ev.clientX, clientY: ev.clientY };
      this.longTimer = window.setTimeout(() => {
        if (!this.downAt || this.spaceNav) return;
        this.downAt = null; // 離したときにクリックとして選ばないように
        this.onLongPress(at);
      }, 600);
    });
    dom.addEventListener("pointermove", (ev) => {
      if (this.leftNav && ev.buttons & 1) return;
      if (this.downAt && Math.hypot(ev.clientX - this.downAt.x, ev.clientY - this.downAt.y) > 4) clearTimeout(this.longTimer);
      if (this.pointerHandler?.move && this.pointerHandler.move(ev) !== false) return;
      if (ev.buttons !== 0) return;
      const p = this.pick(ev);
      const changed = !(p === this.hovered || (p && this.hovered && samePick(p, this.hovered)));
      if (changed) {
        this.hoverXray = false;
        this.hovered = p;
        this.refreshHighlight();
        this.onHover(p);
      }
    });
    dom.addEventListener("pointerup", (ev) => {
      clearTimeout(this.longTimer);
      if (ev.button === 0 && this.leftNav) return;
      if (this.altOrbit) {
        this.altOrbit = false;
        this.controls.mouseButtons.LEFT = null as any;
        return;
      }
      if (ev.button === 2 && this.rightDownAt) {
        // 右ボタン：ドラッグなら画面の移動（OrbitControls）、動かさずに離したら右クリックメニュー
        const moved = Math.hypot(ev.clientX - this.rightDownAt.x, ev.clientY - this.rightDownAt.y) > 4;
        this.rightDownAt = null;
        if (!moved && (!this.pointerHandler || this.pointerHandler.passClicks)) this.onContext(this.pick(ev), ev);
        return;
      }
      if (this.pointerHandler?.up) this.pointerHandler.up(ev);
      if (ev.button !== 0 || !this.downAt) return;
      const moved = Math.hypot(ev.clientX - this.downAt.x, ev.clientY - this.downAt.y) > 4;
      this.downAt = null;
      if (moved || (this.pointerHandler?.down && !this.pointerHandler.passClicks)) return;
      this.onPick(this.pick(ev), ev);
    });
    dom.addEventListener("dblclick", (ev) => this.pointerHandler?.dbl?.(ev));
    dom.addEventListener("pointerleave", () => {
      if (this.hovered) {
        this.hovered = null;
        this.refreshHighlight();
        this.onHover(null);
      }
    });
  }

  // ---- カメラ ----
  // ---- 押し出しなどの「領域」を、スケッチの平面の上に塗って見せる ----
  private regionGroup = new THREE.Group();
  /** state：on＝押し出す領域、off＝押し出さない領域、hover＝マウスの下 */
  setRegionOverlay(plane: PlaneDef | null, items: { outer: [number, number][]; holes: [number, number][][]; on: boolean; hover: boolean }[] = []) {
    for (const o of [...this.regionGroup.children]) {
      this.regionGroup.remove(o);
      (o as THREE.Mesh).geometry?.dispose();
      ((o as THREE.Mesh).material as THREE.Material)?.dispose?.();
    }
    if (!this.regionGroup.parent) this.overlay.add(this.regionGroup);
    if (plane) {
      orientToPlane(this.regionGroup, plane);
      const on = new THREE.Color(color("primary") || "#3080ff");
      const off = new THREE.Color(color("outline") || "#888888");
      for (const it of items) {
        const shape = new THREE.Shape(it.outer.map(([x, y]) => new THREE.Vector2(x, y)));
        for (const h of it.holes) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
        const mat = new THREE.MeshBasicMaterial({ color: it.on ? on : off, transparent: true, opacity: it.on ? (it.hover ? 0.55 : 0.4) : it.hover ? 0.3 : 0.1, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
        const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), mat);
        m.renderOrder = 25;
        m.raycast = () => {};
        this.regionGroup.add(m);
      }
    }
    this.requestRender();
  }

  /**
   * 見ている所を、点 p を中心に k 倍に広げる（または縮める）。
   * スケッチ全体を k 倍にしたときに、画面の上での見た目の大きさと位置を変えないために使う
   */
  scaleViewAbout(p: Vec3, k: number) {
    if (!(k > 0) || !Number.isFinite(k)) return;
    const c = tv(p);
    const t = this.controls.target.clone().sub(c).multiplyScalar(k).add(c);
    const pos = this.camera.position.clone().sub(this.controls.target).multiplyScalar(this.camera === this.ortho ? 1 : k).add(t);
    this.controls.target.copy(t);
    this.camera.position.copy(pos);
    if (this.camera === this.ortho) this.ortho.zoom /= k;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  setProjection(kind: "ortho" | "persp") {
    const target = this.controls.target.clone();
    const pos = this.camera.position.clone();
    const up = this.camera.up.clone();
    const next = kind === "ortho" ? this.ortho : this.persp;
    if (next === this.camera) return;
    const wpp = this.worldPerPixel();
    const light = this.camera.children[0];
    this.camera.remove(light);
    this.scene.remove(this.camera);
    this.camera = next;
    this.camera.add(light);
    this.scene.add(this.camera);
    this.camera.position.copy(pos);
    this.camera.up.copy(up);
    if (next === this.persp) {
      // 見た目の大きさを揃える
      const h = this.renderer.domElement.clientHeight;
      const d = (wpp * h) / (2 * Math.tan((this.persp.fov * Math.PI) / 360));
      const dir = pos.clone().sub(target).normalize();
      this.camera.position.copy(target.clone().add(dir.multiplyScalar(d)));
    } else {
      this.ortho.zoom = (this.ortho.top - this.ortho.bottom) / (wpp * this.renderer.domElement.clientHeight);
    }
    this.camera.updateProjectionMatrix();
    this.controls.object = this.camera;
    this.controls.target.copy(target);
    this.controls.update();
    this.requestRender();
  }
  get projection(): "ortho" | "persp" {
    return this.camera === this.ortho ? "ortho" : "persp";
  }

  /** 指定方向から見る（アニメーション付き） */
  setView(view: ViewName | { dir: Vec3; up: Vec3 }, fit = true, extra?: Vec3[], instant = false) {
    const v = typeof view === "string" ? VIEW_DIRS[view] : view;
    const target = fit ? this.modelCenter(extra) : this.controls.target.clone();
    const r = this.modelRadius;
    const dir = tv(v.dir).normalize();
    const dist = this.camera === this.persp ? r * 3.2 : r * 4;
    const endPos = target.clone().add(dir.multiplyScalar(dist));
    const endUp = tv(v.up).normalize();
    const startPos = this.camera.position.clone();
    const startTarget = this.controls.target.clone();
    const startUp = this.camera.up.clone();
    const startZoom = this.ortho.zoom;
    const endZoom = fit ? (this.ortho.top - this.ortho.bottom) / (r * 2.6) : startZoom;
    const t0 = performance.now();
    const dur = 350;
    const step = () => {
      const t = instant ? 1 : Math.min(1, (performance.now() - t0) / dur);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      // 球面補間でカメラ位置を回す
      const a = startPos.clone().sub(startTarget);
      const b = endPos.clone().sub(target);
      const len = THREE.MathUtils.lerp(a.length(), b.length(), e);
      const q = new THREE.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize());
      const qe = new THREE.Quaternion().slerp(q, e);
      const tgt = startTarget.clone().lerp(target, e);
      this.camera.position.copy(tgt.clone().add(a.normalize().applyQuaternion(qe).multiplyScalar(len)));
      this.camera.up.copy(startUp.clone().lerp(endUp, e).normalize());
      this.ortho.zoom = THREE.MathUtils.lerp(startZoom, endZoom, e);
      this.ortho.updateProjectionMatrix();
      this.controls.target.copy(tgt);
      this.camera.lookAt(tgt);
      this.requestRender();
      if (t < 1) requestAnimationFrame(step);
      else this.controls.update();
    };
    step();
  }

  /** 平面に垂直な向きで見る（スケッチ編集用） */
  normalTo(plane: PlaneDef, extra?: Vec3[]) {
    const n = tv(plane.normal);
    const x = tv(plane.xDir);
    const up = n.clone().cross(x);
    this.setView({ dir: n.toArray() as Vec3, up: up.toArray() as Vec3 }, true, extra);
  }

  // ---- 画面下の視点ボタン（タッチパッド向け） ----
  /** 左ドラッグを、回転・移動・ズームにする（null で、ふだんの選択・作図に戻す） */
  leftNav: "rotate" | "pan" | "zoom" | null = null;
  setLeftNav(m: "rotate" | "pan" | "zoom" | null) {
    this.leftNav = m;
    const M = THREE.MOUSE;
    this.controls.mouseButtons.LEFT = (m === "rotate" ? M.ROTATE : m === "pan" ? M.PAN : m === "zoom" ? M.DOLLY : null) as any;
    this.renderer.domElement.style.cursor = m === "rotate" ? "grab" : m === "pan" ? "move" : m === "zoom" ? "zoom-in" : "";
  }

  /** 画面の中心を基準に拡大（k > 1）・縮小（k < 1） */
  zoomBy(k: number) {
    if (this.camera === this.ortho) {
      this.ortho.zoom = Math.min(1e5, Math.max(1e-4, this.ortho.zoom * k));
      this.ortho.updateProjectionMatrix();
    } else {
      const t = this.controls.target;
      const off = this.camera.position.clone().sub(t).divideScalar(k);
      this.camera.position.copy(t.clone().add(off));
    }
    this.controls.update();
    this.requestRender();
    this.el.dispatchEvent(new CustomEvent("viewchange"));
  }

  /** いまのカメラの状態（名前付きビューに保存する） */
  cameraState(): { pos: Vec3; target: Vec3; up: Vec3; zoom: number } {
    return { pos: this.camera.position.toArray() as Vec3, target: this.controls.target.toArray() as Vec3, up: this.camera.up.toArray() as Vec3, zoom: this.ortho.zoom };
  }

  /** 保存したカメラの状態へ、なめらかに動かす */
  setCameraState(s: { pos: Vec3; target: Vec3; up: Vec3; zoom: number }) {
    const p0 = this.camera.position.clone(), t0 = this.controls.target.clone(), u0 = this.camera.up.clone(), z0 = this.ortho.zoom;
    const p1 = tv(s.pos), t1 = tv(s.target), u1 = tv(s.up).normalize();
    const start = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / 350);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const tgt = t0.clone().lerp(t1, e);
      // 注視点のまわりを回るように、向きは球面補間する
      const a = p0.clone().sub(t0), b = p1.clone().sub(t1);
      const q = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(a.clone().normalize(), b.clone().normalize()), e);
      this.camera.position.copy(tgt.clone().add(a.normalize().applyQuaternion(q).multiplyScalar(THREE.MathUtils.lerp(p0.distanceTo(t0), p1.distanceTo(t1), e))));
      this.camera.up.copy(u0.clone().lerp(u1, e).normalize());
      this.ortho.zoom = THREE.MathUtils.lerp(z0, s.zoom, e);
      this.ortho.updateProjectionMatrix();
      this.controls.target.copy(tgt);
      this.camera.lookAt(tgt);
      this.requestRender();
      if (t < 1) requestAnimationFrame(step);
      else this.controls.update();
    };
    step();
  }

  fit() {
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.setView({ dir: dir.toArray() as Vec3, up: this.camera.up.toArray() as Vec3 }, true);
  }

  // ---- 録画（メイキング映像）：決まった大きさで描き、カメラを直接動かす ----
  private capture: { w: number; h: number } | null = null;
  /** 録画を始める：w×h で描く（画面の見た目の大きさは変えない）。マウスでの操作は止める */
  beginCapture(w: number, h: number) {
    this.capture = { w, h };
    this.controls.enabled = false;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    for (const m of [this.fatMats.hover, this.fatMats.sel, ...(this.sketchMats ?? [])]) m.resolution.set(w, h);
    const a = w / h;
    this.ortho.left = -100 * a;
    this.ortho.right = 100 * a;
    this.ortho.top = 100;
    this.ortho.bottom = -100;
    this.ortho.updateProjectionMatrix();
    this.persp.aspect = a;
    this.persp.updateProjectionMatrix();
  }
  /** 録画を終えて、ふだんの大きさ・操作に戻す */
  endCapture() {
    if (!this.capture) return;
    this.capture = null;
    this.controls.enabled = true;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.resize();
    this.redrawSketches();
  }
  get capturing() {
    return !!this.capture;
  }
  /** いますぐ描いて、描いた canvas を返す（録画の 1 こま） */
  renderNow(): HTMLCanvasElement {
    this.render();
    return this.renderer.domElement;
  }
  /** いま表示している形の中心と半径（録画のカメラの基準） */
  frameInfo(): { center: Vec3; radius: number } {
    const c = this.modelCenter();
    return { center: c.toArray() as Vec3, radius: this.modelRadius };
  }
  /** カメラを、中心のまわりの方位角・仰角（度）の位置へすぐ動かす（アニメーションなし） */
  orbitTo(center: Vec3, radius: number, azimuthDeg: number, elevationDeg: number) {
    const az = THREE.MathUtils.degToRad(azimuthDeg), el = THREE.MathUtils.degToRad(elevationDeg);
    const dir = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    const target = tv(center);
    // 動画は、ふだんの「全体表示」より少し寄って撮る（形が画面の高さの 6 割ほどになる）
    const dist = this.camera === this.persp ? radius * 2.6 : radius * 4;
    this.camera.position.copy(target.clone().add(dir.multiplyScalar(dist)));
    this.camera.up.set(0, 1, 0);
    this.ortho.zoom = (this.ortho.top - this.ortho.bottom) / (radius * 2.05);
    this.ortho.updateProjectionMatrix();
    this.controls.target.copy(target);
    this.camera.lookAt(target);
  }
  /** 部品の形の中心（いまの位置で。見つからなければ null） */
  componentCenter(id: string): Vec3 | null {
    const g = this.modelGroup.children.find((o) => o.userData.comp === id);
    if (!g) return null;
    const box = new THREE.Box3().setFromObject(g);
    return box.isEmpty() ? null : (box.getCenter(new THREE.Vector3()).toArray() as Vec3);
  }
  /** 部品ごとに表示・非表示（アセンブリの組み立ての録画で、まだ来ていない部品を隠す） */
  setComponentsShown(shown: (id: string) => boolean) {
    for (const g of this.modelGroup.children) if (g.userData.comp != null) g.visible = shown(g.userData.comp);
    this.requestRender();
  }

  /** 表示範囲の中心と半径（モデル＋追加の点） */
  private modelCenter(extra?: Vec3[]): THREE.Vector3 {
    let box = this.modelGroup.visible ? new THREE.Box3().setFromObject(this.modelGroup) : new THREE.Box3();
    // 写真用の見た目（部品を隠す・この部品に合わせる）のときは、見せる部品だけで合わせる
    if (this.look && this.modelGroup.visible) {
      box = new THREE.Box3();
      for (const g of this.modelGroup.children) if (g.visible && (!this.look.focus || this.look.focus.has(g.userData.comp))) box.expandByObject(g);
    }
    for (const p of extra ?? []) box.expandByPoint(tv(p));
    if (box.isEmpty()) {
      this.modelRadius = 40;
      return new THREE.Vector3();
    }
    this.modelRadius = Math.max(20, box.getBoundingSphere(new THREE.Sphere()).radius * 1.15);
    return box.getCenter(new THREE.Vector3());
  }

  /** プレビュー用の半透明メッシュ */
  setPreview(m: MeshResult | null) {
    for (const o of [...this.preview.children]) {
      this.preview.remove(o);
      (o as THREE.Mesh).geometry?.dispose();
    }
    if (m) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(m.vertices, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(m.normals, 3));
      geo.setIndex(Array.from(m.triangles));
      const mat = new THREE.MeshStandardMaterial({ color: color("primary") || "#3080ff", transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide });
      this.preview.add(new THREE.Mesh(geo, mat));
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", new THREE.Float32BufferAttribute(lineSegs(m.lines, m.edgeGroups), 3));
      this.preview.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: color("primary") || "#3080ff" })));
    }
    this.requestRender();
  }

  snapshot(): string {
    this.render();
    return this.renderer.domElement.toDataURL("image/png");
  }
}

function lineSegs(lines: Float32Array, groups: { start: number; count: number }[]) {
  const segs: number[] = [];
  for (const g of groups) {
    const pts = lines.subarray(g.start * 3, (g.start + g.count) * 3);
    for (let i = 0; i + 5 < pts.length; i += 3) segs.push(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
  }
  return segs;
}

export function samePick(a: Pick, b: Pick): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "plane") return a.plane === (b as any).plane;
  if ((a.comp ?? null) !== ((b as any).comp ?? null)) return false;
  // id は再構築で変わるため、位置（中心・中点）で比較する
  if (a.kind === "face") return !!a.face && !!(b as any).face && dist(a.face.center, (b as any).face.center) < 1e-3;
  return !!a.edge && !!(b as any).edge && sameEdge(a.edge, (b as any).edge);
}

/** エッジの同一判定：中点と両端点（向きは問わない）がすべて一致 */
export function sameEdge(x: { a: Vec3; b: Vec3; mid: Vec3 }, y: { a: Vec3; b: Vec3; mid: Vec3 }): boolean {
  const t = 1e-3;
  if (dist(x.mid, y.mid) > t) return false;
  return (dist(x.a, y.a) < t && dist(x.b, y.b) < t) || (dist(x.a, y.b) < t && dist(x.b, y.a) < t);
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export function orientToPlane(obj: THREE.Object3D, p: PlaneDef) {
  const x = tv(p.xDir).normalize();
  const z = tv(p.normal).normalize();
  const y = z.clone().cross(x);
  obj.matrixAutoUpdate = true;
  const m = new THREE.Matrix4().makeBasis(x, y, z).setPosition(tv(p.origin));
  m.decompose(obj.position, obj.quaternion, obj.scale);
}

// ---- ビューキューブ ----
class ViewCube {
  setVisible(v: boolean) {
    this.el.style.display = v ? "" : "none";
  }
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private cube: THREE.Mesh;
  private el: HTMLDivElement;
  private hover = -1;
  private mats: THREE.MeshBasicMaterial[] = [];
  private labels = ["右", "左", "上", "下", "前", "後"];
  private views: ViewName[] = ["right", "left", "top", "bottom", "front", "back"];

  constructor(parent: HTMLElement, onView: (v: ViewName) => void) {
    this.el = document.createElement("div");
    this.el.className = "view-cube";
    this.el.dataset.viewCube = "";
    this.el.title = "ビューキューブ：面をクリックするとその方向から見ます";
    parent.appendChild(this.el);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(96, 96);
    this.el.appendChild(this.renderer.domElement);
    this.mats = this.labels.map(() => new THREE.MeshBasicMaterial());
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.7, 1.7), this.mats);
    this.scene.add(this.cube);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(this.cube.geometry), new THREE.LineBasicMaterial({ color: 0x556070 }));
    this.cube.add(edges);
    const ray = new THREE.Raycaster();
    const ndc = (ev: MouseEvent) => {
      const r = this.renderer.domElement.getBoundingClientRect();
      return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    };
    this.renderer.domElement.addEventListener("pointermove", (ev) => {
      ray.setFromCamera(ndc(ev), this.camera);
      const h = ray.intersectObject(this.cube, false)[0];
      const idx = h ? Math.floor(h.faceIndex! / 2) : -1;
      if (idx !== this.hover) {
        this.hover = idx;
        this.applyTheme();
      }
    });
    this.renderer.domElement.addEventListener("pointerleave", () => {
      this.hover = -1;
      this.applyTheme();
    });
    this.renderer.domElement.addEventListener("click", (ev) => {
      ray.setFromCamera(ndc(ev), this.camera);
      const h = ray.intersectObject(this.cube, false)[0];
      if (h) onView(this.views[Math.floor(h.faceIndex! / 2)]);
    });
    const iso = document.createElement("button");
    iso.className = "view-cube-home";
    iso.innerHTML = `<span class="material-symbols-rounded">home</span>`;
    iso.title = "等角投影ビュー（ホーム）";
    iso.onclick = () => onView("iso");
    this.el.appendChild(iso);
  }

  applyTheme() {
    const bg = color("surfaceContainerHigh") || "#e8eaf0";
    const fg = color("onSurface") || "#202020";
    const hi = color("primaryContainer") || "#c0d8ff";
    this.labels.forEach((t, i) => {
      const c = document.createElement("canvas");
      c.width = c.height = 128;
      const g = c.getContext("2d")!;
      g.fillStyle = i === this.hover ? hi : bg;
      g.fillRect(0, 0, 128, 128);
      g.fillStyle = fg;
      g.font = "bold 52px 'Noto Sans JP', 'Yu Gothic UI', sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(t, 64, 68);
      this.mats[i].map?.dispose();
      this.mats[i].map = new THREE.CanvasTexture(c);
      this.mats[i].map!.colorSpace = THREE.SRGBColorSpace;
      this.mats[i].needsUpdate = true;
    });
    this.renderer.render(this.scene, this.camera);
  }

  sync(main: THREE.Camera) {
    const dir = new THREE.Vector3(0, 0, 1).applyQuaternion(main.quaternion);
    this.camera.position.copy(dir.multiplyScalar(4));
    this.camera.up.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(main.quaternion));
    this.camera.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.camera);
  }
}
