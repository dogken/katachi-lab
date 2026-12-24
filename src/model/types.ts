// ドキュメント（パラメトリックモデル）のデータ定義。
// すべてプレーンな JSON で表現できるようにし、保存・Undo・Worker 転送を簡単にする。

export type Vec3 = [number, number, number];

/** スケッチ平面。原点平面か、平面フェースから作った任意平面。 */
export interface PlaneDef {
  /** 表示名 (例: "XY平面", "面<3>") */
  label: string;
  origin: Vec3;
  xDir: Vec3;
  normal: Vec3;
}

// ---- スケッチ ----
export interface SkPoint {
  id: string;
  x: number;
  y: number;
}
export interface SkLine {
  id: string;
  type: "line";
  p1: string;
  p2: string;
  construction?: boolean;
}
export interface SkCircle {
  id: string;
  type: "circle";
  c: string;
  r: number;
  construction?: boolean;
}
/** 円弧：中心 c、始点 p1 から終点 p2 へ反時計回り */
export interface SkArc {
  id: string;
  type: "arc";
  c: string;
  p1: string;
  p2: string;
  construction?: boolean;
}
/** スプライン（自由曲線）：通過点 pts をなめらかにつなぐ */
export interface SkSpline {
  id: string;
  type: "spline";
  pts: string[];
  construction?: boolean;
  /** 数式曲線なら、その式（点は式から計算して固定する） */
  eq?: EqCurve;
}
/** 数式曲線：xy は y = f(x)（x が t0〜t1）、param は x = f(t), y = g(t)（t が t0〜t1） */
export interface EqCurve {
  mode: "xy" | "param";
  /** param のときの x の式 */
  x: string;
  /** y の式 */
  y: string;
  /** 範囲（式も書ける） */
  t0: string;
  t1: string;
  /** 点の数 */
  n: number;
}
/** 文字：基点 p（文字列の左下＝ベースライン）から、フォントの輪郭を置く */
export interface SkText {
  id: string;
  type: "text";
  p: string;
  text: string;
  /** 文字の高さ（大文字の高さ, mm） */
  size: number;
  /** 文字の輪郭（基点からの相対座標）。フォントから作って保存しておく */
  contours: number[][];
  construction?: boolean;
}
/** 楕円：中心 c、長軸の端の点 p（中心から p までが 1 つ目の半径と向き）、もう一方の半径 r */
export interface SkEllipse {
  id: string;
  type: "ellipse";
  c: string;
  p: string;
  r: number;
  construction?: boolean;
}
export type SkEntity = SkLine | SkCircle | SkArc | SkSpline | SkText | SkEllipse;

export type ConstraintType =
  | "coincident"
  | "horizontal"
  | "vertical"
  | "parallel"
  | "perpendicular"
  | "equal"
  | "fix"
  | "tangent"
  | "concentric"
  | "midpoint"
  | "pointOnLine"
  | "pointOnCircle"
  | "symmetric" // 点・点・線：2点が線に対して対称
  // 寸法拘束
  | "distance" // 点-点 / 線の長さ
  | "hdistance"
  | "vdistance"
  | "radius"
  | "diameter"
  | "angle";

export interface SkConstraint {
  id: string;
  type: ConstraintType;
  /** 参照する点またはエンティティの id */
  refs: string[];
  /** 寸法値（mm または 度） */
  value?: number;
  /** 寸法の表示位置オフセット (スケッチ座標) */
  labelPos?: [number, number];
  /** fix 拘束の固定位置 */
  at?: [number, number];
  /** 角度寸法：2 本目の線の向きを逆にして測る（線を描いた向きによらず、鋭角の側を測るため） */
  supplement?: boolean;
}

export interface SketchData {
  points: SkPoint[];
  entities: SkEntity[];
  constraints: SkConstraint[];
}

// ---- フィーチャー ----
/** new：別のボディ、join：結合、cut：削る、intersect：重なっている部分だけ残す（共通部分） */
export type BodyOp = "new" | "join" | "cut" | "intersect";

interface FeatureBase {
  id: string;
  name: string;
  suppressed?: boolean;
}

export interface SketchFeature extends FeatureBase {
  type: "sketch";
  plane: PlaneDef;
  sketch: SketchData;
  /** 基準面から平行にずらしたスケッチ平面の、ずらした量（mm）。あれば「オフセット@スケッチ1」として変えられる（変えると平面が法線の向きに動く） */
  planeOffset?: number;
  /** 参照平面の上に描いたとき、その参照平面の id。参照平面の距離を変えると、このスケッチの平面もついてくる */
  planeRef?: string;
  /** 3D ビューでの表示。未指定なら、フィーチャーに使われていないときだけ表示 */
  show?: boolean;
}

export interface ExtrudeFeature extends FeatureBase {
  type: "extrude";
  sketchId: string;
  distance: number;
  /** normal: 平面の法線方向 / reverse: 反対 / symmetric: 両側 / through: 全貫通（カット時） */
  direction: "normal" | "reverse" | "symmetric";
  through?: boolean;
  /** 面まで：選んだ平らな面（または平面）まで伸ばす。face があれば、作り直すたびにその面を探し直す（なければ plane） */
  upTo?: { plane: PlaneDef; face?: FaceRef };
  op: BodyOp;
  /** 押し出す領域（領域の中の点。スケッチの座標）。なければ自動（外側から 1 つおきの領域） */
  regions?: [number, number][];
}

export interface RevolveFeature extends FeatureBase {
  type: "revolve";
  sketchId: string;
  /** スケッチ内の線 id（中心線推奨）。"X" / "Y" ならスケッチ座標軸 */
  axis: string;
  angle: number;
  op: BodyOp;
  /** 回転する領域（押し出しと同じ） */
  regions?: [number, number][];
}

/** エッジ参照：モデル再構築後もなるべく同じエッジを見つけられるよう幾何情報で記録 */
export interface EdgeRef {
  mid: Vec3;
  a: Vec3;
  b: Vec3;
}
export interface FaceRef {
  center: Vec3;
  normal: Vec3;
}

export interface FilletFeature extends FeatureBase {
  type: "fillet";
  edges: EdgeRef[];
  /** 面を選ぶと、その面のエッジすべてが対象になる */
  faces?: FaceRef[];
  radius: number;
}
export interface ChamferFeature extends FeatureBase {
  type: "chamfer";
  edges: EdgeRef[];
  faces?: FaceRef[];
  distance: number;
}

/** 方向・軸の参照：座標軸、または直線エッジ／円形エッジ（円の中心軸） */
/** 軸：基準の軸（origin を書くと、その点を通る平行な軸）か、モデルのエッジ（直線ならその線、円ならその中心軸） */
export type AxisRef = { kind: "axis"; axis: "X" | "Y" | "Z"; origin?: Vec3 } | { kind: "edge"; edge: EdgeRef };

export interface LinearPatternFeature extends FeatureBase {
  type: "linpattern";
  /** パターン化するフィーチャー（空ならボディ全体） */
  seeds: string[];
  dir: AxisRef;
  reverse?: boolean;
  spacing: number;
  count: number;
  dir2?: AxisRef | null;
  reverse2?: boolean;
  spacing2?: number;
  count2?: number;
}
export interface CircularPatternFeature extends FeatureBase {
  type: "circpattern";
  seeds: string[];
  axis: AxisRef;
  count: number;
  /** 全体の角度（360 なら等間隔に一周） */
  angle: number;
}
export interface MirrorFeature extends FeatureBase {
  type: "mirror";
  seeds: string[];
  plane: PlaneDef;
}
export interface LoftFeature extends FeatureBase {
  type: "loft";
  sketchIds: string[];
  ruled?: boolean;
  op: BodyOp;
}
export interface SweepFeature extends FeatureBase {
  type: "sweep";
  profileId: string;
  pathId: string;
  op: BodyOp;
}
export interface ShellFeature extends FeatureBase {
  type: "shell";
  faces: FaceRef[];
  thickness: number;
  /** 外側に厚みをつける（既定は内側：外形の大きさが変わらない） */
  outward?: boolean;
}

/** 外部ファイル（STEP）から読み込んだ形状。履歴はなく、形状そのものをファイル内に保存する */
export interface ImportFeature extends FeatureBase {
  type: "import";
  format: "step" | "stl";
  fileName: string;
  /** ファイルの中身。STEP はテキストのまま、STL は base64（バイナリのこともあるため） */
  data: string;
  op: BodyOp;
  /** STEP の中で使わないボディ（ソリッドの番号、0 から）。付属のケーブルなどを、表示・干渉・大きさ・重さから外す */
  exclude?: number[];
}

/** 穴ウィザード：規格の穴（単純・ザグリ・皿・タップ）を、面の上の点やスケッチの点に開ける */
export interface HoleFeature extends FeatureBase {
  type: "hole";
  kind: "simple" | "counterbore" | "countersink" | "tapped";
  /** "M6" などの規格サイズ、または "custom" */
  size: string;
  /** 穴径（タップ穴なら下穴径） */
  diameter: number;
  depth: number;
  through: boolean;
  cbDiameter?: number;
  cbDepth?: number;
  csDiameter?: number;
  /** 皿の角度（°） */
  csAngle?: number;
  /** 位置の指定：スケッチの点（円の中心と単独の点）を使う */
  sketchId?: string;
  /** 位置の指定：面の上でクリックした点（plane 上の 2D 座標） */
  plane?: PlaneDef;
  points?: [number, number][];
  /** 穴をあける向きを反転（既定は平面の法線と逆向き＝面から材料の中へ） */
  reverse?: boolean;
}

/** 参照平面：基準面や平らな面から、指定の距離だけ平行にずらした平面（スケッチやミラーに使う） */
export interface RefPlaneFeature extends FeatureBase {
  type: "refplane";
  base: PlaneDef;
  /** 別の参照平面を元にしたとき、その参照平面の id。元の距離を変えると、この参照平面もついてくる */
  baseRef?: string;
  offset: number;
  flip?: boolean;
}

/** 抜き勾配：選んだ面を、中立面を基準に指定の角度だけ傾ける（型から抜きやすくする） */
export interface DraftFeature extends FeatureBase {
  type: "draft";
  faces: FaceRef[];
  /** 中立面（この面と交わる位置では形が変わらない。法線が型を抜く方向） */
  neutral: PlaneDef;
  angle: number;
  reverse?: boolean;
}

/** ねじ山：円筒の面（軸＝おねじ、穴＝めねじ）にねじ山を付ける */
export interface ThreadFeature extends FeatureBase {
  type: "thread";
  faces: FaceRef[];
  /** ねじの呼び（"M6" など）。"auto" なら面の直径から決める */
  size: string;
  /** ねじ山を付ける長さ（mm）。0 なら面の全長 */
  length: number;
  /** 長さを、面の反対の端から測る */
  fromOtherEnd?: boolean;
  /** true：本物の形（山と谷）を作る（重い）。false：見た目だけ（コスメティック） */
  modeled: boolean;
}

/** 形状計算が返す、ねじ山の表示用の情報 */
export interface ThreadInfo {
  /** 軸の上の、ねじ山の始まりの点と向き */
  start: Vec3;
  dir: Vec3;
  /** 外径（呼び径）の半径と、谷（内径）の半径 */
  rMajor: number;
  rMinor: number;
  length: number;
  pitch: number;
  internal: boolean;
  modeled: boolean;
  size: string;
}

/** 分割：平面でボディを切る。片側だけ残すか、両側を別々のボディにする */
export interface SplitFeature extends FeatureBase {
  type: "split";
  plane: PlaneDef;
  /** both：両側を残す（別々のボディ）、front：平面の法線の側、back：反対側 */
  keep: "both" | "front" | "back";
}

/** 移動・コピー：できたボディ全体を、ずらす・回す・複製する（3D プリントで並べる・向きを変えるときに） */
export interface MoveFeature extends FeatureBase {
  type: "move";
  /** ずらす量（mm） */
  translate: Vec3;
  /** 回す角度（°）。X・Y・Z の軸のまわりに、この順で回す */
  rotate: Vec3;
  /** 回す中心："body" はボディの中心（外形の箱の中心）、"origin" は原点 */
  pivot: "body" | "origin";
  /** コピーを作る（元も残す）。コピーごとに、ずらす・回すを 1 回ずつ重ねる */
  copy: boolean;
  /** コピーの数（copy のとき。元は数えない） */
  count: number;
  /** 最後に、いちばん低いところを床（Y = 0）に置く */
  toFloor?: boolean;
}

/** 板金のフランジ：板の縁のエッジを曲げて、立ち上がった部分を作る */
export interface FlangeFeature extends FeatureBase {
  type: "flange";
  /** 板の縁のエッジ（複数なら同じフランジをまとめて付ける） */
  edges: EdgeRef[];
  /** 曲げのあとの、まっすぐな部分の長さ（mm） */
  length: number;
  /** 曲げる角度（°） */
  angle: number;
  /** 曲げの内側の半径（mm） */
  radius: number;
  /** K 係数（展開図の曲げ代に使う。0〜0.5） */
  kFactor?: number;
  /** 反対側（エッジのある面の裏側の向き）に曲げる */
  flip?: boolean;
}

/** リブ：スケッチの線から、ボディに届くまで薄い板（補強）を足す */
export interface RibFeature extends FeatureBase {
  type: "rib";
  sketchId: string;
  thickness: number;
  /** 肉を足す向きを反転（既定は自動：ボディに届く側） */
  flip?: boolean;
}

/** 歯車（インボリュート平歯車／はすば歯車）：平面の上に、中心を合わせて作る */
export interface GearFeature extends FeatureBase {
  type: "gear";
  /** モジュール（歯の大きさ。ピッチ円直径 = モジュール × 歯数） */
  module: number;
  teeth: number;
  /** 圧力角（°、ふつう 20） */
  pressureAngle: number;
  /** 歯幅（厚み） */
  width: number;
  /** ねじれ角（°）。0 なら平歯車、それ以外ははすば歯車 */
  helix: number;
  /** ねじれの向き（右ねじれ／左ねじれ） */
  hand?: "right" | "left";
  /** 軸穴の直径（0 なら穴なし） */
  bore: number;
  plane: PlaneDef;
  /** 平面上の中心位置 */
  center?: [number, number];
  /** 歯幅の向き：反転 */
  reverse?: boolean;
  /** 軸まわりの回転（°）。相手の歯車と歯の位置を合わせるのに使う */
  rotation?: number;
  op: BodyOp;
}

export type Feature =
  | SketchFeature
  | GearFeature
  | ImportFeature
  | HoleFeature
  | RefPlaneFeature
  | DraftFeature
  | RibFeature
  | FlangeFeature
  | SplitFeature
  | MoveFeature
  | ThreadFeature
  | ExtrudeFeature
  | RevolveFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature
  | LinearPatternFeature
  | CircularPatternFeature
  | MirrorFeature
  | LoftFeature
  | SweepFeature;
export type FeatureType = Feature["type"];

/** コンフィギュレーション：寸法などの値と、抑制するフィーチャー */
export interface Configuration {
  id: string;
  name: string;
  /** パラメーターの値（キーは configs.ts の Param.key） */
  values: Record<string, number>;
  /** このコンフィギュレーションで抑制するフィーチャーの id */
  suppressed: string[];
}

export interface CadDocument {
  version: 1;
  name: string;
  features: Feature[];
  configs?: Configuration[];
  activeConfig?: string;
  /** 変数（名前と式）。上から順に並べて表示する */
  variables?: { name: string; expr: string }[];
  /** 寸法の式：パラメーターのキー（configs.ts の Param.key）→ 式 */
  equations?: Record<string, string>;
  /** 寸法（パラメーター）に付けた名前：キー → 名前。名前を付けた寸法は、式の中で変数のように使える（Fusion のパラメータ） */
  paramNames?: Record<string, string>;
  /** パラメーターのメモ：キー（または "var:変数名"）→ 説明 */
  paramNotes?: Record<string, string>;
  /** 材料（materials.ts の id）。質量の計算に使う */
  material?: string;
  /** 名前付きビュー：保存したカメラの向き・位置・拡大率 */
  views?: NamedView[];
  /** 色（外観）：パーツ全体の色と、面ごとの色 */
  appearance?: Appearance;
  /** ツリーの目のアイコンで隠したもの："XY"・"XZ"・"YZ"（基準面）、"bodies"（ボディ）、参照平面のフィーチャー id */
  hidden?: string[];
}

/** 色（外観）。色は "#rrggbb" */
export interface Appearance {
  /** パーツ全体の色（なければ、ふつうの灰色） */
  color?: string;
  /** 面ごとの色（パーツ全体の色より優先） */
  faces?: { face: FaceRef; color: string }[];
}

/** 名前付きビュー（カメラの状態） */
export interface NamedView {
  name: string;
  /** カメラの位置・注視点・上向き */
  pos: Vec3;
  target: Vec3;
  up: Vec3;
  /** 平行投影の拡大率 */
  zoom: number;
}

// ---- カーネル結果 ----
export interface FaceInfo {
  id: number;
  type: string; // PLANE / CYLINDRE / ...
  center: Vec3;
  /** 平面の場合のみ */
  normal?: Vec3;
  /** 円筒面の場合：軸上の点・軸方向・半径 */
  axis?: { point: Vec3; dir: Vec3; r: number };
  area: number;
}
export interface EdgeInfo {
  id: number;
  type: string; // LINE / CIRCLE / ...
  a: Vec3;
  b: Vec3;
  mid: Vec3;
  length: number;
  /** 円・円弧のエッジ：中心・軸の向き・半径（エンティティ変換で使う） */
  circle?: { center: Vec3; normal: Vec3; r: number };
  /** 直線・円以外のエッジ：曲線上の点（エンティティ変換でスプラインにする） */
  samples?: Vec3[];
}
export interface MeshResult {
  vertices: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  faceGroups: { start: number; count: number; faceId: number }[];
  lines: Float32Array;
  edgeGroups: { start: number; count: number; edgeId: number }[];
  faces: FaceInfo[];
  edges: EdgeInfo[];
}
export interface FeatureStatus {
  id: string;
  ok: boolean;
  message?: string;
}
export interface BuildResult {
  mesh: MeshResult | null;
  status: FeatureStatus[];
  /** ねじ山（表示用） */
  threads?: ThreadInfo[];
  volume?: number;
  ms: number;
}

// ---- 計測 ----
export type MeasureRef = { kind: "face"; face: FaceRef } | { kind: "edge"; edge: EdgeRef } | { kind: "point"; point: Vec3 };
export interface MeasureResult {
  items: { label: string; value: string; term?: string }[];
  /** 最短距離の2点（表示用） */
  p1?: Vec3;
  p2?: Vec3;
}

// ---- 図面 ----
export interface DrawingView {
  name: string;
  /** SVG パス（ビュー座標、Y 上向き） */
  visible: string[];
  hidden: string[];
  /** ビューの範囲 [minX, minY, maxX, maxY] */
  box: [number, number, number, number];
  /** 寸法を付けるための情報（ビュー座標・SVG と同じ y 下向き） */
  ann?: {
    /** このビューで円に見える穴・軸（c：中心、r：半径、hole：穴なら true） */
    circles: { c: [number, number]; r: number; hole: boolean }[];
    /** 横方向（u）の位置：ビューの横軸に垂直な平らな面の位置 */
    us: number[];
    /** 縦方向（v）の位置：ビューの縦軸に垂直な平らな面の位置 */
    vs: number[];
    /** 横から見た穴・軸の中心線（線分 [u1, v1, u2, v2]） */
    axes?: [number, number, number, number][];
  };
  /** 断面図：切り口（ハッチングする閉じた輪郭。evenodd で塗る） */
  hatch?: string[];
}
/** 断面の指定：どのビューを断面にするか、切る位置（0〜1：奥行き方向の割合） */
export interface SectionSpec {
  view: "正面図" | "右側面図";
  at: number;
}
export interface DrawingResult {
  views: DrawingView[];
  size: [number, number, number];
  /** 断面図の切断線（別のビューに描く）：始点・終点・見る向き（矢印）・記号 */
  cut?: { view: string; a: [number, number]; b: [number, number]; arrow: [number, number]; label: string };
}
