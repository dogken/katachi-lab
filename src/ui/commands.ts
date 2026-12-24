// フィーチャーコマンド（押し出し・回転・フィレット・パターン…）のプロパティパネル
// SOLIDWORKS の PropertyManager / Fusion のダイアログに相当する。
import { allRegions, findLoops, regionAt, regionPoint, selectRegions } from "../sketch/profiles";
import type {
  ThreadFeature,
  SplitFeature,
  MoveFeature,
  Vec3,
  FlangeFeature,
  AxisRef,
  BodyOp,
  ChamferFeature,
  CircularPatternFeature,
  EdgeRef,
  ExtrudeFeature,
  FaceRef,
  Feature,
  DraftFeature,
  FilletFeature,
  GearFeature,
  HoleFeature,
  RefPlaneFeature,
  RibFeature,
  LinearPatternFeature,
  LoftFeature,
  MirrorFeature,
  PlaneDef,
  RevolveFeature,
  ShellFeature,
  SketchFeature,
  SweepFeature,
} from "../model/types";
import { evalExpr, fmt, MAX_LEN } from "../sketch/editor";
import { h, icon, numberField, segmented, selectField, switchRow, term, tip } from "./components";
import { STD_PLANES, uid } from "../sketch/ops";
import { sameEdge, type Pick } from "../viewer/viewport";
import { gearDims, gearProblem } from "../kernel/gear";
import { METRIC_THREADS } from "../model/threads";
import { HOLE_KIND_LABEL, HOLE_SPECS, holeCallout, holeDims, type HoleKind } from "../model/holes";

export type CommandKind =
  | "extrude"
  | "extrude-cut"
  | "revolve"
  | "revolve-cut"
  | "fillet"
  | "chamfer"
  | "shell"
  | "linpattern"
  | "circpattern"
  | "mirror"
  | "loft"
  | "sweep"
  | "import"
  | "hole"
  | "refplane"
  | "draft"
  | "rib"
  | "flange"
  | "split"
  | "move"
  | "thread"
  | "gear";

export const COMMAND_INFO: Record<CommandKind, { label: string; icon: string; term: string; key?: string }> = {
  extrude: { label: "押し出し", icon: "upload", term: "extrude", key: "E" },
  "extrude-cut": { label: "押し出しカット", icon: "download", term: "extrude-cut" },
  revolve: { label: "回転", icon: "360", term: "revolve" },
  "revolve-cut": { label: "回転カット", icon: "rotate_right", term: "revolve-cut" },
  loft: { label: "ロフト", icon: "change_history", term: "loft" },
  sweep: { label: "スイープ", icon: "gesture", term: "sweep" },
  fillet: { label: "フィレット", icon: "rounded_corner", term: "fillet" },
  chamfer: { label: "面取り", icon: "signal_cellular_0_bar", term: "chamfer" },
  shell: { label: "シェル", icon: "check_box_outline_blank", term: "shell" },
  linpattern: { label: "直線パターン", icon: "view_week", term: "linear-pattern" },
  circpattern: { label: "円形パターン", icon: "motion_photos_on", term: "circular-pattern" },
  mirror: { label: "ミラー", icon: "flip", term: "mirror" },
  import: { label: "インポート", icon: "input", term: "import" },
  hole: { label: "穴ウィザード", icon: "radio_button_checked", term: "hole", key: "H" },
  refplane: { label: "参照平面", icon: "layers", term: "reference-plane" },
  draft: { label: "抜き勾配", icon: "change_history", term: "draft" },
  rib: { label: "リブ", icon: "vertical_align_center", term: "rib" },
  gear: { label: "歯車", icon: "settings", term: "spur-gear" },
  flange: { label: "フランジ", icon: "turn_right", term: "flange" },
  split: { label: "分割", icon: "vertical_split", term: "split-body" },
  move: { label: "移動・コピー", icon: "open_with", term: "move-body" },
  thread: { label: "ねじ山", icon: "texture", term: "thread" },
};

/** パターン・ミラーで元にできるフィーチャー */
export const SEEDABLE = new Set<Feature["type"]>(["extrude", "revolve", "loft", "sweep", "import", "hole", "rib"]);

const HOLE_KIND_TIP: Record<HoleKind, string> = {
  simple: "まっすぐな穴です。ボルトを通す穴（通し穴）やピンの穴に使います。",
  counterbore: "穴の入り口を一段広く・深く掘った穴です。六角穴付きボルトの頭を沈めて、表面から出ないようにします。",
  countersink: "入り口を円すい形に広げた穴です。皿小ねじの頭を沈めて、表面と平らにします。",
  tapped: "ねじを切るための穴です。CAD ではねじ山は作らず、ねじを切る前の下穴をあけます。",
};

/** 0 より大きく、100 m（MAX_LEN）までの値 */
const parsePos = (s: string) => {
  const v = evalExpr(s);
  return v !== null && v > 0 && v <= MAX_LEN ? v : null;
};
const parseCount = (s: string) => {
  const v = evalExpr(s);
  return v !== null && v >= 1 && v <= 200 && Number.isInteger(v) ? v : null;
};

export interface CommandHost {
  sketches(): SketchFeature[];
  /** このコマンドより前にあるフィーチャー */
  featuresBefore(id: string | null): Feature[];
  /** ツリーで選択中のフィーチャー */
  preferredFeature(): string | null;
  hasBody(): boolean;
  setPickMode(kinds: ("face" | "edge" | "plane")[], handler: ((p: Pick) => void) | null): void;
  setViewSelection(picks: Pick[]): void;
  preview(draft: Feature): void;
  finish(draft: Feature | null, editingId: string | null): void;
  openTerm(id: string): void;
  /** 3D 画面で、スケッチの領域をクリックして選ぶ（null でやめる） */
  regionPick(cfg: { sketchId: string; pts: () => [number, number][] | undefined; toggle: (p: [number, number]) => void } | null): void;
}

/** どの選択欄に入力中か（パターンの方向や、ミラー平面など） */
type PickTarget = "edges" | "faces" | "dir" | "dir2" | "axis" | "plane" | "holepts" | "upto" | null;

export class FeatureCommand {
  el: HTMLElement;
  draft: Feature;
  private body: HTMLElement;
  private statusEl = h("div");
  private okBtns: HTMLButtonElement[] = [];
  /** 最後のプレビューで、形が作れなかったときの理由（値を変えたら、次のプレビューまで null） */
  private buildError: string | null = null;
  editingId: string | null;
  private form: HTMLElement;
  private pickTarget: PickTarget = null;

  constructor(
    public kind: CommandKind,
    private host: CommandHost,
    existing?: Feature,
    defaultName = "",
  ) {
    this.editingId = existing?.id ?? null;
    this.draft = existing ? structuredClone(existing) : this.makeDraft(defaultName);
    const info = COMMAND_INFO[kind];
    const t = term(info.term);
    this.body = h("div", { class: "pane-body" });
    this.el = h(
      "section",
      { class: "pane prop", "aria-label": info.label },
      h(
        "div",
        { class: "pane-header" },
        icon(info.icon),
        h("span", { class: "grow" }, existing ? `${existing.name} を編集` : info.label),
        tip(h("button", { class: "icon-btn small", onclick: () => this.cancel(), "data-cmd": "cancel" }, icon("close")), { title: "キャンセル", key: "Esc" }),
        tip(this.okButton(h("button", { class: "icon-btn small", onclick: () => this.ok(), "data-cmd": "ok", style: { color: "var(--md-sys-color-primary)" } }, icon("check"))), { title: "OK（確定）", key: "Enter" }),
      ),
      this.body,
    );
    if (t) {
      this.body.append(
        h(
          "details",
          { class: "explain" },
          h("summary", {}, icon("help"), `「${t.term}」とは？`),
          h(
            "div",
            { class: "explain-body" },
            h("p", { style: { margin: "0 0 6px" } }, t.short),
            h("p", { style: { margin: "0 0 6px" } }, t.body.split("\n\n")[0]),
            h("button", { class: "btn text small", style: { marginLeft: "-12px" }, onclick: () => host.openTerm(t.id) }, icon("menu_book"), "用語辞典でくわしく"),
          ),
        ),
      );
    }
    this.form = h("div");
    this.body.append(this.form, this.statusEl, h("div", { class: "prop-actions" }, h("button", { class: "btn text", onclick: () => this.cancel() }, "キャンセル"), this.okButton(h("button", { class: "btn filled", onclick: () => this.ok() }, icon("check"), "OK"))));
    // 欄の値が変わるたびに、OK を押せるかを見直す（赤い欄があれば押せない）
    this.form.addEventListener("input", () => this.updateOk());
    // 選択欄の初期フォーカス
    const d = this.draft;
    this.pickTarget = d.type === "fillet" || d.type === "chamfer" || d.type === "flange" ? "edges" : d.type === "shell" || d.type === "draft" || d.type === "thread" ? "faces" : d.type === "hole" && !d.sketchId ? "holepts" : null;
    this.renderForm();
    this.host.preview(this.draft);
  }

  private makeDraft(name: string): Feature {
    const id = uid("f");
    const sketches = this.host.sketches();
    const pref = this.host.preferredFeature();
    const prefSketch = pref && sketches.some((s) => s.id === pref) ? pref : null;
    const sk = prefSketch ?? sketches.slice(-1)[0]?.id ?? "";
    const op: BodyOp = this.kind.endsWith("cut") ? "cut" : this.host.hasBody() ? "join" : "new";
    const seeds = (() => {
      const before = this.host.featuresBefore(null).filter((f) => SEEDABLE.has(f.type) && !f.suppressed);
      if (pref && before.some((f) => f.id === pref)) return [pref];
      const last = before[before.length - 1];
      return last ? [last.id] : [];
    })();
    switch (this.kind) {
      case "extrude":
      case "extrude-cut":
        return { id, type: "extrude", name, sketchId: sk, distance: this.kind === "extrude" ? 10 : 5, direction: this.kind === "extrude-cut" ? "reverse" : "normal", op, through: false } as ExtrudeFeature;
      case "revolve":
      case "revolve-cut": {
        const s = sketches.find((x) => x.id === sk);
        const cl = s?.sketch.entities.find((e) => e.type === "line" && e.construction);
        return { id, type: "revolve", name, sketchId: sk, axis: cl?.id ?? "Y", angle: 360, op } as RevolveFeature;
      }
      case "loft":
        return { id, type: "loft", name, sketchIds: sketches.slice(-2).map((s) => s.id), op } as LoftFeature;
      case "sweep":
        return { id, type: "sweep", name, profileId: sketches.slice(-1)[0]?.id ?? "", pathId: sketches.slice(-2)[0]?.id ?? "", op } as SweepFeature;
      case "fillet":
        return { id, type: "fillet", name, edges: [], faces: [], radius: 2 } as FilletFeature;
      case "chamfer":
        return { id, type: "chamfer", name, edges: [], faces: [], distance: 1 } as ChamferFeature;
      case "shell":
        return { id, type: "shell", name, faces: [], thickness: 2 } as ShellFeature;
      case "linpattern":
        return { id, type: "linpattern", name, seeds, dir: { kind: "axis", axis: "X" }, spacing: 20, count: 3, dir2: null, spacing2: 20, count2: 2 } as LinearPatternFeature;
      case "circpattern":
        return { id, type: "circpattern", name, seeds, axis: { kind: "axis", axis: "Y" }, count: 6, angle: 360 } as CircularPatternFeature;
      case "mirror":
        return { id, type: "mirror", name, seeds, plane: STD_PLANES.YZ } as MirrorFeature;
      case "import":
        throw new Error("インポートはファイルメニューから行います。");
      case "refplane":
        return { id, type: "refplane", name, base: STD_PLANES.XZ, offset: 20 } as RefPlaneFeature;
      case "gear":
        return { id, type: "gear", name, module: 1, teeth: 20, pressureAngle: 20, width: 10, helix: 0, hand: "right", bore: 5, plane: structuredClone(STD_PLANES.XY), center: [0, 0], op: "new" } as GearFeature;
      case "draft":
        return { id, type: "draft", name, faces: [], neutral: STD_PLANES.XZ, angle: 3 } as DraftFeature;
      case "thread":
        return { id, type: "thread", name, faces: [], size: "auto", length: 0, modeled: false } as ThreadFeature;
      case "split":
        return { id, type: "split", name, plane: structuredClone(STD_PLANES.YZ), keep: "both" } as SplitFeature;
      case "move":
        return { id, type: "move", name, translate: [0, 0, 0], rotate: [0, 0, 0], pivot: "body", copy: false, count: 1, toFloor: false } as MoveFeature;
      case "flange":
        return { id, type: "flange", name, edges: [], length: 20, angle: 90, radius: 2, kFactor: 0.4 } as FlangeFeature;
      case "rib":
        return { id, type: "rib", name, sketchId: sk, thickness: 5 } as RibFeature;
      case "hole": {
        const dims = holeDims("simple", "M6")!;
        return { id, type: "hole", name, kind: "simple", size: "M6", diameter: dims.diameter, depth: 10, through: true, cbDiameter: dims.cbDiameter, cbDepth: dims.cbDepth, csDiameter: dims.csDiameter, csAngle: 90, ...(prefSketch ? { sketchId: prefSketch } : { points: [] }) } as HoleFeature;
      }
    }
  }

  /** 最後にプレビューへ渡した下書き（同じ値で Enter を押したときに、作れなかった記録を消さないため） */
  private lastDraft = "";
  private changed() {
    const j = JSON.stringify(this.draft);
    if (j !== this.lastDraft) {
      this.lastDraft = j;
      this.buildError = null;
    }
    this.updateOk();
    this.host.preview(this.draft);
  }

  private okButton(b: HTMLButtonElement) {
    this.okBtns.push(b);
    return b;
  }

  /** 赤い（正しくない）欄の理由。なければ null */
  private fieldProblem(): string | null {
    const bad = this.form.querySelector<HTMLElement>(".field.error");
    if (!bad) return null;
    const label = bad.querySelector("label")?.textContent ?? "";
    const val = bad.querySelector("input")?.value.trim() ?? "";
    if (val.startsWith("-") || val.startsWith("−")) return `「${label}」にマイナスの値は使えません。向きを逆にするときは、「方向」の「反対」を選びます。`;
    const v = evalExpr(val);
    if (v !== null && v > MAX_LEN) return `「${label}」の値が大きすぎます（${fmt(MAX_LEN)} mm＝100 m まで）。`;
    return `「${label}」の値を直してください（0 より大きい数。20/2+3 のような式や変数も使えます）。`;
  }

  /** OK ボタンを押せるかどうかと、押せない理由の表示をそろえる */
  private updateOk() {
    const prob = this.fieldProblem();
    const blocked = !!prob || !!this.buildError;
    for (const b of this.okBtns) {
      b.disabled = blocked;
      b.title = prob ? "赤い欄の値を直すと押せます" : this.buildError ? "このままでは形が作れないので、まだ確定できません" : "";
    }
    if (prob) this.setStatus(false, prob);
    else if (this.buildError) this.setStatus(false, this.buildError);
    else if (this.statusEl.querySelector("[data-reason]")) this.setStatus(true);
  }

  /** プレビューの計算結果（アプリから呼ぶ）。作れなかったときは OK を押せなくする */
  setBuildStatus(ok: boolean, msg?: string) {
    this.buildError = ok ? null : (msg ?? "この設定では形が作れませんでした。");
    this.setStatus(ok, msg);
    this.updateOk();
  }

  /** 入力欄に、どの値かの印を付ける（3D 画面のつまみから値を書き込むため） */
  /** 移動・コピーの欄 */
  private moveForm(f: HTMLElement, d: MoveFeature) {
    const anyNum = (s: string) => {
      const v = evalExpr(s);
      return v !== null && Math.abs(v) <= MAX_LEN ? v : null;
    };
    const angle = (s: string) => {
      const v = evalExpr(s);
      return v !== null && Math.abs(v) <= 360 ? v : null;
    };
    const axes = ["X", "Y", "Z"] as const;
    const row = (title: string, key: "translate" | "rotate", unit: string, parse: (s: string) => number | null) => {
      const r = h("div", { class: "xyz-row" });
      axes.forEach((a, i) => r.append(this.keyed(`${key}${a}`, numberField(a, d[key][i], unit, (v) => ((d[key] = [...d[key]] as Vec3), (d[key][i] = v), this.changed()), parse).el)));
      return [h("div", { class: "field-label" }, title), r];
    };
    f.append(...row("ずらす量（X 右・Y 上・Z 手前）", "translate", "mm", anyNum));
    f.append(...row("回す角度（軸のまわりに）", "rotate", "°", angle));
    // よく使う向きの変え方（印刷しやすい向きにする）
    const quick = (label: string, r: Vec3, text: string) =>
      tip(h("button", { class: "btn tonal small", onclick: () => ((d.rotate = r), (d.toFloor = true), this.renderForm(), this.changed()) }, label), { title: label, text });
    f.append(
      h("div", { class: "field-label" }, "印刷しやすい向きに（回してから床に置く）"),
      h(
        "div",
        { class: "quick-row" },
        quick("前へ倒す", [90, 0, 0], "X 軸のまわりに 90° 回します。立っている板を、寝かせて置くときに。"),
        quick("横へ倒す", [0, 0, 90], "Z 軸のまわりに 90° 回します。"),
        quick("裏返す", [180, 0, 0], "上下を逆さにします。平らな面が上にあるとき、その面を下にして印刷できます。"),
        quick("元の向き", [0, 0, 0], "回すのをやめます。"),
      ),
    );
    f.append(h("div", { class: "field-label" }, "回す中心"));
    f.append(
      segmented<MoveFeature["pivot"]>(
        [
          { value: "body", label: "ボディの中心", tip: { title: "ボディの中心", text: "形の外側の箱の、真ん中のまわりに回します。その場で向きだけ変わります。" } },
          { value: "origin", label: "原点", tip: { title: "原点", text: "原点（0, 0, 0）のまわりに回します。円形に並べてコピーするときに。" } },
        ],
        d.pivot,
        (v) => ((d.pivot = v), this.changed()),
      ),
    );
    f.append(switchRow("コピーを作る（元も残す）", d.copy, (v) => ((d.copy = v), this.renderForm(), this.changed()), { title: "コピーを作る", text: "元の形を残して、ずらした（回した）コピーを足します。2 つ目のコピーは、さらに同じだけずらします。同じ部品を並べて一度に印刷するときに。" }));
    if (d.copy) f.append(this.keyed("count", numberField("コピーの数（元は数えない）", d.count, "個", (v) => ((d.count = v), this.changed()), (s) => {
      const v = evalExpr(s);
      return v !== null && Number.isInteger(v) && v >= 1 && v <= 100 ? v : null;
    }).el));
    f.append(switchRow("最後に床に置く（いちばん低いところを Y = 0 に）", !!d.toFloor, (v) => ((d.toFloor = v), this.changed()), { title: "床に置く", text: "動かしたあと、形のいちばん低いところが床（3D 画面の方眼）に乗るように、上下に動かします。" }));
    f.append(h("p", { class: "hint-text" }, "このフィーチャーより前にできた形を、まるごと動かします。後ろのフィーチャー（穴など）は、動かしたあとの形に作られます。"));
  }

  private keyed(key: string, el: HTMLElement) {
    el.dataset.field = key;
    return el;
  }

  /** 3D 画面のつまみなど、パネルの外から数値を変える（入力欄の表示も合わせる） */
  setField(key: string, v: number) {
    (this.draft as unknown as Record<string, number>)[key] = v;
    const inp = this.form.querySelector<HTMLInputElement>(`[data-field="${key}"] input`);
    if (inp) {
      inp.value = String(v);
      inp.closest(".field")?.classList.remove("error");
    }
    this.changed();
  }

  setStatus(ok: boolean, msg?: string) {
    this.statusEl.replaceChildren(ok || !msg ? "" : h("div", { class: "status-msg error", "data-reason": "" }, icon("error"), h("div", {}, msg)));
  }

  // ---------- 部品 ----------
  private sketchSelect(label: string, value: string, onChange: (v: string) => void) {
    const sks = this.host.sketches();
    if (!sks.length) return h("div", { class: "status-msg info" }, icon("info"), "先にスケッチを作ってください。");
    return selectField(
      label,
      sks.map((s) => ({ value: s.id, label: s.name })),
      value,
      (v) => {
        onChange(v);
        this.changed();
      },
    );
  }

  private opSelect(d: { op: BodyOp }) {
    if (this.kind.endsWith("cut")) return [];
    return [
      h("div", { class: "field-label" }, "ボディへの操作"),
      segmented<BodyOp>(
        [
          { value: "join", label: "結合", tip: { title: "結合", termId: "join" } },
          { value: "cut", label: "カット", tip: { title: "カット", termId: "cut-operation" } },
          { value: "new", label: "新規ボディ", tip: { title: "新規ボディ", termId: "new-body" } },
          { value: "intersect", label: "共通部分", tip: { title: "共通部分", termId: "intersect-operation", text: "いまのボディと、このフィーチャーの形が重なっている部分だけを残します。" } },
        ],
        d.op,
        (v) => ((d.op = v), this.changed()),
      ),
    ];
  }

  private selList(target: PickTarget, n: number, what: string, clear: () => void, hint: string) {
    const active = this.pickTarget === target;
    const el = h(
      "div",
      {
        class: `sel-list${active ? " active" : ""}`,
        role: "button",
        tabindex: "0",
        "data-sel": target ?? "",
        onclick: () => {
          this.pickTarget = target;
          this.renderForm();
        },
      },
      n
        ? h("span", { class: "chip" }, `${what} ${n} 個`, h("button", { title: "選択をクリア", onclick: (e: Event) => (e.stopPropagation(), clear()) }, icon("close")))
        : h("span", { style: { color: "var(--md-sys-color-on-surface-variant)" } }, active ? hint : `クリックして${what}を選ぶ`),
    );
    return el;
  }

  /** 軸・方向の指定：X/Y/Z または エッジを選択 */
  private axisField(label: string, target: "dir" | "dir2" | "axis", value: AxisRef | null | undefined, set: (a: AxisRef | null) => void, allowNone = false) {
    const cur = !value ? "none" : value.kind === "axis" ? value.axis : "edge";
    const opts: { value: string; label: string; tip?: any }[] = [
      { value: "X", label: "X" },
      { value: "Y", label: "Y" },
      { value: "Z", label: "Z" },
      { value: "edge", label: "エッジ", tip: { title: "エッジで指定", text: "モデルの直線エッジ（方向）や円形エッジ（穴の中心軸）をクリックして指定します。" } },
    ];
    if (allowNone) opts.unshift({ value: "none", label: "なし" });
    return [
      h("div", { class: "field-label" }, label),
      segmented(opts, cur, (v) => {
        if (v === "none") set(null);
        else if (v === "edge") {
          this.pickTarget = target;
          if (!value || value.kind !== "edge") {
            this.renderForm();
            return;
          }
        } else set({ kind: "axis", axis: v as "X" });
        this.pickTarget = v === "edge" ? target : null;
        this.renderForm();
        this.changed();
      }),
      ...(cur === "edge" || this.pickTarget === target
        ? [this.selList(target, value?.kind === "edge" ? 1 : 0, "エッジ", () => (set(null), this.renderForm(), this.changed()), "方向または軸にするエッジをクリック")]
        : []),
    ];
  }

  /** パターン・ミラーの対象フィーチャー（チェックリスト） */
  private seedList(d: { seeds: string[] }) {
    const cands = this.host.featuresBefore(this.editingId).filter((f) => SEEDABLE.has(f.type) && !f.suppressed);
    const body = d.seeds.length === 0;
    return [
      h("div", { class: "field-label" }, "パターン化するもの（", tip(h("span", { class: "term-link" }, "シードフィーチャー"), { title: "シードフィーチャー", termId: "seed-feature" }), "）"),
      h(
        "div",
        { class: "seed-list" },
        h(
          "label",
          { class: "seed-row" },
          h("input", { type: "radio", name: "seedmode", checked: body, onchange: () => ((d.seeds = []), this.renderForm(), this.changed()) }),
          h("span", {}, "ボディ全体"),
        ),
        h(
          "label",
          { class: "seed-row" },
          h("input", { type: "radio", name: "seedmode", checked: !body, onchange: () => ((d.seeds = cands.slice(-1).map((f) => f.id)), this.renderForm(), this.changed()) }),
          h("span", {}, "フィーチャーを選ぶ"),
        ),
        ...(!body
          ? cands.map((f) =>
              h(
                "label",
                { class: "seed-row sub" },
                h("input", {
                  type: "checkbox",
                  checked: d.seeds.includes(f.id),
                  onchange: (e: Event) => {
                    const on = (e.target as HTMLInputElement).checked;
                    d.seeds = on ? [...d.seeds, f.id] : d.seeds.filter((x) => x !== f.id);
                    if (d.seeds.length === 0) d.seeds = [f.id];
                    this.renderForm();
                    this.changed();
                  },
                }),
                h("span", {}, f.name),
              ),
            )
          : []),
      ),
    ];
  }

  /** 押し出し・回転の「領域」の欄。3D 画面で領域をクリックすると、選ぶ／外す */
  private regionField(d: { sketchId: string; regions?: [number, number][] }): HTMLElement[] {
    const sk = this.host.sketches().find((s) => s.id === d.sketchId);
    const loops = sk ? findLoops(sk.sketch) : [];
    const all = allRegions(loops);
    const chosen = d.regions ? selectRegions(loops, d.regions).length : selectRegions(loops).length;
    // 領域が 1 つしかないスケッチなら、選ぶ必要はない
    if (all.length <= 1 && !d.regions) return [];
    return [
      h("div", { class: "field-label" }, "領域"),
      h(
        "div",
        { class: `pick-box region-box${d.regions ? " set" : ""}`, "data-field": "regions" },
        icon("format_shapes"),
        h("span", { class: "grow" }, d.regions ? `選択：${chosen} / ${all.length} 個` : `自動：${chosen} / ${all.length} 個`),
        d.regions ? h("button", { class: "btn text small", "data-region": "auto", onclick: () => ((d.regions = undefined), this.renderForm(), this.changed()) }, "自動に戻す") : null,
      ),
      h("p", { class: "hint-text region-hint" }, "3D 画面で、スケッチの中の範囲（色の付いた所）をクリックすると、選ぶ／外すを切り替えます。濃い色が押し出す領域です。"),
    ];
  }

  /** 領域をクリックで選ぶ／外す */
  private toggleRegion(d: { sketchId: string; regions?: [number, number][] }, p: [number, number]) {
    const sk = this.host.sketches().find((s) => s.id === d.sketchId);
    if (!sk) return;
    const loops = findLoops(sk.sketch);
    const i = regionAt(loops, p);
    if (i < 0) return;
    // 自動のときは、いま自動で選ばれている領域から始める
    let pts = d.regions ?? selectRegions(loops).map((r) => regionPoint(loops, r));
    const has = pts.some((q) => regionAt(loops, q) === i);
    pts = has ? pts.filter((q) => regionAt(loops, q) !== i) : [...pts, p];
    d.regions = pts;
    this.renderForm();
    this.changed();
  }

  renderForm() {
    const d = this.draft;
    const f = this.form;
    f.replaceChildren();
    let pickKinds: ("face" | "edge" | "plane")[] = [];
    // 押し出し・回転では、3D 画面で領域を選べる（止める面を選んでいる間は、面のクリックを優先）
    this.host.regionPick(
      (d.type === "extrude" && this.pickTarget !== "upto") || d.type === "revolve"
        ? { sketchId: d.sketchId, pts: () => (this.draft as typeof d).regions, toggle: (p) => this.toggleRegion(this.draft as typeof d, p) }
        : null,
    );
    if (d.type === "extrude") {
      f.append(this.sketchSelect("スケッチ（プロファイル）", d.sketchId, (v) => ((d.sketchId = v), (d.regions = undefined), this.renderForm())));
      f.append(...this.regionField(d));
      f.append(
        h("div", { class: "field-label" }, "方向"),
        segmented(
          [
            { value: "normal", label: "片側", icon: "north", tip: { title: "ブラインド（片側）", termId: "blind" } },
            { value: "reverse", label: "反対", icon: "south" },
            { value: "symmetric", label: "対称", icon: "unfold_more", tip: { title: "対称（中間平面）", termId: "symmetric" } },
          ] as any,
          d.direction,
          (v: any) => ((d.direction = v), this.changed()),
        ),
      );
      // 止め方：距離／面まで／全貫通（カットのとき）
      type End = "blind" | "upto" | "through";
      const end: End = d.op === "cut" && d.through ? "through" : d.upTo || this.pickTarget === "upto" ? "upto" : "blind";
      f.append(
        h("div", { class: "field-label" }, "止め方"),
        segmented<End>(
          [
            { value: "blind", label: "距離", tip: { title: "距離で止める", text: "入れた距離だけ押し出します。" } },
            { value: "upto", label: "面まで", tip: { title: "面まで", text: "クリックした平らな面（または平面）まで押し出します。面の形があとで変わっても、その面まで付いていきます。", termId: "up-to-face" } },
            ...(d.op === "cut" ? [{ value: "through" as End, label: "全貫通", tip: { title: "全貫通", termId: "through-all" } }] : []),
          ],
          end,
          (v) => {
            d.through = v === "through" ? true : undefined;
            if (!d.through) delete d.through;
            if (v === "upto") {
              if (!d.upTo) this.pickTarget = "upto";
            } else {
              delete d.upTo;
              if (this.pickTarget === "upto") this.pickTarget = null;
            }
            this.renderForm();
            this.changed();
          },
        ),
      );
      if (end === "upto") {
        f.append(
          this.selList("upto", d.upTo ? 1 : 0, "止める面", () => (delete d.upTo, (this.pickTarget = "upto"), this.renderForm(), this.changed()), "止める平らな面か、平面をクリック"),
          h("p", { class: "hint-text" }, "押し出す向きは、止める面のある側に決まります（「方向」は使いません）。"),
        );
        if (this.pickTarget === "upto") pickKinds = ["face", "plane"];
      }
      if (end === "blind") f.append(this.keyed("distance", numberField("距離", d.distance, "mm", (v) => ((d.distance = v), this.changed()), parsePos).el));
      f.append(...this.opSelect(d));
    } else if (d.type === "revolve") {
      f.append(this.sketchSelect("スケッチ（プロファイル）", d.sketchId, (v) => ((d.sketchId = v), (d.regions = undefined), this.renderForm())));
      f.append(...this.regionField(d));
      const s = this.host.sketches().find((x) => x.id === d.sketchId);
      const lines = (s?.sketch.entities ?? []).filter((e) => e.type === "line");
      const opts = [
        ...lines.map((l, i) => ({ value: l.id, label: `${l.construction ? "中心線" : "線"} ${i + 1}` })),
        { value: "Y", label: "スケッチの縦軸（Y）" },
        { value: "X", label: "スケッチの横軸（X）" },
      ];
      f.append(selectField("回転軸", opts, d.axis, (v) => ((d.axis = v), this.changed())));
      f.append(
        numberField("角度", d.angle, "°", (v) => ((d.angle = v), this.changed()), (s2) => {
          const v = evalExpr(s2);
          return v !== null && v > 0 && v <= 360 ? v : null;
        }).el,
      );
      f.append(...this.opSelect(d));
    } else if (d.type === "loft") {
      f.append(h("div", { class: "field-label" }, "断面（", tip(h("span", { class: "term-link" }, "プロファイル"), { title: "断面プロファイル", termId: "section-profile" }), "）を順番に選ぶ"));
      d.sketchIds.forEach((sid, i) =>
        f.append(
          h(
            "div",
            { class: "row-with-btn" },
            this.sketchSelect(`断面 ${i + 1}`, sid, (v) => (d.sketchIds[i] = v)),
            d.sketchIds.length > 2 ? h("button", { class: "icon-btn small", title: "この断面を外す", onclick: () => (d.sketchIds.splice(i, 1), this.renderForm(), this.changed()) }, icon("remove")) : null,
          ),
        ),
      );
      f.append(
        h(
          "button",
          {
            class: "btn text small",
            onclick: () => {
              const all = this.host.sketches();
              const next = all.find((s) => !d.sketchIds.includes(s.id)) ?? all[0];
              if (next) d.sketchIds.push(next.id);
              this.renderForm();
              this.changed();
            },
          },
          icon("add"),
          "断面を追加",
        ),
      );
      f.append(switchRow("直線でつなぐ（ルールド）", !!d.ruled, (v) => ((d.ruled = v), this.changed()), { title: "ルールド", text: "オンにすると断面どうしを直線的につなぎます。オフだと滑らかな曲面でつなぎます。" }));
      f.append(...this.opSelect(d));
      f.append(h("div", { class: "status-msg info" }, icon("lightbulb"), h("div", {}, "断面は平行な別々の平面に描くのが基本です。「平面（上）」から一定距離ずらした面に描くには、モデルの面を使うか、断面ごとに高さの違う平らな面にスケッチします。")));
    } else if (d.type === "sweep") {
      f.append(this.sketchSelect("断面（プロファイル）", d.profileId, (v) => (d.profileId = v)));
      f.append(this.sketchSelect("パス（経路）", d.pathId, (v) => (d.pathId = v)));
      f.append(...this.opSelect(d));
      f.append(h("div", { class: "status-msg info" }, icon("lightbulb"), h("div", {}, "断面はパスの始点に置き、パスに垂直な平面に描きます。例：パスを「正面」に原点から描いたら、断面は「右側面」の原点に描きます。")));
    } else if (d.type === "fillet" || d.type === "chamfer") {
      f.append(h("div", { class: "field-label" }, "対象（エッジ、または面＝その面の全エッジ）"));
      f.append(
        this.selList(
          "edges",
          d.edges.length + (d.faces?.length ?? 0),
          "エッジ・面",
          () => ((d.edges = []), (d.faces = []), this.syncSel(), this.renderForm(), this.changed()),
          "エッジまたは面をクリック（もう一度クリックで解除）",
        ),
      );
      if (d.type === "fillet") f.append(numberField("半径", d.radius, "mm", (v) => ((d.radius = v), this.changed()), parsePos).el);
      else f.append(numberField("距離", d.distance, "mm", (v) => ((d.distance = v), this.changed()), parsePos).el);
      pickKinds = ["edge", "face"];
    } else if (d.type === "thread") {
      f.append(h("div", { class: "field-label" }, "ねじ山を付ける面（軸の外側の円筒＝おねじ、穴の内側＝めねじ）"));
      f.append(this.selList("faces", d.faces.length, "面", () => ((d.faces = []), this.syncSel(), this.renderForm(), this.changed()), "円筒の面をクリック（もう一度クリックで解除）"));
      f.append(
        selectField(
          "ねじの大きさ",
          [{ value: "auto", label: "面の直径から自動で決める" }, ...METRIC_THREADS.map((m) => ({ value: m.size, label: `${m.size}（ピッチ ${m.pitch}、下穴 ⌀${m.d1}）` }))],
          d.size,
          (v) => ((d.size = v), this.changed()),
        ),
      );
      f.append(numberField("長さ（0 なら面の全長）", d.length, "mm", (v) => ((d.length = v), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v >= 0 ? v : null;
      }).el);
      f.append(switchRow("反対の端から付ける", !!d.fromOtherEnd, (v) => ((d.fromOtherEnd = v), this.changed())));
      f.append(switchRow("本物の形を作る（山と谷。計算に時間がかかります）", d.modeled, (v) => ((d.modeled = v), this.changed())));
      f.append(h("p", { class: "hint-text" }, "ふだんは「見た目だけ（コスメティック）」がおすすめです。形は変えずに、ねじがあることを記録して、3D ではらせんの線で表示します。3D プリンターでねじを作るときだけ、本物の形を作ります。"));
      pickKinds = ["face"];
    } else if (d.type === "move") {
      this.moveForm(f, d);
    } else if (d.type === "split") {
      f.append(...this.planeChooser("切る平面", d.plane));
      f.append(h("div", { class: "field-label" }, "残す部分"));
      f.append(
        segmented<SplitFeature["keep"]>(
          [
            { value: "both", label: "両方（別々に）", tip: { title: "両方を残す", text: "切った両側を、それぞれ別のボディとして残します。3D プリンターで 2 つに分けて印刷するときなどに使います。" } },
            { value: "front", label: "表側", tip: { title: "表側を残す", text: "平面の法線（表）の向きの側だけを残します。" } },
            { value: "back", label: "裏側", tip: { title: "裏側を残す", text: "平面の法線と反対の側だけを残します。" } },
          ],
          d.keep,
          (v) => ((d.keep = v), this.changed()),
        ),
      );
      f.append(h("p", { class: "hint-text" }, "モデルを平面で切ります。大きな部品を 3D プリンターで分けて印刷するときや、片側だけを使いたいときに便利です。形を作ったフィーチャーはそのまま残るので、あとから切る位置を変えられます。"));
      if (this.pickTarget === "plane") pickKinds = ["face", "plane"];
    } else if (d.type === "flange") {
      f.append(h("div", { class: "field-label" }, "曲げる縁（板の表面の縁のエッジ。複数選ぶと同じフランジをまとめて付けます）"));
      f.append(this.selList("edges", d.edges.length, "エッジ", () => ((d.edges = []), this.syncSel(), this.renderForm(), this.changed()), "板の縁のエッジをクリック（もう一度クリックで解除）"));
      f.append(numberField("長さ（曲げのあとのまっすぐな部分）", d.length, "mm", (v) => ((d.length = v), this.changed()), parsePos).el);
      f.append(numberField("曲げる角度", d.angle, "°", (v) => ((d.angle = v), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v > 0 && v <= 180 ? v : null;
      }).el);
      f.append(numberField("曲げの内側の半径", d.radius, "mm", (v) => ((d.radius = v), this.changed()), parsePos).el);
      f.append(numberField("K 係数（展開図の曲げ代に使う）", d.kFactor ?? 0.4, "", (v) => ((d.kFactor = v), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v >= 0 && v <= 0.5 ? v : null;
      }).el);
      f.append(switchRow("反対側に曲げる", !!d.flip, (v) => ((d.flip = v), this.changed())));
      f.append(h("p", { class: "hint-text" }, "押し出しで作った平らな板の、表面の縁（エッジ）を選びます。曲げの内側の半径は、板の厚みと同じくらいが目安です。フランジの外側の高さは「厚み ＋ 半径 ＋ 長さ」になります（90° のとき）。"));
      pickKinds = ["edge"];
    } else if (d.type === "gear") {
      this.gearForm(f, d);
      if (this.pickTarget === "plane") pickKinds = ["face", "plane"];
    } else if (d.type === "refplane") {
      f.append(...this.planeChooser("基準にする平面（この平面と平行に作ります）", d.base));
      f.append(this.keyed("offset", numberField("距離（オフセット）", d.offset, "mm", (v) => ((d.offset = v), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v >= 0 ? v : null;
      }).el));
      f.append(switchRow("反対側に作る", !!d.flip, (v) => ((d.flip = v), this.changed())));
      f.append(h("p", { class: "hint-text" }, "できた平面はツリーとビューに表示されます。選んで「スケッチ」を押すと、その平面に描けます。ミラーの平面にも使えます。"));
      if (this.pickTarget === "plane") pickKinds = ["face", "plane"];
    } else if (d.type === "draft") {
      f.append(h("div", { class: "field-label" }, "抜き勾配をつける面"));
      f.append(this.selList("faces", d.faces.length, "面", () => ((d.faces = []), this.syncSel(), this.renderForm(), this.changed()), "傾けたい面（型を抜く方向に沿った側面）をクリック"));
      f.append(...this.planeChooser("中立面（ここを基準に傾ける。法線が型を抜く方向）", d.neutral));
      f.append(numberField("角度", d.angle, "°", (v) => ((d.angle = v), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v > 0 && v < 45 ? v : null;
      }).el);
      f.append(switchRow("向きを反転", !!d.reverse, (v) => ((d.reverse = v), this.changed())));
      f.append(h("p", { class: "hint-text" }, "樹脂成形や鋳造の部品では、型から抜きやすいように側面を 1〜3° ほど傾けます。"));
      pickKinds = this.pickTarget === "plane" ? ["face", "plane"] : ["face"];
    } else if (d.type === "rib") {
      f.append(this.sketchSelect("リブの線のスケッチ", d.sketchId, (v) => (d.sketchId = v)));
      f.append(numberField("厚み", d.thickness, "mm", (v) => ((d.thickness = v), this.changed()), parsePos).el);
      f.append(switchRow("肉を足す向きを反転", !!d.flip, (v) => ((d.flip = v), this.changed())));
      f.append(h("p", { class: "hint-text" }, "スケッチには、補強を入れたい位置に線を1本描きます（閉じた形にする必要はありません）。線から、ボディの面に当たるまで板が伸びます。厚みはスケッチ平面の両側に半分ずつつきます。"));
    } else if (d.type === "hole") {
      this.holeForm(f, d);
      if (this.pickTarget === "holepts") pickKinds = ["face"];
    } else if (d.type === "import") {
      const kb = Math.max(1, Math.round(new Blob([d.data]).size / 1024));
      f.append(
        h("div", { class: "status-msg info" }, icon("draft"), h("div", {}, h("b", {}, d.fileName), h("br"), `${d.format.toUpperCase()}・${kb.toLocaleString()} KB`)),
        h("p", { class: "hint-text" }, "読み込んだ形状には履歴（スケッチや寸法）がありません。形を変えたいときは、この後ろにスケッチ・押し出しカット・フィレットなどのフィーチャーを追加します。"),
      );
      f.append(...this.opSelect(d));
    } else if (d.type === "shell") {
      f.append(h("div", { class: "field-label" }, "取り除く面（開口部になる面をクリック）"));
      f.append(this.selList("faces", d.faces.length, "面", () => ((d.faces = []), this.syncSel(), this.renderForm(), this.changed()), "取り除く面をクリック"));
      f.append(numberField("厚み", d.thickness, "mm", (v) => ((d.thickness = v), this.changed()), parsePos).el);
      f.append(switchRow("外側に厚みをつける", !!d.outward, (v) => ((d.outward = v), this.changed()), { title: "外側に厚みをつける", text: "ふつうは内側に厚みをつけます（外形の大きさはそのまま）。オンにすると、今の形の外側に壁を足します。" }));
      pickKinds = ["face"];
    } else if (d.type === "linpattern") {
      f.append(...this.seedList(d));
      f.append(...this.axisField("方向1", "dir", d.dir, (a) => a && (d.dir = a)));
      f.append(switchRow("方向1を反転", !!d.reverse, (v) => ((d.reverse = v), this.changed())));
      f.append(numberField("間隔1", d.spacing, "mm", (v) => ((d.spacing = v), this.changed()), parsePos).el);
      f.append(numberField("個数1（元を含む）", d.count, "個", (v) => ((d.count = v), this.changed()), parseCount).el);
      f.append(...this.axisField("方向2（任意）", "dir2", d.dir2, (a) => (d.dir2 = a), true));
      if (d.dir2) {
        f.append(switchRow("方向2を反転", !!d.reverse2, (v) => ((d.reverse2 = v), this.changed())));
        f.append(numberField("間隔2", d.spacing2 ?? 20, "mm", (v) => ((d.spacing2 = v), this.changed()), parsePos).el);
        f.append(numberField("個数2", d.count2 ?? 2, "個", (v) => ((d.count2 = v), this.changed()), parseCount).el);
      }
      if (this.pickTarget === "dir" || this.pickTarget === "dir2") pickKinds = ["edge"];
    } else if (d.type === "circpattern") {
      f.append(...this.seedList(d));
      f.append(...this.axisField("回転軸（座標軸・直線エッジ・穴の円形エッジ）", "axis", d.axis, (a) => a && (d.axis = a)));
      f.append(numberField("個数（元を含む）", d.count, "個", (v) => ((d.count = v), this.changed()), parseCount).el);
      f.append(
        numberField("全体の角度", d.angle, "°", (v) => ((d.angle = v), this.changed()), (s2) => {
          const v = evalExpr(s2);
          return v !== null && v > 0 && v <= 360 ? v : null;
        }).el,
      );
      f.append(h("div", { class: "status-msg info" }, icon("lightbulb"), h("div", {}, "360° なら一周を等分します（6個なら60°おき）。")));
      if (this.pickTarget === "axis") pickKinds = ["edge"];
    } else if (d.type === "mirror") {
      f.append(...this.seedList(d));
      const std = (Object.keys(STD_PLANES) as ("XY" | "XZ" | "YZ")[]).find((k) => samePlane(STD_PLANES[k], d.plane));
      f.append(h("div", { class: "field-label" }, "ミラー平面（", tip(h("span", { class: "term-link" }, "対称面"), { title: "ミラー平面", termId: "mirror-plane" }), "）"));
      f.append(
        segmented(
          [
            { value: "XY", label: "正面" },
            { value: "XZ", label: "平面" },
            { value: "YZ", label: "右側面" },
            { value: "face", label: "面を選ぶ" },
          ],
          this.pickTarget === "plane" || !std ? "face" : std,
          (v) => {
            if (v === "face") this.pickTarget = "plane";
            else {
              d.plane = STD_PLANES[v as "XY"];
              this.pickTarget = null;
            }
            this.renderForm();
            this.changed();
          },
        ),
      );
      if (this.pickTarget === "plane" || !std) {
        f.append(this.selList("plane", std ? 0 : 1, "平らな面", () => {}, "ミラー平面にする平らな面をクリック"));
        pickKinds = ["face", "plane"];
      }
    }
    this.host.setPickMode(pickKinds, pickKinds.length ? (p) => this.onPick(p) : null);
    this.syncSel();
  }

  /** 平面の指定：基準面（正面・平面・右側面）か、ビューで面・平面を選ぶ */
  private planeChooser(label: string, value: PlaneDef) {
    const std = (Object.keys(STD_PLANES) as ("XY" | "XZ" | "YZ")[]).find((k) => samePlane(STD_PLANES[k], value));
    const out: HTMLElement[] = [h("div", { class: "field-label" }, label)];
    out.push(
      segmented(
        [
          { value: "XY", label: "正面" },
          { value: "XZ", label: "平面" },
          { value: "YZ", label: "右側面" },
          { value: "pick", label: "選ぶ", tip: { title: "面・平面を選ぶ", text: "モデルの平らな面や、参照平面をクリックして指定します。" } },
        ],
        this.pickTarget === "plane" || !std ? "pick" : std,
        (v) => {
          if (v === "pick") this.pickTarget = "plane";
          else {
            Object.assign(value, structuredClone(STD_PLANES[v as "XY"]));
            if (this.draft.type === "refplane") delete this.draft.baseRef;
            this.pickTarget = this.draft.type === "draft" ? "faces" : null;
          }
          this.renderForm();
          this.changed();
        },
      ),
    );
    if (this.pickTarget === "plane" || !std) out.push(this.selList("plane", std ? 0 : 1, "平らな面・平面", () => {}, "平らな面か参照平面をクリック"));
    return out;
  }

  // ---------- 歯車 ----------
  private gearForm(f: HTMLElement, d: GearFeature) {
    const info = h("div", { class: "gear-info" });
    const updInfo = () => {
      const dm = gearDims(d.module, d.teeth, d.pressureAngle);
      const ok = Number.isFinite(dm.pitch) && dm.pitch > 0;
      info.replaceChildren(
        ...(ok
          ? [
              h("div", {}, h("span", {}, "ピッチ円直径"), h("b", {}, `⌀${fmt(dm.pitch)}`)),
              h("div", {}, h("span", {}, "外径（歯先円）"), h("b", {}, `⌀${fmt(dm.outside)}`)),
              h("div", {}, h("span", {}, "歯底円"), h("b", {}, `⌀${fmt(dm.root)}`)),
              h("p", { class: "hint-text" }, `同じモジュール ${fmt(d.module)} の歯車と組み合わせます。中心距離 ＝（歯数1 ＋ 歯数2）× ${fmt(d.module)} ÷ 2${d.helix ? "（はすば歯車は ÷ cos ねじれ角 も掛けます。相手はねじれの向きを逆にします）" : ""}`),
            ]
          : []),
      );
    };
    const num = (label: string, get: () => number, set: (v: number) => void, unit: string, parse: (s: string) => number | null, termId?: string) => {
      const fld = numberField(label, get(), unit, (v) => (set(v), updInfo(), this.changed()), parse).el;
      if (termId) tip(fld.querySelector("label") ?? fld, { title: label, termId });
      return fld;
    };
    const pos = (s: string) => {
      const v = evalExpr(s);
      return v !== null && v > 0 ? v : null;
    };
    f.append(
      h("div", { class: "field-label" }, "種類"),
      segmented(
        [
          { value: "spur", label: "平歯車", tip: { title: "平歯車", termId: "spur-gear" } },
          { value: "helical", label: "はすば歯車", tip: { title: "はすば歯車", termId: "helical-gear" } },
        ],
        d.helix ? "helical" : "spur",
        (v) => {
          d.helix = v === "helical" ? 20 : 0;
          this.renderForm();
          this.changed();
        },
      ),
      num("モジュール", () => d.module, (v) => (d.module = v), "", pos, "gear-module"),
      num("歯数", () => d.teeth, (v) => (d.teeth = v), "枚", (s) => {
        const v = evalExpr(s);
        return v !== null && Number.isInteger(v) && v >= 6 && v <= 400 ? v : null;
      }),
      num("歯幅", () => d.width, (v) => (d.width = v), "mm", pos),
    );
    if (d.helix) {
      f.append(
        num("ねじれ角", () => d.helix, (v) => (d.helix = v), "°", (s) => {
          const v = evalExpr(s);
          return v !== null && v > 0 && v < 45 ? v : null;
        }),
        h("div", { class: "field-label" }, "ねじれの向き"),
        segmented(
          [
            { value: "right", label: "右ねじれ" },
            { value: "left", label: "左ねじれ" },
          ],
          d.hand ?? "right",
          (v) => ((d.hand = v as "right" | "left"), this.changed()),
        ),
      );
    }
    f.append(
      num("軸穴の直径（0 で穴なし）", () => d.bore, (v) => (d.bore = v), "mm", (s) => {
        const v = evalExpr(s);
        return v !== null && v >= 0 ? v : null;
      }),
      num("圧力角", () => d.pressureAngle, (v) => (d.pressureAngle = v), "°", (s) => {
        const v = evalExpr(s);
        return v !== null && v >= 10 && v <= 35 ? v : null;
      }),
      info,
      ...this.planeChooser("歯車を置く平面（この平面の上に、歯幅の分だけ伸びます）", d.plane),
    );
    const c = d.center ?? [0, 0];
    const anyNum = (s: string) => evalExpr(s.replace(/^-/, "0-"));
    f.append(
      h(
        "div",
        { class: "field-pair" },
        numberField("中心 X", c[0], "mm", (v) => ((d.center = [v, d.center?.[1] ?? 0]), this.changed()), anyNum).el,
        numberField("中心 Y", c[1], "mm", (v) => ((d.center = [d.center?.[0] ?? 0, v]), this.changed()), anyNum).el,
      ),
      numberField("回転（歯の位置合わせ）", d.rotation ?? 0, "°", (v) => ((d.rotation = v), this.changed()), anyNum).el,
      h("p", { class: "hint-text" }, `かみ合わせる相手と歯どうしが重なるときは、半ピッチ（180 ÷ 歯数 ＝ ${fmt(180 / d.teeth)}°）回します。`),
      switchRow("反対側に伸ばす", !!d.reverse, (v) => ((d.reverse = v), this.changed())),
      ...this.opSelect(d),
    );
    updInfo();
  }

  // ---------- 穴ウィザード ----------
  private holeForm(f: HTMLElement, d: HoleFeature) {
    const applySize = () => {
      const dims = holeDims(d.kind, d.size);
      if (dims) Object.assign(d, dims);
    };
    f.append(h("div", { class: "field-label" }, "穴の種類"));
    f.append(
      segmented<HoleKind>(
        (Object.keys(HOLE_KIND_LABEL) as HoleKind[]).map((k) => ({ value: k, label: { simple: "単純", counterbore: "ザグリ", countersink: "皿", tapped: "タップ" }[k], tip: { title: HOLE_KIND_LABEL[k], text: HOLE_KIND_TIP[k] } })),
        d.kind,
        (v) => {
          d.kind = v;
          applySize();
          this.renderForm();
          this.changed();
        },
      ),
    );
    f.append(
      selectField(
        "ねじのサイズ",
        [...HOLE_SPECS.map((s) => ({ value: s.size, label: s.size })), { value: "custom", label: "カスタム（寸法を自分で入力）" }],
        d.size,
        (v) => {
          d.size = v;
          applySize();
          this.renderForm();
          this.changed();
        },
      ),
    );
    // 寸法を手で変えたらカスタム扱い
    const dim = (label: string, key: "diameter" | "cbDiameter" | "cbDepth" | "csDiameter", v: number) =>
      numberField(label, v, "mm", (x) => {
        d[key] = x;
        if (d.size !== "custom" && holeDims(d.kind, d.size)?.[key] !== x) {
          d.size = "custom";
          this.renderForm();
        }
        this.changed();
      }, parsePos).el;
    f.append(dim(d.kind === "tapped" ? "下穴径" : "穴径", "diameter", d.diameter));
    if (d.kind === "counterbore") f.append(dim("ザグリ径", "cbDiameter", d.cbDiameter ?? 11), dim("ザグリ深さ", "cbDepth", d.cbDepth ?? 6.5));
    if (d.kind === "countersink") {
      f.append(dim("皿の径", "csDiameter", d.csDiameter ?? 12.6));
      f.append(numberField("皿の角度", d.csAngle ?? 90, "°", (x) => ((d.csAngle = x), this.changed()), (s2) => {
        const v = evalExpr(s2);
        return v !== null && v > 0 && v < 180 ? v : null;
      }).el);
    }
    f.append(switchRow("貫通（反対側まで突き抜ける）", d.through, (v) => ((d.through = v), this.renderForm(), this.changed())));
    if (!d.through) f.append(numberField(d.kind === "tapped" ? "ねじ深さ" : "深さ", d.depth, "mm", (v) => ((d.depth = v), this.changed()), parsePos).el);
    if (d.size !== "custom") f.append(h("p", { class: "hint-text" }, `寸法は JIS・ISO の代表値です。${d.kind === "tapped" ? "ねじ山は形にせず、下穴だけをあけます（多くの CAD と同じ）。" : ""}実際に使うねじの規格表でも確認しましょう。`));
    f.append(h("div", { class: "status-msg info", "data-callout": "" }, icon("info"), h("div", {}, holeCallout(d))));

    // 位置
    f.append(h("div", { class: "field-label" }, "穴の位置"));
    const sks = this.host.sketches();
    f.append(
      segmented(
        [
          { value: "click", label: "面をクリック" },
          { value: "sketch", label: "スケッチの点", tip: { title: "スケッチの点を使う", text: "スケッチに描いた円の中心や点の位置に穴をあけます。寸法で位置を正確に決めたいときに使います（SOLIDWORKS の穴ウィザードと同じ考え方）。" } },
        ],
        d.sketchId ? "sketch" : "click",
        (v) => {
          if (v === "sketch") {
            const s = sks[sks.length - 1];
            if (!s) return this.setStatus(false, "スケッチがありません。先に、穴の位置に円か点を描いたスケッチを作ってください。");
            d.sketchId = s.id;
            this.pickTarget = null;
          } else {
            delete d.sketchId;
            d.points = d.points ?? [];
            this.pickTarget = "holepts";
          }
          this.renderForm();
          this.changed();
        },
      ),
    );
    if (d.sketchId) {
      f.append(this.sketchSelect("位置のスケッチ（円の中心・点）", d.sketchId, (v) => (d.sketchId = v)));
      f.append(switchRow("向きを反転", !!d.reverse, (v) => ((d.reverse = v), this.changed())));
    } else {
      const pts = d.points ?? [];
      f.append(this.selList("holepts", pts.length, "穴", () => ((d.points = []), delete d.plane, this.renderForm(), this.changed()), "平らな面の、穴をあけたい場所をクリック（もう一度クリックで取り消し）"));
      if (pts.length) {
        const coord = (s2: string) => evalExpr(s2);
        const list = h("div", { class: "hole-pts" });
        pts.forEach((p, i) =>
          list.append(
            h(
              "div",
              { class: "hole-pt" },
              h("span", { class: "hole-no" }, `${i + 1}`),
              numberField("X", +p[0].toFixed(3), "", (v) => ((p[0] = v), this.changed()), coord).el,
              numberField("Y", +p[1].toFixed(3), "", (v) => ((p[1] = v), this.changed()), coord).el,
              tip(h("button", { class: "icon-btn small", onclick: () => (pts.splice(i, 1), this.renderForm(), this.changed()) }, icon("close")), { title: "この穴を削除" }),
            ),
          ),
        );
        f.append(list, h("p", { class: "hint-text" }, "X・Y は、最初にクリックした面の中心からの距離（mm）です。数値を入れて位置を正確に直せます。"));
      }
    }
  }

  /** 面のクリック位置を、穴の位置（面の平面上の 2D 座標）にする */
  private holeClick(d: HoleFeature, p: Pick) {
    const dotv = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // 置いた穴の中（穴の内面・ザグリの底など）をクリック → その穴を取り消す
    if (p.kind === "face" && d.plane && d.points?.length) {
      const P = d.plane;
      const parallel = p.face.normal ? dotv(p.face.normal, P.normal) > 0.9999 : !!p.face.axis && Math.abs(dotv(p.face.axis.dir, P.normal)) > 0.999;
      if (parallel) {
        const yv = [P.normal[1] * P.xDir[2] - P.normal[2] * P.xDir[1], P.normal[2] * P.xDir[0] - P.normal[0] * P.xDir[2], P.normal[0] * P.xDir[1] - P.normal[1] * P.xDir[0]];
        const rel = [p.point[0] - P.origin[0], p.point[1] - P.origin[1], p.point[2] - P.origin[2]];
        const q = [dotv(rel, P.xDir), dotv(rel, yv)];
        const outer = Math.max(d.diameter, d.kind === "counterbore" ? (d.cbDiameter ?? 0) : 0, d.kind === "countersink" ? (d.csDiameter ?? 0) : 0) / 2;
        const onTopFace = !!p.face.normal && Math.abs(dotv([p.face.center[0] - P.origin[0], p.face.center[1] - P.origin[1], p.face.center[2] - P.origin[2]], P.normal)) < 1e-4;
        const i = d.points.findIndex((x) => Math.hypot(x[0] - q[0], x[1] - q[1]) < (onTopFace ? 1.5 : outer + 0.01));
        if (i >= 0) {
          d.points.splice(i, 1);
          return this.setStatus(true);
        }
      }
    }
    if (p.kind !== "face" || !p.face.normal) return this.setStatus(false, "穴は平らな面にあけます。平らな面をクリックしてください。");
    const n = p.face.normal;
    const pl = d.plane;
    const sameFacePlane = pl && dotv(pl.normal, n) > 0.9999 && Math.abs(dotv([p.face.center[0] - pl.origin[0], p.face.center[1] - pl.origin[1], p.face.center[2] - pl.origin[2]], pl.normal)) < 1e-4;
    if (!sameFacePlane) {
      // 別の面なら、その面を基準に置き直す
      d.plane = { label: "穴の面", origin: p.face.center, xDir: perp(n), normal: n };
      d.points = [];
    }
    const P = d.plane!;
    const y = [P.normal[1] * P.xDir[2] - P.normal[2] * P.xDir[1], P.normal[2] * P.xDir[0] - P.normal[0] * P.xDir[2], P.normal[0] * P.xDir[1] - P.normal[1] * P.xDir[0]];
    const rel = [p.point[0] - P.origin[0], p.point[1] - P.origin[1], p.point[2] - P.origin[2]];
    let q: [number, number] = [dotv(rel, P.xDir), dotv(rel, y)];
    // 面の中心の近くなら中心に吸着
    if (Math.hypot(q[0], q[1]) < 1.5) q = [0, 0];
    q = [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10];
    const pts = (d.points = d.points ?? []);
    const i = pts.findIndex((x) => Math.hypot(x[0] - q[0], x[1] - q[1]) < 1.5);
    if (i >= 0) pts.splice(i, 1);
    else pts.push(q);
    this.setStatus(true);
  }

  private onPick(p: Pick) {
    const d = this.draft;
    if (d.type === "extrude" && this.pickTarget === "upto") {
      if (p.kind === "plane") d.upTo = { plane: structuredClone(p.def) };
      else if (p.kind === "face" && p.face.normal) d.upTo = { plane: { label: "モデルの面", origin: p.face.center, xDir: perp(p.face.normal), normal: p.face.normal }, face: { center: p.face.center, normal: p.face.normal } };
      else return this.setStatus(false, "曲面では止められません。平らな面か平面を選んでください。");
      this.pickTarget = null;
      this.renderForm();
      this.changed();
      return;
    }
    if (d.type === "hole" && this.pickTarget === "holepts") {
      this.holeClick(d, p);
      this.renderForm();
      this.changed();
      return;
    }
    const eref = (e: { a: any; b: any; mid: any }): EdgeRef => ({ a: e.a, b: e.b, mid: e.mid });
    if ((d.type === "fillet" || d.type === "chamfer") && p.kind === "edge") {
      const ref = eref(p.edge);
      const i = d.edges.findIndex((e) => sameEdge(e, ref));
      if (i >= 0) d.edges.splice(i, 1);
      else d.edges.push(ref);
    } else if ((d.type === "fillet" || d.type === "chamfer") && p.kind === "face") {
      d.faces = d.faces ?? [];
      const ref: FaceRef = { center: p.face.center, normal: p.face.normal ?? [0, 0, 0] };
      const i = d.faces.findIndex((f) => near(f.center, ref.center));
      if (i >= 0) d.faces.splice(i, 1);
      else d.faces.push(ref);
    } else if (d.type === "flange" && p.kind === "edge") {
      if (p.edge.type && p.edge.type !== "LINE") return this.setStatus(false, "フランジは、板の縁の「直線」のエッジにだけ付けられます。");
      const ref = eref(p.edge);
      const i = d.edges.findIndex((e) => sameEdge(e, ref));
      if (i >= 0) d.edges.splice(i, 1);
      else d.edges.push(ref);
    } else if (d.type === "shell" && p.kind === "face") {
      const ref: FaceRef = { center: p.face.center, normal: p.face.normal ?? [0, 0, 0] };
      const i = d.faces.findIndex((f) => near(f.center, ref.center));
      if (i >= 0) d.faces.splice(i, 1);
      else d.faces.push(ref);
    } else if (d.type === "linpattern" && p.kind === "edge" && (this.pickTarget === "dir" || this.pickTarget === "dir2")) {
      const a: AxisRef = { kind: "edge", edge: eref(p.edge) };
      if (this.pickTarget === "dir") d.dir = a;
      else d.dir2 = a;
    } else if (d.type === "circpattern" && p.kind === "edge" && this.pickTarget === "axis") {
      d.axis = { kind: "edge", edge: eref(p.edge) };
    } else if (d.type === "thread" && p.kind === "face") {
      if (p.face.type !== "CYLINDRE") return this.setStatus(false, "ねじ山は、円筒の面（軸の外側か、穴の内側）にだけ付けられます。");
      const ref: FaceRef = { center: p.face.center, normal: p.face.normal ?? [0, 0, 0] };
      const i = d.faces.findIndex((x) => near(x.center, ref.center));
      if (i >= 0) d.faces.splice(i, 1);
      else d.faces.push(ref);
    } else if (d.type === "split" && this.pickTarget === "plane") {
      const pl = p.kind === "plane" ? p.def : p.kind === "face" && p.face.normal ? { label: "モデルの面", origin: p.face.center, xDir: perp(p.face.normal), normal: p.face.normal } : null;
      if (!pl) return this.setStatus(false, "平らな面か平面を選んでください。");
      d.plane = pl;
      this.pickTarget = null;
    } else if ((d.type === "refplane" || d.type === "draft" || d.type === "gear") && this.pickTarget === "plane") {
      const pl = p.kind === "plane" ? p.def : p.kind === "face" && p.face.normal ? { label: "モデルの面", origin: p.face.center, xDir: perp(p.face.normal), normal: p.face.normal } : null;
      if (!pl) return this.setStatus(false, "平らな面か平面を選んでください。");
      if (d.type === "refplane") {
        d.base = pl;
        // 元の平面を選び直したら、前に覚えた参照平面は外す（参照平面を選んだなら、確定するときにつなぎ直す）
        delete d.baseRef;
      }
      else if (d.type === "gear") {
        // 面を選んだら、その面の中心に置く
        d.plane = pl;
        d.center = [0, 0];
        this.pickTarget = null;
      }
      else {
        d.neutral = pl;
        this.pickTarget = "faces";
      }
    } else if (d.type === "draft" && p.kind === "face") {
      const ref: FaceRef = { center: p.face.center, normal: p.face.normal ?? [0, 0, 0] };
      const i = d.faces.findIndex((f) => near(f.center, ref.center));
      if (i >= 0) d.faces.splice(i, 1);
      else d.faces.push(ref);
    } else if (d.type === "mirror" && this.pickTarget === "plane") {
      if (p.kind === "plane") d.plane = p.def;
      else if (p.kind === "face" && p.face.normal) d.plane = { label: "モデルの面", origin: p.face.center, xDir: perp(p.face.normal), normal: p.face.normal };
      else return;
    } else return;
    this.renderForm();
    this.changed();
  }

  /** 選んだエッジ・面をビューポートで強調表示 */
  private syncSel() {
    const d = this.draft;
    const picks: Pick[] = [];
    const edgePick = (e: EdgeRef): Pick => ({ kind: "edge", edge: { id: -1, type: "", a: e.a, b: e.b, mid: e.mid, length: 0 }, point: e.mid });
    const facePick = (f: FaceRef): Pick => ({ kind: "face", face: { id: -1, type: "", center: f.center, normal: f.normal, area: 0 }, point: f.center });
    if (d.type === "fillet" || d.type === "chamfer") {
      d.edges.forEach((e) => picks.push(edgePick(e)));
      (d.faces ?? []).forEach((f) => picks.push(facePick(f)));
    }
    if (d.type === "shell" || d.type === "draft" || d.type === "thread") d.faces.forEach((f) => picks.push(facePick(f)));
    if (d.type === "flange") d.edges.forEach((e) => picks.push(edgePick(e)));
    if (d.type === "linpattern") for (const a of [d.dir, d.dir2]) if (a?.kind === "edge") picks.push(edgePick(a.edge));
    if (d.type === "circpattern" && d.axis.kind === "edge") picks.push(edgePick(d.axis.edge));
    this.host.setViewSelection(picks);
  }

  ok() {
    const d = this.draft;
    // 赤い欄がある・プレビューで作れなかった → 確定しない（エラーのフィーチャーを増やさない）
    const prob = this.fieldProblem();
    if (prob) {
      this.updateOk();
      this.form.querySelector<HTMLInputElement>(".field.error input")?.focus();
      this.statusEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      return;
    }
    if (this.buildError) {
      this.setStatus(false, `${this.buildError}（このままでは作れないので、まだ確定できません。値を直すか「キャンセル」を押してください）`);
      this.statusEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      return;
    }
    if ((d.type === "extrude" || d.type === "revolve") && !d.sketchId) return this.setStatus(false, "スケッチを選んでください。");
    if (d.type === "extrude" && this.pickTarget === "upto" && !d.upTo) return this.setStatus(false, "止める面をクリックしてください（「止め方」を「距離」に戻すこともできます）。");
    if ((d.type === "fillet" || d.type === "chamfer") && !d.edges.length && !d.faces?.length) return this.setStatus(false, "エッジまたは面を1つ以上選んでください。");
    if (d.type === "shell" && !d.faces.length) return this.setStatus(false, "取り除く面を1つ以上選んでください。");
    if (d.type === "thread" && !d.faces.length) return this.setStatus(false, "ねじ山を付ける円筒の面を 1 つ以上選んでください。");
    if (d.type === "flange" && !d.edges.length) return this.setStatus(false, "曲げる縁（板の表面の縁のエッジ）を 1 つ以上選んでください。");
    if (d.type === "gear") {
      const prob = gearProblem(d.module, d.teeth, d.pressureAngle, d.bore);
      if (prob) return this.setStatus(false, prob);
    }
    if (d.type === "draft" && !d.faces.length) return this.setStatus(false, "抜き勾配をつける面を1つ以上選んでください。");
    if (d.type === "rib" && !d.sketchId) return this.setStatus(false, "リブの線を描いたスケッチを選んでください。");
    if (d.type === "hole" && !d.sketchId && !d.points?.length) return this.setStatus(false, "穴の位置がありません。平らな面の、穴をあけたい場所をクリックしてください。");
    if (d.type === "loft" && new Set(d.sketchIds).size < 2) return this.setStatus(false, "異なる断面スケッチを2つ以上選んでください。");
    if (d.type === "sweep" && d.profileId === d.pathId) return this.setStatus(false, "断面とパスには別々のスケッチを選んでください。");
    this.host.setPickMode([], null);
    this.host.finish(d, this.editingId);
  }

  cancel() {
    this.host.setPickMode([], null);
    this.host.finish(null, this.editingId);
  }
}

const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3;
const samePlane = (a: PlaneDef, b: PlaneDef) => near(a.origin, b.origin) && near(a.normal, b.normal);
function perp(n: [number, number, number]): [number, number, number] {
  const ref: [number, number, number] = Math.abs(n[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
  const x: [number, number, number] = [ref[0] - d * n[0], ref[1] - d * n[1], ref[2] - d * n[2]];
  const l = Math.hypot(...x);
  return [x[0] / l, x[1] / l, x[2] / l];
}
export { fmt };
