// ステップ式チュートリアル。各ステップの check() がアプリの状態を見て、自動で次へ進む。
import type { CadDocument, ExtrudeFeature, Feature, SketchFeature } from "../model/types";
import { findLoops } from "../sketch/profiles";

export interface TutCtx {
  doc: CadDocument;
  mode: "model" | "sketch" | "assembly";
  sketchTool: string | null;
  sketchStatus: "under" | "full" | "over" | null;
  /** 編集中のスケッチ */
  sketch: SketchFeature | null;
  /** 開いているフィーチャーコマンド */
  command: string | null;
  viewSelectionKinds: string[];
  /** 計測パネルを開いているか */
  measuring: boolean;
  /** 計測で2つ選んで結果が出たか */
  measuredPair: boolean;
  /** 図面を開いたことがあるか（このセッション） */
  drawingOpened: boolean;
  /** アセンブリの状態 */
  asm: { open: boolean; components: string[]; mates: string[] } | null;
}

export interface TutStep {
  title: string;
  /** [[用語id]] または [[用語id|表示テキスト]] で用語辞典へリンク */
  body: string;
  why?: string;
  /** 強調表示する要素（CSS セレクタ） */
  highlight?: string;
  check: (c: TutCtx) => boolean;
}

export interface Tutorial {
  id: string;
  title: string;
  summary: string;
  minutes: number;
  level: "入門" | "基礎" | "応用";
  learn: string[];
  steps: TutStep[];
}

const feats = (c: TutCtx, t: Feature["type"]) => c.doc.features.filter((f) => f.type === t && !f.suppressed);
const lastSketch = (c: TutCtx) => feats(c, "sketch").slice(-1)[0] as SketchFeature | undefined;
const sk = (c: TutCtx) => c.sketch ?? lastSketch(c) ?? null;
const ents = (c: TutCtx, type: string) => (sk(c)?.sketch.entities ?? []).filter((e) => e.type === type && !e.construction);
/** 行き止まりの端点（他の線や円弧に触れていない線の端）がないか。T字につながる端点はOK */
const noDangling = (f: SketchFeature) => {
  const P = new Map(f.sketch.points.map((p) => [p.id, p]));
  const ents = f.sketch.entities.filter((e) => !e.construction);
  const onEntity = (x: number, y: number, self: string) =>
    ents.some((e) => {
      if (e.id === self) return false;
      if (e.type === "line") {
        const a = P.get(e.p1)!, b = P.get(e.p2)!;
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
        if (t < -1e-6 || t > 1 + 1e-6) return false;
        return Math.hypot(a.x + t * dx - x, a.y + t * dy - y) < 1e-4;
      }
      if (e.type === "text" || e.type === "ellipse") return false;
      if (e.type === "spline") return e.pts.some((id) => Math.hypot(P.get(id)!.x - x, P.get(id)!.y - y) < 1e-4);
      const c = P.get(e.c)!;
      const r = e.type === "circle" ? e.r : Math.hypot(P.get(e.p1)!.x - c.x, P.get(e.p1)!.y - c.y);
      return Math.abs(Math.hypot(x - c.x, y - c.y) - r) < 1e-4;
    });
  const ends = (e: (typeof ents)[number]) => (e.type === "circle" || e.type === "text" || e.type === "ellipse" ? [] : e.type === "spline" ? [e.pts[0], e.pts[e.pts.length - 1]] : [e.p1, e.p2]);
  return ents.every((e) => ends(e).every((id) => onEntity(P.get(id)!.x, P.get(id)!.y, e.id)));
};
const cons = (c: TutCtx, ...types: string[]) => (sk(c)?.sketch.constraints ?? []).filter((k) => types.includes(k.type));

export const TUTORIALS: Tutorial[] = [
  {
    id: "first-block",
    title: "はじめての3Dモデル：ブロックを作ろう",
    summary: "スケッチ → 寸法 → 押し出し、という CAD の基本の流れを体験します。",
    minutes: 5,
    level: "入門",
    learn: ["sketch", "rectangle", "smart-dimension", "fully-defined", "extrude"],
    steps: [
      {
        title: "スケッチを始める",
        body: "3D の形は、まず平面に描いた2Dの絵（[[sketch|スケッチ]]）から作ります。リボンの「スケッチ」ボタンを押してください。",
        why: "SOLIDWORKS でも Fusion でも、ほとんどの形は「スケッチを描いて立体にする」の繰り返しで作ります。",
        highlight: '[data-cmd="sketch"]',
        check: (c) => c.mode === "sketch" || feats(c, "sketch").length > 0,
      },
      {
        title: "描く平面を選ぶ",
        body: "スケッチを描く平面を選びます。画面の「正面（XY平面）」をクリックするか、左のツリーから「正面」を選んでください。",
        why: "[[reference-plane|基準面]]は空間に最初からある平らな面です。どの面に描くかで、立体の向きが決まります。",
        check: (c) => c.mode === "sketch",
      },
      {
        title: "矩形を描く",
        body: "「コーナー矩形」ツール（キー R）を選び、まず[[origin|原点]]（赤い点）をクリックし、次に右上のあたりをクリックします。",
        why: "原点から描き始めると、矩形の角が原点に[[coincident|一致]]拘束されます。位置が決まるので後で寸法を付けるだけで形が確定します。",
        highlight: '[data-tool="rect"]',
        check: (c) => ents(c, "line").length >= 4,
      },
      {
        title: "寸法を付ける（横幅 60 mm）",
        body: "「スマート寸法」（キー D）を選び、矩形の下の辺をクリック → 少し下の何もない所をクリック → 「60」と入力して Enter。",
        why: "形を数値で決めるのが[[dimension-constraint|寸法拘束]]です。あとで値を変えるだけで形が変わります（[[parametric|パラメトリック]]）。",
        highlight: '[data-tool="dimension"]',
        check: (c) => cons(c, "distance", "hdistance", "vdistance").length >= 1,
      },
      {
        title: "寸法を付ける（高さ 40 mm）",
        body: "同じように右の辺をクリック → 右側の何もない所をクリック → 「40」と入力。線の色が青から黒に変わったら[[fully-defined|完全定義]]です。",
        why: "青い線は「まだ動かせる（[[under-defined|未定義]]）」、黒い線は「形と位置が完全に決まっている」ことを表します。SOLIDWORKS と同じ色の考え方です。",
        check: (c) => c.sketchStatus === "full" || (cons(c, "distance", "hdistance", "vdistance").length >= 2 && c.mode === "model"),
      },
      {
        title: "スケッチを終了する",
        body: "右上の「スケッチ終了」ボタンを押します。",
        highlight: '[data-cmd="finish-sketch"]',
        check: (c) => c.mode === "model" && feats(c, "sketch").length > 0,
      },
      {
        title: "押し出して立体にする",
        body: "「押し出し」を押し、距離に 20 と入力して ✓（OK）を押します。",
        why: "[[extrude|押し出し]]は、スケッチの[[profile|プロファイル]]（閉じた輪郭）を、まっすぐ厚み方向に伸ばして立体にする機能です。",
        highlight: '[data-cmd="extrude"]',
        check: (c) => feats(c, "extrude").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "hole-cut",
    title: "穴をあけよう：押し出しカット",
    summary: "モデルの面にスケッチして、円を「全貫通」でくり抜きます。",
    minutes: 4,
    level: "入門",
    learn: ["sketch-plane", "circle", "extrude-cut", "through-all"],
    steps: [
      {
        title: "ボディを用意する",
        body: "まだボディがなければ、先に「はじめての3Dモデル」のブロックを作ってください（押し出しが1つあれば OK）。",
        check: (c) => feats(c, "extrude").length > 0 || feats(c, "revolve").length > 0,
      },
      {
        title: "面を選んでスケッチ",
        body: "ブロックの手前の面をクリックして選び（オレンジ→青になります）、「スケッチ」を押します。",
        why: "モデルの平らな面も[[sketch-plane|スケッチ平面]]として使えます。面に描くと、その面を基準に形を足したり削ったりできます。",
        highlight: '[data-cmd="sketch"]',
        check: (c) => c.mode === "sketch" && feats(c, "sketch").length >= 2,
      },
      {
        title: "円を描く",
        body: "「円」ツール（キー C）で、面の中ほどをクリックして中心を決め、もう一度クリックして半径を決めます。",
        highlight: '[data-tool="circle"]',
        check: (c) => c.mode === "sketch" && ents(c, "circle").length > 0,
      },
      {
        title: "直径を決める",
        body: "「スマート寸法」で円をクリック → 外側をクリック → 10 と入力。円には自動で直径（⌀）寸法が付きます。",
        why: "[[smart-dimension|スマート寸法]]は、選んだ物に合わせて寸法の種類（長さ・直径・半径・角度）を自動で選びます。",
        check: (c) => cons(c, "diameter", "radius").length > 0,
      },
      {
        title: "スケッチを終了",
        body: "「スケッチ終了」を押します。",
        highlight: '[data-cmd="finish-sketch"]',
        check: (c) => c.mode === "model",
      },
      {
        title: "押し出しカット（全貫通）",
        body: "「押し出しカット」を押し、「止め方」で「全貫通」を選んで ✓ を押します。",
        why: "[[extrude-cut|押し出しカット]]は押し出しの逆で、形を削ります。[[through-all|全貫通]]にすると、ボディの厚みが変わっても必ず貫通した穴になります（[[design-intent|設計意図]]を表す設定です）。",
        highlight: '[data-cmd="extrude-cut"]',
        check: (c) => feats(c, "extrude").some((f) => (f as ExtrudeFeature).op === "cut") && c.command === null,
      },
    ],
  },
  {
    id: "fillet-chamfer",
    title: "角を整えよう：フィレットと面取り",
    summary: "エッジを選んで、丸め（フィレット）と斜めカット（面取り）を付けます。",
    minutes: 3,
    level: "入門",
    learn: ["fillet", "chamfer", "edge"],
    steps: [
      {
        title: "ボディを用意する",
        body: "押し出しなどで作ったボディが必要です。",
        check: (c) => feats(c, "extrude").length > 0 || feats(c, "revolve").length > 0,
      },
      {
        title: "フィレットを開く",
        body: "「フィレット」を押します。",
        highlight: '[data-cmd="fillet"]',
        check: (c) => c.command === "fillet" || feats(c, "fillet").length > 0,
      },
      {
        title: "エッジを選ぶ",
        body: "丸めたい[[edge|エッジ]]（面と面の境目の線）をクリックします。複数選べます。半径を 3 にして ✓。",
        why: "[[fillet|フィレット]]は角を丸めます。手を切らない・応力集中を減らす・見た目をよくする、などの目的で使います。",
        check: (c) => feats(c, "fillet").length > 0 && c.command === null,
      },
      {
        title: "面取りをする",
        body: "「面取り」を押し、別のエッジを選んで距離 1 で ✓。",
        why: "[[chamfer|面取り]]は角を斜めに削ります。ボルト穴の入口や、組み立てやすくするための角によく使います。",
        highlight: '[data-cmd="chamfer"]',
        check: (c) => feats(c, "chamfer").length > 0 && c.command === null,
      },
      {
        title: "履歴を編集してみる",
        body: "左のフィーチャーツリーで「フィレット1」をダブルクリックし、半径を変えて ✓。形が作り直されます。",
        why: "これが[[history|履歴]]ベースの[[parametric|パラメトリック]]設計の強みです。後から何度でも寸法を変えられます。",
        check: (c) => c.command === "fillet",
      },
      {
        title: "編集を確定",
        body: "✓ を押して編集を確定してください。",
        check: (c) => c.command === null,
      },
    ],
  },
  {
    id: "revolve-shaft",
    title: "回転で段付きシャフトを作ろう",
    summary: "断面の半分を描いて、中心線のまわりに回転させます。",
    minutes: 6,
    level: "基礎",
    learn: ["revolve", "centerline", "construction-geometry", "line"],
    steps: [
      {
        title: "正面にスケッチ",
        body: "新しいパーツ（ファイル → 新規）で始めるのがおすすめです。「正面」を選んで「スケッチ」を押します。",
        highlight: '[data-cmd="sketch"]',
        check: (c) => c.mode === "sketch",
      },
      {
        title: "中心線を描く",
        body: "「中心線」ツールで、原点から真上（Y方向）に線を引きます。「垂直」の表示が出る位置でクリックすると垂直拘束が付きます。",
        why: "[[centerline|中心線]]は[[construction-geometry|作図線]]の一種で、形にはならず、回転の軸や対称の基準として使います。",
        highlight: '[data-tool="centerline"]',
        check: (c) => (sk(c)?.sketch.entities ?? []).some((e) => e.type === "line" && e.construction),
      },
      {
        title: "断面の半分を描く",
        body: "「線」ツールで、中心線の右側に段付きの輪郭（例: 幅10→高さ30→幅を6に減らす→…）を描き、始点に戻って閉じます。中心線の上に1辺が乗るようにしましょう。",
        why: "回転体は「断面の半分」を描くだけで作れます。輪郭が軸をまたぐと作れないので注意。",
        highlight: '[data-tool="line"]',
        check: (c) => ents(c, "line").length >= 4,
      },
      {
        title: "スケッチ終了",
        body: "「スケッチ終了」を押します。",
        highlight: '[data-cmd="finish-sketch"]',
        check: (c) => c.mode === "model",
      },
      {
        title: "回転",
        body: "「回転」を押し、回転軸に中心線を選んで、角度 360° のまま ✓。",
        why: "[[revolve|回転]]は旋盤で削るような丸い部品（シャフト、プーリー、ノブなど）を作るのに向いています。",
        highlight: '[data-cmd="revolve"]',
        check: (c) => feats(c, "revolve").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "constraints",
    title: "拘束を理解しよう：青い線と黒い線",
    summary: "幾何拘束と寸法拘束で、スケッチを「完全定義」にする練習です。",
    minutes: 6,
    level: "基礎",
    learn: ["geometric-constraint", "degrees-of-freedom", "horizontal", "parallel", "fully-defined", "over-defined"],
    steps: [
      {
        title: "スケッチを開始",
        body: "どれかの平面を選んで「スケッチ」を押します。",
        highlight: '[data-cmd="sketch"]',
        check: (c) => c.mode === "sketch",
      },
      {
        title: "ゆがんだ四角形を描く",
        body: "「線」ツールで、わざと少し斜めになるように4本の線を描いて閉じます（水平・垂直の表示が出ない位置でクリック）。",
        highlight: '[data-tool="line"]',
        check: (c) => ents(c, "line").length >= 4,
      },
      {
        title: "ドラッグして動かしてみる",
        body: "Esc で選択ツールに戻り、線や点をドラッグしてみてください。青い線は自由に動きます。下のステータスバーに「自由度」が表示されています。",
        why: "[[degrees-of-freedom|自由度]]は「あといくつ決めれば形が確定するか」の数です。点1つは X と Y の2自由度を持ちます。",
        check: (c) => c.sketchTool === "select",
      },
      {
        title: "水平拘束を付ける",
        body: "下の辺をクリックして選択し、リボンの「水平」を押します。辺が水平になり、━ のアイコンが付きます。",
        why: "[[geometric-constraint|幾何拘束]]は「水平」「平行」など、形の関係を決めるルールです。数値ではなく関係を決めます。",
        highlight: '[data-con="horizontal"]',
        check: (c) => cons(c, "horizontal").length > 0,
      },
      {
        title: "平行拘束を付ける",
        body: "上の辺と下の辺を Shift を押しながらクリックして2本選び、「平行」を押します。",
        highlight: '[data-con="parallel"]',
        check: (c) => cons(c, "parallel").length > 0,
      },
      {
        title: "完全定義にする",
        body: "残りを、拘束（垂直・一致など）と寸法で決めて、ステータスバーが「完全定義」（黒）になるまで続けましょう。左下の角を原点に一致させるのがコツです。",
        why: "[[fully-defined|完全定義]]のスケッチは、後で寸法を変えても意図しない形に崩れません。実務では完全定義にするのが基本です。",
        check: (c) => c.sketchStatus === "full",
      },
      {
        title: "過剰定義を体験する",
        body: "わざと、すでに決まっている辺にもう1つ寸法を付けてみてください。「過剰定義」の警告が出て、追加が取り消されます。",
        why: "[[over-defined|過剰定義]]は同じことを2回決めている、または矛盾している状態です。SOLIDWORKS では赤や黄色で表示されます。",
        check: (c) => c.sketchStatus === "full",
      },
    ],
  },
  {
    id: "shell-box",
    title: "シェルで箱を作ろう",
    summary: "中身の詰まったブロックを、薄い壁の箱にくり抜きます。",
    minutes: 3,
    level: "基礎",
    learn: ["shell", "wall-thickness", "face"],
    steps: [
      {
        title: "ブロックを用意",
        body: "押し出しで作ったブロックが必要です。",
        check: (c) => feats(c, "extrude").length > 0,
      },
      {
        title: "シェルを開く",
        body: "「シェル」を押します。",
        highlight: '[data-cmd="shell"]',
        check: (c) => c.command === "shell" || feats(c, "shell").length > 0,
      },
      {
        title: "開口面を選ぶ",
        body: "取り除く[[face|面]]（箱の口になる面）をクリックし、厚みを 2 にして ✓。",
        why: "[[shell|シェル]]はケースやカバーなど、樹脂部品でよく使います。[[wall-thickness|肉厚]]を均一にすると、成形時のヒケや反りを防げます。",
        check: (c) => feats(c, "shell").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "patterns",
    title: "穴をならべよう：直線パターンと円形パターン",
    summary: "1つ作った穴を、等間隔にコピーします。元の穴を変えるとコピーも全部変わります。",
    minutes: 6,
    level: "基礎",
    learn: ["linear-pattern", "circular-pattern", "seed-feature", "instance", "pattern-axis"],
    steps: [
      {
        title: "穴のあるモデルを用意",
        body: "ファイル → 「サンプルを開く」で取り付けブラケットを開きます（穴＝押し出しカットがあれば何でもOK）。",
        check: (c) => feats(c, "extrude").some((f) => (f as ExtrudeFeature).op === "cut"),
      },
      {
        title: "直線パターン",
        body: "左のツリーで「取り付け穴」をクリックして選び（これがパターンの元＝[[seed-feature|シードフィーチャー]]）、「直線パターン」を押します。方向 X、「方向1を反転」をオン、間隔 15、個数 2 にして ✓。",
        why: "[[linear-pattern|直線パターン]]でできたコピーを[[instance|インスタンス]]と呼びます。穴を1つずつ描くより速く、元の穴の直径を変えると全部そろって変わります。",
        highlight: '[data-cmd="linpattern"]',
        check: (c) => feats(c, "linpattern").length > 0 && c.command === null,
      },
      {
        title: "元の穴を変えてみる",
        body: "ツリーの「スケッチ3」（穴のスケッチ）をダブルクリックし、⌀8 の寸法をダブルクリックして 6 に変え、スケッチを終了します。パターンの穴も全部 ⌀6 になります。",
        why: "これがパターンの一番の利点です。[[design-intent|設計意図]]（「同じ穴を等間隔に並べる」）をモデルに残せます。",
        check: (c) => c.mode === "model" && feats(c, "sketch").some((s) => (s as SketchFeature).sketch.constraints.some((k) => k.type === "diameter" && k.value !== 8)),
      },
      {
        title: "円形パターン",
        body: "ツリーで穴を選んで「円形パターン」を押し、回転軸を Y、個数 4 で ✓。軸のまわりに等間隔にコピーされます（「エッジ」を選べば、穴の円形エッジ＝中心軸のまわりにも並べられます）。",
        why: "[[circular-pattern|円形パターン]]はフランジのボルト穴やギアの歯など、円周上に並ぶ形に使います。[[pattern-axis|回転軸]]は座標軸のほか、直線エッジや円形エッジも使えます。",
        highlight: '[data-cmd="circpattern"]',
        check: (c) => feats(c, "circpattern").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "mirror",
    title: "左右対称を作ろう：ミラー",
    summary: "片側だけモデリングして、もう片側はミラーでコピーします。",
    minutes: 3,
    level: "基礎",
    learn: ["mirror", "mirror-plane", "symmetric"],
    steps: [
      {
        title: "モデルを用意",
        body: "サンプルの取り付けブラケット（壁が左側にだけある）を開きます。",
        check: (c) => feats(c, "extrude").length >= 2,
      },
      {
        title: "壁を選んでミラー",
        body: "ツリーで「壁の押し出し」を選び、「ミラー」を押します。ミラー平面は「右側面」（YZ平面＝左右の真ん中）のまま ✓。",
        why: "[[mirror-plane|ミラー平面]]に対して鏡に映したようにコピーします。左右対称の部品は、半分だけ作ってミラーすると、変更も片側だけで済みます。",
        highlight: '[data-cmd="mirror"]',
        check: (c) => feats(c, "mirror").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "trim",
    title: "スケッチを整えよう：トリム",
    summary: "はみ出した線をトリムで切り取り、きれいな輪郭にします。",
    minutes: 4,
    level: "基礎",
    learn: ["trim", "power-trim", "intersection-point", "closed-loop"],
    steps: [
      {
        title: "スケッチを開始",
        body: "「正面」を選んで「スケッチ」を押します。",
        highlight: '[data-cmd="sketch"]',
        check: (c) => c.mode === "sketch",
      },
      {
        title: "矩形と、はみ出す線を描く",
        body: "矩形を描き、その矩形を上下に突き抜ける縦線を「線」ツールで1本描きます（ダブルクリックで線を終了）。",
        check: (c) => c.mode === "sketch" && ents(c, "line").length >= 5,
      },
      {
        title: "はみ出しをトリム",
        body: "「編集」タブの「トリム」（キー T）を選び、矩形の外にはみ出した線の部分を上下ともクリックします。",
        why: "[[trim|トリム]]は、クリックした部分を両隣の[[intersection-point|交点]]まで切り取ります。はみ出しが残っていても輪郭は見つけられますが、不要な線を残さないのがきれいなスケッチのコツです。",
        highlight: '[data-tool="trim"]',
        check: (c) => !!c.sketch && c.sketchTool === "trim" && findLoops(c.sketch.sketch).length >= 2 && ents(c, "line").length >= 5 && noDangling(c.sketch),
      },
      {
        title: "閉じた輪郭を確認",
        body: "矩形の中が2つの領域に分かれて薄く塗られていれば成功です。スケッチを終了しましょう。",
        why: "薄く塗られた領域が[[closed-loop|閉じた輪郭]]＝押し出しなどに使えるプロファイルです。",
        highlight: '[data-cmd="finish-sketch"]',
        check: (c) => c.mode === "model",
      },
    ],
  },
  {
    id: "loft-sweep",
    title: "なめらかな形：ロフトとスイープ",
    summary: "2つの断面をつなぐロフトと、断面を経路に沿わせるスイープを体験します。",
    minutes: 8,
    level: "応用",
    learn: ["loft", "sweep", "section-profile"],
    steps: [
      {
        title: "1つ目の断面",
        body: "新規パーツで「平面（上）」に中心矩形（40×40くらい）を描いてスケッチを終了し、距離 30 で押し出します。",
        check: (c) => feats(c, "extrude").length >= 1 && c.command === null,
      },
      {
        title: "上面に2つ目の断面",
        body: "押し出した箱の上面をクリック →「スケッチ」で中央に円を描いて終了します。次に、ツリーの押し出しを右クリック →「抑制」します（上面の高さを借りるためだけに使いました）。",
        why: "ロフトの[[section-profile|断面]]は、平行な別々の平面に描くのが基本です。ここでは押し出しの上面を「高さ30の平面」として借りています。",
        check: (c) => feats(c, "sketch").length >= 2 && c.doc.features.some((f) => f.type === "extrude" && f.suppressed),
      },
      {
        title: "ロフト",
        body: "「ロフト」を押し、断面1・断面2に2つのスケッチが選ばれているのを確認して ✓。四角から丸へなめらかに変わる形ができます。",
        why: "[[loft|ロフト]]はボトルやダクト、ホッパーのように、断面が変わっていく形に使います。",
        highlight: '[data-cmd="loft"]',
        check: (c) => feats(c, "loft").length > 0 && c.command === null,
      },
      {
        title: "スイープのパスを描く",
        body: "新規パーツで「正面」に、原点から右へ線を引き、その先から上へ曲がる線をつなげて描き（一筆書き）、スケッチを終了します。これが[[sweep|パス]]です。",
        check: (c) => feats(c, "loft").length === 0 && feats(c, "sketch").length === 1 && c.mode === "model",
      },
      {
        title: "断面を描く",
        body: "「右側面」を選んでスケッチし、原点を中心に小さな円を描いて終了します。断面はパスの始点にあり、パスに垂直な面に描くのがポイントです。",
        check: (c) => feats(c, "loft").length === 0 && feats(c, "sketch").length >= 2 && c.mode === "model",
      },
      {
        title: "スイープ",
        body: "「スイープ」を押し、断面＝円のスケッチ、パス＝線のスケッチになっているのを確認して ✓。パイプのような形ができます。",
        why: "[[sweep|スイープ]]は配管・ばね・ハンドルなど、同じ断面が経路に沿って続く形に使います。",
        highlight: '[data-cmd="sweep"]',
        check: (c) => feats(c, "sweep").length > 0 && c.command === null,
      },
    ],
  },
  {
    id: "measure-drawing",
    title: "測って、図面にしよう",
    summary: "計測ツールで寸法を確かめ、第三角法の図面を作って印刷します。",
    minutes: 4,
    level: "入門",
    learn: ["measure", "mass-properties", "drawing", "third-angle-projection", "hidden-line", "title-block"],
    steps: [
      {
        title: "モデルを用意",
        body: "サンプルなど、ボディのあるモデルを開きます。",
        check: (c) => feats(c, "extrude").length > 0 || feats(c, "revolve").length > 0,
      },
      {
        title: "計測を開く",
        body: "リボンの「検査」タブを開いて、「計測」を押します（コマンドは種類ごとにタブで分かれています）。",
        highlight: '[data-cmd="measure"]',
        check: (c) => c.measuring || c.measuredPair,
      },
      {
        title: "2つの面の距離を測る",
        body: "2つの面を順にクリックします（例：ベースの上面と、壁の内側の面）。最短距離や角度が表示されます。",
        why: "[[measure|計測]]は、モデルが意図どおりの寸法になっているかの確認に使います。寸法を「変える」のではなく「調べる」だけの機能です。",
        check: (c) => c.measuredPair,
      },
      {
        title: "図面を作る",
        body: "Esc で計測を閉じ、「図面・組立」タブの「図面」を押します。正面図・平面図・右側面図・等角図が自動で並びます。「印刷 / PDF」で A3 に印刷できます。",
        why: "日本の機械製図（JIS）は[[third-angle-projection|第三角法]]が標準で、正面図の上に平面図、右に右側面図を置きます。破線は[[hidden-line|かくれ線]]、右下は[[title-block|表題欄]]です。",
        highlight: '[data-cmd="drawing"]',
        check: (c) => c.drawingOpened,
      },
    ],
  },
  {
    id: "assembly",
    title: "組み立てよう：アセンブリと合致",
    summary: "ブラケットの穴にピンを差し込みます。部品どうしの位置関係を「合致」で決めます。",
    minutes: 5,
    level: "基礎",
    learn: ["assembly", "component", "mate", "concentric", "coincident"],
    steps: [
      {
        title: "アセンブリを開く",
        body: "リボンの「図面・組立」タブを開いて、「アセンブリ」を押します。",
        why: "[[assembly|アセンブリ]]は、別々に作った部品（パーツ）を組み合わせたものです。SOLIDWORKS ではアセンブリファイル、Fusion では1つのデザインの中のコンポーネントとして扱います。",
        highlight: '[data-cmd="assembly"]',
        check: (c) => !!c.asm?.open,
      },
      {
        title: "ブラケットを挿入",
        body: "「サンプル部品」→「取り付けブラケット」を選びます。最初に入れた部品は「固定」になります。",
        why: "最初の[[component|コンポーネント]]を固定（グラウンド）して、ほかの部品をそれに合わせていくのが基本です。",
        highlight: '[data-cmd="insert-sample"]',
        check: (c) => !!c.asm && c.asm.components.includes("取り付けブラケット"),
      },
      {
        title: "ピンを挿入",
        body: "もう一度「サンプル部品」→「段付きピン」を選びます。ピンはブラケットの横に置かれます。",
        highlight: '[data-cmd="insert-sample"]',
        check: (c) => !!c.asm && c.asm.components.includes("段付きピン"),
      },
      {
        title: "一致合致：ピンの頭を座面に乗せる",
        body: "「一致」を押し、ブラケットのベース上面をクリック → ビューキューブの「下」で下から見て、ピンの頭の裏側（軸の付け根の平らな面）をクリックします。ピンの頭の裏がベース上面の高さにそろいます。",
        why: "[[mate|合致]]を組み合わせて、部品の動ける方向（自由度）を減らしていきます。一致合致だけでは、面に沿って横にずらせる自由が残っています。",
        highlight: '[data-cmd="mate-coincident"]',
        check: (c) => !!c.asm && c.asm.mates.includes("coincident"),
      },
      {
        title: "同心合致：ピンを穴の軸に合わせる",
        body: "ホーム（等角）ビューに戻し、「同心」を押して、ブラケットの穴の内側の面 → ピンの軸の外周面 の順にクリックします。ピンが穴に差し込まれます。",
        why: "[[concentric|同心]]合致は、円筒の軸どうしを一直線にそろえます。穴とピン・軸と軸受など、回転する部品の組み立ての基本です。一致＋同心で、ピンは軸まわりの回転以外は動かなくなります。",
        highlight: '[data-cmd="mate-concentric"]',
        check: (c) => !!c.asm && c.asm.mates.includes("concentric"),
      },
    ],
  },
];

export function isTutorialDone(id: string): boolean {
  try {
    return JSON.parse(localStorage.getItem("tutorials-done") ?? "[]").includes(id);
  } catch {
    return false;
  }
}
export function markTutorialDone(id: string) {
  try {
    const s = new Set<string>(JSON.parse(localStorage.getItem("tutorials-done") ?? "[]"));
    s.add(id);
    localStorage.setItem("tutorials-done", JSON.stringify([...s]));
  } catch {
    /* ignore */
  }
}
