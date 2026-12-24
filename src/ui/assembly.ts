// アセンブリ作業画面：部品の挿入・移動・合致（メイト）
import type { CadDocument, MeshResult, Vec3 } from "../model/types";
import { keepStepExclude, stepImport, orientSlider, applyPose, currentMateValue, hasValue, mateUnit, savePose, setMateValue, sliderRefs, sweepMate, dragSolve, ignoredPair, qrot, add as vadd, assemblyDof, dirWorld, unit, driveGears, phaseGears, explodeOffsets, gearModule, gearTeeth, gearTrain, MATE_LABEL, newAssembly, toWorld, qaxis, qmul, resnapGeom, rotateAbout, solveAssembly, mateError, stepPart, type AsmComponent, type AsmDocument, type Mate, type MateGeom, type MateType, type PartRef } from "../model/assembly";
import { ensurePermission, handlePath, hasPermission, openPicker, readHandle, readRecent, recentById, recentFiles, rememberFile, saveAs, writeTo, type Handle, type RecentEntry } from "./files";
import { asmFromFile, asmToFile, compAppearance, dirOf, fileNameOf, isAbsPath, joinPath } from "../model/asmfile";
import { ASM_SCRIPT_HELP, AsmRunner, asmToScript, type AsmCommand } from "../model/asmscript";
import { desktopFileExists, desktopHandle, findDesktopFile, isDesktop, readDesktopFile } from "./desktop";
import { STD_CATEGORIES, type StdCategory } from "../model/stdparts";
import { normalizeQuery } from "../model/search";
import type { KernelClient } from "../kernel/client";
import type { Pick, Viewport } from "../viewer/viewport";
import { askNumber, askText, dialog, h, icon, openMenu, snackbar, tip } from "./components";
import { download } from "./files";
import type { Interference } from "../kernel/build";
import { uid } from "../sketch/ops";
import type { RibbonTab } from "./app";
import { assemblyMass, type PartMassProps } from "../model/asmmass";
import { fmtMass, MATERIALS, materialOf } from "../model/materials";
import { stdPartDialog } from "./stdparts";

export interface AsmHost {
  vp: Viewport;
  kernel: KernelClient;
  cmdBtn(o: { id: string; label: string; icon: string; key?: string; termId?: string; tipText?: string; onClick: () => void; active?: boolean; disabled?: boolean; primary?: boolean }): HTMLElement;
  group(label: string, items: (HTMLElement | null)[], contextual?: boolean): HTMLElement;
  setPickMode(kinds: ("face" | "edge" | "plane")[], handler: ((p: Pick) => void) | null): void;
  learnNow(termId: string, ctx: string): void;
  openTerm(id: string): void;
  currentPart(): CadDocument;
  /** 編集中のパーツのファイル（未保存なら null） */
  currentPartRef(): PartRef | null;
  /** 参照先のパーツを開いて編集する */
  editPart(ref: PartRef): void;
  changed(): void;
  exit(): void;
  /** メイキング映像（組み上がっていく様子の動画）を作る */
  makingVideo(): void;
  /** 計算中の表示 */
  busy(on: boolean): void;
  /** 部品をドラッグで動かしてよいか（計測・断面の面選びなどの最中は動かさない） */
  canDrag(): boolean;
  /** AI 連携のボタン */
  aiButton(): HTMLElement;
}

/** 参照の状態：ok＝最新 / perm＝ファイルへのアクセス許可が必要 / missing＝ファイルが見つからない */
type LinkState = "ok" | "perm" | "missing";

/** need：選べる面（plane＝平らな面、axis＝円筒面、any＝どちらでも、tangent＝少なくとも1つは円筒面） */
const MATE_INFO: Record<MateType, { icon: string; term: string; need: "plane" | "axis" | "any" | "tangent"; hint: string; flip: boolean }> = {
  coincident: { icon: "join_inner", term: "mate", need: "plane", flip: true, hint: "向かい合わせたい平らな面を、2つの部品から1つずつクリック" },
  concentric: { icon: "adjust", term: "concentric", need: "axis", flip: false, hint: "軸をそろえたい円筒面（穴の内面・軸の外周）を、2つの部品から1つずつクリック" },
  distance: { icon: "straighten", term: "mate", need: "plane", flip: true, hint: "間隔をあけたい平らな面を2つクリック（距離は後で入力）" },
  parallel: { icon: "density_large", term: "parallel", need: "any", flip: false, hint: "平行にしたい面（平らな面か円筒面）を、2つの部品から1つずつクリック。位置は動かさず、向きだけそろえます" },
  perpendicular: { icon: "keyboard_capslock", term: "perpendicular", need: "any", flip: false, hint: "直角にしたい面（平らな面か円筒面）を、2つの部品から1つずつクリック" },
  angle: { icon: "architecture", term: "mate", need: "any", flip: true, hint: "角度をつけたい面を2つクリック（角度は後で入力）。ヒンジやリンクの開き具合を決めます" },
  tangent: { icon: "line_curve", term: "tangent", need: "tangent", flip: true, hint: "接するようにしたい面をクリック（円筒面と平らな面、または円筒面どうし）。ローラーやカムの接触に使います" },
  gear: { icon: "settings", term: "gear-mate", need: "axis", flip: true, hint: "かみ合わせる2つの歯車の、軸になる円筒面（中心の穴の内面など）を1つずつクリック。歯数の比で回転が連動します（位置は変えません）" },
  slider: { icon: "swap_horiz", term: "mate", need: "axis", flip: false, hint: "直動（スライダー）：ガイドの軸とスライドする部品の穴など、円筒面を1つずつクリック。軸に沿ってだけ動き、軸のまわりには回りません。動く範囲を決めると「動かす」で往復させられます" },
};
const MATE_ORDER: MateType[] = ["coincident", "concentric", "distance", "parallel", "perpendicular", "angle", "tangent", "gear", "slider"];

export class AssemblyWorkspace {
  asm: AsmDocument = newAssembly();
  selected: string | null = null;
  mateTool: { type: MateType; first: { geom: MateGeom; pick: Pick } | null } | null = null;
  pane: HTMLElement;
  private body = h("div", { class: "pane-body" });
  private meshCache = new Map<string, MeshResult | null>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  step = 10;
  /** 保存先のアセンブリファイル */
  fileHandle: Handle | null = null;
  dirty = false;
  linkState = new Map<string, LinkState>();

  constructor(private host: AsmHost) {
    this.pane = h("section", { class: "pane", "aria-label": "アセンブリ" }, h("div", { class: "pane-header" }, icon("widgets"), tip(h("span", { class: "grow" }, "アセンブリ"), { title: "アセンブリ", termId: "assembly" })), this.body);
  }

  // ---------- 状態 ----------
  /** 干渉チェックの結果（null＝まだ調べていない／配置が変わった） */
  interf: Interference[] | null = null;
  /** 分解図 */
  explodeOn = false;
  explode = 0.6;

  // ---------- モーション（歯車を回す） ----------
  /** 合致の値を動かすモーション（スライダー・距離・角度を、動く範囲の中で往復させる）。base：始める前の部品の位置と値 */
  slide: { mateId: string; value: number; dir: 1 | -1; speed: number; playing: boolean; base: { pos: Vec3; rot: [number, number, number, number] }[]; baseValue: number | null; last: number; raf: number } | null = null;
  /** 動かしながらの干渉チェックの結果 */
  sweep: { mateId: string; rows: { value: number; hits: { a: string; b: string; volume: number }[] }[] } | null = null;

  /** 再生中のモーション。base：始める前の部品の位置（止めたら戻す） */
  motion: { driver: string; rpm: number; playing: boolean; angle: number; base: { pos: Vec3; rot: [number, number, number, number] }[]; last: number; raf: number } | null = null;

  startMotion() {
    const train = gearTrain(this.asm);
    if (train.length < 2) return snackbar("モーションで回すには、歯車合致でつながった部品が必要です。リボンの「歯車」合致で2つの歯車をつなぎましょう。", { kind: "warn", action: { label: "歯車合致とは？", run: () => this.host.openTerm("gear-mate") } });
    if (this.motion) return;
    if (this.mateTool) this.cancelMate();
    this.explodeOn = false;
    this.interf = null;
    const driver = train.find((id) => !this.comp(id)?.grounded) ?? train[0];
    this.motion = { driver, rpm: 20, playing: true, angle: 0, base: this.asm.components.map((c) => ({ pos: c.pos, rot: c.rot })), last: performance.now(), raf: 0 };
    this.host.learnNow("motion-study", "アセンブリ：モーション");
    this.applyView();
    this.tick();
    this.render();
    this.host.changed();
  }

  /** 動く範囲のある合致（距離・角度・スライダー） */
  rangedMates(): Mate[] {
    return this.asm.mates.filter((m) => hasValue(m) && m.min !== undefined && m.max !== undefined && m.max > m.min);
  }

  /** 合致の値を、動く範囲の中で往復させる */
  startSlide(mateId?: string) {
    const list = this.rangedMates();
    const m = list.find((x) => x.id === mateId) ?? list[0];
    if (!m) return snackbar("動かすには、距離・角度・スライダー合致に「動く範囲」を決めてください（合致の一覧の ↔ ボタン）。", { kind: "warn" });
    if (this.motion) this.stopMotion();
    if (this.slide) this.stopSlide();
    if (this.mateTool) this.cancelMate();
    this.explodeOn = false;
    this.interf = null;
    const v0 = currentMateValue(this.asm, m) ?? m.min!;
    const span = m.max! - m.min!;
    this.slide = {
      mateId: m.id,
      value: Math.min(m.max!, Math.max(m.min!, v0)),
      dir: 1,
      speed: span / 3,
      playing: true,
      base: this.asm.components.map((c) => ({ pos: c.pos, rot: c.rot })),
      baseValue: m.type === "slider" ? (m.offset ?? null) : currentMateValue(this.asm, m),
      last: performance.now(),
      raf: 0,
    };
    this.host.learnNow("motion-study", "アセンブリ：モーション");
    this.applyView();
    this.slideTick();
    this.render();
    this.host.changed();
  }

  /** 動かすのをやめて、部品の位置と合致の値を元に戻す */
  stopSlide() {
    const s = this.slide;
    if (!s) return;
    cancelAnimationFrame(s.raf);
    this.asm.components.forEach((c, i) => s.base[i] && ((c.pos = s.base[i].pos), (c.rot = s.base[i].rot)));
    const m = this.asm.mates.find((x) => x.id === s.mateId);
    if (m) {
      if (s.baseValue === null) delete m.offset;
      else setMateValue(m, s.baseValue);
    }
    this.slide = null;
    this.applyView();
    this.render();
    this.host.changed();
  }

  /** 合致の値を value にした姿勢を表示する */
  private poseSlide() {
    const s = this.slide;
    const m = s && this.asm.mates.find((x) => x.id === s.mateId);
    if (!s || !m) return;
    setMateValue(m, s.value);
    solveAssembly(this.asm);
    this.host.vp.setComponentPoses(this.asm.components.map((c) => ({ id: c.id, pos: c.pos, rot: c.rot })));
    const el = this.body.querySelector("[data-slide-value]");
    if (el) el.textContent = `${+s.value.toFixed(2)} ${mateUnit(m)}`;
    const r = this.body.querySelector("[data-slide-range]") as HTMLInputElement | null;
    if (r && document.activeElement !== r) r.value = String(s.value);
  }

  private slideTick = () => {
    const s = this.slide;
    const m = s && this.asm.mates.find((x) => x.id === s.mateId);
    if (!s || !m) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - s.last) / 1000);
    s.last = now;
    if (s.playing) {
      s.value += s.dir * s.speed * dt;
      // 範囲の端で折り返す（往復）
      if (s.value >= m.max!) ((s.value = m.max!), (s.dir = -1));
      if (s.value <= m.min!) ((s.value = m.min!), (s.dir = 1));
    }
    this.poseSlide();
    s.raf = requestAnimationFrame(this.slideTick);
  };

  /** 動かしながらの干渉チェック：動く範囲を steps 回に分けて動かし、それぞれで干渉チェックをする */
  async sweepInterference(mateId: string, steps = 10) {
    const m = this.asm.mates.find((x) => x.id === mateId);
    if (!m || m.min === undefined || m.max === undefined) return;
    const playing = this.slide?.playing;
    if (this.slide) this.slide.playing = false;
    this.host.busy(true);
    try {
      const items = () => this.asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot }));
      const rows = await sweepMate(this.asm, mateId, m.min, m.max, steps, async () =>
        (await this.host.kernel.interference(items())).filter((f) => !ignoredPair(this.asm, f.a, f.b)).map((f) => ({ a: f.a, b: f.b, volume: f.volume })),
      );
      this.sweep = { mateId, rows: rows.map((r) => ({ value: r.value, hits: r.result })) };
    } catch (e) {
      snackbar(`動かしながらの干渉チェックができませんでした：${(e as Error).message}`, { kind: "warn" });
    } finally {
      this.host.busy(false);
      if (this.slide) {
        this.slide.playing = !!playing;
        this.slide.last = performance.now();
        this.poseSlide();
      }
    }
    const bad = this.sweep?.rows.filter((r) => r.hits.length).length ?? 0;
    snackbar(bad ? `動く範囲のうち ${bad} か所の位置で、部品が重なります。` : "動く範囲のどこでも、部品は重なりません。", { kind: bad ? "warn" : "info" });
    this.render();
  }

  private slidePanel(): HTMLElement[] {
    const s = this.slide;
    const m = s && this.asm.mates.find((x) => x.id === s.mateId);
    if (!s || !m) return [];
    const name = (id: string) => this.comp(id)?.name ?? "?";
    const label = (x: Mate) => `${MATE_LABEL[x.type]}：${name(x.a.comp)} ↔ ${name(x.b.comp)}`;
    const sel = h(
      "select",
      { "aria-label": "動かす合致", onchange: (e: Event) => this.startSlide((e.target as HTMLSelectElement).value) },
      this.rangedMates().map((x) => h("option", { value: x.id, ...(x.id === m.id ? { selected: "" } : {}) }, label(x))),
    );
    const range = h("input", { type: "range", min: String(m.min), max: String(m.max), step: "any", value: String(s.value), "aria-label": "合致の値", class: "explode-range", "data-slide-range": "" }) as HTMLInputElement;
    range.addEventListener("input", () => {
      s.playing = false;
      s.value = Number(range.value);
      this.poseSlide();
      const b = this.body.querySelector("[data-slide-play]");
      if (b) b.replaceChildren(icon("play_arrow"), "再生");
    });
    const sw = this.sweep?.mateId === m.id ? this.sweep : null;
    return [
      h("div", { class: "asm-sec" }, tip(h("span", { class: "term-link" }, "モーション"), { title: "モーション", termId: "motion-study" }), "（合致を動かす）"),
      h("div", { class: "field" }, h("label", {}, "動かす合致"), sel),
      h("div", { class: "asm-row explode-row" }, h("span", {}, `${m.min}`), range, h("span", {}, `${m.max}`)),
      h("span", { class: "sub", "data-slide-value": "" }, `${+s.value.toFixed(2)} ${mateUnit(m)}`),
      h(
        "div",
        { class: "asm-row" },
        h("button", { class: "btn tonal small", "data-slide-play": "", onclick: () => ((s.playing = !s.playing), (s.last = performance.now()), this.render()) }, icon(s.playing ? "pause" : "play_arrow"), s.playing ? "一時停止" : "再生"),
        h("button", { class: "btn text small", "data-sweep": "", onclick: () => void this.sweepInterference(m.id) }, icon("report"), "範囲の干渉チェック"),
        h("button", { class: "btn text small", "data-slide-stop": "", onclick: () => this.stopSlide() }, icon("stop"), "終了"),
      ),
      ...(sw
        ? [
            h(
              "ul",
              { class: "tree", "data-sweep-result": String(sw.rows.filter((r) => r.hits.length).length) },
              sw.rows.map((r) =>
                h(
                  "li",
                  { class: "tree-item", onclick: () => ((s.playing = false), (s.value = r.value), this.poseSlide(), this.render()) },
                  icon(r.hits.length ? "error" : "check_circle", r.hits.length ? "err filled" : ""),
                  h("span", { class: "name" }, `${+r.value.toFixed(2)} ${mateUnit(m)}`),
                  h("span", { class: "sub" }, r.hits.length ? r.hits.map((x) => `${name(x.a)} と ${name(x.b)}（${+x.volume.toFixed(1)} mm³）`).join("、") : "重なりなし"),
                ),
              ),
            ),
          ]
        : []),
      h("p", { class: "hint-text" }, "表示だけを動かしています。終了すると、部品と合致の値は元に戻ります。結果の行をクリックすると、その位置にします。"),
    ];
  }

  /** モーションを止めて、部品を元の位置に戻す */
  stopMotion() {
    if (this.slide) this.stopSlide();
    const m = this.motion;
    if (!m) return;
    cancelAnimationFrame(m.raf);
    this.asm.components.forEach((c, i) => m.base[i] && ((c.pos = m.base[i].pos), (c.rot = m.base[i].rot)));
    this.motion = null;
    this.applyView();
    this.render();
    this.host.changed();
  }

  /** モーションの角度 angle（原動の部品の回転角、ラジアン）の姿勢を表示 */
  private poseMotion() {
    const m = this.motion;
    if (!m) return new Map<string, number>();
    this.asm.components.forEach((c, i) => ((c.pos = m.base[i].pos), (c.rot = m.base[i].rot)));
    const turned = driveGears(this.asm, m.driver, m.angle);
    this.host.vp.setComponentPoses(this.asm.components.map((c) => ({ id: c.id, pos: c.pos, rot: c.rot })));
    return turned;
  }

  private tick = () => {
    const m = this.motion;
    if (!m) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - m.last) / 1000);
    m.last = now;
    if (m.playing) m.angle += (m.rpm / 60) * 2 * Math.PI * dt;
    const turned = this.poseMotion();
    // 回転数の表示（毎フレームは重いので、文字だけ書き換える）
    for (const [id, th] of turned) {
      const el = this.body.querySelector(`[data-turns="${id}"]`);
      if (el) el.textContent = `${(th / (2 * Math.PI)).toFixed(2)} 回転`;
    }
    m.raf = requestAnimationFrame(this.tick);
  };

  private motionPanel(): HTMLElement[] {
    const m = this.motion;
    if (!m) return [];
    const train = gearTrain(this.asm);
    const name = (id: string) => this.comp(id)?.name ?? "?";
    const sel = h(
      "select",
      { "aria-label": "原動の部品", onchange: (e: Event) => ((m.driver = (e.target as HTMLSelectElement).value), (m.angle = 0), this.render()) },
      train.map((id) => h("option", { value: id, ...(id === m.driver ? { selected: "" } : {}) }, name(id))),
    );
    const speed = h("input", { type: "range", min: "2", max: "120", value: String(m.rpm), "aria-label": "回転の速さ", class: "explode-range" });
    const speedLabel = h("span", { class: "sub" }, `毎分 ${m.rpm} 回転`);
    speed.addEventListener("input", () => {
      m.rpm = Number((speed as HTMLInputElement).value);
      speedLabel.textContent = `毎分 ${m.rpm} 回転`;
    });
    // 部品ごとの回転数（歯数の比どおりになっているか）
    const rpmOf = new Map<string, number>();
    {
      const save = this.asm.components.map((c) => ({ pos: c.pos, rot: c.rot }));
      this.asm.components.forEach((c, i) => ((c.pos = m.base[i].pos), (c.rot = m.base[i].rot)));
      for (const [id, th] of driveGears(this.asm, m.driver, 1)) rpmOf.set(id, th);
      this.asm.components.forEach((c, i) => ((c.pos = save[i].pos), (c.rot = save[i].rot)));
    }
    return [
      h("div", { class: "asm-sec" }, tip(h("span", { class: "term-link" }, "モーション"), { title: "モーション", termId: "motion-study" })),
      h("div", { class: "field" }, h("label", {}, "原動（回す部品）"), sel),
      h("div", { class: "asm-row explode-row" }, h("span", {}, "遅い"), speed, h("span", {}, "速い")),
      speedLabel,
      h(
        "ul",
        { class: "tree", "data-motion": "" },
        [...rpmOf].map(([id, k]) =>
          h(
            "li",
            { class: "tree-item" },
            icon("settings"),
            h("span", { class: "name" }, name(id)),
            h("span", { class: "sub", "data-rpm": id }, id === m.driver ? "原動" : `${k < 0 ? "逆" : "同じ向き"}・×${+Math.abs(k).toFixed(3)}`),
            h("span", { class: "sub", "data-turns": id }, ""),
          ),
        ),
      ),
      h(
        "div",
        { class: "asm-row" },
        h("button", { class: "btn tonal small", "data-motion-play": "", onclick: () => ((m.playing = !m.playing), (m.last = performance.now()), this.render()) }, icon(m.playing ? "pause" : "play_arrow"), m.playing ? "一時停止" : "再生"),
        h("button", { class: "btn text small", onclick: () => ((m.angle = 0), this.poseMotion()) }, icon("restart_alt"), "最初から"),
        h("button", { class: "btn text small", "data-motion-stop": "", onclick: () => this.stopMotion() }, icon("stop"), "終了"),
      ),
      h("p", { class: "hint-text" }, "表示だけを動かしています。終了すると、部品は元の位置に戻ります。"),
    ];
  }

  private snapshot() {
    if (this.motion || this.slide) this.stopMotion();
    this.interf = null;
    this.sweep = null;
    this.dirty = true;
    this.undoStack.push(JSON.stringify(this.asm));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }
  undo() {
    this.stopMotion();
    const p = this.undoStack.pop();
    if (!p) return;
    this.redoStack.push(JSON.stringify(this.asm));
    this.asm = JSON.parse(p);
    this.interf = null;
    this.refresh();
  }
  redo() {
    this.stopMotion();
    const n = this.redoStack.pop();
    if (!n) return;
    this.undoStack.push(JSON.stringify(this.asm));
    this.asm = JSON.parse(n);
    this.interf = null;
    this.refresh();
  }
  comp(id: string | null) {
    return this.asm.components.find((c) => c.id === id) ?? null;
  }

  /** 部品のメッシュを作って表示を更新 */
  async refresh() {
    for (const c of this.asm.components) {
      const key = JSON.stringify(c.part);
      if (!this.meshCache.has(key)) {
        const res = await this.host.kernel.build(c.part);
        this.meshCache.set(key, res.mesh);
      }
    }
    this.applyView();
    this.render();
    this.host.changed();
  }

  /** 部品の中心（ワールド座標）：メッシュの外形の箱の中心 */
  private centers(): Map<string, Vec3> {
    const out = new Map<string, Vec3>();
    for (const c of this.asm.components) {
      const m = this.meshCache.get(JSON.stringify(c.part));
      if (!m || !m.vertices.length) continue;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < m.vertices.length; i += 3)
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], m.vertices[i + k]);
          hi[k] = Math.max(hi[k], m.vertices[i + k]);
        }
      out.set(c.id, toWorld(c, [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2]));
    }
    return out;
  }

  /** 分解図のずらし量（分解図がオフなら null） */
  private explodeMap(): Map<string, Vec3> | null {
    if (!this.explodeOn || this.explode <= 0) return null;
    const centers = this.centers();
    // 部品の大きさに合わせた間隔
    let size = 30;
    for (const c of this.asm.components) {
      const m = this.meshCache.get(JSON.stringify(c.part));
      if (!m) continue;
      let r = 0;
      for (let i = 0; i < m.vertices.length; i += 3) r = Math.max(r, Math.hypot(m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]));
      size = Math.max(size, r);
    }
    return explodeOffsets(this.asm, centers, this.explode * size * 1.2);
  }

  /** ビューの表示だけ更新（分解図・干渉の重ね表示） */
  applyView() {
    const offs = this.explodeMap();
    const list = this.asm.components
      .map((c) => ({ id: c.id, mesh: this.meshCache.get(JSON.stringify(c.part))!, appearance: compAppearance(c), pos: offs?.get(c.id) ? vadd(c.pos, offs.get(c.id)!) : c.pos, rot: c.rot }))
      .filter((c) => !!c.mesh);
    this.host.vp.setComponents(list);
    if (offs) {
      const centers = this.centers();
      const lines: number[] = [];
      for (const [id, o] of offs) {
        const c = centers.get(id);
        if (c && Math.hypot(...o) > 1e-6) lines.push(...c, ...vadd(c, o));
      }
      this.host.vp.setAsmOverlay({ meshes: [], lines });
    } else if (this.interf?.length) this.host.vp.setAsmOverlay({ meshes: this.interf, lines: [] });
    else this.host.vp.setAsmOverlay(null);
    // 部品が動いたら重心の印も動かす
    this.updateCog();
  }

  // ---------- 検査・分解図・部品表 ----------
  async checkInterference() {
    if (this.asm.components.length < 2) return snackbar("干渉チェックには2つ以上の部品が必要です。", { kind: "warn" });
    this.explodeOn = false;
    this.host.busy(true);
    try {
      this.interf = (await this.host.kernel.interference(this.asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot })))).filter((f) => !ignoredPair(this.asm, f.a, f.b));
    } catch (e) {
      this.host.busy(false);
      return snackbar(`干渉チェックができませんでした：${(e as Error).message}`, { kind: "warn" });
    }
    this.host.busy(false);
    this.host.learnNow("interference-check", "アセンブリ：干渉チェック");
    this.applyView();
    this.render();
    this.host.changed();
    const n = this.interf.length;
    snackbar(n ? `${n} か所で部品が重なっています（赤く表示）。` : "部品どうしの干渉（重なり）はありません。", { kind: n ? "warn" : "info" });
  }

  toggleExplode() {
    this.explodeOn = !this.explodeOn;
    if (this.explodeOn && this.explode <= 0) this.explode = 0.6;
    if (this.explodeOn) this.host.learnNow("exploded-view", "アセンブリ：分解図");
    this.applyView();
    this.render();
    this.host.changed();
  }

  /** 部品表（BOM）：同じ部品をまとめて個数を数える */
  async bom() {
    if (!this.asm.components.length) return snackbar("部品がありません。", { kind: "warn" });
    this.host.learnNow("bom", "アセンブリ：部品表");
    // 同じ部品の判定：参照ファイルが同じ、または名前と体積が同じ（内部の id が違っても同じ形とみなす）
    const volOf = new Map<string, number | null>();
    for (const c of this.asm.components) {
      const k = JSON.stringify(c.part);
      if (!volOf.has(k)) volOf.set(k, (await this.host.kernel.mass(c.part).catch(() => null))?.volume ?? null);
    }
    // 同じ部品（同じ形・同じ材料・同じ入力質量）をまとめる。質量は部品ごとの材料で計算する
    const groups = new Map<string, { name: string; file: string; qty: number; part: CadDocument; volume: number | null; material: string; mass: number | null }>();
    for (const c of this.asm.components) {
      const volume = volOf.get(JSON.stringify(c.part)) ?? null;
      const name = c.part.name || c.name.replace(/<\d+>$/, "");
      const material = c.material ?? c.part.material ?? "a5052";
      const mass = typeof c.massOverride === "number" ? c.massOverride : volume === null ? null : (volume / 1000) * materialOf(material).density;
      const key = `${c.ref ? `ref:${c.ref.recentId}` : `${name}|${volume?.toFixed(3)}`}|${material}|${c.massOverride ?? ""}`;
      const g = groups.get(key);
      if (g) g.qty++;
      else groups.set(key, { name, file: c.ref?.file ?? "（アセンブリ内に保存）", qty: 1, part: c.part, volume, material, mass });
    }
    const rows = [...groups.values()];
    const body = h("tbody");
    const fmt1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("ja-JP");
    const matName = (id: string) => materialOf(id).name;
    const renderRows = () => {
      const total = rows.reduce((s, r) => s + (r.mass ?? 0) * r.qty, 0);
      body.replaceChildren(
        ...rows.map((r, i) =>
          h("tr", { "data-bom-row": String(i + 1) }, h("td", {}, String(i + 1)), h("td", {}, r.name), h("td", { class: "sub" }, r.file), h("td", { class: "sub" }, matName(r.material)), h("td", { class: "num" }, String(r.qty)), h("td", { class: "num" }, r.volume === null ? "—" : fmt1(r.volume / 1000)), h("td", { class: "num" }, r.mass === null ? "—" : fmt1(r.mass * r.qty))),
        ),
        h("tr", { class: "total" }, h("td", {}, ""), h("td", {}, "合計"), h("td", {}, ""), h("td", {}, ""), h("td", { class: "num" }, String(rows.reduce((s, r) => s + r.qty, 0))), h("td", {}, ""), h("td", { class: "num", "data-bom-total": "" }, fmt1(total))),
      );
    };
    renderRows();
    const csv = () => {
      const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
      const lines = [["番号", "部品名", "ファイル", "材料", "個数", "体積 (cm3)", "質量 (g)"].map(q).join(",")];
      rows.forEach((r, i) => lines.push([String(i + 1), r.name, r.file, matName(r.material), String(r.qty), r.volume === null ? "" : (r.volume / 1000).toFixed(2), r.mass === null ? "" : (r.mass * r.qty).toFixed(1)].map(q).join(",")));
      // Excel で文字化けしないよう BOM 付き UTF-8
      download(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }), `${this.asm.name}_部品表.csv`);
      return false;
    };
    dialog(
      [
        h("h2", {}, "部品表（BOM）"),
        h("p", { class: "hint-text" }, "同じ部品（同じファイル・同じ形・同じ材料）はまとめて個数を数えます。質量は部品ごとの材料で計算した、個数分の合計です。材料は「重さ・重心」で部品ごとに変えられます。"),
        h("div", { class: "cfg-table-wrap" }, h("table", { class: "cfg-table bom-table" }, h("thead", {}, h("tr", {}, ...["番号", "部品名", "ファイル", "材料", "個数", "体積 (cm³)", "質量 (g)"].map((t) => h("th", {}, t)))), body)),
      ],
      [
        { label: "CSV で保存", kind: "text", run: csv },
        { label: "閉じる", kind: "filled" },
      ],
    );
  }

  /** 干渉チェックの結果・分解図の量 */
  // ---------- 重さ・重心 ----------
  massOn = false;
  /** 部品の形ごとの体積・重心（形状計算の結果を覚えておく） */
  private massCache = new Map<string, PartMassProps | null>();
  private massLoading = false;

  async toggleMass() {
    this.massOn = !this.massOn;
    if (this.massOn) {
      this.host.learnNow("center-of-gravity", "アセンブリ：重さ・重心");
      await this.loadMass();
    }
    this.updateCog();
    this.host.changed();
    this.render();
  }

  /** まだ計算していない部品の体積・重心を求める */
  private async loadMass() {
    const todo = this.asm.components.filter((c) => !this.massCache.has(JSON.stringify(c.part)));
    if (!todo.length || this.massLoading) return;
    this.massLoading = true;
    this.host.busy(true);
    try {
      for (const c of todo) {
        const k = JSON.stringify(c.part);
        if (this.massCache.has(k)) continue;
        const mp = await this.host.kernel.mass(c.part).catch(() => null);
        this.massCache.set(k, mp ? { volume: mp.volume, center: mp.center } : null);
      }
    } finally {
      this.massLoading = false;
      this.host.busy(false);
    }
  }

  massSummary() {
    return assemblyMass(this.asm, (p) => this.massCache.get(JSON.stringify(p)) ?? null);
  }

  /** 重心の印を、いまの部品の位置で描き直す */
  private updateCog() {
    if (!this.massOn) return this.host.vp.setCogMarker(null);
    const s = this.massSummary();
    this.host.vp.setCogMarker(s.cog);
  }

  private massInfo(): HTMLElement[] {
    if (!this.massOn) return [];
    if (this.asm.components.some((c) => !this.massCache.has(JSON.stringify(c.part)))) {
      void this.loadMass().then(() => (this.updateCog(), this.render()));
      return [h("div", { class: "asm-sec" }, "重さ・重心"), h("div", { class: "status-msg info" }, icon("hourglass_top"), "計算中…")];
    }
    const s = this.massSummary();
    const lim = this.asm.weightLimit;
    const totalKg = s.total / 1000;
    const limitInput = h("input", { type: "text", inputmode: "decimal", class: "asm-step", value: lim ? String(lim) : "", placeholder: "なし", "aria-label": "重量制限（kg）", "data-mass": "limit" });
    limitInput.addEventListener("keydown", (e) => e.stopPropagation());
    limitInput.addEventListener("change", () => {
      const v = Number((limitInput as HTMLInputElement).value.replace(/kg$/i, ""));
      this.snapshot();
      if ((limitInput as HTMLInputElement).value.trim() === "" || !(v > 0)) delete this.asm.weightLimit;
      else this.asm.weightLimit = v;
      this.render();
    });
    const verdict = lim
      ? totalKg <= lim
        ? h("div", { class: "status-msg ok", "data-mass": "ok" }, icon("check_circle"), h("div", {}, `重量制限 ${lim} kg まで、あと ${fmtMass((lim - totalKg) * 1000)}`))
        : h("div", { class: "status-msg error", "data-mass": "over" }, icon("error"), h("div", {}, `重量制限 ${lim} kg を ${fmtMass((totalKg - lim) * 1000)} こえています`))
      : null;
    const fmt1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString("ja-JP");
    const out: (HTMLElement | null)[] = [
      h("div", { class: "asm-sec" }, tip(h("span", { class: "term-link" }, "重さ・重心"), { title: "重心", termId: "center-of-gravity" })),
      h("div", { class: "mass-total", "data-mass": "total" }, fmtMass(s.total)),
      h("div", { class: "asm-row" }, h("span", {}, "重量制限"), limitInput, h("span", {}, "kg")),
      verdict,
      s.cog ? h("div", { class: "hint-text", "data-mass": "cog" }, `重心 (X, Y, Z) = ${s.cog.map(fmt1).join(", ")} mm。3D 画面の点が重心で、点線は真下の床まで。床の印が、タイヤや脚で囲まれた範囲の内側にあれば倒れません。`) : null,
      h(
        "table",
        { class: "mass-table" },
        s.rows.map((r) => {
          const c = this.comp(r.id)!;
          const sel = h("select", { "aria-label": `${r.name} の材料`, "data-mass-mat": r.id, disabled: r.override }, MATERIALS.map((m) => h("option", { value: m.id, ...(m.id === r.material ? { selected: "" } : {}) }, m.name)));
          sel.addEventListener("change", () => {
            this.snapshot();
            c.material = (sel as HTMLSelectElement).value;
            this.updateCog();
            this.render();
          });
          const edit = tip(
            h("button", {
              class: "icon-btn small",
              "aria-label": "質量を直接入力",
              onclick: async () => {
                const v = await askNumber("質量を直接入力", `「${r.name}」の質量（g）。モーターなど買ってくる部品は、カタログの重さを入れます。0 で入力をやめ、材料から計算します。`, Math.round(r.mass * 10) / 10, "g");
                if (v === null) return;
                this.snapshot();
                if (v > 0) c.massOverride = v;
                else delete c.massOverride;
                this.updateCog();
                this.render();
              },
            }, icon(r.override ? "edit_note" : "edit")),
            { title: r.override ? "直接入力した質量（クリックで変更）" : "質量を直接入力" },
          );
          return h("tr", {}, h("td", { class: "name" }, r.name), h("td", {}, sel), h("td", { class: "num", "data-mass-row": r.id }, fmtMass(r.mass), r.override ? h("span", { class: "sub" }, "（入力）") : null), h("td", {}, edit));
        }),
      ),
      h("p", { class: "hint-text" }, "材料は部品ごとに選べます（最初はパーツで選んだ材料、なければアルミ A5052）。3D プリント部品は中身 100% として計算するので、実際は充填率の分だけ軽くなります。"),
    ];
    return out.filter((x): x is HTMLElement => !!x);
  }

  private inspectInfo(): HTMLElement[] {
    const out: HTMLElement[] = [];
    const name = (id: string) => this.comp(id)?.name ?? "?";
    if (this.explodeOn) {
      const range = h("input", { type: "range", min: "0", max: "100", value: String(Math.round(this.explode * 100)), "aria-label": "分解の量", class: "explode-range" });
      range.addEventListener("input", () => {
        this.explode = Number(range.value) / 100;
        this.applyView();
      });
      out.push(h("div", { class: "asm-sec" }, tip(h("span", { class: "term-link" }, "分解図"), { title: "分解図", termId: "exploded-view" })), h("div", { class: "asm-row explode-row" }, h("span", {}, "閉じる"), range, h("span", {}, "開く")), h("p", { class: "hint-text" }, "表示だけを動かしています（部品の位置や合致は変わりません）。"));
    }
    if (this.interf) {
      out.push(h("div", { class: "asm-sec" }, tip(h("span", { class: "term-link" }, "干渉チェック"), { title: "干渉チェック", termId: "interference-check" }), ` ${this.interf.length} 件`));
      if (!this.interf.length) out.push(h("div", { class: "status-msg ok", "data-interf": "0" }, icon("check_circle"), h("div", {}, "部品どうしの重なりはありません。")));
      else
        out.push(
          h(
            "ul",
            { class: "tree", "data-interf": String(this.interf.length) },
            this.interf.map((f) =>
              h(
                "li",
                { class: "tree-item", onclick: () => ((this.selected = f.b), this.render()) },
                icon("warning", "err"),
                h("span", { class: "name" }, `${name(f.a)} ↔ ${name(f.b)}`),
                h("span", { class: "sub" }, `${(Math.round(f.volume * 100) / 100).toLocaleString("ja-JP")} mm³`),
              ),
            ),
          ),
        );
    }
    return out;
  }

  // ---------- 参照（リンク） ----------
  /**
   * 参照している部品ファイルを読み直して、形が変わっていれば差し替える。
   * interactive=true のとき（ボタンを押したときなど）は、ファイルへのアクセス許可を求める。
   * 変わった部品の数を返す。
   */
  async syncRefs(interactive = false): Promise<number> {
    // 同じファイルを指す部品はまとめて読む。デスクトップ版で場所（source）が分かれば、それで読む
    const groups = new Map<string, AsmComponent[]>();
    for (const c of this.asm.components) {
      const k = linkKey(c);
      if (k) groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    if (!groups.size) return 0;
    const cur = this.host.currentPartRef();
    const curPath = cur ? handlePath((await recentById(cur.recentId))?.handle) : null;
    const latest = new Map<string, CadDocument>();
    const found: string[] = [];
    for (const comps of groups.values()) {
      const c0 = comps[0];
      const setState = (s: LinkState) => comps.forEach((x) => this.linkState.set(x.id, s));
      const put = (doc: CadDocument) => (comps.forEach((x) => latest.set(x.id, doc)), setState("ok"));
      // いま編集中のパーツなら、保存前でもその内容を使う（SOLIDWORKS と同じ）
      if (cur && (c0.ref?.recentId === cur.recentId || (curPath && c0.source && samePath(curPath, c0.source)))) {
        put(structuredClone(this.host.currentPart()));
        continue;
      }
      if (isDesktop && c0.source) {
        let path = c0.source;
        if (!(await desktopFileExists(path))) {
          // 見つからなければ、アセンブリのファイルと同じフォルダ（とその下）から、同じ名前のファイルを探す
          const dir = this.fileDir();
          const hit = dir ? await findDesktopFile(dir, fileNameOf(path)) : null;
          if (!hit) {
            setState("missing");
            continue;
          }
          path = hit;
          await this.pointTo(comps, path, refKindOf(path));
          found.push(fileNameOf(path));
        }
        try {
          const text = new TextDecoder().decode(await readDesktopFile(path));
          put(parsePart(fileNameOf(path), text, refKindOf(path)));
        } catch {
          setState("missing");
        }
        continue;
      }
      const ref = c0.ref;
      if (!ref) {
        setState("missing");
        continue;
      }
      const e = await recentById(ref.recentId);
      if (!e) {
        setState("missing");
        continue;
      }
      let perm = (await hasPermission(e.handle, "read")) ? "granted" : "prompt";
      if (perm !== "granted" && interactive) perm = (await ensurePermission(e.handle, "read")) ? "granted" : "denied";
      if (perm !== "granted") {
        setState("perm");
        continue;
      }
      try {
        put(parsePart(ref.file, await (await readHandle(e.handle)).text(), ref.kind));
      } catch {
        setState("missing");
      }
    }
    if (found.length) {
      this.dirty = true;
      snackbar(`見つからなかった部品のファイルを、アセンブリと同じフォルダの中で見つけて、つなぎ直しました：${[...new Set(found)].join("、")}。保存すると、新しい場所を覚えます。`);
    }
    return this.replaceParts(latest);
  }

  /** .masm のあるフォルダ（デスクトップ版で、保存してあるとき） */
  private fileDir(): string | null {
    const p = handlePath(this.fileHandle);
    return p ? dirOf(p) : null;
  }

  /** 部品の参照先を path のファイルにする（デスクトップ版） */
  private async pointTo(comps: AsmComponent[], path: string, kind: PartRef["kind"]) {
    const recentId = await rememberFile(desktopHandle(path), kind);
    for (const c of comps) {
      c.source = path;
      if (recentId) c.ref = { file: fileNameOf(path), recentId, kind };
    }
  }

  /**
   * 部品の形を差し替える（部品の id → 新しい形）。形が変わった部品の合致の面は探し直す。
   * 変わった部品の数を返す
   */
  private async replaceParts(latest: Map<string, CadDocument>): Promise<number> {
    const changedComps: AsmComponent[] = [];
    for (const c of this.asm.components) {
      const doc = latest.get(c.id);
      if (!doc) continue;
      const next = keepStepExclude(c.part, structuredClone(doc));
      if (JSON.stringify(next) === JSON.stringify(c.part)) continue;
      c.part = next;
      changedComps.push(c);
    }
    if (!changedComps.length) {
      this.render();
      return 0;
    }
    this.dirty = true;
    await this.refresh();
    // 形が変わった部品の合致の面を探し直す
    const broken: string[] = [];
    for (const m of this.asm.mates) {
      for (const side of ["a", "b"] as const) {
        const c = changedComps.find((x) => x.id === m[side].comp);
        if (!c) continue;
        const faces = this.meshCache.get(JSON.stringify(c.part))?.faces ?? [];
        const g = resnapGeom(m[side], faces);
        if (g) m[side] = g;
        else broken.push(m.id);
      }
    }
    if (broken.length) this.asm.mates = this.asm.mates.filter((m) => !broken.includes(m.id));
    if (this.asm.mates.length) solveAssembly(this.asm);
    await this.refresh();
    if (broken.length) snackbar(`部品の形が変わり、合致の相手の面が見つからなくなったため、合致を ${broken.length} 個削除しました。`, { kind: "warn" });
    return changedComps.length;
  }

  /**
   * 参照先を選び直す（部品のファイルを移したとき・別のファイルに差し替えるとき）。
   * 同じファイルを指していた部品は、まとめて新しいファイルを指すようにする。合致は残し、面は新しい形から探し直す
   */
  async relink(id: string, pre?: { file: File; handle: Handle | null }) {
    const c = this.comp(id);
    if (!c) return;
    let r;
    try {
      r = pre ?? (await openPicker(["part", "step"]));
    } catch (e) {
      return snackbar(`ファイルを開けませんでした：${(e as Error).message}`, { kind: "warn" });
    }
    if (!r) return;
    const kind = refKindOf(r.file.name);
    let part: CadDocument;
    try {
      part = parsePart(r.file.name, await r.file.text(), kind);
    } catch (e) {
      return snackbar(`「${r.file.name}」を部品にできません：${(e as Error).message}`, { kind: "warn" });
    }
    const key = linkKey(c);
    const targets = key ? this.asm.components.filter((x) => linkKey(x) === key) : [c];
    this.snapshot();
    const path = handlePath(r.handle);
    const recentId = r.handle ? await rememberFile(r.handle, kind) : null;
    for (const t of targets) {
      if (recentId) t.ref = { file: r.file.name, recentId, kind };
      if (path) t.source = path;
      this.linkState.set(t.id, recentId || path ? "ok" : "missing");
    }
    const n = await this.replaceParts(new Map(targets.map((t) => [t.id, part])));
    this.render();
    this.host.changed();
    snackbar(`${targets.length > 1 ? `${targets.length} 個の部品` : `「${c.name}」`}の参照先を「${r.file.name}」にしました${n ? "（形も新しくしました）" : ""}。`);
  }

  /** ボタン：部品を更新 */
  async updateRefsInteractive() {
    const n = await this.syncRefs(true);
    const bad = [...this.linkState.values()].filter((s) => s !== "ok").length;
    if (bad) snackbar("読み込めなかった部品があります。ファイルを移した場合は、一覧の切れた鎖のボタンから選び直せます（合致はそのまま）。", { kind: "warn" });
    else snackbar(n ? `${n} 個の部品を最新の内容に更新しました。` : "すべての部品は最新です。");
  }

  unlink(id: string) {
    const c = this.comp(id);
    if (!c || !linkKey(c)) return;
    this.snapshot();
    delete c.ref;
    delete c.source;
    this.linkState.delete(id);
    this.render();
    snackbar(`「${c.name}」の参照を外しました。以後、元のファイルを直してもこの部品は変わりません。`);
  }

  // ---------- 挿入 ----------
  /** いま編集中のパーツを挿入（ファイルに保存済みなら参照として） */
  async insertCurrent() {
    const ref = this.host.currentPartRef();
    await this.insert(this.host.currentPart(), undefined, ref ?? undefined);
    if (!ref) snackbar("このパーツはまだファイルに保存されていないので、コピーとして挿入しました。保存してから挿入すると、パーツを直したときアセンブリにも反映されます。", { kind: "warn" });
  }

  // ---------- 部品ライブラリ（左の列のタブ） ----------
  /** 部品ライブラリ：アセンブリに入れられる部品の一覧。クリックか、3D 画面へのドラッグで挿入する */
  readonly library = h("section", { class: "pane aux lib-pane", "aria-label": "部品ライブラリ", "data-tab-label": "部品", "data-tab-icon": "inventory_2" });
  /** ドラッグ中の部品の挿入（3D 画面に落としたら呼ぶ） */
  private libDrag: (() => Promise<void>) | null = null;
  private libFilter = "";

  /** 3D 画面に部品を落とした */
  async libraryDrop(): Promise<boolean> {
    const run = this.libDrag;
    this.libDrag = null;
    if (!run) return false;
    await run();
    return true;
  }
  libraryDragging() {
    return !!this.libDrag;
  }

  /** 最近のファイル（パーツ・STEP）を部品として挿入する */
  private async insertRecent(e: RecentEntry) {
    const file = await readRecent(e);
    if (!file) return snackbar(`「${e.name}」が見つからないか、開く許可がありません。「ファイルから」で選び直してください。`, { kind: "warn" });
    try {
      const text = await file.text();
      const isStep = e.kind === "step";
      const part: CadDocument = isStep ? stepPart(e.name, text) : JSON.parse(text);
      if (!isStep && (part.version !== 1 || !Array.isArray(part.features))) throw new Error("パーツのファイルではありません");
      await this.insert(part, undefined, { file: e.name, recentId: e.id, kind: isStep ? "step" : "part" });
    } catch (err) {
      snackbar(`挿入できませんでした：${(err as Error).message}`, { kind: "warn" });
    }
  }

  async renderLibrary(samples: () => Promise<{ bracket: CadDocument; pin: CadDocument }>) {
    const recent = (await recentFiles()).filter((e) => e.kind === "part" || e.kind === "step").slice(0, 15);
    const cur = this.host.currentPart();
    type Item = { key: string; label: string; sub?: string; icon: string; run: () => Promise<void> | void };
    const sec = (title: string, ic: string, items: Item[], empty?: string) => {
      const list = items.map((it) => {
        const li = h(
          "li",
          {
            class: "lib-item",
            draggable: "true",
            role: "button",
            tabindex: "0",
            "data-lib": it.key,
            "data-search": `${it.label} ${it.sub ?? ""} ${title}`,
            title: "クリックで挿入（3D 画面へドラッグしても入れられます）",
            onclick: () => void it.run(),
            onkeydown: (ev: KeyboardEvent) => ev.key === "Enter" && void it.run(),
          },
          icon(it.icon),
          h("span", { class: "lib-name" }, it.label, it.sub ? h("small", {}, it.sub) : null),
          icon("add"),
        );
        li.addEventListener("dragstart", (ev) => {
          this.libDrag = async () => void (await it.run());
          ev.dataTransfer?.setData("application/x-katachi-part", it.key);
          if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "copy";
        });
        li.addEventListener("dragend", () => setTimeout(() => (this.libDrag = null), 0));
        return li;
      });
      return h("div", { class: "lib-sec", "data-lib-sec": title }, h("div", { class: "lib-head" }, icon(ic), title), list.length ? h("ul", { class: "lib-list" }, list) : empty ? h("p", { class: "hint-text lib-empty" }, empty) : null);
    };
    const std = (id: StdCategory) => () =>
      this.insertStd(id);
    const filter = h("input", { type: "search", class: "lib-filter", placeholder: "部品を探す", value: this.libFilter, "aria-label": "部品を探す", "data-lib-filter": "" });
    const body = h("div", { class: "pane-body lib-body" });
    const apply = () => {
      const q = normalizeQuery(this.libFilter);
      for (const s of body.querySelectorAll<HTMLElement>(".lib-sec")) {
        let any = false;
        for (const li of s.querySelectorAll<HTMLElement>(".lib-item")) {
          const hit = !q || normalizeQuery(li.dataset.search ?? "").includes(q);
          li.hidden = !hit;
          any ||= hit;
        }
        s.hidden = !!q && !any;
      }
    };
    filter.addEventListener("input", () => ((this.libFilter = filter.value), apply()));
    filter.addEventListener("keydown", (e) => e.stopPropagation());
    body.replaceChildren(
      sec("いまのパーツ", "edit_square", cur.features.length ? [{ key: "current", label: cur.name, sub: "編集中のパーツ", icon: "add_box", run: () => this.insertCurrent() }] : [], "パーツの画面で形を作ると、ここから入れられます。"),
      sec(
        "最近のパーツ",
        "history",
        recent.map((e) => ({ key: `recent:${e.id}`, label: e.name.replace(/\.(mcad\.json|step|stp)$/i, ""), sub: `${e.kind === "step" ? "STEP" : "パーツ"}・${new Date(e.at).toLocaleDateString("ja-JP")}`, icon: e.kind === "step" ? "deployed_code_history" : "deployed_code", run: () => this.insertRecent(e) })),
        "保存したり開いたりしたパーツが、ここに並びます。",
      ),
      sec("標準部品", "hardware", STD_CATEGORIES.map((c) => ({ key: `std:${c.id}`, label: c.label, sub: `${c.sizes[0].size} 〜 ${c.sizes[c.sizes.length - 1].size}`, icon: c.icon, run: std(c.id) }))),
      sec("サンプル", "category", [
        { key: "sample:bracket", label: "取り付けブラケット", icon: "category", run: async () => this.insert((await samples()).bracket) },
        { key: "sample:pin", label: "段付きピン", sub: "⌀8 の穴に入る", icon: "push_pin", run: async () => this.insert((await samples()).pin) },
      ]),
      h("button", { class: "btn tonal small lib-file", "data-lib": "file", onclick: () => void this.insertFromFile() }, icon("file_open"), "ファイルから選ぶ…"),
    );
    apply();
    this.library.replaceChildren(
      h("div", { class: "pane-header" }, icon("inventory_2"), tip(h("span", { class: "grow" }, "部品ライブラリ"), { title: "部品ライブラリ", termId: "parts-library", text: "アセンブリに入れられる部品の一覧です。クリックするか、3D 画面へドラッグして入れます。" })),
      h("div", { class: "lib-filter-wrap" }, filter),
      body,
    );
  }

  /** 標準部品（ボルト・ベアリングなど）を選んで挿入する */
  insertStd(first?: StdCategory) {
    stdPartDialog("挿入", (r, count) => {
      void (async () => {
        for (let i = 0; i < count; i++) {
          await this.insert(r.doc, r.name);
          // モーターなど、質量の目安がある部品は、その値を入れておく
          if (r.mass) {
            const c = this.asm.components[this.asm.components.length - 1];
            c.massOverride = r.mass;
          }
        }
        this.host.learnNow("standard-parts", "アセンブリ：標準部品");
        this.render();
        this.host.changed();
      })();
    }, first);
  }

  async insert(part: CadDocument, name?: string, ref?: PartRef) {
    this.snapshot();
    const n = this.asm.components.filter((c) => c.part.name === part.name).length;
    const first = this.asm.components.length === 0;
    // 既存の部品と重ならないよう、右側に並べて置く
    const maxX = Math.max(0, ...this.asm.components.map((c) => c.pos[0] + 60));
    const comp: AsmComponent = { id: uid("k"), name: `${name ?? part.name}<${n + 1}>`, part: structuredClone(part), pos: first ? [0, 0, 0] : [maxX + 40, 0, 0], rot: [0, 0, 0, 1], grounded: first, ...(ref ? { ref } : {}) };
    // デスクトップ版では、部品のファイルの場所も覚える（保存すると .masm からの相対パスになり、フォルダごと移しても開ける）
    const path = ref ? handlePath((await recentById(ref.recentId))?.handle) : null;
    if (path) comp.source = path;
    this.asm.components.push(comp);
    if (ref) this.linkState.set(comp.id, "ok");
    this.selected = comp.id;
    await this.refresh();
    if (first) snackbar(`「${comp.name}」を挿入しました。最初の部品は「固定」になり、ほかの部品をこれに合わせていきます。`, { action: { label: "固定とは？", run: () => this.host.openTerm("fix") } });
    this.host.vp.fit();
  }

  removeComp(id: string) {
    this.snapshot();
    this.asm.components = this.asm.components.filter((c) => c.id !== id);
    this.asm.mates = this.asm.mates.filter((m) => m.a.comp !== id && m.b.comp !== id);
    if (this.selected === id) this.selected = null;
    this.refresh();
  }

  toggleGround(id: string) {
    const c = this.comp(id);
    if (!c) return;
    this.snapshot();
    c.grounded = !c.grounded;
    this.render();
    this.host.changed();
  }

  move(d: Vec3) {
    const c = this.comp(this.selected);
    if (!c) return snackbar("動かす部品を一覧から選んでください。", { kind: "warn" });
    if (c.grounded) return snackbar("固定された部品は動かせません。固定を解除してください。", { kind: "warn" });
    this.snapshot();
    c.pos = [c.pos[0] + d[0], c.pos[1] + d[1], c.pos[2] + d[2]];
    this.afterMove();
  }

  rotate(axis: Vec3, deg: number) {
    const c = this.comp(this.selected);
    if (!c) return snackbar("回転する部品を一覧から選んでください。", { kind: "warn" });
    if (c.grounded) return snackbar("固定された部品は回転できません。", { kind: "warn" });
    this.snapshot();
    rotateAbout(c, qaxis(axis, (deg * Math.PI) / 180), c.pos);
    this.afterMove();
  }

  private afterMove() {
    // 合致があれば満たしなおす（合致で決まっていない方向だけ動く）
    if (this.asm.mates.length) solveAssembly(this.asm);
    this.refresh();
  }

  // ---------- 合致 ----------
  startMate(type: MateType) {
    if (this.asm.components.length < 2) return snackbar("合致には2つ以上の部品が必要です。先に部品を挿入してください。", { kind: "warn" });
    this.mateTool = { type, first: null };
    this.host.setPickMode(["face"], (p) => this.onMatePick(p));
    this.host.learnNow(MATE_INFO[type].term, `アセンブリ：${MATE_LABEL[type]}合致`);
    this.host.vp.clearSelection();
    this.render();
    this.host.changed();
  }

  cancelMate() {
    this.mateTool = null;
    this.host.setPickMode([], null); // 「部品を選ぶ」に戻す
    this.host.vp.clearSelection();
    this.render();
    this.host.changed();
  }

  hint(): string {
    if (this.mateTool) return this.mateTool.first ? "2つ目の部品の面をクリック" : MATE_INFO[this.mateTool.type].hint;
    if (!this.asm.components.length) return "「現在のパーツ」や「サンプル部品」を挿入して始めましょう。";
    if (this.dragState?.active) return "合致を守ったまま動かしています。離すと止まります。";
    return "部品をクリックで選択、ドラッグで動かします（合致を守って動きます）。リボンの「一致」「同心」で部品どうしの位置関係を決めます。";
  }

  // ---------- ドラッグで動かす ----------
  /** 動かしたあとに干渉チェックをするか */
  collideOn = false;
  private dragState: { comp: string; point: Vec3; x: number; y: number; active: boolean; grab: Vec3; target: Vec3 | null; raf: number } | null = null;

  /**
   * 3D 画面のマウス操作。左ボタンで部品をつかんで動かす。
   * 押しただけ（動かさない）ならふだんどおりのクリック（部品の選択）になるよう、押した瞬間は横取りしない（passClicks）
   */
  dragHandler() {
    return {
      passClicks: true,
      down: (ev: PointerEvent) => {
        this.dragState = null;
        if (ev.button !== 0 || ev.altKey || !this.host.canDrag() || this.mateTool || this.motion || this.slide || this.explodeOn) return false;
        const p = this.host.vp.pick(ev);
        const id = p && p.kind !== "plane" ? p.comp : undefined;
        const c = id ? this.comp(id) : undefined;
        if (!p || !c || c.grounded) return false;
        this.dragState = { comp: c.id, point: p.point, x: ev.clientX, y: ev.clientY, active: false, grab: [0, 0, 0], target: null, raf: 0 };
        return false;
      },
      move: (ev: PointerEvent) => {
        const d = this.dragState;
        if (!d) return false;
        if (!(ev.buttons & 1)) {
          this.dragState = null;
          return false;
        }
        if (!d.active) {
          if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) < 5) return true;
          // 動かし始め：元に戻せるように記録し、つかんだ点を「部品の中の座標」にしておく
          const c = this.comp(d.comp)!;
          this.snapshot();
          d.active = true;
          d.grab = qrot([-c.rot[0], -c.rot[1], -c.rot[2], c.rot[3]], [d.point[0] - c.pos[0], d.point[1] - c.pos[1], d.point[2] - c.pos[2]]);
          this.selected = c.id;
          this.interf = null;
          this.host.vp.renderer.domElement.setPointerCapture(ev.pointerId);
          this.host.learnNow("drag-component", "アセンブリ：部品を動かす");
          this.host.changed();
        }
        // つかんだ点を通り、画面に平行な平面の上で、マウスの位置を目標にする
        d.target = this.host.vp.rayPoint(ev, d.point, this.host.vp.viewDir());
        if (!d.raf) d.raf = requestAnimationFrame(() => this.dragFrame());
        return true;
      },
      up: () => {
        const d = this.dragState;
        this.dragState = null;
        if (!d?.active) return;
        cancelAnimationFrame(d.raf);
        if (d.target) dragSolve(this.asm, d.comp, d.grab, d.target);
        this.applyView();
        this.render();
        this.host.changed();
        if (this.collideOn && this.asm.components.length > 1) void this.checkInterference();
      },
    };
  }

  /** 1 フレームに 1 回だけ解く（マウスの動きが速くても重くならない） */
  private dragFrame() {
    const d = this.dragState;
    if (!d) return;
    d.raf = 0;
    if (!d.target) return;
    dragSolve(this.asm, d.comp, d.grab, d.target);
    // 形は作り直さず、位置と向きだけを変える（速い）
    this.host.vp.setComponentPoses(this.asm.components.map((c) => ({ id: c.id, pos: c.pos, rot: c.rot })));
    this.updateCog();
  }

  toggleCollide() {
    this.collideOn = !this.collideOn;
    snackbar(this.collideOn ? "部品を動かして離すたびに、干渉（ぶつかり）を調べます。" : "動かしたあとの干渉チェックをやめました。");
    this.host.learnNow("interference-check", "アセンブリ：ぶつかりの確認");
    this.host.changed();
  }

  private geomOf(p: Pick, need: "plane" | "axis" | "any" | "tangent"): MateGeom | null {
    if (p.kind !== "face" || !p.comp) return null;
    if (need !== "axis" && p.face.normal) return { comp: p.comp, point: p.face.center, dir: p.face.normal, kind: "plane" };
    if (need !== "plane" && p.face.axis) return { comp: p.comp, point: p.face.axis.point, dir: p.face.axis.dir, kind: "axis", r: p.face.axis.r };
    return null;
  }

  private async onMatePick(p: Pick) {
    const t = this.mateTool;
    if (!t) return;
    const need = MATE_INFO[t.type].need;
    const g = this.geomOf(p, need);
    if (!g) return snackbar(need === "plane" ? "平らな面を選んでください。" : need === "axis" ? "円筒面（穴の内側や軸の外周）を選んでください。" : "平らな面か円筒面を選んでください。", { kind: "warn" });
    if (!t.first) {
      t.first = { geom: g, pick: p };
      this.host.vp.selection = [p];
      this.host.vp.refreshHighlight();
      this.render();
      this.host.changed();
      return;
    }
    if (t.first.geom.comp === g.comp) return snackbar("別の部品の面を選んでください。", { kind: "warn" });
    if (t.type === "tangent" && t.first.geom.kind === "plane" && g.kind === "plane") return snackbar("正接合致には、少なくとも1つは円筒面を選んでください。", { kind: "warn" });
    let offset: number | undefined;
    let angle: number | undefined;
    if (t.type === "distance") {
      const v = await askNumber("距離合致", "面と面の距離", 10, "mm");
      if (v === null) return this.cancelMate();
      offset = v;
    }
    if (t.type === "angle") {
      const v = await askNumber("角度合致", "2つの面のなす角度（0〜180）", 45, "°");
      if (v === null) return this.cancelMate();
      if (!(v >= 0 && v <= 180)) return snackbar("角度は 0〜180° で入力してください。", { kind: "warn" });
      angle = v;
    }
    let ratio: number | undefined;
    let gearNote = "";
    if (t.type === "gear") {
      const A = this.comp(t.first.geom.comp)!, B = this.comp(g.comp)!;
      const ta = gearTeeth(A.part), tb = gearTeeth(B.part);
      if (ta && tb) {
        ratio = ta / tb;
        gearNote = `（歯数 ${ta} : ${tb}、「${B.name}」は ${ta / tb === 1 ? "同じ速さ" : `${+(ta / tb).toFixed(3)} 倍の速さ`}で逆向きに回ります）`;
        // かみ合う中心距離になっているか（モジュールが分かるとき）
        const ma = gearModule(A.part), mb = gearModule(B.part);
        if (ma && mb && Math.abs(ma - mb) > 1e-9) snackbar(`2つの歯車のモジュールが違います（${ma} と ${mb}）。かみ合う歯車はモジュールをそろえます。`, { kind: "warn" });
        else if (ma) {
          const want = (ma * (ta + tb)) / 2;
          const pa = toWorld(A, t.first.geom.point), pb = toWorld(B, g.point), da = unit(dirWorld(A, t.first.geom.dir));
          const v: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
          const along = v[0] * da[0] + v[1] * da[1] + v[2] * da[2];
          const dist = Math.hypot(v[0] - da[0] * along, v[1] - da[1] * along, v[2] - da[2] * along);
          if (Math.abs(dist - want) > 0.05) gearNote += ` なお、いまの中心距離は ${+dist.toFixed(2)}mm です。ちょうどかみ合う中心距離は ${+want.toFixed(2)}mm です。`;
        }
      } else {
        const v = await askNumber("歯車合致", "回転の比（1つ目の部品が 1 回転するとき、2つ目が何回転するか）", 1, "倍");
        if (v === null) return this.cancelMate();
        if (!(v > 0)) return snackbar("比は 0 より大きい値にしてください。", { kind: "warn" });
        ratio = v;
      }
    }
    this.snapshot();
    const mate: Mate = { id: uid("m"), type: t.type, a: t.first.geom, b: g, ...(offset !== undefined ? { offset } : {}), ...(angle !== undefined ? { angle } : {}), ...(ratio !== undefined ? { ratio } : {}) };
    if (mate.type === "slider") orientSlider(this.asm, mate);
    this.asm.mates.push(mate);
    // 歯車：歯と歯がぶつからない向きに合わせる
    if (mate.type === "gear") phaseGears(this.asm, mate);
    let err = solveAssembly(this.asm);
    // スライダー：軸をそろえたあとの向きのまま、軸のまわりに回らないようにする
    if (mate.type === "slider") {
      sliderRefs(this.asm, mate);
      err = solveAssembly(this.asm);
    }
    this.mateTool = null;
    this.host.setPickMode([], null);
    this.host.vp.clearSelection();
    await this.refresh();
    if (err > 1e-3) snackbar("合致どうしが矛盾している可能性があります（すべては満たせませんでした）。合致を見直してください。", { kind: "warn" });
    else if (t.type === "gear") snackbar(`歯車合致を追加しました${gearNote}「モーション」で回して確かめられます。`, { action: { label: "モーション", run: () => this.startMotion() } });
    else snackbar(`「${MATE_LABEL[t.type]}」合致を追加しました。`, { action: { label: "合致とは？", run: () => this.host.openTerm("mate") } });
  }

  flipMate(id: string) {
    const m = this.asm.mates.find((x) => x.id === id);
    if (!m || !MATE_INFO[m.type].flip) return;
    this.snapshot();
    m.aligned = !m.aligned;
    solveAssembly(this.asm);
    this.refresh();
  }

  /** 距離・角度合致の値を変える */
  async editMateValue(id: string) {
    const m = this.asm.mates.find((x) => x.id === id);
    if (!m) return;
    if (m.type === "slider") {
      const v = await askNumber("スライダー合致", "軸に沿った位置（1つ目の部品の面から）", +(currentMateValue(this.asm, m) ?? 0).toFixed(3), "mm");
      if (v === null) return;
      this.snapshot();
      m.offset = v;
      const err = solveAssembly(this.asm);
      await this.refresh();
      if (err > 1e-3) snackbar("その位置では、ほかの合致と矛盾します。", { kind: "warn" });
      return;
    }
    const isAng = m.type === "angle";
    const v = await askNumber(isAng ? "角度合致" : "距離合致", isAng ? "2つの面のなす角度（0〜180）" : "面と面の距離", (isAng ? m.angle : m.offset) ?? 0, isAng ? "°" : "mm");
    if (v === null) return;
    if (isAng && !(v >= 0 && v <= 180)) return snackbar("角度は 0〜180° で入力してください。", { kind: "warn" });
    this.snapshot();
    if (isAng) m.angle = v;
    else m.offset = v;
    const err = solveAssembly(this.asm);
    await this.refresh();
    if (err > 1e-3) snackbar("その値では、ほかの合致と矛盾します。", { kind: "warn" });
  }

  /** 姿勢（ポーズ）の一覧 */
  private posePanel(): HTMLElement[] {
    const a = this.asm;
    if (!a.components.length) return [];
    const poses = a.poses ?? [];
    return [
      h("div", { class: "asm-sec" }, `姿勢 ${poses.length}`),
      h(
        "ul",
        { class: "tree", "data-poses": String(poses.length) },
        poses.map((p) =>
          h(
            "li",
            { class: "tree-item", "data-pose": p.name },
            icon("accessibility_new"),
            h("span", { class: "name" }, p.name),
            tip(h("button", { class: "icon-btn small", "aria-label": "この姿勢にする", "data-pose-apply": p.name, onclick: () => void this.applyPoseInteractive(p.name) }, icon("play_arrow")), { title: "この姿勢にする" }),
            tip(h("button", { class: "icon-btn small", "aria-label": "姿勢を削除", onclick: () => this.deletePose(p.name) }, icon("delete")), { title: "姿勢を削除" }),
          ),
        ),
        ...(poses.length ? [] : [h("div", { class: "tree-empty" }, "部品の位置に名前を付けて保存すると、「上げた状態」「下げた状態」のように切り替えられます。")]),
      ),
      h("div", { class: "asm-row" }, h("button", { class: "btn text small", "data-pose-save": "", onclick: () => void this.savePoseInteractive() }, icon("add"), "いまの姿勢を保存")),
    ];
  }

  /** 合致で決まっていない動き（自由度）の表示 */
  private dofInfo(): HTMLElement[] {
    const a = this.asm;
    if (a.components.length < 2) return [];
    const { dof, free } = assemblyDof(a);
    const names = free.map((id) => a.components.find((c) => c.id === id)?.name ?? "").filter(Boolean);
    return [
      h(
        "div",
        { class: `status-msg ${dof === 0 ? "ok" : "info"}`, "data-dof": String(dof) },
        icon(dof === 0 ? "lock" : "lock_open"),
        h(
          "div",
          {},
          dof === 0 ? "すべての部品の位置が、合致で決まっています（完全定義）。" : `まだ動かせる方向が ${dof} つあります（`,
          dof === 0 ? null : tip(h("span", { class: "term-link" }, "自由度"), { title: "自由度", termId: "degrees-of-freedom" }),
          dof === 0 ? null : `）。動く部品：${names.join("、")}`,
        ),
      ),
    ];
  }

  /** STEP の部品の中のボディを選ぶ（付属のケーブルなどを外す） */
  async stepBodiesDialog(id: string) {
    const c = this.comp(id);
    const imp = c && stepImport(c.part);
    if (!c || !imp) return;
    this.host.busy(true);
    let all: { index: number; volume: number; min: Vec3; max: Vec3 }[];
    try {
      all = await this.host.kernel.stepBodies(imp.data);
    } catch (e) {
      this.host.busy(false);
      return snackbar(`STEP のボディを調べられませんでした：${(e as Error).message}`, { kind: "warn" });
    }
    this.host.busy(false);
    const ex = new Set(imp.exclude ?? []);
    const f2 = (v: number) => +v.toFixed(1);
    const boxes = all.map((b) =>
      h(
        "label",
        { class: "seed-row", "data-step-body": String(b.index) },
        h("input", { type: "checkbox", checked: !ex.has(b.index) }),
        h("span", {}, `ボディ ${b.index + 1}`),
        h("span", { class: "sub" }, `${f2(b.max[0] - b.min[0])} × ${f2(b.max[1] - b.min[1])} × ${f2(b.max[2] - b.min[2])} mm、${f2(b.volume)} mm³`),
      ),
    );
    dialog(
      [
        h("h2", {}, `STEP のボディ：${c.name}`),
        h("p", { class: "hint-text" }, "チェックを外したボディは、表示・干渉チェック・外形・重さから外します（付属のケーブルやコネクターなど）。部品を読み直しても外したままです。"),
        h("div", { class: "step-bodies" }, boxes),
      ],
      [
        { label: "キャンセル", run: () => {} },
        {
          label: "OK",
          kind: "filled",
          run: () => {
            const drop = boxes.map((el, i) => (!(el.querySelector("input") as HTMLInputElement).checked ? i : -1)).filter((i) => i >= 0);
            if (drop.length >= all.length) {
              snackbar("ボディを 1 つ以上は残してください。", { kind: "warn" });
              return false;
            }
            this.snapshot();
            c.part = structuredClone(c.part);
            const f = stepImport(c.part)!;
            if (drop.length) f.exclude = drop;
            else delete f.exclude;
            void this.refresh();
            snackbar(drop.length ? `ボディを ${drop.length} 個外しました。` : "すべてのボディを使います。");
          },
        },
      ],
    );
  }

  /** 動く範囲（最小・最大）を決める */
  async editMateRange(id: string) {
    const m = this.asm.mates.find((x) => x.id === id);
    if (!m || !hasValue(m)) return;
    const u = mateUnit(m);
    const now = currentMateValue(this.asm, m) ?? 0;
    const lo = await askNumber("動く範囲", `いちばん小さい値（いまは ${+now.toFixed(2)}${u}）`, m.min ?? +now.toFixed(2), u);
    if (lo === null) return;
    const hi = await askNumber("動く範囲", "いちばん大きい値", m.max ?? +(lo + (m.type === "angle" ? 90 : 50)).toFixed(2), u);
    if (hi === null) return;
    if (!(hi > lo)) return snackbar("いちばん大きい値は、いちばん小さい値より大きくしてください。", { kind: "warn" });
    this.snapshot();
    m.min = lo;
    m.max = hi;
    this.render();
    this.host.changed();
    snackbar(`動く範囲を ${lo}〜${hi}${u} にしました。`, { action: { label: "動かす", run: () => this.startSlide(m.id) } });
  }

  /** いまの姿勢に名前を付けて保存する */
  async savePoseInteractive() {
    const name = await askText("姿勢を保存", "姿勢の名前（「上げた状態」など）", `姿勢${(this.asm.poses?.length ?? 0) + 1}`);
    if (name === null || !name.trim()) return;
    this.snapshot();
    savePose(this.asm, name.trim());
    this.render();
    this.host.changed();
    snackbar(`いまの部品の位置を「${name.trim()}」として保存しました。`);
  }
  async applyPoseInteractive(name: string) {
    this.snapshot();
    const err = applyPose(this.asm, name);
    await this.refresh();
    snackbar(err > 1e-3 ? `「${name}」にしましたが、合致をすべては満たせませんでした。` : `姿勢「${name}」にしました。`, { kind: err > 1e-3 ? "warn" : "info" });
  }
  deletePose(name: string) {
    this.snapshot();
    this.asm.poses = (this.asm.poses ?? []).filter((x) => x.name !== name);
    if (!this.asm.poses.length) delete this.asm.poses;
    this.render();
    this.host.changed();
  }

  removeMate(id: string) {
    this.snapshot();
    this.asm.mates = this.asm.mates.filter((m) => m.id !== id);
    this.refresh();
  }

  onSelectPick(p: Pick) {
    if (p.kind === "plane" || !p.comp) return;
    this.selected = p.comp;
    this.host.vp.selection = [p];
    this.host.vp.refreshHighlight();
    this.host.learnNow("component", "選択中の部品");
    this.render();
  }

  // ---------- ファイル ----------
  /** 上書き保存（初回は保存先を選ぶ） */
  async save(as = false) {
    if (!this.asm.components.length) return snackbar("保存する部品がありません。", { kind: "warn" });
    // 部品の場所は .masm のフォルダからの相対パスに、同じ形は 1 回だけ入れる
    const json = (h: Handle | null) => {
      const p = handlePath(h);
      return asmToFile(this.asm, p ? dirOf(p) : null);
    };
    try {
      if (this.fileHandle && !as) {
        await writeTo(this.fileHandle, json(this.fileHandle));
        snackbar(`アセンブリを上書き保存しました：${this.fileHandle.name}`);
      } else {
        const r = await saveAs("assembly", this.asm.name, json);
        if (!r) return;
        this.fileHandle = r.handle;
        if (r.handle) await rememberFile(r.handle, "assembly");
        snackbar(`アセンブリを保存しました：${r.name}`);
      }
      this.dirty = false;
      this.host.changed();
    } catch (e) {
      snackbar(`保存できませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  /** アセンブリを開く。pre：すでに読んだファイル（ダブルクリックで開いたとき） */
  /** 新しいアセンブリ（いまのアセンブリは閉じる） */
  // ---------- 自動化：スクリプト ----------
  /** スクリプトで部品のファイルを読む（デスクトップ版はパス、ブラウザ版は「最近使ったファイル」から名前で探す） */
  private async scriptReadPart(file: string): Promise<{ part: CadDocument; source?: string; ref?: PartRef }> {
    const kind = refKindOf(file);
    if (isDesktop) {
      const dir = this.fileDir();
      const path = isAbsPath(file) ? file : dir ? joinPath(dir, file) : null;
      if (!path) throw new Error(`「${file}」は相対パスです。アセンブリを保存してからにするか、C:\\… のような絶対パスで書いてください。`);
      if (!(await desktopFileExists(path))) throw new Error(`ファイルがありません：${path}`);
      const part = parsePart(fileNameOf(path), new TextDecoder().decode(await readDesktopFile(path)), kind);
      const recentId = await rememberFile(desktopHandle(path), kind);
      return { part, source: path, ...(recentId ? { ref: { file: fileNameOf(path), recentId, kind } } : {}) };
    }
    const name = fileNameOf(file).toLowerCase();
    const e = (await recentFiles()).find((x) => (x.kind === "part" || x.kind === "step") && x.name.toLowerCase() === name);
    if (!e) throw new Error(`「${fileNameOf(file)}」が「最近使ったファイル」にありません。ブラウザ版では、一度開いたか保存したパーツだけを、ファイル名で入れられます。`);
    const f = await readRecent(e);
    if (!f) throw new Error(`「${e.name}」を読めませんでした（移動・削除されたか、許可がありません）。`);
    return { part: parsePart(e.name, await f.text(), e.kind === "step" ? "step" : "part"), ref: { file: e.name, recentId: e.id, kind: e.kind === "step" ? "step" : "part" } };
  }

  /** スクリプトの画面：アセンブリのコマンドを JSON で書いて実行する／いまのアセンブリをスクリプトにする */
  scriptDialog() {
    const area = h("textarea", { class: "script-area", spellcheck: "false", "aria-label": "スクリプト（JSON）", "data-script": "text" }) as HTMLTextAreaElement;
    const note = h("p", { class: "hint-text", "data-script": "note" });
    const fill = () => {
      const r = asmToScript(this.asm);
      area.value = JSON.stringify(r.commands, null, 2);
      note.textContent = r.skipped.length ? `ファイルとつながっていない部品（${r.skipped.join("、")}）は、スクリプトに書けないので入っていません。` : "";
    };
    fill();
    area.addEventListener("keydown", (e) => e.stopPropagation());
    const out = h("div", { class: "script-out", "data-script": "out" });
    const run = async () => {
      let cmds: AsmCommand[];
      try {
        const v = JSON.parse(area.value);
        cmds = Array.isArray(v) ? v : [v];
      } catch (e) {
        return out.replaceChildren(h("div", { class: "status-msg error" }, icon("error"), h("div", {}, `JSON として読めません：${(e as Error).message}`)));
      }
      out.replaceChildren(h("div", { class: "status-msg info" }, icon("hourglass_top"), "実行中…"));
      this.host.busy(true);
      const holder = { asm: structuredClone(this.asm) as AsmDocument | null };
      const runner = new AsmRunner(holder, {
        readPart: (f) => this.scriptReadPart(f),
        faces: async (part) => {
          const k = JSON.stringify(part);
          if (!this.meshCache.has(k)) this.meshCache.set(k, (await this.host.kernel.build(part)).mesh);
          return this.meshCache.get(k)?.faces ?? [];
        },
      });
      let r;
      try {
        r = await runner.runAll(cmds);
      } finally {
        this.host.busy(false);
      }
      const done = r.results.filter((x) => x.ok).length;
      if (done && holder.asm) {
        const fresh = holder.asm.components.some((c) => !this.asm.components.some((x) => x.id === c.id));
        this.snapshot();
        this.asm = holder.asm;
        for (const c of this.asm.components) if (linkKey(c) && !this.linkState.has(c.id)) this.linkState.set(c.id, "ok");
        await this.refresh();
        if (fresh) this.host.vp.fit();
      }
      out.replaceChildren(
        h("div", { class: `status-msg ${r.ok ? "ok" : "error"}`, "data-script": r.ok ? "ok" : "ng" }, icon(r.ok ? "check_circle" : "error"), h("div", {}, r.ok ? `${done} 個のコマンドを実行しました（Ctrl+Z で取り消せます）。` : "途中で止まりました（それまでの分は実行しました）。")),
        h("ol", { class: "script-results" }, r.results.map((x) => h("li", { class: x.ok ? "" : "ng" }, x.message))),
      );
    };
    dialog(
      [
        h("h2", {}, icon("data_object"), " アセンブリのスクリプト"),
        h("p", { class: "hint-text" }, "部品を入れる・動かす・合致を付ける・並べる操作を、JSON の配列で書いて「実行」します。最初は、いまのアセンブリを作り直すスクリプトが入っています（new_assembly から始まるので、実行するとアセンブリが作り直されます）。AI 連携（MCP）の run_assembly と同じコマンドです。"),
        note,
        area,
        h(
          "div",
          { class: "script-btns" },
          h("button", { class: "btn filled small", "data-script": "run", onclick: () => void run() }, icon("play_arrow"), "実行"),
          h("button", { class: "btn tonal small", onclick: () => (fill(), out.replaceChildren()) }, icon("restart_alt"), "いまのアセンブリをスクリプトに"),
          h(
            "button",
            {
              class: "btn text small",
              onclick: async (e: MouseEvent) => {
                const b = e.currentTarget as HTMLButtonElement;
                try {
                  await navigator.clipboard.writeText(area.value);
                  b.lastChild!.textContent = "コピーしました";
                } catch {
                  area.select();
                }
              },
            },
            icon("content_copy"),
            h("span", {}, "コピー"),
          ),
        ),
        out,
        h("details", { class: "script-help" }, h("summary", {}, "コマンドの書き方"), h("pre", {}, ASM_SCRIPT_HELP)),
      ],
      [{ label: "閉じる", kind: "text" }],
    );
    this.host.learnNow("script", "自動化：アセンブリのスクリプト");
  }

  async reset() {
    this.snapshot();
    this.asm = newAssembly();
    this.fileHandle = null;
    this.linkState.clear();
    this.selected = null;
    await this.refresh();
    this.dirty = false;
    this.render();
    this.host.changed();
  }

  /**
   * AI 連携：AI が作ったアセンブリを表示する（元に戻せる）。
   * 同じアセンブリの続き（部品の id が重なる）なら視点はそのまま、別のアセンブリなら全体を映す
   */
  async showFromAi(d: AsmDocument) {
    const same = d.components.some((c) => this.asm.components.some((x) => x.id === c.id)) || !d.components.length;
    this.snapshot();
    this.asm = structuredClone(d);
    this.fileHandle = null;
    this.linkState.clear();
    await this.refresh();
    if (!same || d.components.length === 1) this.host.vp.fit();
    this.render();
    this.host.changed();
  }

  async openAssembly(pre?: { file: File; handle: Handle | null }) {
    try {
      const r = pre ?? (await openPicker(["assembly"]));
      if (!r) return;
      const p = handlePath(r.handle);
      const d = asmFromFile(await r.file.text(), p ? dirOf(p) : null);
      this.snapshot();
      this.asm = d;
      this.fileHandle = r.handle;
      this.linkState.clear();
      if (r.handle) await rememberFile(r.handle, "assembly");
      await this.refresh();
      this.dirty = false;
      await this.syncRefs(false);
      this.host.vp.fit();
      this.render();
      this.host.changed();
      if ([...this.linkState.values()].includes("perm")) snackbar("参照している部品ファイルを読むには許可が必要です。「部品を更新」を押してください。", { action: { label: "部品を更新", run: () => this.updateRefsInteractive() } });
    } catch (e) {
      snackbar(`開けませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  /** パーツ（.mcad.json）または STEP を部品として挿入（参照として） */
  async insertFromFile() {
    try {
      const r = await openPicker(["part", "step"]);
      if (!r) return;
      const text = await r.file.text();
      const isStep = /\.(step|stp)$/i.test(r.file.name) || /^\s*ISO-10303-21/.test(text.slice(0, 100));
      let part: CadDocument;
      if (isStep) part = stepPart(r.file.name, text);
      else {
        part = JSON.parse(text);
        if (part.version !== 1 || !Array.isArray(part.features)) throw new Error("パーツのファイルではありません");
      }
      const kind = isStep ? "step" : "part";
      const recentId = r.handle ? await rememberFile(r.handle, kind) : null;
      await this.insert(part, undefined, recentId ? { file: r.file.name, recentId, kind } : undefined);
    } catch (e) {
      snackbar(`挿入できませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  // ---------- 表示 ----------
  ribbon(samples: () => Promise<{ bracket: CadDocument; pin: CadDocument }>): { pinned: HTMLElement[]; tabs: RibbonTab[] } {
    const c = this.host.cmdBtn.bind(this.host);
    const g = this.host.group.bind(this.host);
    const pinned = [
      g("アセンブリ", [c({ id: "exit-assembly", label: "パーツへ戻る", icon: "arrow_back", primary: true, onClick: () => this.host.exit(), tipText: "アセンブリを閉じて、パーツのモデリングに戻ります（アセンブリは保存しておけます）。" })], true),
    ];
    const insert = g("挿入", [
        c({ id: "insert-current", label: "現在のパーツ", icon: "add_box", termId: "component", onClick: () => this.insertCurrent(), tipText: "いま編集中のパーツを部品として挿入します。ファイルに保存済みなら参照として入り、パーツを直すとアセンブリにも反映されます。" }),
        c({
          id: "insert-sample",
          label: "サンプル部品",
          icon: "category",
          termId: "component",
          onClick: async () => {
            const s = await samples();
            const b = document.querySelector('[data-cmd="insert-sample"]')!.getBoundingClientRect();
            openMenu(b.left, b.bottom + 4, [
              { label: "取り付けブラケット", icon: "category", action: () => this.insert(s.bracket) },
              { label: "段付きピン（⌀8 の穴に入る）", icon: "push_pin", action: () => this.insert(s.pin) },
            ]);
          },
        }),
        c({ id: "insert-std", label: "標準部品", icon: "hardware", termId: "standard-parts", onClick: () => this.insertStd(), tipText: "ボルト・ナット・座金・ベアリング・アルミフレーム・スペーサー・モーターを、サイズを選んで挿入します。" }),
        c({ id: "insert-file", label: "ファイルから", icon: "file_open", termId: "external-reference", onClick: () => this.insertFromFile(), tipText: "保存したパーツ（.mcad.json）や STEP ファイルを、参照として挿入します。元のファイルを直すと「部品を更新」で反映されます。" }),
      ]);
    const moveGroup = g("動かす", [
      c({ id: "asm-collide", label: "ぶつかり確認", icon: "car_crash", termId: "interference-check", active: this.collideOn, disabled: this.asm.components.length < 2, onClick: () => this.toggleCollide(), tipText: "オンにすると、部品をドラッグして離すたびに干渉チェックをして、ぶつかっている所を赤く表示します。" }),
    ]);
    const mates = g("合致（メイト）", MATE_ORDER.map((t) =>
        c({ id: `mate-${t}`, label: MATE_LABEL[t], icon: MATE_INFO[t].icon, termId: MATE_INFO[t].term, active: this.mateTool?.type === t, disabled: this.asm.components.length < 2, onClick: () => (this.mateTool?.type === t ? this.cancelMate() : this.startMate(t)), tipText: MATE_INFO[t].hint }),
      ));
    const inspect = g("検査・動作", [
        c({ id: "asm-interference", label: "干渉チェック", icon: "report", termId: "interference-check", disabled: this.asm.components.length < 2, onClick: () => this.checkInterference(), tipText: "部品どうしが重なっている（ぶつかっている）ところを探して、赤く表示します。" }),
        c({ id: "asm-explode", label: "分解図", icon: "open_in_full", termId: "exploded-view", active: this.explodeOn, disabled: !this.asm.components.length, onClick: () => this.toggleExplode(), tipText: "合致の向きに沿って部品を離して表示し、組み立ての順番や構成を分かりやすくします。" }),
        c({
          id: "asm-motion",
          label: "モーション",
          icon: "motion_play",
          termId: "motion-study",
          active: !!this.motion || !!this.slide,
          disabled: gearTrain(this.asm).length < 2 && !this.rangedMates().length,
          onClick: () => (this.motion || this.slide ? this.stopMotion() : gearTrain(this.asm).length >= 2 ? this.startMotion() : this.startSlide()),
          tipText: "歯車合致でつながった部品を回したり、動く範囲を決めた合致（スライダー・距離・角度）を往復させたりして、動きを確かめます（表示だけを動かします）。動かしながらの干渉チェックもできます。",
        }),
        c({ id: "asm-mass", label: "重さ・重心", icon: "weight", termId: "center-of-gravity", active: this.massOn, disabled: !this.asm.components.length, onClick: () => void this.toggleMass(), tipText: "ロボット全体の重さと重心を計算します。部品ごとに材料を選べます。重量制限と比べたり、重心の位置で倒れにくさを確かめたりできます。" }),
        c({ id: "asm-bom", label: "部品表", icon: "list_alt", termId: "bom", disabled: !this.asm.components.length, onClick: () => this.bom(), tipText: "使っている部品と個数の一覧（BOM）を作ります。CSV で保存できます。" }),
      ]);
    const file = g("ファイル", [
        c({ id: "asm-sync", label: "部品を更新", icon: "sync", termId: "external-reference", onClick: () => this.updateRefsInteractive(), disabled: !this.asm.components.some((x) => x.ref), tipText: "参照している部品ファイルを読み直して、最新の形にします。" }),
        c({ id: "asm-save", label: "保存", icon: "save", onClick: () => this.save(), disabled: !this.asm.components.length, tipText: "アセンブリを保存します（Ctrl+S）。参照している部品は、ファイルの場所と最後に読んだ形の両方を保存します。" }),
        c({ id: "asm-open", label: "開く", icon: "folder_open", onClick: () => this.openAssembly() }),
        c({ id: "making-video", label: "メイキング映像", icon: "movie", termId: "making-video", disabled: !this.asm.components.length, onClick: () => this.host.makingVideo(), tipText: "部品が 1 つずつ飛んできて組み上がっていく様子を、カメラを回しながら動画（MP4）にします。" }),
      ]);
    return {
      pinned,
      tabs: [
        { id: "assemble", label: "組立", groups: [insert, mates, moveGroup] },
        { id: "inspect", label: "検査・モーション", groups: [inspect] },
        { id: "file", label: "ファイル", groups: [file] },
        {
          id: "auto",
          label: "自動化",
          groups: [
            g("スクリプト", [c({ id: "asm-script", label: "スクリプト", icon: "data_object", termId: "script", onClick: () => this.scriptDialog(), tipText: "アセンブリを組む操作（部品を入れる・動かす・合致を付ける・並べる）を、コマンド（JSON）の並びとして書いて実行します。いまのアセンブリをスクリプトにすることもできます。" })]),
            g("AI", [this.host.aiButton()]),
          ],
        },
      ],
    };
  }

  private linkIcon(c: AsmComponent) {
    if (!linkKey(c)) return null;
    const file = c.ref?.file ?? fileNameOf(c.source ?? "");
    const st = this.linkState.get(c.id);
    if (st === "perm")
      return tip(h("button", { class: "icon-btn small", "data-link": "perm", onclick: (e: Event) => (e.stopPropagation(), this.updateRefsInteractive()) }, icon("lock", "warn")), { title: "アクセスの許可が必要", text: `「${file}」を読むには許可が必要です。クリックすると許可を求めて、最新の形に更新します。` });
    if (st === "missing")
      return tip(h("button", { class: "icon-btn small", "data-link": "missing", onclick: (e: Event) => (e.stopPropagation(), void this.relink(c.id)) }, icon("link_off", "err")), {
        title: "参照先が見つかりません",
        text: `「${file}」が移動・削除された可能性があります。最後に読んだ形で表示しています。クリックすると、ファイルを選び直せます（合致はそのまま）。`,
      });
    return tip(h("span", { class: "link-ic", "data-link": "ok" }, icon("link")), { title: "参照", text: `「${file}」を参照しています。元のファイルを直すと、この部品にも反映されます。`, termId: "external-reference" });
  }

  render() {
    const a = this.asm;
    const sel = this.comp(this.selected);
    const name = (id: string) => this.comp(id)?.name ?? "?";
    const stepInput = h("input", { type: "number", value: String(this.step), min: "0.1", step: "1", "aria-label": "移動量", class: "asm-step", onchange: (e: Event) => (this.step = Math.max(0.1, Number((e.target as HTMLInputElement).value) || 10)), onkeydown: (e: Event) => e.stopPropagation() });
    const mv = (label: string, d: Vec3) => h("button", { class: "btn tonal small", onclick: () => this.move(d.map((x) => x * this.step) as Vec3) }, label);
    const rt = (label: string, ax: Vec3) => h("button", { class: "btn tonal small", onclick: () => this.rotate(ax, 90) }, label);
    const parts: (Node | null)[] = [
      // 合致の途中：何を選んだかを、いちばん上に出す
      this.mateTool
        ? h(
            "div",
            { class: "status-msg info", "data-mate-tool": this.mateTool.type },
            icon(MATE_INFO[this.mateTool.type].icon),
            h(
              "div",
              { class: "grow" },
              h("strong", {}, `${MATE_LABEL[this.mateTool.type]}合致`),
              // いま何を選んでいて、次に何を選ぶか（押し出しの選択欄のように）
              h(
                "div",
                { class: "skp-fields mate-fields" },
                [this.mateTool.first?.geom ?? null, null].map((g, i) => {
                  const state = g ? "done" : (i === 0) === !this.mateTool!.first ? "active" : "todo";
                  return h(
                    "div",
                    { class: `skp-field ${state}`, "data-mate-field": String(i + 1), "data-state": state },
                    h("div", { class: "skp-field-label" }, icon(state === "done" ? "check_circle" : state === "active" ? "radio_button_checked" : "radio_button_unchecked"), `${i + 1} つ目の面`, state === "active" ? h("span", { class: "now" }, "いまここ") : null),
                    h("div", { class: "skp-field-value" }, g ? `${this.comp(g.comp)?.name ?? "部品"} の${g.kind === "plane" ? "平らな面" : "円筒面"}` : state === "active" ? MATE_INFO[this.mateTool!.type].hint : "1 つ目を選んでから（別の部品の面）"),
                  );
                }),
              ),
              h("button", { class: "btn text small", onclick: () => this.cancelMate() }, "やめる（Esc）"),
            ),
          )
        : null,
      h("div", { class: "asm-sec" }, "部品（", tip(h("span", { class: "term-link" }, "コンポーネント"), { title: "コンポーネント", termId: "component" }), `） ${a.components.length}`),
      h(
        "ul",
        { class: "tree" },
        a.components.map((c) =>
          h(
            "li",
            { class: `tree-item${c.id === this.selected ? " selected" : ""}`, "data-comp": c.id, onclick: () => ((this.selected = c.id), this.render()) },
            icon(c.grounded ? "anchor" : "deployed_code"),
            h("span", { class: "name" }, c.name),
            c.grounded ? h("span", { class: "sub" }, "固定") : null,
            this.linkIcon(c),
            h(
              "button",
              {
                class: "icon-btn small",
                "aria-label": "メニュー",
                onclick: (e: MouseEvent) => {
                  e.stopPropagation();
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  openMenu(r.left, r.bottom, [
                    { label: c.grounded ? "固定を解除" : "固定する", icon: "anchor", action: () => this.toggleGround(c.id) },
                    ...(c.ref?.kind === "part" ? [{ label: "パーツを開いて編集", icon: "edit", action: () => this.host.editPart(c.ref!) }] : []),
                    { label: linkKey(c) ? "参照先を変更…" : "ファイルとつなぐ…", icon: "link", action: () => void this.relink(c.id) },
                    ...(stepImport(c.part) ? [{ label: "STEP のボディ…", icon: "category", action: () => void this.stepBodiesDialog(c.id) }] : []),
                    ...(linkKey(c) ? [{ label: "参照を外す（コピーにする）", icon: "link_off", action: () => this.unlink(c.id) }] : []),
                    { label: "削除", icon: "delete", danger: true, action: () => this.removeComp(c.id) },
                  ]);
                },
              },
              icon("more_vert"),
            ),
          ),
        ),
        ...(a.components.length ? [] : [h("div", { class: "tree-empty" }, "まだ部品がありません。リボンの「挿入」から部品を追加しましょう。")]),
      ),
      sel
        ? h(
            "div",
            { class: "asm-move" },
            h("div", { class: "field-label" }, `「${sel.name}」を移動・回転`),
            sel.grounded
              ? h("div", { class: "status-msg info" }, icon("anchor"), "固定された部品です。動かすにはメニューから固定を解除します。")
              : h(
                  "div",
                  {},
                  h("div", { class: "asm-row" }, h("span", {}, "移動量"), stepInput, h("span", {}, "mm")),
                  h("div", { class: "asm-grid" }, mv("X−", [-1, 0, 0]), mv("X＋", [1, 0, 0]), mv("Y−", [0, -1, 0]), mv("Y＋", [0, 1, 0]), mv("Z−", [0, 0, -1]), mv("Z＋", [0, 0, 1])),
                  h("div", { class: "asm-grid" }, rt("X軸 90°", [1, 0, 0]), rt("Y軸 90°", [0, 1, 0]), rt("Z軸 90°", [0, 0, 1])),
                ),
          )
        : null,
      h("div", { class: "asm-sec" }, "合致（", tip(h("span", { class: "term-link" }, "メイト"), { title: "合致（メイト）", termId: "mate" }), `） ${a.mates.length}`),
      h(
        "ul",
        { class: "tree" },
        a.mates.map((m) => {
          const bad = mateError(a, m) > 1e-3;
          return h(
            "li",
            { class: "tree-item", "data-mate": m.id },
            icon(MATE_INFO[m.type].icon),
            h(
              "span",
              { class: "name" },
              `${MATE_LABEL[m.type]}${m.type === "distance" ? ` ${m.offset}mm` : m.type === "angle" ? ` ${m.angle}°` : m.type === "slider" && m.offset !== undefined ? ` ${m.offset}mm` : m.type === "gear" ? ` ×${+(m.ratio ?? 1).toFixed(3)}${m.aligned ? "（同じ向き）" : ""}` : ""}${m.min !== undefined && m.max !== undefined ? `（範囲 ${m.min}〜${m.max}）` : ""}：${name(m.a.comp)} ↔ ${name(m.b.comp)}`,
            ),
            bad ? icon("error", "err filled") : null,
            hasValue(m) ? tip(h("button", { class: "icon-btn small", "aria-label": "値を変更", onclick: () => this.editMateValue(m.id) }, icon("edit")), { title: m.type === "angle" ? "角度を変更" : m.type === "slider" ? "位置を決める" : "距離を変更" }) : null,
            hasValue(m) ? tip(h("button", { class: "icon-btn small", "aria-label": "動く範囲", "data-mate-range": m.id, onclick: () => this.editMateRange(m.id) }, icon("open_in_full")), { title: "動く範囲", text: "最小と最大を決めると、モーションで往復させたり、動かしながら干渉チェックをしたりできます。" }) : null,
            m.min !== undefined && m.max !== undefined && m.max > m.min ? tip(h("button", { class: "icon-btn small", "aria-label": "動かす", "data-mate-play": m.id, onclick: () => this.startSlide(m.id) }, icon("play_arrow")), { title: "動かす" }) : null,
            MATE_INFO[m.type].flip ? tip(h("button", { class: "icon-btn small", onclick: () => this.flipMate(m.id) }, icon("swap_vert")), { title: "向きを反転", text: "面を向かい合わせ／同じ向きを切り替えます。" }) : null,
            tip(h("button", { class: "icon-btn small", onclick: () => this.removeMate(m.id) }, icon("delete")), { title: "合致を削除" }),
          );
        }),
        ...(a.mates.length ? [] : [h("div", { class: "tree-empty" }, "合致はまだありません。「一致」「同心」で部品の位置関係を決めます。")]),
      ),
      ...this.posePanel(),
      ...this.slidePanel(),
      ...this.motionPanel(),
      ...this.dofInfo(),
      ...this.massInfo(),
      ...this.inspectInfo(),
    ];
    this.body.replaceChildren(...parts.filter((x): x is Node => !!x));
  }
}

export { qmul };

/** 部品が指しているファイルの見分け（同じファイルを指す部品は同じ値）。ファイルを指していなければ null */
function linkKey(c: AsmComponent): string | null {
  if (isDesktop && c.source) return `p:${c.source.toLowerCase()}`;
  return c.ref ? `r:${c.ref.recentId}` : null;
}

const samePath = (a: string, b: string) => a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();
const refKindOf = (name: string): PartRef["kind"] => (/\.(step|stp)$/i.test(name) ? "step" : "part");

/** 部品のファイルの中身を、パーツにする */
function parsePart(name: string, text: string, kind: PartRef["kind"]): CadDocument {
  if (kind === "step" || /^\s*ISO-10303-21/.test(text.slice(0, 100))) return stepPart(name, text);
  const d = JSON.parse(text) as CadDocument & { kind?: string };
  if (d.kind === "assembly") throw new Error("アセンブリのファイルです（部品にはパーツか STEP を選んでください）");
  if (d.version !== 1 || !Array.isArray(d.features)) throw new Error("パーツのファイルではありません");
  return d;
}
