// アプリ本体：レイアウトと各モジュールの結線
import { KernelClient } from "../kernel/client";
import { onRefPlane, refPlaneDef } from "../kernel/refplane";
import { newDocument, store, type StoreSnapshot } from "../model/store";
import { linkSketchPlanes } from "../kernel/refplane";
import { installErrorLog, reportDialog } from "./report";
import { checkAtStartup, checkNow } from "./update";
import type { CadDocument, EqCurve, Feature, FaceInfo, PlaneDef, SketchFeature, Vec3 } from "../model/types";
import { EQ_MAX_N, EQ_MIN_N, sampleEqCurve } from "../sketch/eqcurve";
import { evalExpr, fmt, setExprVariables, SketchEditor, TOOL_INFO, type SketchTool } from "../sketch/editor";
import { applyEquations, evalVariables, setEquation, variableLookup } from "../model/equations";
import { evaluate, hasNames, isValidName } from "../model/expr";
import { normalizeQuery } from "../model/search";
import { allRegions, findLoops, regionAt, selectRegions } from "../sketch/profiles";
import { Home, homeAtStartup, saveThumb } from "./home";
import { SketchProps } from "./skprops";
import { CONSTRAINT_LABEL, CONSTRAINT_TERM, emptySketch, STD_PLANES, uid } from "../sketch/ops";
import { Viewport, VIEW_DIRS, type Pick, type ViewName } from "../viewer/viewport";
import { LearnPanel } from "../learn/panel";
import type { TutCtx } from "../learn/tutorials";
import { COMMAND_INFO, FeatureCommand, type CommandKind } from "./commands";
import { MeasurePanel } from "./measure";
import { PaintPanel } from "./appearance";
import { mergeSketch, parallelPlanes, projectedPlane, transferSketch } from "../sketch/transfer";
import { PrintCheckPanel } from "./printcheck";
import { SectionPanel } from "./section";
import { AssemblyWorkspace } from "./assembly";
import { openDrawingViewer } from "./drawing";
import { assemblyDof } from "../model/assembly";
import { setParam } from "../model/configs";
import { activate, addConfig, configValue, getParam, listParams, removeConfig, setConfigSuppressed, setConfigValue } from "../model/configs";
import { askNumber, askText, closeMenu, confirmDialog, currentTipTerm, dialog, h, hideSnackbar, hideTip, icon, menuOpen, openMenu, segmented, setTermOpener, snackbar, switchRow, term, tip, type MenuItem } from "./components";
import { sketchSegs } from "../sketch/geom2d";
import { dxfBounds, sketchToDxf, toDxf, type DxfEnt } from "../model/dxf";
import { to3mf, toGlb, toObj } from "../model/meshexport";
import { docToScript, runScript, SCRIPT_HELP, type ScriptCommand } from "../model/script";
import { AiLink } from "./ailink";
import { openPalette, type PaletteItem } from "./palette";
import { Playback } from "./playback";
import { applyUiScale, DISPLAY_PRESETS, DISPLAY_STYLES, loadPrefs, NAV_PRESETS, sameDisplay, savePrefs, stepScale, UI_SCALES, type DisplayPrefs, type Prefs } from "./prefs";
import { Timeline } from "./timeline";
import { DragHandles, type DragHandle } from "./handles";
import { GLOSSARY } from "../learn/glossary";
import { solveSketch } from "../sketch/solver";
import { addShapesToSketch, parseDxf, parseSvg, shapesBounds, type Import2D, type Shape2D } from "../sketch/import2d";
import { DEFAULT_MATERIAL, fmtMass, massOf, materialOf, MATERIALS } from "../model/materials";
import { stdPartDialog } from "./stdparts";
import { applyTheme, SEEDS, themeState, type DarkTone } from "./theme";
import type { PartRef } from "../model/assembly";
import { download, forgetFile, handleFromPath, handlePath, hasPermission, kindOfName, openPicker, readHandle, readRecent, recentById, recentFiles, rememberFile, safeName, saveAs, writeTo, type Handle, type RecentEntry } from "./files";
import { MakingCancelled, MakingRecorder } from "./making";
import { canMakeVideo } from "./mp4";
import { baseName, findSlicers, isDesktop, onCloseRequested, onOpenFiles, openDialog, openInApp, setWindowTitle, startupFiles, type SlicerApp } from "./desktop";
import type { ConstraintType } from "../model/types";

const FEATURE_ICON: Record<Feature["type"], string> = {
  thread: "texture",
  move: "open_with",
  split: "vertical_split",
  flange: "turn_right",
  sketch: "draw",
  import: "input",
  hole: "radio_button_checked",
  refplane: "layers",
  gear: "settings",
  draft: "change_history",
  rib: "vertical_align_center",
  extrude: "upload",
  revolve: "360",
  fillet: "rounded_corner",
  chamfer: "signal_cellular_0_bar",
  shell: "check_box_outline_blank",
  linpattern: "view_week",
  circpattern: "motion_photos_on",
  mirror: "flip",
  loft: "change_history",
  sweep: "gesture",
};
const FEATURE_TERM: Record<Feature["type"], string> = {
  thread: "thread",
  split: "split-body",
  move: "move-body",
  flange: "flange",
  sketch: "sketch",
  import: "import",
  hole: "hole",
  refplane: "reference-plane",
  gear: "spur-gear",
  draft: "draft",
  rib: "rib",
  extrude: "extrude",
  revolve: "revolve",
  fillet: "fillet",
  chamfer: "chamfer",
  shell: "shell",
  linpattern: "linear-pattern",
  circpattern: "circular-pattern",
  mirror: "mirror",
  loft: "loft",
  sweep: "sweep",
};

/** リボンでは短い名前で表示するツール（正式名はツールチップに出す） */
const SHORT_LABEL: Partial<Record<SketchTool, string>> = { skfillet: "フィレット", convert: "変換", skmirror: "ミラー", sklinpat: "直線パターン", skcircpat: "円形パターン" };

export interface RibbonTab {
  id: string;
  label: string;
  groups: HTMLElement[];
}

export class App {
  kernel = new KernelClient();
  vp!: Viewport;
  editor!: SketchEditor;
  learn = new LearnPanel();
  cmd: FeatureCommand | null = null;
  measureTool: MeasurePanel | null = null;
  paintTool: PaintPanel | null = null;
  printTool: PrintCheckPanel | null = null;
  sectionTool: SectionPanel | null = null;
  private measuredPair = false;
  private drawingOpened = false;
  mode: "model" | "sketch" | "assembly" = "model";
  asm: AssemblyWorkspace | null = null;
  private treePane!: HTMLElement;
  /** スケッチ編集前のロールバック位置 */
  private treeSel: string | null = null;
  private pickHandler: ((p: Pick) => void) | null = null;
  private lastStatus = new Map<string, { ok: boolean; message?: string }>();
  private buildMs = 0;
  private volume: number | undefined;

  // DOM
  private root!: HTMLElement;
  private ribbon!: HTMLElement;
  private updateRibbonScroll = () => {};
  private ribbonMode = "";
  private ribbonTabs!: HTMLElement;
  private treeBody!: HTMLElement;
  private cfgBox!: HTMLElement;
  private cfgPane!: HTMLElement;
  private cfgChip!: HTMLElement;
  private leftCol!: HTMLElement;
  private leftTabs!: HTMLElement;
  /** 左の列で、いま見せているパネル */
  private leftActive: HTMLElement | null = null;
  private leftKnown = new Set<HTMLElement>();

  /**
   * 左の列は、フィーチャーツリーと、押し出しなどのパネルをタブで切り替える。
   * 新しく開いたパネルは前に出し、閉じたらツリーに戻る
   */
  private syncLeftTabs() {
    const panes = [...this.leftCol.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e.classList.contains("pane"));
    const main = panes.find((p) => !p.classList.contains("prop") && !p.classList.contains("aux")) ?? null;
    const aux = panes.filter((p) => p.classList.contains("aux"));
    const props = panes.filter((p) => p.classList.contains("prop")).reverse();
    const fresh = props.find((p) => !this.leftKnown.has(p));
    this.leftKnown = new Set(panes);
    if (fresh) this.leftActive = fresh;
    if (!this.leftActive || !panes.includes(this.leftActive)) this.leftActive = main ?? props[0] ?? null;
    const tabbed = panes.length > 1;
    this.leftCol.classList.toggle("tabbed", tabbed);
    this.leftTabs.hidden = !tabbed;
    for (const p of panes) p.classList.toggle("left-off", tabbed && p !== this.leftActive);
    if (!tabbed) return this.leftTabs.replaceChildren();
    const all = [main, ...aux, ...props].filter((p): p is HTMLElement => !!p);
    // タブが 3 つ以上のときは、選んでいないタブはアイコンだけにする（幅が狭いので）
    this.leftTabs.classList.toggle("many", all.length >= 3);
    this.leftTabs.replaceChildren(
      ...all
        .filter((p): p is HTMLElement => !!p)
        .map((p) => {
          const full = p.getAttribute("aria-label") ?? "";
          // 幅が狭いので、短い名前があればそれを使う
          const label = p.dataset.tabLabel ?? full;
          const ic = p.dataset.tabIcon ?? p.querySelector(".pane-header .material-symbols-rounded")?.textContent ?? "tab";
          const on = p === this.leftActive;
          return h(
            "button",
            {
              class: on ? "left-tab on" : "left-tab",
              role: "tab",
              "aria-selected": String(on),
              title: full,
              "data-left-tab": p === main ? "main" : p === this.cfgPane ? "cfg" : label,
              onclick: () => this.showLeftPane(p),
            },
            icon(ic),
            h("span", {}, label),
          );
        }),
    );
  }
  /** 左の列のタブを切り替える（"main" はフィーチャーツリー／アセンブリ） */
  showLeftPane(p: HTMLElement | "main" | "panel") {
    const panes = [...this.leftCol.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e.classList.contains("pane"));
    const target =
      p === "main" ? panes.find((x) => !x.classList.contains("prop") && !x.classList.contains("aux")) : p === "panel" ? panes.find((x) => x.classList.contains("prop")) : p;
    if (!target) return;
    this.leftActive = target;
    this.syncLeftTabs();
    // 部品ライブラリは、開くたびに最近のファイルを読み直す
    if (this.asm && target === this.asm.library) void this.asm.renderLibrary(asmSamples);
  }
  private statusbar!: HTMLElement;
  private vpHint!: HTMLElement;
  /** 3D 画面の下の、視点のボタン */
  private navBar = h("div", { class: "vp-navbar", role: "toolbar", "aria-label": "視点の操作" });
  private vpTop!: HTMLElement;
  private busy!: HTMLElement;
  private docName!: HTMLInputElement;
  /** 開いているパーツのタブ（いま表示しているタブの中身は store にある。ほかのタブは snap に預ける） */
  private tabs: { id: string; snap?: StoreSnapshot; handle: Handle | null; recentId: string | null; cam?: { pos: Vec3; target: Vec3; up: Vec3; zoom: number }; name: string }[] = [{ id: "t0", handle: null, recentId: null, name: "" }];
  private activeTab = "t0";
  private tabStrip = h("div", { class: "doc-tabs", role: "tablist", "aria-label": "開いているパーツ" });
  private tabSig = "";
  private dirtyChip!: HTMLElement;
  private aiChip!: HTMLElement;
  playback!: Playback;
  prefs: Prefs = loadPrefs();
  handles!: DragHandles;
  /** 再生を始めたときのパーツとロールバック位置（パーツが変わったら再生を終える） */
  private pbStart: { doc: CadDocument; rollback: string | null } | null = null;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;

  async mount(host: HTMLElement) {
    // デスクトップ版で、ファイルをダブルクリックして起動したか（そのときはホームを出さずに、すぐ開く）
    const startFiles = startupFiles();
    let startupReady!: () => void;
    this.home.ready = new Promise((r) => (startupReady = r));
    this.buildLayout(host);
    // ホームを出すかが決まるまで、設計の画面は見せない（ホームより先に一瞬映らないように）
    this.root.style.visibility = "hidden";
    this.vp = new Viewport(this.root.querySelector(".viewport") as HTMLElement);
    this.editor = new SketchEditor(this.vp);
    this.playback = new Playback({
      features: () => store.doc.features.filter((f) => !f.suppressed),
      show: async (id) => {
        store.rollback = id;
        this.treeSel = id;
        await this.rebuild();
      },
      restore: () => {
        const s = this.pbStart;
        this.pbStart = null;
        this.treeSel = null;
        store.rollback = s && store.doc.features.some((f) => f.id === s.rollback) ? s.rollback : null;
        store.emit("doc");
      },
      describe: (f) => {
        const t = term(FEATURE_TERM[f.type]);
        return { kind: t?.term ?? f.type, icon: FEATURE_ICON[f.type], short: t?.short ?? "", termId: t?.id };
      },
      openTerm: (id) => this.learn.openTerm(id),
    });
    this.vp.el.append(this.vpTop, this.vpHint, this.busy, this.playback.el, this.navBar);
    // 部品ライブラリから 3D 画面へドラッグ → 部品を挿入
    const vpEl = this.vp.el;
    vpEl.addEventListener("dragover", (e) => {
      if (this.mode !== "assembly" || !this.asm?.libraryDragging()) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      vpEl.classList.add("lib-drop");
    });
    vpEl.addEventListener("dragleave", () => vpEl.classList.remove("lib-drop"));
    vpEl.addEventListener("drop", (e) => {
      vpEl.classList.remove("lib-drop");
      if (this.mode !== "assembly" || !this.asm?.libraryDragging()) return;
      e.preventDefault();
      void this.asm.libraryDrop();
    });
    this.handles = new DragHandles(this.vp);
    this.applyPrefs();
    this.wire();
    setTermOpener((id) => this.learn.openTerm(id));
    this.learn.getCtx = () => this.tutCtx();
    this.learn.exHost = {
      showDrawing: async (doc, title) => {
        const dr = await this.kernel.drawing(doc).catch(() => null);
        if (!dr) return snackbar("お手本の図面を作れませんでした。", { kind: "warn" });
        openDrawingViewer(dr, title, (id) => this.learn.openTerm(id), () => {}, (section) => this.kernel.drawing(doc, section ?? undefined));
      },
      metrics: async (doc) => {
        const m = await this.kernel.mass(doc).catch(() => null);
        return m ? { volume: m.volume, area: m.area, size: m.size } : null;
      },
      currentDoc: () => store.doc,
      newPart: async (name) => {
        await this.newDoc();
        if (!store.doc.features.length) store.doc.name = name;
        this.updateTitle();
      },
    };

    // ホーム画面：形状カーネルの読み込みを待たずに、先に出す
    const files = await startFiles;
    const showHome = homeAtStartup() && !files.length;
    if (showHome) await this.home.open().catch(() => undefined);
    this.root.style.visibility = "";

    await this.kernel.readyPromise;
    // 自動保存から復元
    const saved = loadAutosave();
    this.fitAfterBuild = true;
    if (saved) {
      const wasDirty = localStorage.getItem("autosaveDirty") === "1"; // load で上書きされる前に読む
      store.load(saved);
      // 前回開いていたファイルにつなぎ直す（上書き保存できるように）
      const id = localStorage.getItem("currentFile");
      const e = id ? await recentById(id) : null;
      if (e) this.setFile(e.handle, e.id);
      store.dirty = wasDirty;
      this.updateTitle();
    } else store.emit("doc");
    await this.restoreTabs();
    this.startFileWatch();
    // ホーム画面は、復元したパーツ（「作業に戻る」）を入れて描き直す。出さない設定なら、はじめての人だけにようこその案内
    if (showHome) {
      void this.home.refresh();
    } else if (!homeAtStartup() && !saved && !localStorage.getItem("welcomed") && !isDesktop) this.welcome();
    this.renderAll();
    startupReady();
    if (isDesktop) await this.desktopStartup(files, !saved && !localStorage.getItem("welcomed"));
    // デスクトップ版：新しい版があれば知らせる（テストで動かしているときは確かめない）
    if (isDesktop && !navigator.webdriver && !localStorage.getItem("katachi-no-update-check")) checkAtStartup(() => this.anyUnsaved());
  }

  /** 保存していない変更が、どこかのタブ（パーツ・アセンブリ）にあるか */
  anyUnsaved() {
    return store.dirty || this.tabs.some((t) => t.id !== this.activeTab && !!t.snap?.dirty) || !!this.asm?.dirty;
  }
  /** 新しい版があるか確かめる（メニュー・コマンド検索から） */
  checkUpdate() {
    return checkNow(() => this.anyUnsaved());
  }

  /** デスクトップ版：ダブルクリックで開いたファイルを読み込む／閉じる前に確認 */
  private async desktopStartup(files: string[], firstRun: boolean) {
    onCloseRequested(async () => {
      if (this.mode === "assembly" && this.asm?.dirty && !(await confirmDialog("アセンブリを保存していません", "保存していない変更があります。閉じてもよいですか？", "閉じる", true))) return false;
      if (store.dirty && !(await this.confirmDiscard("カタチラボを閉じる", "閉じる"))) return false;
      const others = this.tabs.filter((t) => t.id !== this.activeTab && t.snap?.dirty && t.snap.doc.features.length);
      if (others.length && !(await confirmDialog("カタチラボを閉じる", `ほかのタブ（${others.map((t) => `「${t.snap!.doc.name}」`).join("、")}）にも、保存していない変更があります。閉じると変更は失われます。`, "閉じる", true))) return false;
      saveAutosave(store.doc);
      this.saveTabs();
      return true;
    });
    // 開いているあいだに別のファイルをダブルクリックしたときも、このウィンドウで開く
    void onOpenFiles((paths) => paths[0] && void this.openPath(paths[0]));
    const [path] = files;
    if (!path) {
      if (firstRun && !this.home.isOpen) this.welcome();
      return;
    }
    await this.openPath(path);
  }

  /** パスで指したファイルを開く（ダブルクリックで開いたとき）。ホームは閉じる */
  private async openPath(path: string) {
    this.home.close();
    try {
      const kind = kindOfName(path);
      const handle = handleFromPath(path);
      const file = await readHandle(handle);
      if (kind === "assembly") {
        if (this.asm?.dirty && this.asm.asm.components.length && !(await confirmDialog("アセンブリを開く", `いまのアセンブリ「${this.asm.asm.name}」に保存していない変更があります。閉じて「${file.name}」を開きますか？`, "開く", true))) return;
        await this.enterAssembly();
        await this.asm?.openAssembly({ file, handle });
      } else if (kind === "step" || kind === "stl") {
        if (this.mode === "assembly") this.exitAssembly();
        await this.importStep(file);
      } else {
        if (this.mode === "assembly") this.exitAssembly();
        const id = await rememberFile(handle, "part");
        this.loadPart(await file.text(), handle, id);
        this.updateTitle();
      }
    } catch (e) {
      snackbar(`ファイルを開けませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  // ======================= レイアウト =======================
  private buildLayout(host: HTMLElement) {
    this.docName = h("input", { class: "doc-name", value: store.doc.name, "aria-label": "ドキュメント名" });
    this.docName.addEventListener("change", () => store.commit("名前の変更", (d) => (d.name = this.docName.value || "無題のパーツ")));
    this.docName.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") this.docName.blur();
    });
    this.dirtyChip = tip(h("span", { class: "dirty-chip", hidden: true }, "未保存"), () => ({ title: "保存していない変更があります", key: "Ctrl+S", text: this.fileHandle ? `Ctrl+S で ${this.fileHandle.name} に上書き保存します。` : "Ctrl+S で保存先を選んで保存します。" }));
    this.undoBtn = tip(h("button", { class: "icon-btn", onclick: () => this.undo(), "aria-label": "元に戻す" }, icon("undo")), () => ({ title: store.canUndo() ? `元に戻す：${store.undoLabel()}` : "元に戻す", key: "Ctrl+Z", termId: "undo" }));
    this.redoBtn = tip(h("button", { class: "icon-btn", onclick: () => this.redo(), "aria-label": "やり直し" }, icon("redo")), { title: "やり直し", key: "Ctrl+Y" });
    const learnBtn = tip(h("button", { class: "btn tonal small", onclick: () => this.learn.setOpen(!this.learn.open), "data-cmd": "learn" }, icon("school"), "学習パネル"), { title: "学習パネルの表示／非表示", key: "F1", text: "いまの操作の解説・チュートリアル・用語辞典を表示します。" });

    const topbar = h(
      "header",
      { class: "topbar" },
      tip(h("button", { class: "brand", onclick: () => void this.home.open(), "aria-label": "ホーム", "data-cmd": "home-brand" }, h("img", { class: "brand-logo", src: `${import.meta.env.BASE_URL}icon.svg`, alt: "" }), "カタチラボ"), { title: "ホーム", text: "新規作成・最近のファイル・チュートリアル・学習の進み具合をまとめた画面を開きます。" }),
      tip(h("button", { class: "icon-btn", onclick: () => void this.home.open(), "aria-label": "ホーム", "data-cmd": "home" }, icon("home")), { title: "ホーム", text: "新規作成・最近のファイル・チュートリアル・学習の進み具合をまとめた画面を開きます。" }),
      tip(h("button", { class: "icon-btn", onclick: (e: MouseEvent) => this.fileMenu(e), "aria-label": "ファイル", "data-cmd": "file" }, icon("folder_open")), { title: "ファイル（新規・開く・保存・エクスポート）" }),
      tip(h("button", { class: "icon-btn", onclick: () => void this.sendToSlicer(), "aria-label": "スライサーに送る", "data-cmd": "slicer" }, icon("print")), { title: "スライサーに送る（3D プリント）", termId: "slicer", text: "いまのパーツを 3MF・STL などにして、Bambu Studio・OrcaSlicer・PrusaSlicer・Cura などのスライサーで直接開きます。" }),
      this.tabStrip,
      this.dirtyChip,
      (this.aiChip = h("span", { class: "ai-chip", hidden: true, "data-ai": "chip", onclick: () => this.toggleAi() }, "AI 連携中")),
      this.undoBtn,
      this.redoBtn,
      h("div", { class: "spacer" }),
      tip(h("button", { class: "search-btn", onclick: () => this.openPalette(), "data-cmd": "palette", "aria-label": "コマンドを検索" }, icon("search"), h("span", {}, "コマンドを検索"), h("span", { class: "kbd" }, "Ctrl+K")), { title: "コマンドを検索", key: "Ctrl+K", text: "コマンド・フィーチャー・寸法・用語を、名前の一部で探して実行します。SOLIDWORKS や Fusion での呼び名や、英語でも探せます。" }),
      learnBtn,
      tip(h("button", { class: "icon-btn", onclick: (e: MouseEvent) => this.themeMenu(e), "aria-label": "テーマ" }, icon("palette")), { title: "テーマ（Material You の配色）" }),
      tip(h("button", { class: "icon-btn", onclick: () => this.openReport(), "aria-label": "不具合・要望を報告", "data-cmd": "report" }, icon("bug_report")), { title: "不具合・要望を報告", text: "いまの画面の写真と状態の記録（モデル・エラー・版の番号）を、ファイルに保存します。困ったことがあったら、そのファイルを渡してください。" }),
      tip(h("button", { class: "icon-btn", onclick: () => this.settingsDialog(), "aria-label": "表示と操作の設定", "data-cmd": "settings" }, icon("settings")), { title: "表示と操作の設定", text: "マウス操作の型（SOLIDWORKS・Fusion など）、ホイールの向き、画面の大きさを変えます。" }),
      tip(h("button", { class: "icon-btn", onclick: () => this.shortcuts(), "aria-label": "操作ガイド" }, icon("keyboard")), { title: "マウス操作とショートカット", key: "?" }),
    );
    this.ribbon = h("nav", { class: "ribbon", "aria-label": "コマンド" });
    // リボンが画面に収まらないとき：両端に矢印を出し、ホイールでも横にスクロールできるようにする
    const scrollBtn = (dir: -1 | 1) =>
      h("button", { class: `ribbon-scroll ${dir < 0 ? "left" : "right"}`, "aria-label": dir < 0 ? "コマンドを左へ" : "コマンドの続きを表示", title: dir < 0 ? "左へ" : "続きのコマンド", onclick: () => this.ribbon.scrollBy({ left: dir * 360, behavior: "smooth" }) }, icon(dir < 0 ? "chevron_left" : "chevron_right"));
    this.ribbonTabs = h("div", { class: "ribbon-tabs", role: "tablist", "aria-label": "コマンドのタブ" });
    const ribbonWrap = h("div", { class: "ribbon-wrap" }, this.ribbonTabs, h("div", { class: "ribbon-row" }, this.ribbon, scrollBtn(-1), scrollBtn(1)));
    this.updateRibbonScroll = () => {
      const r = this.ribbon;
      ribbonWrap.querySelector(".ribbon-scroll.left")!.classList.toggle("on", r.scrollLeft > 2);
      ribbonWrap.querySelector(".ribbon-scroll.right")!.classList.toggle("on", r.scrollLeft + r.clientWidth < r.scrollWidth - 2);
    };
    this.ribbon.addEventListener("scroll", () => this.updateRibbonScroll());
    window.addEventListener("resize", () => this.updateRibbonScroll());
    this.ribbon.addEventListener(
      "wheel",
      (e) => {
        const r = this.ribbon;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && r.scrollWidth > r.clientWidth) {
          r.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false },
    );
    this.treeBody = h("div", { class: "pane-body" });
    this.cfgBox = h("div", { class: "cfg-box pane-body", "aria-label": "コンフィギュレーション" });
    // いまのコンフィギュレーションの名前（ツリーの見出しに出す。押すとコンフィギュレーションのタブへ）
    this.cfgChip = h("button", { class: "cfg-chip", "data-cfg": "chip", hidden: true, onclick: () => this.showLeftPane(this.cfgPane) });
    const tree = h(
      "section",
      { class: "pane", "aria-label": "フィーチャーツリー", "data-tab-label": "ツリー" },
      h(
        "div",
        { class: "pane-header" },
        icon("account_tree"),
        tip(h("span", { class: "grow" }, "フィーチャーツリー"), { title: "フィーチャーツリー", termId: "feature-tree" }),
        tip(this.cfgChip, { title: "いまのコンフィギュレーション", text: "押すと、コンフィギュレーションのタブを開きます。", termId: "configuration" }),
      ),
      this.treeBody,
    );
    this.treePane = tree;
    // コンフィギュレーションは、ツリーとは別のタブ（SOLIDWORKS の ConfigurationManager と同じ）
    this.cfgPane = h("section", { class: "pane aux cfg-pane", "aria-label": "コンフィギュレーション", "data-tab-label": "コンフィグ", "data-tab-icon": "tune" }, this.cfgBox);
    this.leftTabs = h("div", { class: "left-tabs", role: "tablist", "aria-label": "左のパネル", hidden: true });
    this.leftCol = h("div", { class: "left-col" }, this.leftTabs, tree, this.cfgPane);
    // 押し出しなどのパネルが開いたり閉じたりしたら、タブを作り直す
    new MutationObserver(() => this.syncLeftTabs()).observe(this.leftCol, { childList: true });
    this.syncLeftTabs();
    this.vpTop = h("div", { class: "vp-overlay-top" });
    this.vpHint = h("div", { class: "vp-hint", role: "status" });
    this.initHintDrag();
    this.busy = h("div", { class: "vp-busy" });
    this.statusbar = h("footer", { class: "statusbar" });
    this.root = h("div", { class: "app" }, topbar, ribbonWrap, h("main", { class: "main" }, this.leftCol, h("div", { class: "viewport", "aria-label": "3Dビュー" }), this.learn.el), this.timeline.el, this.statusbar);
    host.replaceChildren(this.root);
    this.learn.onToggle = () => setTimeout(() => this.vp?.requestRender(), 300);
    try {
      if (localStorage.getItem("learn-open") === "0") this.learn.setOpen(false);
    } catch {
      /* ignore */
    }
  }

  // ======================= 結線 =======================
  private wire() {
    store.on(() => this.onDocChanged());
    this.vp.onPick = (p, ev) => this.onViewPick(p, ev);
    this.vp.onContext = (p, ev) => void this.onViewContext(p, ev);
    this.vp.onLongPress = (at) => this.mode === "model" && this.selectOther(at);
    this.vp.onHover = (p) => {
      if (this.mode !== "model") return;
      if (p?.kind === "face") this.learn.setNow("face", "マウスの下にあるもの");
      else if (p?.kind === "edge") this.learn.setNow("edge", "マウスの下にあるもの");
      else if (p?.kind === "plane") this.learn.setNow("reference-plane", "マウスの下にあるもの");
    };
    this.editor.onCommit = (label, sk, eq) => {
      const id = this.editor.feature.id;
      store.commit(label, (d) => {
        const f = d.features.find((x) => x.id === id) as SketchFeature | undefined;
        if (f) f.sketch = sk;
        if (eq) setEquation(d, `${id}/${eq.cid}`, eq.expr);
      });
    };
    this.editor.equationOf = (cid) => store.doc.equations?.[`${this.editor.feature.id}/${cid}`];
    setExprVariables(variableLookup(store.doc));
    this.editor.onChange = () => {
      this.syncSkProps();
      this.renderRibbon();
      this.renderStatus();
      this.renderHint();
      this.learn.update();
    };
    this.editor.onMessage = (m, kind) => (m ? snackbar(m, { kind }) : hideSnackbar());
    this.editor.onEqCurve = (id) => this.eqCurveDialog(id);
    this.editor.onTermHint = (id) => this.learn.setNow(id, this.mode === "sketch" ? `スケッチ：${TOOL_INFO[this.editor.tool].label}` : "");
    document.addEventListener("keydown", (e) => this.onKey(e));
    window.addEventListener("beforeunload", () => (saveAutosave(store.doc), this.saveTabs()));
    installErrorLog();
  }

  private rebuildTimer = 0;
  /** 次の再構築が終わったら全体表示する（ファイルを開いたとき） */
  private fitAfterBuild = false;
  private onDocChanged() {
    if (this.playback?.active && this.pbStart && store.doc !== this.pbStart.doc) this.playback.close();
    this.docName.value = store.doc.name;
    // 入力欄の式で、いまの変数を使えるようにする
    setExprVariables(variableLookup(store.doc));
    saveAutosave(store.doc);
    this.updateTitle();
    // スケッチ編集中に Undo などで内容が変わったら反映
    if (this.mode === "sketch") {
      const f = store.feature<SketchFeature>(this.editor.feature.id);
      if (!f) this.exitSketch(false);
      else if (JSON.stringify(f.sketch) !== JSON.stringify(this.editor.sk)) this.editor.reload(f);
    }
    this.renderAll();
    this.vp.setAppearance(store.doc.appearance);
    // 色（外観）だけが変わったときは、形を作り直さない
    const key = JSON.stringify({ ...store.doc, appearance: undefined, rollback: store.rollback, mode: this.mode });
    if (key === this.shapeKey && this.mode === "model" && !this.cmd) return;
    this.shapeKey = key;
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = window.setTimeout(() => this.rebuild(), 0);
  }
  /** 最後に作り直した形の中身（色の変更だけなら、作り直さない判断に使う） */
  private shapeKey = "";

  /** 参照平面フィーチャーをビューに表示（ロールバック位置より前・抑制していないもの） */
  private showRefPlanes(doc: CadDocument, upTo: string | null) {
    const list: { id: string; def: PlaneDef }[] = [];
    for (const f of doc.features) {
      if (f.type === "refplane" && !f.suppressed && !doc.hidden?.includes(f.id)) list.push({ id: f.id, def: refPlaneDef(f) });
      if (upTo && f.id === upTo) break;
    }
    this.vp.setRefPlanes(list);
  }

  /** 再構築の世代番号。古い要求の結果が新しい結果を上書きしないようにする */
  private buildGen = 0;
  /** スケッチ編集中に表示する範囲（スケッチの直前まで）。ロールバック位置（store.rollback）とは別に持つ */
  private sketchUpTo: string | null = null;
  private async rebuild(doc: CadDocument = store.doc, upTo: string | null = this.mode === "sketch" ? this.sketchUpTo : store.rollback) {
    if (this.mode === "assembly") return;
    // いまの形と違うもの（プレビュー・スケッチの途中など）を表示したら、次の変更では必ず作り直す
    if (doc !== store.doc || upTo !== store.rollback || this.mode !== "model") this.shapeKey = "";
    const gen = ++this.buildGen;
    this.showRefPlanes(doc, upTo);
    this.busy.classList.add("on");
    try {
      const res = await this.kernel.build(doc, upTo ?? undefined);
      if (gen !== this.buildGen) return res;
      this.vp.setMesh(res.mesh);
      this.vp.setThreads(res.threads ?? []);
      this.meshGen++;
      this.shownDoc = { doc, upTo };
      this.lastStatus = new Map(res.status.map((s) => [s.id, s]));
      this.buildMs = res.ms;
      this.volume = res.volume;
      if (this.cmd) {
        const st = this.lastStatus.get(this.cmd.draft.id);
        // まだ何も選んでいない段階ではエラーを出さない（選択を促すだけ）
        const d = this.cmd.draft;
        const empty = ((d.type === "fillet" || d.type === "chamfer") && !d.edges.length && !d.faces?.length) || ((d.type === "shell" || d.type === "draft") && !d.faces.length);
        this.cmd.setBuildStatus(empty || (st?.ok ?? true), st?.message);
      }
      if (!this.cmd) this.renderRibbon();
      this.renderTree();
      this.renderStatus();
      this.learn.update();
      if (this.fitAfterBuild) {
        this.fitAfterBuild = false;
        this.vp.setView("iso");
      }
      return res;
    } catch (e) {
      snackbar(`形状計算エラー: ${(e as Error).message}`, { kind: "warn" });
    } finally {
      this.busy.classList.remove("on");
    }
  }

  // ======================= 不具合・要望の報告 =======================
  openReport() {
    reportDialog({
      screenshot: () => this.vp.screenshotBlob(),
      state: (includeModel) => ({
        mode: this.mode,
        sketchTool: this.mode === "sketch" ? this.editor.tool : undefined,
        part: {
          name: store.doc.name,
          file: this.fileHandle?.name ?? null,
          features: store.doc.features.length,
          dirty: store.dirty,
          failed: [...this.lastStatus.entries()].filter(([, s]) => !s.ok).map(([id, s]) => ({ id, name: store.feature(id)?.name, message: s.message })),
          volume: this.volume,
        },
        assembly: this.mode === "assembly" && this.asm ? { name: this.asm.asm.name, components: this.asm.asm.components.length, mates: this.asm.asm.mates.length } : undefined,
        tabs: this.tabs.length,
        screen: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, uiScale: this.prefs.uiScale },
        prefs: this.prefs,
        doc: includeModel ? (this.mode === "sketch" ? { ...store.doc, editingSketch: { id: this.editor.feature.id, sketch: this.editor.sk } } : store.doc) : undefined,
        assemblyDoc: includeModel && this.mode === "assembly" ? this.asm?.asm : undefined,
      }),
    });
  }

  // ======================= 画面下の視点ボタン・名前付きビュー =======================
  private setLeftNav(m: "rotate" | "pan" | "zoom" | null) {
    this.vp.setLeftNav(this.vp.leftNav === m ? null : m);
    this.renderNavBar();
  }

  /** いま選んでいる平面・平らな面（スケッチ中はスケッチの平面）に垂直な向きで見る。何もなければ正面 */
  private normalToCurrent() {
    if (this.mode === "sketch") return this.vp.normalTo(this.editor.feature.plane, this.sketchWorldPoints({ ...this.editor.feature, sketch: this.editor.sk }));
    const sel = this.vp.selection[0];
    if (sel?.kind === "plane") return this.vp.normalTo(sel.def);
    if (sel?.kind === "face" && sel.face.normal && !sel.comp) return this.vp.normalTo(planeFromFace(sel.face));
    this.vp.setView("front");
  }

  private renderNavBar() {
    const bar = this.navBar;
    bar.hidden = !this.prefs.navBar;
    if (bar.hidden) return void (this.vp.leftNav && this.vp.setLeftNav(null));
    const b = (id: string, ic: string, title: string, text: string, run: () => void, on = false) =>
      tip(h("button", { class: `icon-btn${on ? " on" : ""}`, "data-nav": id, "aria-label": title, "aria-pressed": on ? "true" : undefined, onclick: run }, icon(ic)), { title, text });
    const m = this.vp.leftNav;
    bar.replaceChildren(
      b("rotate", "3d_rotation", "回転", "押すと、左ドラッグ（タッチパッドのクリックしながらのドラッグ）で回転します。もう一度押すか Esc で戻ります。", () => this.setLeftNav("rotate"), m === "rotate"),
      b("pan", "pan_tool", "移動", "押すと、左ドラッグで画面を平行に動かします。もう一度押すか Esc で戻ります。", () => this.setLeftNav("pan"), m === "pan"),
      b("zoom", "zoom_in_map", "ズーム", "押すと、左ドラッグの上下で拡大・縮小します。もう一度押すか Esc で戻ります。", () => this.setLeftNav("zoom"), m === "zoom"),
      h("span", { class: "sep" }),
      b("zoom-in", "zoom_in", "拡大", "画面の中心を拡大します。", () => this.vp.zoomBy(1.25)),
      b("zoom-out", "zoom_out", "縮小", "画面の中心を縮小します。", () => this.vp.zoomBy(0.8)),
      b("fit", "fit_screen", "全体表示（F）", "モデル全体が収まるように表示します。", () => this.vp.fit()),
      h("span", { class: "sep" }),
      b("normal", "center_focus_weak", "垂直表示", "選んだ平面・平らな面（スケッチ中はスケッチの平面）を、正面から見ます。何も選んでいなければ正面から見ます。", () => this.normalToCurrent()),
      b("iso", "deployed_code", "等角（0）", "斜め上から見ます（等角投影）。", () => this.vp.setView("iso")),
      b("views", "bookmarks", "ビュー", "標準ビューと、自分で保存した名前付きビューの一覧です。いまの向きを保存することもできます。", () => this.viewMenu(bar.querySelector<HTMLElement>('[data-nav="views"]')!)),
    );
  }

  /** いまの向き・拡大率に名前を付けて、パーツに保存する（SOLIDWORKS の「名前付きビュー」） */
  private async saveNamedView() {
    const n = (store.doc.views?.length ?? 0) + 1;
    const name = (await askText("名前付きビューを保存", "ビューの名前", `ビュー${n}`))?.trim();
    if (!name) return;
    const cam = this.vp.cameraState();
    store.commit(`ビュー「${name}」を保存`, (d) => {
      const list = (d.views ?? []).filter((v) => v.name !== name);
      list.push({ name, ...cam });
      d.views = list;
    });
    snackbar(`いまの向きを「${name}」として保存しました。「ビュー」の一覧から、いつでもこの向きに戻せます。`);
  }

  private deleteNamedView(name: string) {
    store.commit(`ビュー「${name}」を削除`, (d) => {
      d.views = (d.views ?? []).filter((v) => v.name !== name);
      if (!d.views.length) delete d.views;
    });
  }

  private renderAll() {
    this.renderNavBar();
    this.renderRibbon();
    this.renderTree();
    this.renderStatus();
    this.renderHint();
    this.renderVpTop();
    this.renderTabs();
    this.undoBtn.disabled = !store.canUndo();
    this.redoBtn.disabled = !store.canRedo();
    this.learn.update();
  }

  // ======================= リボン =======================
  private cmdBtn(o: { id: string; label: string; icon: string; key?: string; termId?: string; tipText?: string; onClick: () => void; active?: boolean; disabled?: boolean; primary?: boolean; attrs?: Record<string, string> }) {
    const b = h(
      "button",
      { class: `cmd${o.active ? " active" : ""}${o.primary ? " primary" : ""}`, disabled: o.disabled, onclick: o.onClick, "data-cmd": o.id, "aria-label": o.label, ...(o.termId ? { "data-term": o.termId } : {}), ...(o.tipText ? { "data-tip": o.tipText } : {}), ...(o.attrs ?? {}) },
      icon(o.icon, o.active ? "filled" : ""),
      h("span", {}, o.label),
      o.key ? h("span", { class: "kbd" }, o.key) : null,
    );
    b.addEventListener("mouseenter", () => o.termId && this.learn.setNow(o.termId, `ボタン：${o.label}`));
    return tip(b, { title: o.label, key: o.key, termId: o.termId, text: o.tipText });
  }
  private group(label: string, items: (HTMLElement | null)[], contextual = false) {
    return h("div", { class: `ribbon-group${contextual ? " contextual" : ""}` }, h("div", { class: "ribbon-group-items" }, items), h("div", { class: "ribbon-group-label" }, label));
  }

  /** モードごとに、いま開いているリボンのタブ */
  private tabState: Record<string, string> = {};
  private renderRibbon() {
    if (!this.vp) return;
    // スケッチを始めたときは、いつも「作図」タブから
    if (this.ribbonMode !== this.mode && this.mode === "sketch") delete this.tabState.sketch;
    let pinned: HTMLElement[] = [];
    let tabs: RibbonTab[] = [];
    const viewGroup = this.group("表示", [
      this.cmdBtn({ id: "view-menu", label: "標準ビュー", icon: "view_in_ar", termId: "standard-views", onClick: () => this.viewMenu() }),
      this.cmdBtn({ id: "fit", label: "全体表示", icon: "fit_screen", key: "F", termId: "fit", onClick: () => this.vp.fit() }),
      this.cmdBtn({
        id: "projection",
        label: this.vp.projection === "ortho" ? "平行投影" : "透視投影",
        icon: this.vp.projection === "ortho" ? "deployed_code" : "view_in_ar_new",
        termId: this.vp.projection === "ortho" ? "orthographic" : "perspective",
        onClick: () => this.setDisplay({ projection: this.vp.projection === "ortho" ? "persp" : "ortho" }),
      }),
      this.cmdBtn({
        id: "display-style",
        label: DISPLAY_STYLES.find((s) => s.id === this.prefs.display.style)!.label.replace("シェーディング＋エッジ", "面＋エッジ"),
        icon: DISPLAY_STYLES.find((s) => s.id === this.prefs.display.style)!.icon,
        termId: "display-style",
        onClick: () => this.displayStyleMenu(),
        tipText: "面とエッジの見せ方（シェーディング＋エッジ／シェーディング／ワイヤーフレーム）を切り替えます。",
      }),
      this.cmdBtn({ id: "playback", label: "履歴の再生", icon: "play_circle", termId: "history", active: !!this.playback?.active, disabled: this.mode !== "model" || !store.doc.features.length, onClick: () => this.togglePlayback(), tipText: "フィーチャーを 1 つずつ順に作り直して、この形がどうやって作られたかを見せます。パーツの中身は変わりません。" }),
      this.cmdBtn({ id: "making-video", label: "メイキング映像", icon: "movie", termId: "making-video", disabled: this.mode !== "model" || !store.doc.features.length, onClick: () => void this.makingVideo(), tipText: "スケッチが描かれ、押し出しが伸びて…と、この形ができていく様子を、カメラを回しながら動画（MP4）にします。" }),
      this.cmdBtn({ id: "planes", label: "基準面", icon: this.prefs.display.planes ? "layers" : "layers_clear", active: this.prefs.display.planes, termId: "reference-plane", onClick: () => this.setDisplay({ planes: !this.prefs.display.planes }) }),
      this.cmdBtn({ id: "axes", label: "座標軸", icon: "polyline", active: this.prefs.display.axes, termId: "origin", onClick: () => this.setDisplay({ axes: !this.prefs.display.axes }), tipText: "原点の座標軸（X 赤・Y 緑・Z 青の線）の表示・非表示" }),
      this.cmdBtn({ id: "floor-grid", label: "方眼", icon: "grid_4x4", active: this.prefs.display.grid, onClick: () => this.setDisplay({ grid: !this.prefs.display.grid }), tipText: "3D 画面の床（XZ 平面）の方眼の表示・非表示。目の大きさは、拡大・縮小に合わせて 1・2・5 mm…と変わります。赤い線が X 軸、青い線が Z 軸です。" }),
      this.cmdBtn({ id: "timeline", label: "タイムライン", icon: "view_timeline", active: this.prefs.display.timeline, termId: "timeline", onClick: () => this.setDisplay({ timeline: !this.prefs.display.timeline }), tipText: "画面の下に、フィーチャーを作った順の履歴（タイムライン）を出します。つまみでロールバックできます。" }),
      this.cmdBtn({ id: "display-presets", label: "表示プリセット", icon: "bookmarks", onClick: () => this.settingsDialog("display"), tipText: "基準面・座標軸・表示スタイルなどをまとめて切り替えるプリセットを選んだり、いまの表示を保存したりします。" }),
    ]);
    const sectionBtn = (disabled: boolean) =>
      this.cmdBtn({ id: "section", label: "断面表示", icon: "splitscreen_left", termId: "section-view-3d", active: !!this.sectionTool, disabled, onClick: () => this.toggleSection(), tipText: "モデルを平面で切って、中のようすを見ます（形は変えません。表示だけです）。" });
    if (this.mode === "assembly" && this.asm) {
      const r = this.asm.ribbon(asmSamples);
      pinned = r.pinned;
      tabs = r.tabs;
      const noComp = !this.asm.asm.components.length;
      tabs.find((t) => t.id === "inspect")?.groups.unshift(
        this.group("計測・断面", [
          this.cmdBtn({ id: "measure", label: "計測", icon: "square_foot", termId: "measure", disabled: noComp, active: !!this.measureTool, onClick: () => this.toggleMeasure(), tipText: "部品の面やエッジを2つクリックすると、部品どうしの距離や角度を測ります。" }),
          sectionBtn(noComp),
        ]),
      );
      tabs.push({ id: "view", label: "表示", groups: [viewGroup] });
    } else if (this.mode === "sketch") {
      const ed = this.editor;
      const tools: SketchTool[] = ["line", "rect", "crect", "circle", "arc", "slot", "polygon", "ellipse", "spline", "text", "centerline"];
      const toolBtn = (t: SketchTool) =>
        this.cmdBtn({ id: `tool-${t}`, label: SHORT_LABEL[t] ?? TOOL_INFO[t].label, icon: TOOL_INFO[t].icon, key: TOOL_INFO[t].key, termId: TOOL_INFO[t].term, active: ed.tool === t, onClick: () => ed.setTool(t), tipText: `${TOOL_INFO[t].label}：${TOOL_INFO[t].steps[0]}`, attrs: { "data-tool": t } });
      pinned = [
        this.group(
          "スケッチ",
          [
            this.cmdBtn({ id: "finish-sketch", label: "スケッチ終了", icon: "check_circle", primary: true, onClick: () => this.exitSketch(true), tipText: "スケッチを確定して 3D モデリングに戻ります。", key: "Ctrl+Enter" }),
            this.cmdBtn({ id: "tool-select", label: "選択", icon: TOOL_INFO.select.icon, active: ed.tool === "select", onClick: () => ed.setTool("select"), key: "Esc", tipText: TOOL_INFO.select.steps[0], attrs: { "data-tool": "select" } }),
          ],
          true,
        ),
      ];
      tabs = [
        {
          id: "draw",
          label: "作図",
          groups: [
            this.group(
              "作成",
              tools.map((t) => this.cmdBtn({ id: `tool-${t}`, label: TOOL_INFO[t].label, icon: TOOL_INFO[t].icon, key: TOOL_INFO[t].key, termId: TOOL_INFO[t].term, active: ed.tool === t, onClick: () => ed.setTool(t), attrs: { "data-tool": t } })),
              true,
            ),
            this.group(
              "線の種類",
              [
                this.cmdBtn({
                  id: "construction-mode",
                  label: "作図線で描く",
                  icon: "line_style",
                  key: "Q",
                  termId: "construction-geometry",
                  active: ed.constructionMode,
                  onClick: () => ed.setConstructionMode(!ed.constructionMode),
                  tipText: "オンにすると、これから描く線・円などが作図線（領域を作らない線）になります。寸法の基準や目安に使います。もう一度押すと普通の線に戻ります。",
                }),
              ],
              true,
            ),
            this.group(
              "寸法・拘束",
              [
                this.cmdBtn({ id: "tool-dimension", label: "スマート寸法", icon: TOOL_INFO.dimension.icon, key: "D", termId: "smart-dimension", active: ed.tool === "dimension", onClick: () => ed.setTool("dimension"), attrs: { "data-tool": "dimension" } }),
                ...this.constraintButtons(),
              ],
              true,
            ),
            this.group("数式", [this.cmdBtn({ id: "eq-curve", label: "数式曲線", icon: "function", termId: "equation-curve", onClick: () => this.eqCurveDialog(), tipText: "y = 10*sin(x*20) のような式や、x = f(t)・y = g(t) の式から曲線を描きます。変数も使えます。" })], true),
          ],
        },
        {
          id: "edit",
          label: "編集",
          groups: [
            this.group(
              "編集",
              [
                this.cmdBtn({ id: "construction", label: "作図線に切替", icon: "line_style", key: "X", termId: "construction-geometry", disabled: !ed.selection.size, onClick: () => ed.toggleConstruction(), tipText: "選んだ線を、作図線（領域を作らない線。作図線ともいいます）と普通の線とで切り替えます。" }),
                this.cmdBtn({ id: "tool-trim", label: "トリム", icon: TOOL_INFO.trim.icon, key: "T", termId: "trim", active: ed.tool === "trim", onClick: () => ed.setTool("trim"), attrs: { "data-tool": "trim" } }),
                this.cmdBtn({ id: "tool-extend", label: "延長", icon: TOOL_INFO.extend.icon, termId: "extend", active: ed.tool === "extend", onClick: () => ed.setTool("extend"), attrs: { "data-tool": "extend" }, tipText: "線・円弧の端を、その先でぶつかる線・円まで伸ばします（トリムの反対）。伸ばしたい側の端の近くをクリックします。" }),
                ...(["skfillet", "offset", "convert"] as SketchTool[]).map(toolBtn),
                this.cmdBtn({ id: "delete", label: "削除", icon: "delete", key: "Del", disabled: !ed.selection.size, onClick: () => ed.deleteSelection() }),
              ],
              true,
            ),
            this.group("複写", (["skmirror", "sklinpat", "skcircpat"] as SketchTool[]).map(toolBtn), true),
            this.group("読み込み", [this.cmdBtn({ id: "import-2d", label: "DXF・SVG", icon: "upload_file", termId: "import-2d", onClick: () => void this.import2d(), tipText: "ほかのソフトで描いた 2D の図形（DXF・SVG）を、このスケッチの線・円・円弧として読み込みます。" })], true),
          ],
        },
        {
          id: "view",
          label: "表示",
          groups: [
            this.group(
              "スケッチ表示",
              [
                this.cmdBtn({ id: "show-cons", label: "拘束表示", icon: ed.showConstraints ? "visibility" : "visibility_off", active: ed.showConstraints, onClick: () => ((ed.showConstraints = !ed.showConstraints), ed.redraw(), this.renderRibbon()), termId: "geometric-constraint" }),
                this.cmdBtn({ id: "show-dims", label: "寸法表示", icon: ed.showDims ? "visibility" : "visibility_off", active: ed.showDims, onClick: () => ((ed.showDims = !ed.showDims), ed.redraw(), this.renderRibbon()), termId: "dimension-constraint", tipText: "寸法の数字と寸法線の表示・非表示。隠しても寸法は効いています（選んだ寸法だけは見えます）。" }),
                this.cmdBtn({ id: "normal-to", label: "垂直表示", icon: "center_focus_weak", termId: "normal-to", onClick: () => this.vp.normalTo(ed.feature.plane, this.sketchWorldPoints({ ...ed.feature, sketch: ed.sk })) }),
                this.cmdBtn({ id: "show-points", label: "点表示", icon: ed.showPoints ? "visibility" : "visibility_off", active: ed.showPoints, onClick: () => ((ed.showPoints = !ed.showPoints), ed.redraw(), this.renderRibbon()), tipText: "線の端・円の中心などの点の表示・非表示。隠しても、マウスを近づけると見え、選べます。" }),
              ],
              true,
            ),
            this.group(
              "方眼",
              [
                this.cmdBtn({ id: "sketch-grid", label: "方眼", icon: "grid_4x4", active: this.prefs.sketchGrid, onClick: () => (this.setPrefs({ sketchGrid: !this.prefs.sketchGrid }), this.applyPrefs(), this.renderRibbon()), tipText: "スケッチの方眼（グリッド）と、マウスの位置の座標の表示。目の大きさは、拡大・縮小に合わせて 1・2・5 mm…と変わります。" }),
                this.cmdBtn({ id: "grid-snap", label: "方眼に吸い付く", icon: "grid_goldenratio", active: this.prefs.gridSnap, disabled: !this.prefs.sketchGrid, onClick: () => (this.setPrefs({ gridSnap: !this.prefs.gridSnap }), this.applyPrefs(), this.renderRibbon()), tipText: "点や線に吸い付かないところでは、方眼の交点に吸い付きます（きりのいい座標で描けます）。" }),
              ],
              true,
            ),
            viewGroup,
          ],
        },
      ];
    } else {
      const hasBody = this.hasBody();
      const hasSketch = store.sketches().length > 0;
      const fb = (k: CommandKind, needBody: boolean, needSketch: boolean) =>
        this.cmdBtn({
          id: k,
          label: COMMAND_INFO[k].label,
          icon: COMMAND_INFO[k].icon,
          key: COMMAND_INFO[k].key,
          termId: COMMAND_INFO[k].term,
          active: this.cmd?.kind === k,
          disabled: (needBody && !hasBody) || (needSketch && !hasSketch),
          onClick: () => this.startCommand(k),
        });
      tabs = [
        {
          id: "feature",
          label: "フィーチャー",
          groups: [
            this.group("スケッチ", [this.cmdBtn({ id: "sketch", label: "スケッチ", icon: "draw", key: "S", termId: "sketch", onClick: () => this.startSketch(), tipText: "平面か平らな面を選んでから押すと、その面に 2D の図を描き始めます。" })]),
            this.group("フィーチャー", [fb("extrude", false, true), fb("revolve", false, true), fb("loft", false, true), fb("sweep", false, true), fb("extrude-cut", true, true), fb("revolve-cut", true, true), fb("hole", true, false), fb("rib", true, true)]),
            this.group("仕上げ", [fb("fillet", true, false), fb("chamfer", true, false), fb("shell", true, false), fb("draft", true, false), fb("thread", true, false)]),
            this.group("パターン", [fb("linpattern", true, false), fb("circpattern", true, false), fb("mirror", true, false)]),
            this.group("ボディ", [fb("split", true, false), fb("move", true, false)]),
            this.group("外観", [this.cmdBtn({ id: "appearance", label: "色", icon: "palette", termId: "appearance", disabled: !hasBody, active: !!this.paintTool, onClick: () => this.togglePaint(), tipText: "パーツ全体や、面ごとに色を付けます。色は 3MF に入るので、多色印刷にも使えます。" })]),
            this.group("板金", [
              fb("flange", true, false),
              this.cmdBtn({ id: "flatpattern", label: "展開図", icon: "unfold_more_double", termId: "flat-pattern", disabled: !store.doc.features.some((f) => f.type === "flange" && !f.suppressed), onClick: () => void this.flatPatternDialog(), tipText: "フランジで曲げた板金を、曲げる前の平らな形にして表示します。DXF で保存して、レーザー加工などで切り出せます。" }),
            ]),
            this.group("機械要素", [fb("gear", false, false)]),
          ],
        },
        {
          id: "ref",
          label: "参照・変数",
          groups: [
            this.group("参照", [fb("refplane", false, false)]),
            this.group("変数", [
              this.cmdBtn({ id: "equations", label: "パラメータ", icon: "function", termId: "parameter", onClick: () => this.openEquations(), tipText: "モデルの寸法・値を 1 つの表で見て変えます（Fusion の「パラメータ」）。「幅 = 60」のような変数を作ったり、寸法に名前を付けて「幅 / 2」のような式で決めたりできます。" }),
            ]),
          ],
        },
        {
          id: "inspect",
          label: "検査",
          groups: [
            this.group("検査", [
              this.cmdBtn({ id: "measure", label: "計測", icon: "square_foot", termId: "measure", disabled: !hasBody, active: !!this.measureTool, onClick: () => this.toggleMeasure() }),
              this.cmdBtn({ id: "mass", label: "質量特性", icon: "scale", termId: "mass-properties", disabled: !hasBody, onClick: () => this.massDialog() }),
              sectionBtn(!hasBody),
            ]),
            this.group("3D プリント", [
              this.cmdBtn({ id: "printcheck", label: "印刷チェック", icon: "print", termId: "overhang", disabled: !hasBody, active: !!this.printTool, onClick: () => this.togglePrintCheck(), tipText: "3D プリンターで印刷するときに困りそうなところ（サポートが要る下向きの面・薄い壁・小さい穴・床に接する広さ）を調べて、色で示します。" }),
            ]),
          ],
        },
        {
          id: "output",
          label: "図面・組立",
          groups: [
            this.group("図面", [this.cmdBtn({ id: "drawing", label: "図面", icon: "architecture", termId: "drawing", disabled: !hasBody, onClick: () => this.openDrawing() })]),
            this.group("組立", [
              this.cmdBtn({ id: "assembly", label: "アセンブリ", icon: "widgets", termId: "assembly", onClick: () => this.enterAssembly(), tipText: "複数の部品を組み合わせるアセンブリ画面を開きます。" }),
            ]),
          ],
        },
        {
          id: "auto",
          label: "自動化",
          groups: [
            this.group("スクリプト", [
              this.cmdBtn({ id: "script", label: "スクリプト", icon: "data_object", termId: "script", onClick: () => this.scriptDialog(), tipText: "パーツを作る操作を、コマンド（JSON）の並びとして書いて実行します。いまのパーツをスクリプトにすることもできます。" }),
              this.cmdBtn({ id: "record", label: this.recBase ? "記録を止める" : "操作を記録", icon: this.recBase ? "stop_circle" : "radio_button_checked", active: !!this.recBase, termId: "script", onClick: () => this.toggleRecord(), tipText: "記録を始めてから行った操作（足したり直したりしたフィーチャー）を、あとで実行できるスクリプトにします。" }),
            ]),
            this.group("AI", [this.aiButton()]),
          ],
        },
        { id: "view", label: "表示", groups: [viewGroup] },
      ];
    }
    const cur = tabs.find((t) => t.id === this.tabState[this.mode]) ?? tabs[0];
    this.tabState[this.mode] = cur.id;
    for (const t of tabs)
      for (const g of t.groups) {
        g.dataset.tab = t.id;
        g.hidden = t !== cur;
      }
    this.ribbonTabs.replaceChildren(
      ...tabs.map((t) => h("button", { class: `ribbon-tab${t === cur ? " on" : ""}`, role: "tab", "aria-selected": String(t === cur), "data-tab": t.id, onclick: () => this.selectTab(t.id) }, t.label)),
    );
    this.ribbon.replaceChildren(...pinned, ...(pinned.length ? [h("div", { class: "ribbon-sep" })] : []), ...tabs.flatMap((t) => t.groups));
    // モード（モデル／スケッチ／アセンブリ）が変わったら、リボンを左端から表示
    if (this.ribbonMode !== this.mode) {
      this.ribbonMode = this.mode;
      this.ribbon.scrollLeft = 0;
    }
    requestAnimationFrame(() => this.updateRibbonScroll());
    this.learn.refreshHighlight();
  }

  /** AI 連携のボタン（パーツとアセンブリの「自動化」タブで使う） */
  private aiButton(): HTMLElement {
    return this.cmdBtn({
      id: "ai-link",
      label: this.ai.on ? (this.ai.connected ? "AI 連携中" : "AI を待っています") : "AI 連携",
      icon: "smart_toy",
      active: this.ai.on,
      termId: "mcp",
      onClick: () => this.toggleAi(),
      tipText: "Claude などの AI から、この画面のパーツやアセンブリを作ってもらえるようにします（MCP）。AI がコマンドを送ると、ここでモデルやアセンブリができていきます。",
    });
  }

  /** リボンのタブを切り替える */
  selectTab(id: string) {
    if (this.tabState[this.mode] === id) return;
    this.tabState[this.mode] = id;
    this.ribbon.scrollLeft = 0;
    this.renderRibbon();
  }

  /** コマンドのボタンが見えるように、そのボタンがあるタブを開く（テスト用） */
  revealCmd(id: string): boolean {
    const el = this.ribbon.querySelector<HTMLElement>(`[data-cmd="${id}"], [data-tool="${id}"]`);
    const g = el?.closest<HTMLElement>(".ribbon-group");
    if (g?.hidden && g.dataset.tab) this.selectTab(g.dataset.tab);
    return !!el;
  }

  private constraintButtons(): HTMLElement[] {
    const avail = new Set(this.editor.availableConstraints());
    const icons = CON_ICONS;
    const list: ConstraintType[] = ["horizontal", "vertical", "coincident", "parallel", "perpendicular", "equal", "tangent", "concentric", "midpoint", "pointOnLine", "pointOnCircle", "symmetric", "fix"];
    return list
      .filter((t) => avail.has(t) || ["horizontal", "vertical", "coincident", "parallel", "perpendicular", "equal"].includes(t))
      .map((t) =>
        this.cmdBtn({
          id: `con-${t}`,
          label: CONSTRAINT_LABEL[t],
          icon: icons[t] ?? "link",
          termId: CONSTRAINT_TERM[t] ?? "geometric-constraint",
          disabled: !avail.has(t),
          onClick: () => this.editor.applyConstraint(t),
          tipText: avail.has(t) ? undefined : `${CONSTRAINT_LABEL[t]}拘束：先に対象の要素を選択してください（Shift+クリックで複数選択）。`,
          attrs: { "data-con": t },
        }),
      );
  }

  // ======================= フィーチャーツリー =======================
  // ======================= コンフィギュレーション =======================
  private renderConfigs() {
    const doc = store.doc;
    const cfgs = doc.configs ?? [];
    const head = h(
      "div",
      { class: "cfg-head" },
      icon("tune"),
      tip(h("span", { class: "grow" }, "コンフィギュレーション"), { title: "コンフィギュレーション", termId: "configuration" }),
      cfgs.length ? tip(h("button", { class: "icon-btn small", "aria-label": "表で編集", "data-cfg": "table", onclick: () => this.configTable() }, icon("table")), { title: "表で編集", text: "すべてのコンフィギュレーションの値を、表で見比べながら変えられます（SOLIDWORKS のデザインテーブルに相当）。" }) : null,
      tip(h("button", { class: "icon-btn small", "aria-label": "コンフィギュレーションを追加", "data-cfg": "add", onclick: () => this.addConfiguration() }, icon("add")), { title: "コンフィギュレーションを追加", text: "いまの値をコピーして、新しいバリエーションを作ります。", termId: "configuration" }),
    );
    const items = cfgs.map((c) =>
      h(
        "div",
        {
          class: `cfg-item${c.id === doc.activeConfig ? " active" : ""}`,
          "data-cfg-id": c.id,
          role: "button",
          onclick: () => this.activateConfig(c.id),
          ondblclick: () => this.renameConfig(c.id),
          oncontextmenu: (e: MouseEvent) => (e.preventDefault(), this.configMenu(c.id, e.clientX, e.clientY)),
        },
        icon(c.id === doc.activeConfig ? "radio_button_checked" : "radio_button_unchecked"),
        h("span", { class: "grow" }, c.name),
        h("button", { class: "icon-btn small", "aria-label": `${c.name} のメニュー`, onclick: (e: MouseEvent) => (e.stopPropagation(), this.configMenu(c.id, e.clientX, e.clientY)) }, icon("more_vert")),
      ),
    );
    this.cfgBox.replaceChildren(head, ...(cfgs.length ? items : [h("p", { class: "hint-text" }, "＋ で、寸法違い（長さ違いなど）のバリエーションを作れます。")]));
    const active = cfgs.find((c) => c.id === doc.activeConfig);
    this.cfgChip.hidden = !active;
    this.cfgChip.replaceChildren(icon("tune"), h("span", {}, active?.name ?? ""));
  }

  private canSwitchConfig() {
    if (this.mode !== "model" || this.cmd) {
      snackbar("スケッチやコマンドを終了してから切り替えてください。", { kind: "warn" });
      return false;
    }
    return true;
  }

  private async addConfiguration() {
    if (!this.canSwitchConfig()) return;
    const n = (store.doc.configs?.length ?? 1) + 1;
    const name = await askText("コンフィギュレーションを追加", "名前（例：長い版、穴なし）", `構成${n}`);
    if (!name) return;
    store.commit(`コンフィギュレーション「${name}」を追加`, (d) => void addConfig(d, name));
    snackbar(`「${name}」を作りました。寸法を変えると、このコンフィギュレーションだけが変わります。`, { action: { label: "くわしく", run: () => this.learn.openTerm("configuration") } });
    this.learn.setNow("configuration", "コンフィギュレーション");
  }

  private activateConfig(id: string) {
    if (store.doc.activeConfig === id || !this.canSwitchConfig()) return;
    const name = store.doc.configs?.find((c) => c.id === id)?.name ?? "";
    store.commit(`コンフィギュレーション「${name}」に切り替え`, (d) => activate(d, id));
    this.learn.setNow("configuration", `コンフィギュレーション：${name}`);
  }

  private async renameConfig(id: string) {
    const c = store.doc.configs?.find((x) => x.id === id);
    if (!c) return;
    const name = await askText("名前を変更", "コンフィギュレーションの名前", c.name);
    if (!name || name === c.name) return;
    store.commit("コンフィギュレーションの名前を変更", (d) => {
      const x = d.configs?.find((k) => k.id === id);
      if (x) x.name = name;
    });
  }

  private configMenu(id: string, x: number, y: number) {
    const cfgs = store.doc.configs ?? [];
    openMenu(x, y, [
      { label: "このコンフィギュレーションにする", icon: "radio_button_checked", action: () => this.activateConfig(id) },
      { label: "名前を変更", icon: "edit", action: () => this.renameConfig(id) },
      { label: "表で編集", icon: "table", action: () => this.configTable() },
      {
        label: cfgs.length <= 1 ? "削除（最後の1つは消せません）" : "削除",
        icon: "delete",
        disabled: cfgs.length <= 1,
        action: async () => {
          if (!this.canSwitchConfig()) return;
          const c = cfgs.find((k) => k.id === id);
          if (!(await confirmDialog("コンフィギュレーションを削除", `「${c?.name}」を削除します。`, "削除", true))) return;
          store.commit("コンフィギュレーションを削除", (d) => removeConfig(d, id));
        },
      },
    ]);
  }

  /** 値の表（行＝パラメーター・フィーチャー、列＝コンフィギュレーション） */
  // ======================= パラメータ（変数と式） =======================
  /**
   * パラメータの表（Fusion の「パラメータ」）。
   * ・ユーザーパラメータ：「幅 = 60」のような変数
   * ・モデルのパラメータ：スケッチの寸法・押し出しの距離など、すべての値。名前を付けると式の中で使える
   * 下書きを編集して、OK で 1 回の commit にまとめる（Undo 1 回で戻せる）
   */
  openEquations() {
    if (this.mode === "assembly") return;
    const doc0 = store.doc;
    const draft = {
      vars: structuredClone(doc0.variables ?? []),
      eqs: { ...(doc0.equations ?? {}) } as Record<string, string>,
      names: { ...(doc0.paramNames ?? {}) } as Record<string, string>,
      notes: { ...(doc0.paramNotes ?? {}) } as Record<string, string>,
      /** 式を使わずに、直接変えた値 */
      vals: {} as Record<string, number>,
    };
    const params = listParams(doc0);
    const featName = (id: string) => doc0.features.find((f) => f.id === id)?.name ?? "";
    const body = h("div", { class: "eq-body" });
    const err = (msg: string) => h("div", { class: "eq-err" }, icon("error", "err"), msg);
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    /** 名前を変えたら、その名前を使っている式も書き換える */
    const renameInExprs = (old: string, nu: string) => {
      if (!old || !nu || old === nu || !isValidName(nu)) return;
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${esc(old)}(?![\\p{L}\\p{N}_])`, "gu");
      for (const w of draft.vars) w.expr = w.expr.replace(re, nu);
      for (const k of Object.keys(draft.eqs)) draft.eqs[k] = draft.eqs[k].replace(re, nu);
    };
    const stop = (inp: HTMLElement) => inp.addEventListener("keydown", (e) => e.stopPropagation());
    const noteInput = (key: string, label: string) => {
      const n = h("input", { type: "text", value: draft.notes[key] ?? "", class: "eq-note", placeholder: "メモ", "aria-label": `${label} のメモ` });
      n.addEventListener("change", () => {
        const v = n.value.trim();
        if (v) draft.notes[key] = v;
        else delete draft.notes[key];
      });
      stop(n);
      return n;
    };
    /** 下書きを当てはめたドキュメント（値の確認用。ドキュメントそのものは変えない） */
    const trialDoc = () => {
      const trial = structuredClone(store.doc);
      const touched = new Set<string>();
      for (const [k, v] of Object.entries(draft.vals)) {
        const sid = setParam(trial, k, v);
        if (sid) touched.add(sid);
      }
      for (const id of touched) {
        const f = trial.features.find((x) => x.id === id) as SketchFeature | undefined;
        if (f) solveSketch(f.sketch);
      }
      trial.variables = draft.vars;
      trial.equations = { ...draft.eqs };
      trial.paramNames = { ...draft.names };
      return trial;
    };
    const allNames = () => [...draft.vars.map((v) => v.name), ...Object.values(draft.names).filter(Boolean)];
    const render = () => {
      const trial = trialDoc();
      const vr = evalVariables(trial);
      const eqErr = applyEquations(trial);
      const names = allNames();
      const dupName = (n: string) => names.filter((x) => x === n).length > 1;
      // ---- ユーザーパラメータ（変数） ----
      const varRows = draft.vars.map((v, i) => {
        const nameErr = !isValidName(v.name) ? "名前は文字で始め、文字・数字・_ だけにしてください（sin などの関数名は使えません）" : dupName(v.name) ? "同じ名前のパラメータがあります" : "";
        const name = h("input", { type: "text", value: v.name, class: "eq-name", "aria-label": "変数名", "data-var": String(i) });
        name.addEventListener("change", () => {
          const old = v.name;
          v.name = name.value.trim();
          renameInExprs(old, v.name);
          if (draft.notes[`var:${old}`] !== undefined) ((draft.notes[`var:${v.name}`] = draft.notes[`var:${old}`]), delete draft.notes[`var:${old}`]);
          render();
        });
        const ex = h("input", { type: "text", value: v.expr, class: "eq-expr", "aria-label": `${v.name} の式`, "data-var-expr": String(i) });
        ex.addEventListener("change", () => ((v.expr = ex.value.trim()), render()));
        stop(name), stop(ex);
        const val = vr.values.get(v.name);
        const msg = nameErr || vr.errors.get(v.name) || "";
        return h(
          "tr",
          { "data-search": v.name },
          h("td", {}, name),
          h("td", {}, ex, msg ? err(msg) : null),
          h("td", { class: "eq-val" }, val !== undefined && !msg ? fmt(val) : "—"),
          h("td", {}, noteInput(`var:${v.name}`, v.name)),
          h("td", {}, tip(h("button", { class: "icon-btn small", "aria-label": "変数を削除", onclick: () => (draft.vars.splice(i, 1), render()) }, icon("delete")), { title: "変数を削除" })),
        );
      });
      // ---- モデルのパラメータ（フィーチャーごと） ----
      const groups = new Map<string, typeof params>();
      for (const p of params) groups.set(p.featureId, [...(groups.get(p.featureId) ?? []), p]);
      const modelRows: HTMLElement[] = [];
      for (const [fid, ps] of groups) {
        modelRows.push(h("tr", { class: "eq-group", "data-search": featName(fid) }, h("td", { colspan: "5" }, icon(store.feature(fid)?.type === "sketch" ? "draw" : "deployed_code"), featName(fid))));
        for (const p of ps) {
          const nm = draft.names[p.key] ?? "";
          const nameErr = nm && !isValidName(nm) ? "名前は文字で始め、文字・数字・_ だけにしてください" : nm && dupName(nm) ? "同じ名前のパラメータがあります" : "";
          const name = h("input", { type: "text", value: nm, class: "eq-name", placeholder: p.label.split("@")[0], title: p.label, "aria-label": `${p.label} の名前`, "data-pname": p.key });
          name.addEventListener("change", () => {
            const v = name.value.trim();
            renameInExprs(nm, v);
            if (v) draft.names[p.key] = v;
            else delete draft.names[p.key];
            render();
          });
          const cur = getParam(trial, p.key);
          const ex = h("input", { type: "text", value: draft.eqs[p.key] ?? (cur !== undefined ? fmt(cur) : ""), class: `eq-expr${draft.eqs[p.key] ? " linked" : ""}`, "aria-label": `${p.label} の値または式`, "data-pexpr": p.key });
          ex.addEventListener("change", () => {
            const t = ex.value.trim().replace(/^=\s*/, "");
            // ただの数なら値を直接変える。名前を使った式なら、式として記録する
            if (t && !hasNames(t)) {
              let v: number;
              try {
                v = evaluate(t);
              } catch {
                draft.eqs[p.key] = t; // エラーとして表示する
                return render();
              }
              delete draft.eqs[p.key];
              draft.vals[p.key] = p.int ? Math.round(v) : v;
            } else if (t) draft.eqs[p.key] = t;
            else delete draft.eqs[p.key];
            render();
          });
          stop(name), stop(ex);
          const msg = nameErr || eqErr.get(p.key) || "";
          modelRows.push(
            h(
              "tr",
              { "data-search": `${nm} ${p.label}`, "data-param": p.key },
              h("td", {}, name),
              h("td", {}, ex, msg ? err(msg) : null),
              h("td", { class: "eq-val" }, cur !== undefined && !msg ? `${fmt(cur)} ${p.unit}` : "—"),
              h("td", {}, noteInput(p.key, p.label)),
              h("td", {}, draft.eqs[p.key] ? tip(h("button", { class: "icon-btn small", "aria-label": "式を外す", onclick: () => (delete draft.eqs[p.key], render()) }, icon("link_off")), { title: "式を外す（寸法はいまの値のまま残ります）" }) : null),
            ),
          );
        }
      }
      const head = (...t: string[]) => h("tr", { class: "eq-head" }, ...t.map((x) => h("th", {}, x)));
      body.replaceChildren(
        h("div", { class: "eq-sec" }, icon("data_object"), "ユーザーパラメータ（変数）"),
        h("table", { class: "eq-table" }, ...(varRows.length ? [head("名前", "式", "値", "メモ", ""), ...varRows] : [])),
        h("button", {
          class: "btn text small",
          "data-eq-add": "var",
          onclick: () => {
            let n = 1;
            while (allNames().includes(`変数${n}`)) n++;
            draft.vars.push({ name: `変数${n}`, expr: "10" });
            render();
            body.querySelector<HTMLInputElement>(`[data-var="${draft.vars.length - 1}"]`)?.select();
          },
        }, icon("add"), "変数を追加"),
        h("div", { class: "eq-sec" }, icon("tune"), "モデルのパラメータ"),
        modelRows.length
          ? h("table", { class: "eq-table" }, head("名前", "値・式", "値", "メモ", ""), ...modelRows)
          : h("p", { class: "eq-help" }, "まだありません。スケッチに寸法を付けたり、押し出しなどを作ったりすると、ここに並びます。"),
      );
      applyFilter();
    };
    // 絞り込み（名前・寸法・フィーチャー名で）
    const filter = h("input", { type: "search", class: "eq-filter", placeholder: "名前・フィーチャーで絞り込み", "aria-label": "パラメータの絞り込み", "data-eq-filter": "" });
    stop(filter);
    const applyFilter = () => {
      const q = normalizeQuery(filter.value);
      let group: HTMLElement | null = null;
      let groupHit = false;
      for (const tr of body.querySelectorAll<HTMLElement>("tr[data-search]")) {
        const hit = !q || normalizeQuery(tr.dataset.search ?? "").includes(q);
        if (tr.classList.contains("eq-group")) {
          group = tr;
          groupHit = hit;
          tr.hidden = !!q; // 見出しは、中の行が見つかったときに出す
          continue;
        }
        const show = hit || groupHit;
        tr.hidden = !show;
        if (show && group) group.hidden = false;
      }
    };
    filter.addEventListener("input", applyFilter);
    render();
    dialog(
      [
        h("h3", {}, icon("function"), " パラメータ"),
        h("p", { class: "eq-help" }, "モデルの寸法や値を 1 つの表で見て、変えられます。寸法に名前を付けると、ほかの寸法の式で使えます（例：「板厚」と名前を付けて、別の寸法を「板厚 * 2」に）。式では + − × ÷（* /）、^、( )、sin・cos（度）・sqrt・min・max・round などが使えます。"),
        filter,
        body,
      ],
      [
        { label: "キャンセル", kind: "text" },
        {
          label: "OK",
          kind: "filled",
          run: () => {
            const names = allNames();
            const bad = draft.vars.find((v) => !isValidName(v.name)) ?? Object.values(draft.names).map((n) => ({ name: n })).find((v) => !isValidName(v.name));
            const dup = names.find((n, i) => names.indexOf(n) !== i);
            if (bad || dup) {
              snackbar(`パラメータの名前「${bad?.name ?? dup}」を直してください。`, { kind: "warn" });
              return false;
            }
            const clean = (o: Record<string, string>) => (Object.keys(o).length ? o : undefined);
            const before = JSON.stringify([store.doc.variables ?? [], store.doc.equations ?? {}, store.doc.paramNames ?? {}, store.doc.paramNotes ?? {}]);
            if (JSON.stringify([draft.vars, draft.eqs, draft.names, draft.notes]) === before && !Object.keys(draft.vals).length) return;
            store.commit("パラメータ", (d) => {
              const touched = new Set<string>();
              for (const [k, v] of Object.entries(draft.vals)) {
                const sid = setParam(d, k, v);
                if (sid) touched.add(sid);
              }
              for (const id of touched) {
                const f = d.features.find((x) => x.id === id) as SketchFeature | undefined;
                if (f) solveSketch(f.sketch);
              }
              d.variables = draft.vars.length ? draft.vars : undefined;
              d.equations = clean(draft.eqs);
              d.paramNames = clean(draft.names);
              d.paramNotes = clean(draft.notes);
              for (const k of ["variables", "equations", "paramNames", "paramNotes"] as const) if (d[k] === undefined) delete d[k];
            });
            this.learn.setNow("parameter", "パラメータ");
          },
        },
      ],
    );
    this.learn.setNow("parameter", "パラメータ");
  }

  private configTable() {
    const doc = store.doc;
    const cfgs = doc.configs ?? [];
    if (!cfgs.length) return;
    const params = listParams(doc);
    const head = h("tr", {}, h("th", {}, "項目"), ...cfgs.map((c) => h("th", { class: c.id === doc.activeConfig ? "active" : "" }, c.name)));
    const rows: HTMLElement[] = [];
    let group = "";
    for (const p of params) {
      const fname = doc.features.find((f) => f.id === p.featureId)?.name ?? "";
      if (fname !== group) {
        group = fname;
        rows.push(h("tr", { class: "grp" }, h("td", { colspan: String(cfgs.length + 1) }, fname)));
      }
      rows.push(
        h(
          "tr",
          {},
          h("td", { class: "pl" }, p.label, p.unit ? h("span", { class: "unit" }, ` (${p.unit})`) : null),
          ...cfgs.map((c) => {
            const inp = h("input", { type: "text", inputmode: "decimal", value: fmt(configValue(store.doc, c, p.key) ?? 0), "aria-label": `${p.label} ${c.name}`, "data-key": p.key, "data-cfg": c.id });
            const save = () => {
              const v = evalExpr(inp.value);
              const cur = configValue(store.doc, c, p.key);
              if (v === null || !(v > 0 || (v === 0 && /\.(helix|bore)$/.test(p.key))) || (p.int && !Number.isInteger(v))) {
                inp.classList.add("error");
                return;
              }
              inp.classList.remove("error");
              if (v === cur) return;
              store.commit(`${c.name}：${p.label} = ${fmt(v)}`, (d) => setConfigValue(d, c.id, p.key, v));
            };
            inp.addEventListener("change", save);
            inp.addEventListener("keydown", (e) => {
              e.stopPropagation();
              if (e.key === "Enter") save();
            });
            return h("td", {}, inp);
          }),
        ),
      );
    }
    // 抑制（スケッチ以外のフィーチャー）
    const feats = doc.features.filter((f) => f.type !== "sketch");
    if (feats.length) rows.push(h("tr", { class: "grp" }, h("td", { colspan: String(cfgs.length + 1) }, "抑制（チェックしたフィーチャーは、そのコンフィギュレーションでは作らない）")));
    for (const f of feats)
      rows.push(
        h(
          "tr",
          {},
          h("td", { class: "pl" }, f.name),
          ...cfgs.map((c) => {
            const on = c.id === store.doc.activeConfig ? !!f.suppressed : c.suppressed.includes(f.id);
            const cb = h("input", { type: "checkbox", checked: on, "aria-label": `${f.name} を ${c.name} で抑制`, "data-sup": f.id, "data-cfg": c.id });
            cb.addEventListener("change", () => store.commit(`${c.name}：${f.name} の抑制`, (d) => setConfigSuppressed(d, c.id, f.id, cb.checked)));
            return h("td", { class: "cb" }, cb);
          }),
        ),
      );
    dialog(
      [
        h("h2", {}, "コンフィギュレーションの表"),
        h("p", { class: "hint-text" }, "値を変えて Enter で反映します。アクティブなコンフィギュレーション（太字の列）の値は、すぐに形に反映されます。"),
        h("div", { class: "cfg-table-wrap" }, h("table", { class: "cfg-table" }, h("thead", {}, head), h("tbody", {}, rows))),
      ],
      [{ label: "閉じる", kind: "filled" }],
    );
  }

  // ======================= タイムライン（画面下の履歴） =======================
  readonly timeline = new Timeline({
    features: () => store.doc.features,
    rollback: () => store.rollback,
    setRollback: (id) => this.setRollback(id),
    error: (id) => {
      const st = this.lastStatus.get(id);
      return st && !st.ok ? (st.message ?? "エラー") : null;
    },
    selected: () => this.treeSel,
    select: (id) => {
      this.treeSel = id;
      const f = store.feature(id);
      if (f) this.learn.setNow(FEATURE_TERM[f.type], `フィーチャー：${f.name}`);
      this.renderTree();
    },
    edit: (id) => this.editFeature(id),
    menu: (f, x, y) => this.featureMenu(f, x, y),
    icon: (f) => FEATURE_ICON[f.type],
    describe: (f) => `${term(FEATURE_TERM[f.type])?.term ?? ""}：${term(FEATURE_TERM[f.type])?.short ?? ""}`,
    termOf: (f) => FEATURE_TERM[f.type],
  });
  /** タイムラインを出すか（設定でオン、かつパーツ・スケッチの画面） */
  private syncTimeline() {
    const show = this.prefs.display.timeline && this.mode !== "assembly";
    this.timeline.el.hidden = !show;
    this.root?.classList.toggle("with-timeline", show);
    if (show) this.timeline.render();
  }

  private renderTree() {
    this.syncTimeline();
    if (!this.treeBody || this.mode === "assembly") return;
    this.renderConfigs();
    const refs = [
      { key: "origin", label: "原点", ic: "my_location", termId: "origin" },
      { key: "XY", label: "正面", ic: "crop_square", termId: "reference-plane" },
      { key: "XZ", label: "平面（上）", ic: "crop_square", termId: "reference-plane" },
      { key: "YZ", label: "右側面", ic: "crop_square", termId: "reference-plane" },
    ];
    const items: HTMLElement[] = refs.map((r) => {
      const isSel = this.vp.selection.some((s) => s.kind === "plane" && s.plane === r.key);
      const el = h(
        "li",
        {
          class: `tree-item ref${isSel ? " selected" : ""}`,
          onclick: (e: MouseEvent) => {
            if (r.key === "origin") return;
            this.vp.toggleSelect({ kind: "plane", plane: r.key, def: STD_PLANES[r.key as "XY"], point: [0, 0, 0] }, e.shiftKey || e.ctrlKey);
            this.treeSel = null;
            this.learn.setNow("reference-plane", "選択");
            this.renderTree();
            this.renderHint();
          },
          ondblclick: () => r.key !== "origin" && this.startSketch(STD_PLANES[r.key as "XY"]),
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            openMenu(e.clientX, e.clientY, [
              { heading: r.label },
              ...(r.key === "origin" ? [] : [...this.editSketchItems(STD_PLANES[r.key as "XY"]), { label: "この平面にスケッチ", icon: "draw", action: () => this.startSketch(STD_PLANES[r.key as "XY"]) }]),
              { label: this.vp.planesVisible ? "基準面を隠す" : "基準面を表示", icon: this.vp.planesVisible ? "visibility_off" : "visibility", action: () => this.setDisplay({ planes: !this.vp.planesVisible }) },
              { sep: true },
              { label: `「${term(r.termId)?.term ?? r.label}」とは？`, icon: "help", action: () => this.learn.openTerm(r.termId) },
            ]);
          },
        },
        icon(r.ic),
        h("span", { class: "name" }, r.label),
        r.key === "origin"
          ? this.eyeBtn(this.prefs.display.axes, () => this.setDisplay({ axes: !this.prefs.display.axes }), "原点の座標軸")
          : this.eyeBtn(!this.isHidden(r.key), () => this.toggleHidden(r.key, r.label), r.label, !this.prefs.display.planes),
      );
      return tip(el, { title: r.label, termId: r.termId, text: r.key === "origin" ? undefined : `${STD_PLANES[r.key as "XY"].label}。ダブルクリックでこの面にスケッチを開始します。` });
    });
    // ボディ（形ができているとき）
    if (this.hasBody() || this.isHidden("bodies"))
      items.push(
        tip(
          h(
            "li",
            { class: `tree-item ref${this.isHidden("bodies") ? " hidden-item" : ""}`, "data-tree": "bodies" },
            icon("deployed_code"),
            h("span", { class: "name" }, "ボディ"),
            this.eyeBtn(!this.isHidden("bodies"), () => this.toggleHidden("bodies", "ボディ"), "ボディ"),
          ),
          { title: "ボディ", termId: "body", text: "押し出しなどでできた立体（ソリッドボディ）。目のアイコンで隠すと、スケッチや基準面だけを見られます。" },
        ),
      );
    // パラメータ（変数・式・名前付きの寸法があるときだけ）
    const nVar = (store.doc.variables?.length ?? 0) + new Set([...Object.keys(store.doc.equations ?? {}), ...Object.keys(store.doc.paramNames ?? {})]).size;
    if (nVar)
      items.push(
        tip(
          h("li", { class: "tree-item ref", "data-tree": "equations", ondblclick: () => this.openEquations(), onclick: () => this.openEquations() }, icon("function"), h("span", { class: "name" }, "パラメータ"), h("span", { class: "sub" }, String(nVar))),
          { title: "パラメータ", termId: "parameter", text: "クリックで、変数・寸法の名前と式を表で表示・編集します。" },
        ),
      );
    items.push(h("div", { class: "tree-sep" }));
    const rb = store.rollback;
    let rolled = false;
    store.doc.features.forEach((f) => {
      const st = this.lastStatus.get(f.id);
      const editing = (this.mode === "sketch" && this.editor.feature?.id === f.id) || (this.cmd && (this.cmd as any).editingId === f.id);
      const el = h(
        "li",
        {
          class: `tree-item${this.treeSel === f.id ? " selected" : ""}${f.suppressed ? " suppressed" : ""}${rolled ? " rolled" : ""}${editing ? " editing" : ""}`,
          "data-feature": f.id,
          tabindex: "0",
          onclick: (e: MouseEvent) => {
            this.treeSel = f.id;
            // 参照平面はビューでも選択（そのまま「スケッチ」を押せる）
            if (f.type === "refplane") {
              this.vp.toggleSelect({ kind: "plane", plane: f.id, def: refPlaneDef(f), point: [0, 0, 0] }, e.shiftKey || e.ctrlKey);
              this.renderHint();
            }
            this.learn.setNow(FEATURE_TERM[f.type], `フィーチャー：${f.name}`);
            this.renderTree();
          },
          ondblclick: () => this.editFeature(f.id),
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            this.treeSel = f.id;
            this.renderTree();
            this.featureMenu(f, e.clientX, e.clientY);
          },
        },
        icon(FEATURE_ICON[f.type]),
        h("span", { class: "name" }, f.name),
        st && !st.ok ? icon("error", "err filled") : null,
        f.type === "sketch"
          ? (() => {
              const shown = f.show ?? !consumedSketchIds(store.doc).has(f.id);
              return this.eyeBtn(shown, () => store.commit(shown ? "スケッチを隠す" : "スケッチを表示", (d) => (((d.features.find((x) => x.id === f.id) as SketchFeature).show = !shown), void 0)), f.name);
            })()
          : f.type === "refplane"
            ? this.eyeBtn(!this.isHidden(f.id), () => this.toggleHidden(f.id, f.name), f.name, !this.prefs.display.planes)
            : null,
        h(
          "button",
          {
            class: "icon-btn small",
            "aria-label": "メニュー",
            onclick: (e: MouseEvent) => {
              e.stopPropagation();
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              this.featureMenu(f, r.left, r.bottom);
            },
          },
          icon("more_vert"),
        ),
      );
      tip(el, () => ({ title: f.name, text: st && !st.ok ? `⚠ ${st.message}` : `${term(FEATURE_TERM[f.type])?.term ?? ""}：${term(FEATURE_TERM[f.type])?.short ?? ""}（ダブルクリックで編集）`, termId: FEATURE_TERM[f.type] }));
      items.push(el);
      if (rb === f.id) {
        rolled = true;
        items.push(tip(h("div", { class: "rollback-bar", role: "separator", ondblclick: () => this.setRollback(null) }), { title: "ロールバックバー", termId: "rollback", text: "この線より下のフィーチャーは一時的に計算されません。ダブルクリックで一番下に戻します。" }));
      }
    });
    if (!store.doc.features.length) {
      items.push(
        h(
          "div",
          { class: "tree-empty" },
          "まだフィーチャーがありません。",
          h("br"),
          "「正面」などの平面を選んで「スケッチ」を押すところから始めましょう。",
          h("br"),
          h("button", { class: "btn text small", style: { marginLeft: "-12px", marginTop: "6px" }, onclick: () => this.learn.startTutorial("first-block") }, icon("route"), "チュートリアルで始める"),
        ),
      );
    }
    this.treeBody.replaceChildren(h("ul", { class: "tree" }, items));
    this.applyHidden();
    this.renderSketchLayer();
    this.updateFeatureHighlight();
  }

  // ======================= 目のアイコン（表示・非表示） =======================
  private isHidden(key: string) {
    return !!store.doc.hidden?.includes(key);
  }
  /** 基準面・ボディ・参照平面を隠す／出す（元に戻せる） */
  private toggleHidden(key: string, label: string) {
    const hide = !this.isHidden(key);
    store.commit(`${label}を${hide ? "隠す" : "表示"}`, (d) => {
      const s = new Set(d.hidden ?? []);
      if (hide) s.add(key);
      else s.delete(key);
      d.hidden = s.size ? [...s] : undefined;
      if (!d.hidden) delete d.hidden;
    });
  }
  /** ツリーの行の右の、目のボタン（off＝隠している。muted＝全体の表示がオフで、どちらにしても見えない） */
  private eyeBtn(on: boolean, toggle: () => void, label: string, muted = false) {
    return tip(
      h(
        "button",
        {
          class: `icon-btn small eye${on ? "" : " off"}${muted ? " muted" : ""}`,
          "aria-label": `${label}を${on ? "隠す" : "表示"}`,
          "aria-pressed": String(!on),
          "data-eye": label,
          onclick: (e: MouseEvent) => {
            e.stopPropagation();
            toggle();
          },
          ondblclick: (e: MouseEvent) => e.stopPropagation(),
        },
        icon(on ? "visibility" : "visibility_off"),
      ),
      { title: `${label}を${on ? "隠す" : "表示する"}`, text: muted ? "いまは「表示」タブで基準面ぜんぶを隠しています。" : undefined },
    );
  }
  /** 隠したもの（基準面・ボディ）を 3D 画面に当てはめる */
  private applyHidden() {
    const hidden = store.doc.hidden ?? [];
    this.vp.setHiddenPlanes(this.tempPlanes ? [] : hidden);
    this.vp.setBodiesHidden(this.mode !== "assembly" && hidden.includes("bodies"));
  }

  // ======================= スケッチの表示・フィーチャーの強調 =======================
  private sketchLayerKey = "";
  /**
   * スケッチ編集中以外も、スケッチを 3D ビューに表示する（SOLIDWORKS と同じ）。
   * フィーチャーに使われていないスケッチは表示、押し出しなどに使われたスケッチは隠す（右クリックで切り替え可）。
   * ツリーで選んだスケッチは強調表示。
   */
  private renderSketchLayer() {
    if (this.mode === "assembly") {
      if (this.sketchLayerKey !== "asm") this.vp.setSketches([]);
      this.sketchLayerKey = "asm";
      return;
    }
    const used = consumedSketchIds(store.doc);
    const editing = this.mode === "sketch" ? this.editor.feature?.id : null;
    const list: { id: string; plane: PlaneDef; sk: SketchFeature["sketch"]; highlight: boolean }[] = [];
    const upTo = this.mode === "sketch" ? null : store.rollback;
    for (const f of store.doc.features) {
      if (f.type === "sketch" && f.id !== editing && !f.suppressed) {
        const hl = this.treeSel === f.id && this.mode === "model";
        const shown = f.show ?? !used.has(f.id);
        if (shown || hl) list.push({ id: f.id, plane: f.plane, sk: f.sketch, highlight: hl });
      }
      if (upTo && f.id === upTo) break;
    }
    const key = JSON.stringify(list) + document.documentElement.dataset.theme;
    if (key === this.sketchLayerKey) return;
    this.sketchLayerKey = key;
    this.vp.setSketches(list.map((s) => ({ id: s.id, plane: s.plane, highlight: s.highlight, ...sketchSegs(s.sk) })));
  }

  /** 表示中のメッシュの世代（面 id → フィーチャーの対応を作り直す目安） */
  private meshGen = 0;
  private shownDoc: { doc: CadDocument; upTo: string | null } | null = null;
  private owners: { gen: number; map: Promise<Record<number, string>> } | null = null;
  /** 面 id → その面を作ったフィーチャー id（表示中のメッシュについて。必要になったときに計算） */
  private faceOwnerMap(): Promise<Record<number, string>> | null {
    if (!this.shownDoc || this.mode !== "model") return null;
    if (this.owners?.gen !== this.meshGen) {
      const { doc, upTo } = this.shownDoc;
      this.owners = { gen: this.meshGen, map: this.kernel.owners(doc, this.vp.faceSamples(), upTo ?? undefined).catch(() => ({})) };
    }
    return this.owners.map;
  }
  /** ツリーで選んだフィーチャーが作った面をビューで強調 */
  private async updateFeatureHighlight() {
    const f = this.treeSel ? store.feature(this.treeSel) : null;
    if (!f || f.type === "sketch" || f.type === "refplane" || this.mode !== "model" || this.cmd) {
      this.vp.setFeatureFaces([]);
      return;
    }
    const gen = this.meshGen;
    const map = await this.faceOwnerMap();
    if (!map || gen !== this.meshGen || this.treeSel !== f.id) return;
    this.vp.setFeatureFaces(Object.entries(map).filter(([, id]) => id === f.id).map(([fid]) => Number(fid)));
  }

  /** ビューでの右クリック */
  private async onViewContext(p: Pick | null, ev: PointerEvent) {
    if (this.mode !== "model") return;
    // コマンドで面・エッジを選んでいる途中の右クリック →「ほかを選択」（奥の面や隠れたエッジを選ぶ）
    if (this.pickHandler) return this.selectOther(ev);
    if (this.cmd) return;
    const x = ev.clientX, y = ev.clientY;
    const otherItem: MenuItem = { label: "ほかを選択…（重なったものから選ぶ）", icon: "stacks", action: () => this.selectOther({ clientX: x, clientY: y }) };
    if (p?.kind === "face" || p?.kind === "edge") {
      // 面（エッジなら隣の面）を作ったフィーチャー
      let fid: string | undefined;
      const map = await this.faceOwnerMap();
      if (map && p.kind === "face") fid = map[p.face.id];
      const f = fid ? store.feature(fid) : null;
      const faceItems: MenuItem[] =
        p.kind === "face" && p.face.normal
          ? [...this.editSketchItems(planeFromFace(p.face)), { label: "この面にスケッチ", icon: "draw", action: () => this.startSketch(planeFromFace(p.face)) }, { label: "この面を DXF で保存（板の切り出し用）", icon: "polyline", action: () => this.exportDxf({ face: p.face }) }]
          : [];
      faceItems.push(otherItem);
      if (f) {
        this.treeSel = f.id;
        this.renderTree();
        this.featureMenu(f, x, y, faceItems);
      } else openMenu(x, y, [...faceItems, ...this.viewItems()]);
      return;
    }
    if (p?.kind === "plane") {
      const rp = store.feature(p.plane);
      if (rp) {
        this.treeSel = rp.id;
        this.renderTree();
        return this.featureMenu(rp, x, y);
      }
      return openMenu(x, y, [{ heading: STD_PLANES[p.plane as "XY"]?.label ?? "平面" }, ...this.editSketchItems(p.def), { label: "この平面にスケッチ", icon: "draw", action: () => this.startSketch(p.def) }, { sep: true }, ...this.viewItems()]);
    }
    openMenu(x, y, this.viewItems());
  }

  /**
   * ほかを選択：マウスの下にあるもの（奥の面・隠れたエッジ・基準面）を一覧にして選ぶ。
   * 一覧の上にマウスを乗せると、3D 画面でそのものが光る
   */
  selectOther(at: { clientX: number; clientY: number }) {
    const all = this.vp.pickAll(at);
    if (!all.length) return snackbar("ここには選べるものがありません。");
    const FACE: Record<string, string> = { PLANE: "平らな面", CYLINDRE: "円筒面", CONE: "円すい面", SPHERE: "球面", TORUS: "トーラス面", BSPLINE_SURFACE: "曲面", BEZIER_SURFACE: "曲面", REVOLUTION_SURFACE: "回転面", EXTRUSION_SURFACE: "曲面", OFFSET_SURFACE: "曲面" };
    const EDGE: Record<string, string> = { LINE: "直線のエッジ", CIRCLE: "円のエッジ", ELLIPSE: "楕円のエッジ", BSPLINE_CURVE: "曲線のエッジ", BEZIER_CURVE: "曲線のエッジ" };
    const describe = (p: Pick) =>
      p.kind === "face"
        ? { icon: "crop_square", text: `${FACE[p.face.type] ?? "面"}（${p.face.axis ? `⌀${fmtNum(p.face.axis.r * 2)} mm` : `面積 ${fmtNum(p.face.area)} mm²`}）` }
        : p.kind === "edge"
          ? { icon: "horizontal_rule", text: `${EDGE[p.edge.type] ?? "エッジ"}（${p.edge.circle ? `⌀${fmtNum(p.edge.circle.r * 2)} mm` : `長さ ${fmtNum(p.edge.length)} mm`}）` }
          : { icon: "layers", text: `基準面：${STD_PLANES[p.plane as "XY"]?.label ?? store.feature(p.plane)?.name ?? "平面"}` };
    const choose = (p: Pick) => {
      closeMenu();
      this.vp.setHover(null);
      this.onViewPick(p, { shiftKey: false, ctrlKey: false } as PointerEvent);
    };
    openMenu(at.clientX, at.clientY, [
      { heading: "ほかを選択（手前から順）" },
      ...all.slice(0, 14).map(({ p, hidden }, i): MenuItem => {
        const d = describe(p);
        const b = h(
          "button",
          { role: "menuitem", "data-other": String(i), onclick: () => choose(p), onmouseenter: () => this.vp.setHover(p, hidden), onmouseleave: () => this.vp.setHover(null), onfocus: () => this.vp.setHover(p, hidden) },
          icon(d.icon),
          d.text,
          hidden ? h("span", { class: "menu-kbd" }, "隠れている") : null,
        );
        return { node: b };
      }),
    ]);
    this.learn.setNow("select-other", "ほかを選択");
  }

  /** 何もない所の右クリック：表示の操作 */
  private viewItems(): MenuItem[] {
    return [
      { label: "全体表示", icon: "fit_screen", kbd: "F", action: () => this.vp.fit() },
      { label: "等角", icon: "deployed_code", kbd: "0", action: () => this.vp.setView("iso") },
      { label: "正面", icon: "crop_square", kbd: "1", action: () => this.vp.setView("front") },
      { label: "平面（上）", icon: "crop_square", kbd: "7", action: () => this.vp.setView("top") },
      { label: "右側面", icon: "crop_square", kbd: "3", action: () => this.vp.setView("right") },
      { sep: true },
      { label: this.vp.planesVisible ? "基準面を隠す" : "基準面を表示", icon: this.vp.planesVisible ? "visibility_off" : "visibility", action: () => this.setDisplay({ planes: !this.vp.planesVisible }) },
    ];
  }

  private featureMenu(f: Feature, x: number, y: number, extra: MenuItem[] = []) {
    const sketchItems: MenuItem[] = [];
    // 押し出しなどスケッチから作ったフィーチャー：元のスケッチを編集
    const o = f as unknown as Record<string, unknown>;
    const srcIds = [...["sketchId", "profileId", "pathId"].map((k) => o[k]).filter((v): v is string => typeof v === "string"), ...(Array.isArray(o.sketchIds) ? (o.sketchIds as string[]) : [])];
    const srcItems: MenuItem[] = srcIds
      .map((sid) => store.feature(sid))
      .filter((sf): sf is SketchFeature => sf?.type === "sketch")
      .map((sf) => ({ label: `スケッチを編集：${sf.name}`, icon: "draw", action: () => this.editFeature(sf.id) }))
      .filter((it) => !extra.some((e) => e.label === it.label)); // 面のメニューと同じ項目は 1 つだけ
    const planeItems: MenuItem[] = f.type === "refplane" ? this.editSketchItems(refPlaneDef(f)) : [];
    if (f.type === "sketch") {
      const shown = f.show ?? !consumedSketchIds(store.doc).has(f.id);
      sketchItems.push(
        { label: "このスケッチで押し出し", icon: "upload", action: () => ((this.treeSel = f.id), this.startCommand("extrude")) },
        { label: "別の面へコピー・投影…", icon: "move_down", action: () => this.copySketchTo(f) },
        { label: "DXF で保存（レーザー加工用）", icon: "polyline", action: () => this.exportDxf({ sketchId: f.id }) },
        { label: shown ? "スケッチを隠す" : "スケッチを表示", icon: shown ? "visibility_off" : "visibility", action: () => store.commit(shown ? "スケッチを隠す" : "スケッチを表示", (d) => (((d.features.find((x) => x.id === f.id) as SketchFeature).show = !shown), void 0)) },
      );
    }
    openMenu(x, y, [
      { heading: f.name },
      ...extra,
      ...(f.type === "refplane" ? [{ label: "この平面にスケッチ", icon: "draw", action: () => this.startSketch(refPlaneDef(f)) }] : []),
      ...planeItems,
      { label: f.type === "sketch" ? "スケッチを編集" : "フィーチャーを編集", icon: "edit", action: () => this.editFeature(f.id) },
      ...srcItems,
      ...sketchItems,
      { label: "名前を変更", icon: "drive_file_rename_outline", action: () => this.renameFeature(f) },
      { label: f.suppressed ? "抑制を解除" : "抑制（一時的に無効化）", icon: f.suppressed ? "visibility" : "visibility_off", action: () => store.commit(f.suppressed ? "抑制解除" : "抑制", (d) => ((d.features.find((x) => x.id === f.id)!.suppressed = !f.suppressed), void 0)) },
      { label: "ここまでロールバック", icon: "vertical_align_top", action: () => this.setRollback(f.id) },
      { sep: true },
      { label: "削除", icon: "delete", danger: true, action: () => this.deleteFeature(f) },
      { sep: true },
      { label: `「${term(FEATURE_TERM[f.type])?.term}」とは？`, icon: "help", action: () => this.learn.openTerm(FEATURE_TERM[f.type]) },
    ]);
  }

  // ======================= スケッチを別の面へ =======================
  /** スケッチを、別の面・平面へコピー（投影）する。先の面をクリックで選んでから、写し方を選ぶ */
  copySketchTo(f: SketchFeature) {
    if (this.mode !== "model") return;
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    this.setHint(icon("move_down"), h("span", {}, `「${f.name}」を写す先の、平らな面か平面をクリック（Esc でやめる）`));
    this.setPickMode(["face", "plane"], (p) => {
      const target = p.kind === "plane" ? p.def : p.kind === "face" && p.face.normal ? planeFromFace(p.face) : null;
      if (!target) return snackbar("曲面には写せません。平らな面か平面を選んでください。", { kind: "warn" });
      this.setPickMode([], null);
      this.renderHint();
      this.sketchTransferDialog(f, target);
    });
  }

  private sketchTransferDialog(f: SketchFeature, target: PlaneDef) {
    const parallel = parallelPlanes(f.plane, target);
    let mode: "project" | "same" = "project";
    const note = h("p", { class: "hint-text" });
    const renderNote = () =>
      (note.textContent =
        mode === "project"
          ? parallel
            ? "元のスケッチを、選んだ面へ真上から写します。3D で同じ位置に重なり、形・寸法・拘束もそのまま使えます。上の面のスケッチを下の面へ、など。"
            : "選んだ面は、元のスケッチと平行ではありません（直角の面には投影できません）。真上から写すので、円は楕円に、円弧は曲線（スプライン）になり、拘束と寸法は外れます。文字は写せません。"
          : "形（座標）をそのまま、選んだ面に置きます。元の原点が、選んだ面の中心（平面なら原点）に来ます。寸法・拘束もそのまま使えます。")
    renderNote();
    dialog(
      [
        h("h2", {}, "スケッチを別の面へ"),
        h("p", {}, `「${f.name}」から、新しいスケッチを作ります。元のスケッチはそのままです。`),
        segmented<"project" | "same">(
          [
            { value: "project", label: "真上から投影", tip: { title: "真上から投影", text: "3D で同じ位置になるように、選んだ面へ写します。" } },
            { value: "same", label: "同じ形で貼り付け", tip: { title: "同じ形で貼り付け", text: "形をそのまま、選んだ面の中心に置きます。向きの違う面にも、形を変えずに写せます。" } },
          ],
          mode,
          (v) => ((mode = v), renderNote()),
        ),
        note,
      ],
      [{ label: "キャンセル" }, { label: "作る", kind: "filled", run: () => void this.transferSketchTo(f, target, mode) }],
    );
  }

  transferSketchTo(f: SketchFeature, target: PlaneDef, mode: "project" | "same") {
    const n1 = f.plane.normal, n2 = target.normal;
    const cos = Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) / (Math.hypot(...n1) * Math.hypot(...n2) || 1);
    if (mode === "project" && cos < 0.05) return void snackbar("元のスケッチと直角の面には、真上から投影できません（線になってしまいます）。「同じ形で貼り付け」を使ってください。", { kind: "warn" });
    const plane = mode === "project" ? projectedPlane(f.plane, target, target.label) : target;
    const r = transferSketch(f.sketch, f.plane, plane, mode);
    if (!r.entityIds.length) return snackbar("写せる要素がありませんでした。", { kind: "warn" });
    const sk = emptySketch();
    mergeSketch(sk, r.data);
    const nf: SketchFeature = { id: uid("s"), type: "sketch", name: store.nextName("スケッチ"), plane, sketch: sk };
    const at = store.insertIndex();
    store.commit(`${f.name} を写して ${nf.name} を作成`, (d) => d.features.splice(at, 0, nf));
    if (store.rollback) store.rollback = nf.id;
    this.treeSel = nf.id;
    this.renderAll();
    const extra = [r.skipped ? `写せなかった要素：${r.skipped} 個` : "", r.droppedConstraints ? "拘束・寸法の一部は外しました" : ""].filter(Boolean).join("。");
    snackbar(`「${nf.name}」を作りました（${mode === "project" ? "真上から投影" : "同じ形で貼り付け"}）。${extra ? extra + "。" : ""}`, { action: { label: "編集", run: () => this.editFeature(nf.id) } });
    return nf;
  }

  private renameFeature(f: Feature) {
    const input = h("input", { type: "text", value: f.name, style: { width: "100%" }, "aria-label": "新しい名前" });
    input.addEventListener("keydown", (e) => e.stopPropagation());
    dialog([h("h2", {}, "名前を変更"), h("div", { class: "field" }, h("label", {}, "名前"), input)], [
      { label: "キャンセル" },
      { label: "変更", kind: "filled", run: () => store.commit("名前の変更", (d) => ((d.features.find((x) => x.id === f.id)!.name = input.value || f.name), void 0)) },
    ]);
    setTimeout(() => input.select());
  }

  /** ids のフィーチャーを直接使っているもの（スケッチを使う押し出し、シードにしているパターンなど）を、たどれるだけたどって足す */
  private withUsers(ids: Set<string>) {
    const uses = (x: Feature, id: string) =>
      ((x.type === "extrude" || x.type === "revolve") && x.sketchId === id) ||
      (x.type === "loft" && x.sketchIds.includes(id)) ||
      (x.type === "sweep" && (x.profileId === id || x.pathId === id)) ||
      ((x.type === "linpattern" || x.type === "circpattern" || x.type === "mirror") && x.seeds.includes(id));
    const all = new Set(ids);
    for (let grew = true; grew; ) {
      grew = false;
      for (const x of store.doc.features)
        if (!all.has(x.id) && [...all].some((id) => uses(x, id))) {
          all.add(x.id);
          grew = true;
        }
    }
    return all;
  }

  /** 消したあとの形を裏で計算して、新しくエラーになるフィーチャーを調べる（失敗したら空） */
  private async newlyBroken(remove: Set<string>): Promise<Feature[]> {
    try {
      const doc = store.doc;
      const [before, after] = await Promise.all([this.kernel.trial(doc), this.kernel.trial({ ...doc, features: doc.features.filter((x) => !remove.has(x.id)) })]);
      const okBefore = new Set(before.status.filter((s) => s.ok).map((s) => s.id));
      const bad = new Set(after.status.filter((s) => !s.ok && okBefore.has(s.id)).map((s) => s.id));
      return doc.features.filter((x) => bad.has(x.id));
    } catch {
      return [];
    }
  }

  private async deleteFeature(f: Feature) {
    const names = (list: Feature[]) => list.map((d) => `「${d.name}」`).join("、");
    const users = this.withUsers(new Set([f.id]));
    this.busy.classList.add("on");
    const broken = await this.newlyBroken(users).finally(() => this.busy.classList.remove("on"));
    const deps = store.doc.features.filter((x) => x.id !== f.id && users.has(x.id));
    let ids = users;
    if (deps.length || broken.length) {
      const rows: HTMLElement[] = [];
      if (deps.length) rows.push(h("p", {}, `${names(deps)}は「${f.name}」を使っているので、一緒に削除します。`));
      if (broken.length)
        rows.push(
          h("p", {}, `削除すると、${names(broken)}が作れなくなります（エラーになります）。`),
          h("p", { class: "dim" }, "エラーのまま残しておけば、あとで編集して直せます。いらなければ、一緒に削除もできます。"),
        );
      const choice = await new Promise<"cancel" | "keep" | "all">((res) => {
        const actions: { label: string; kind?: string; run?: () => void }[] = [{ label: "キャンセル", kind: "text", run: () => res("cancel") }];
        if (broken.length) {
          actions.push({ label: "エラーのものも削除", kind: "tonal", run: () => res("all") });
          actions.push({ label: "削除（エラーのものは残す）", kind: "filled", run: () => res("keep") });
        } else actions.push({ label: "まとめて削除", kind: "filled", run: () => res("keep") });
        // 外側のクリックや Esc で閉じたときは、キャンセルと同じ
        dialog([h("h2", {}, deps.length && !broken.length ? "関連するフィーチャーも削除しますか？" : "ほかのフィーチャーに影響があります"), ...rows], actions, () => res("cancel"));
      });
      if (choice === "cancel") return;
      if (choice === "all") ids = this.withUsers(new Set([...users, ...broken.map((x) => x.id)]));
    }
    const n = ids.size;
    store.commit(n > 1 ? `${f.name} など ${n} 個を削除` : `${f.name} を削除`, (d) => {
      d.features = d.features.filter((x) => !ids.has(x.id));
    });
    if (store.rollback && ids.has(store.rollback)) store.rollback = null;
  }

  private setRollback(id: string | null) {
    if (id === store.doc.features[store.doc.features.length - 1]?.id) id = null;
    store.rollback = id;
    this.learn.setNow("rollback", "ロールバック");
    store.emit("doc");
  }

  // ======================= ステータス・ヒント =======================
  private renderStatus() {
    if (!this.statusbar) return;
    const items: (HTMLElement | null)[] = [];
    if (this.mode === "assembly" && this.asm) {
      items.push(h("span", { class: "item" }, icon("widgets"), `部品 ${this.asm.asm.components.length} ・ 合致 ${this.asm.asm.mates.length}`));
      if (this.asm.asm.components.length >= 2) {
        const { dof } = assemblyDof(this.asm.asm);
        items.push(tip(h("span", { class: "item", "data-asm-dof": String(dof) }, icon(dof ? "lock_open" : "lock"), dof ? `自由度 ${dof}` : "完全定義"), { title: "アセンブリの自由度", termId: "degrees-of-freedom" }));
      }
    } else if (this.mode === "sketch" && this.editor.result) {
      const r = this.editor.result;
      const label = r.status === "full" ? "完全定義" : r.status === "over" ? "過剰定義" : `未定義（自由度 ${r.dof}）`;
      const termId = r.status === "full" ? "fully-defined" : r.status === "over" ? "over-defined" : "under-defined";
      items.push(tip(h("button", { class: `status-chip ${r.status}`, onclick: () => this.learn.openTerm(termId), "data-status": r.status }, icon(r.status === "full" ? "lock" : r.status === "over" ? "error" : "lock_open"), label), { title: label, termId }));
      items.push(h("span", { class: "item" }, `${this.editor.sk.entities.length} 要素 ・ ${this.editor.sk.constraints.length} 拘束`));
    } else {
      const errs = [...this.lastStatus.values()].filter((s) => !s.ok).length;
      items.push(h("span", { class: "item" }, icon("account_tree"), `${store.doc.features.length} フィーチャー`));
      const ac = store.doc.configs?.find((c) => c.id === store.doc.activeConfig);
      if (ac) items.push(tip(h("span", { class: "item" }, icon("tune"), ac.name), { title: "アクティブなコンフィギュレーション", termId: "configuration" }));
      if (errs) items.push(h("span", { class: "item", style: { color: "var(--md-sys-color-error)" } }, icon("error"), `${errs} 件のエラー`));
      if (this.volume !== undefined) items.push(h("span", { class: "item" }, icon("deployed_code"), `体積 ${fmtNum(this.volume)} mm³`));
    }
    items.push(h("div", { class: "spacer" }));
    items.push(h("span", { class: "item" }, `再構築 ${this.buildMs.toFixed(0)} ms`));
    items.push(tip(h("span", { class: "item" }, icon("straighten"), "mm"), { title: "単位：ミリメートル", termId: "units" }));
    const nav = NAV_PRESETS.find((x) => x.id === this.prefs.nav)!;
    const short = (k: string) => k.replace("中ボタン ドラッグ", "中ボタン").replace("右ドラッグ", "右").replace(" + ", "+").replace("中ボタン", "中");
    items.push(
      h(
        "button",
        { class: "item status-nav", "data-status": "nav", onclick: () => this.settingsDialog(), title: `マウス操作の型：${nav.label}（クリックで変える）` },
        icon("mouse"),
        `${nav.rows.map(([a, b]) => `${short(a)}:${b}`).join(" ／ ")} ／ パッド2本指 または スペース+カーソル:回転（Shift で移動）`,
      ),
    );
    this.statusbar.replaceChildren(...items.filter((x): x is HTMLElement => !!x));
  }

  private renderHint() {
    if (!this.vpHint) return;
    let text = "";
    if (this.mode === "assembly" && this.asm) text = this.asm.hint();
    else if (this.mode === "sketch") text = this.editor.hint();
    else if (this.cmd) {
      const k = this.cmd.kind;
      text = k === "fillet" || k === "chamfer" ? "丸めたい（削りたい）エッジをクリックしてください。値を入力して Enter で確定。" : k === "shell" ? "取り除く面をクリックしてください。" : k === "hole" ? "平らな面の、穴をあけたい場所をクリックしてください。種類とサイズを選んで Enter で確定。" : this.handles?.list.length ? "値を入力するか、3D 画面の丸いつまみをドラッグして調整します（Shift で細かく）。Enter で確定。" : "値を調整すると、モデルがその場で更新されます。Enter で確定。";
    } else if (!store.doc.features.length) text = "まずは平面（正面など）をクリックで選び、「スケッチ」を押しましょう。";
    else {
      const sel = this.vp.selection[0];
      if (sel?.kind === "face" && sel.face.normal) text = "平らな面を選択中：「スケッチ」でこの面に描けます。「押し出し」なら、この面の形をそのまま押し出します。";
      else if (sel?.kind === "plane") text = "平面を選択中：「スケッチ」でこの平面に描けます。";
    }
    // ミラー・パターンで要素を選んだら、Enter の代わりに押せる「次へ」ボタン
    const next = this.mode === "sketch" && this.editor.canAdvance() ? h("button", { class: "btn filled small hint-next", "data-cmd": "copy-next", onclick: () => this.editor.enter() }, "次へ", h("span", { class: "kbd" }, "Enter")) : null;
    this.setHint(...(text ? [icon("lightbulb", "hint-grip"), h("span", {}, text), ...(next ? [next] : [])] : []));
  }

  /** 閉じたヒントの文（同じ文のあいだは出さない。ちがう文になったら、また出す） */
  private hintClosed = "";
  /** 3D 画面の上のヒント（電球の吹き出し）を出す。× で閉じられ、ドラッグで動かせる */
  private setHint(...nodes: Node[]) {
    const text = nodes.map((n) => n.textContent ?? "").join("");
    if (text !== this.hintClosed) this.hintClosed = "";
    if (!nodes.length || !this.prefs.hints || this.hintClosed) return this.vpHint.replaceChildren();
    const close = h(
      "button",
      {
        class: "hint-close",
        "aria-label": "ヒントを閉じる",
        title: "ヒントを閉じる",
        "data-hint": "close",
        onclick: () => {
          this.hintClosed = text;
          this.vpHint.replaceChildren();
          snackbar("ヒントを閉じました。次の操作になると、また出ます。", {
            action: { label: "ずっと隠す", run: () => (this.setPrefs({ hints: false }), snackbar("ヒントを隠しました。「表示と操作の設定」（歯車）で、また出せます。")) },
          });
        },
      },
      icon("close"),
    );
    this.vpHint.replaceChildren(...nodes, close);
    // 電球のアイコンが、動かすときのつまみ
    const grip = this.vpHint.querySelector<HTMLElement>(".hint-grip");
    if (grip) grip.title = "ドラッグで動かせます（ダブルクリックで元の位置）";
    this.placeHint();
  }

  /** ヒントを、覚えておいた位置に置く（3D 画面の外に出ないように） */
  private placeHint() {
    const [dx, dy] = this.prefs.hintPos;
    const el = this.vpHint;
    el.style.setProperty("--hint-dx", `${dx}px`);
    el.style.setProperty("--hint-dy", `${dy}px`);
    if (!el.childNodes.length || !this.vp?.el) return;
    const r = el.getBoundingClientRect(), v = this.vp.el.getBoundingClientRect();
    if (!r.width || !v.width) return;
    const fx = r.left < v.left ? v.left - r.left : r.right > v.right ? v.right - r.right : 0;
    const fy = r.top < v.top ? v.top - r.top : r.bottom > v.bottom ? v.bottom - r.bottom : 0;
    if (fx || fy) {
      el.style.setProperty("--hint-dx", `${dx + fx}px`);
      el.style.setProperty("--hint-dy", `${dy + fy}px`);
    }
  }

  /** ヒントの吹き出しをドラッグで動かす（ダブルクリックで元の位置へ） */
  private initHintDrag() {
    const el = this.vpHint;
    // 本体はクリックを通すので、マウスが重なったかどうかは位置で調べて、重なっていたら薄くする
    window.addEventListener("pointermove", (ev) => {
      if (!el.childNodes.length || el.classList.contains("dragging")) return el.classList.remove("ghost");
      const r = el.getBoundingClientRect();
      const over = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      const onButton = !!(ev.target as HTMLElement | null)?.closest?.(".hint-grip, .hint-close, .hint-next");
      el.classList.toggle("ghost", over && !onButton);
    });
    el.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || (ev.target as HTMLElement).closest("button")) return;
      ev.preventDefault();
      const start = [ev.clientX, ev.clientY], orig = [...this.prefs.hintPos];
      (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
      el.classList.add("dragging");
      const move = (e: PointerEvent) => {
        this.prefs.hintPos = [orig[0] + e.clientX - start[0], orig[1] + e.clientY - start[1]];
        this.placeHint();
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        el.classList.remove("dragging");
        // 画面の外に出ないように直した位置を覚える
        const cs = getComputedStyle(el);
        this.setPrefs({ hintPos: [parseFloat(cs.getPropertyValue("--hint-dx")) || 0, parseFloat(cs.getPropertyValue("--hint-dy")) || 0] });
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    });
    el.addEventListener("dblclick", (ev) => {
      if ((ev.target as HTMLElement).closest("button")) return;
      this.setPrefs({ hintPos: [0, 0] });
      this.placeHint();
    });
  }

  private renderVpTop() {
    if (!this.vpTop) return;
    if (this.mode === "assembly") {
      this.vpTop.replaceChildren(h("span", { class: "vp-chip sketch" }, icon("widgets"), `アセンブリ：${this.asm?.asm.name ?? ""}`));
    } else if (this.mode === "sketch") {
      this.vpTop.replaceChildren(h("span", { class: "vp-chip sketch" }, icon("draw"), `${this.editor.feature.name} を編集中 ・ ${this.editor.feature.plane.label}`));
    } else if (this.playback?.active) {
      this.vpTop.replaceChildren(h("span", { class: "vp-chip sketch" }, icon("play_circle"), "履歴の再生中（Esc で終了）"));
    } else if (store.rollback) {
      this.vpTop.replaceChildren(h("button", { class: "vp-chip", onclick: () => this.setRollback(null) }, icon("history"), "ロールバック中（クリックで解除）"));
    } else this.vpTop.replaceChildren();
  }

  // ======================= ビューポートでの選択 =======================
  private onViewPick(p: Pick | null, ev: PointerEvent) {
    if (this.pickHandler) {
      if (p) this.pickHandler(p);
      return;
    }
    if (!p) {
      this.vp.clearSelection();
      this.treeSel = null;
    } else {
      this.vp.toggleSelect(p, ev.shiftKey || ev.ctrlKey);
      const termId = p.kind === "face" ? "face" : p.kind === "edge" ? "edge" : "reference-plane";
      this.learn.setNow(termId, "選択中");
    }
    this.renderTree();
    this.renderHint();
  }

  // ======================= スケッチ =======================
  startSketch(plane?: PlaneDef) {
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    if (!plane) {
      const sel = this.vp.selection[0];
      if (sel?.kind === "plane") plane = sel.def;
      else if (sel?.kind === "face") {
        if (!sel.face.normal) {
          snackbar("曲面にはスケッチできません。平らな面か基準面を選んでください。", { kind: "warn" });
          return;
        }
        plane = planeFromFace(sel.face);
      }
    }
    if (!plane) {
      // 平面を選んでもらう
      snackbar("スケッチする平面（基準面）または平らな面をクリックしてください。");
      this.setHint(icon("touch_app"), h("span", {}, "スケッチする平面または平らな面をクリック（Esc でやめる）"));
      this.learn.setNow("sketch-plane", "スケッチ平面を選ぶ");
      this.setPickMode(["face", "plane"], (p) => {
        if (p.kind === "plane") (this.setPickMode([], null), this.startSketch(p.def));
        else if (p.kind === "face" && p.face.normal) (this.setPickMode([], null), this.startSketch(planeFromFace(p.face)));
        else snackbar("曲面にはスケッチできません。平らな面を選んでください。", { kind: "warn" });
      });
      // 最初のスケッチ（クリックできる面がまだ無い）では、基準面を隠していても、選ぶあいだだけ出す。
      // 選び終わる・やめると、元の表示（setPickMode が戻す）
      if (!this.vp.hasModelFaces && (!this.vp.planesVisible || (store.doc.hidden ?? []).some((k) => k in STD_PLANES))) {
        this.tempPlanes = true;
        this.vp.setPlanesVisible(true);
        this.vp.setHiddenPlanes([]);
      }
      return;
    }
    const f: SketchFeature = { id: uid("s"), type: "sketch", name: store.nextName("スケッチ"), plane, sketch: emptySketch() };
    // 参照平面の上に描くなら、その参照平面を覚えておく（距離を変えたら、スケッチもついてくる）
    const rp = store.doc.features.find((x) => x.type === "refplane" && !x.suppressed && onRefPlane(x, plane!));
    if (rp) f.planeRef = rp.id;
    const at = store.insertIndex();
    store.commit(`${f.name} を作成`, (d) => d.features.splice(at, 0, f));
    if (store.rollback) store.rollback = f.id;
    this.enterSketch(f.id);
  }

  enterSketch(id: string) {
    const f = store.feature<SketchFeature>(id);
    if (!f) return;
    this.playback.close();
    this.setPickMode([], null);
    this.vp.clearSelection();
    this.mode = "sketch";
    // スケッチより前の状態だけを表示（SOLIDWORKS のロールバックと同じ）。
    // store.rollback は書き換えない（Undo の履歴に一時的な位置が残らないように）
    const idx = store.doc.features.findIndex((x) => x.id === id);
    this.sketchUpTo = idx > 0 ? store.doc.features[idx - 1].id : null;
    if (idx === 0) this.vp.setMesh(null);
    this.editor.constructionMode = false;
    this.editor.start(f);
    this.vp.setModelVisible(true, true);
    this.vp.pickable = new Set();
    // スケッチ中は基準面を隠してすっきり表示（SOLIDWORKS と同じ）
    this.vp.setPlanesVisible(false);
    this.vp.normalTo(f.plane, this.sketchWorldPoints(f));
    this.learn.setNow("sketch", "スケッチ編集");
    this.rebuild(idx === 0 ? { ...store.doc, features: [] } : store.doc, this.sketchUpTo);
    this.renderAll();
  }

  /** スケッチ要素のワールド座標（表示範囲の計算用） */
  private sketchWorldPoints(f: SketchFeature): Vec3[] {
    const { origin: o, xDir: x, normal: n } = f.plane;
    const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
    const pts: [number, number][] = f.sketch.points.map((p) => [p.x, p.y]);
    for (const e of f.sketch.entities) if (e.type === "circle") {
      const c = f.sketch.points.find((p) => p.id === e.c);
      if (c) pts.push([c.x - e.r, c.y - e.r], [c.x + e.r, c.y + e.r]);
    }
    if (pts.length <= 1) pts.push([-30, -30], [30, 30]);
    return pts.map(([u, v]) => [o[0] + u * x[0] + v * y[0], o[1] + u * x[1] + v * y[1], o[2] + u * x[2] + v * y[2]]);
  }

  exitSketch(ok: boolean) {
    if (this.mode !== "sketch") return;
    const r = this.editor.result;
    const f = this.editor.feature;
    this.editor.stop();
    this.mode = "model";
    this.skPropsPane?.el.remove();
    this.vp.setModelVisible(true, false);
    this.vp.setPlanesVisible(this.prefs.display.planes);
    this.vp.pickable = new Set(["face", "edge", "plane"]);
    // 何も描かなかったスケッチは残さない（どのフィーチャーにも使われていないときだけ）
    const cur = store.feature<SketchFeature>(f.id);
    if (cur && !cur.sketch.entities.length && !this.isReferenced(f.id)) {
      if (store.undoLabel() === `${f.name} を作成`) store.dropLast(); // 作ったばかり → 作ったこと自体を取り消す
      else
        store.commit(`空の${f.name}を削除`, (d) => {
          d.features = d.features.filter((x) => x.id !== f.id);
        });
      if (store.rollback === f.id) store.rollback = null;
      this.treeSel = null;
      snackbar(`何も描かれていないので、${f.name} は作りませんでした。`, { ms: 2500 });
      this.renderAll();
      this.vp.setView("iso");
      return;
    }
    if (ok && r?.status === "under" && f.sketch.entities.length) {
      snackbar(`スケッチは「未定義」のままです（自由度 ${r.dof}）。寸法や拘束で完全定義にすると、後で形が崩れにくくなります。`, { action: { label: "くわしく", run: () => this.learn.openTerm("fully-defined") } });
    }
    this.treeSel = f.id;
    store.emit("doc");
    this.vp.setView("iso");
  }

  /** ほかのフィーチャーが、この id を使っているか（押し出しのスケッチ、パターンの元など） */
  private isReferenced(id: string) {
    return store.doc.features.some((x) => x.id !== id && JSON.stringify(x).includes(`"${id}"`));
  }

  /** その平面（面）の上にあるスケッチ。平面が同じ（向きが平行で、原点が平面の上）なら同じとみなす */
  private sketchesOn(def: PlaneDef): SketchFeature[] {
    const n = def.normal, o = def.origin;
    return store.sketches().filter((sf) => {
      const m = sf.plane.normal;
      const par = Math.abs(n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) > 1 - 1e-9;
      const d = (sf.plane.origin[0] - o[0]) * n[0] + (sf.plane.origin[1] - o[1]) * n[1] + (sf.plane.origin[2] - o[2]) * n[2];
      return par && Math.abs(d) < 1e-6;
    });
  }

  /** 右クリックメニュー：その平面にあるスケッチを編集する項目 */
  private editSketchItems(def: PlaneDef): MenuItem[] {
    return this.sketchesOn(def).map((sf) => ({ label: `スケッチを編集：${sf.name}`, icon: "edit", action: () => this.editFeature(sf.id) }));
  }

  // ======================= フィーチャーコマンド =======================
  hasBody() {
    return !!this.vp && [...this.lastStatus.entries()].some(([id, s]) => {
      const f = store.feature(id);
      return s.ok && f && f.type !== "sketch" && !f.suppressed;
    });
  }

  startCommand(kind: CommandKind, existing?: Feature) {
    // 平らな面を選んでから「押し出し」を押したら、その面の形からスケッチを作って押し出す
    // （スケッチを選んでいるときは、そのスケッチを使う）
    const sel = this.vp.selection[0];
    const prefIsSketch = !!this.treeSel && store.sketches().some((s) => s.id === this.treeSel);
    if ((kind === "extrude" || kind === "extrude-cut") && !existing && this.mode === "model" && sel?.kind === "face" && sel.face.normal && !prefIsSketch) {
      void this.extrudeFace(kind, sel.face);
      return;
    }
    this.playback.close();
    this.closeSideTools();
    if (this.mode === "sketch") this.exitSketch(true);
    if (this.cmd) this.cmd.cancel();
    const base = COMMAND_INFO[kind].label;
    const pref = this.treeSel;
    this.cmd = new FeatureCommand(
      kind,
      {
        sketches: () => store.sketches(),
        featuresBefore: (id) => {
          const fs = store.doc.features;
          const i = id ? fs.findIndex((f) => f.id === id) : store.insertIndex();
          return fs.slice(0, i < 0 ? fs.length : i);
        },
        preferredFeature: () => pref,
        hasBody: () => this.hasBody(),
        setPickMode: (k, fn) => this.setPickMode(k, fn),
        setViewSelection: (picks) => {
          this.vp.selection = picks;
          this.vp.refreshHighlight();
        },
        preview: (draft) => this.previewDraft(draft),
        finish: (draft, editingId) => this.finishCommand(draft, editingId),
        openTerm: (id) => this.learn.openTerm(id),
        regionPick: (cfg) => this.regionPick(cfg),
      },
      existing,
      store.nextName(base),
    );
    this.leftCol.prepend(this.cmd.el);
    this.learn.setNow(COMMAND_INFO[kind].term, `コマンド：${COMMAND_INFO[kind].label}`);
    this.updateHandles(this.cmd.draft);
    this.renderAll();
    setTimeout(() => (this.cmd?.el.querySelector("input") as HTMLInputElement | null)?.focus(), 50);
  }

  // ======================= スケッチのプロパティ =======================
  private skPropsPane: SketchProps | null = null;
  private get skProps() {
    return (this.skPropsPane ??= new SketchProps({ editor: this.editor, openTerm: (id) => this.learn.openTerm(id), constraintIcon: (t) => CON_ICONS[t] ?? "link" }));
  }
  /** スケッチ中に何かを選んでいるか、線などを描いているときは、左の列にプロパティを出す */
  private syncSkProps() {
    const p = this.skProps;
    if (this.mode === "sketch" && p.wanted()) {
      if (!p.el.isConnected) this.leftCol.prepend(p.el);
      p.update();
    } else p.el.remove();
  }

  // ======================= 押し出しの領域を 3D 画面で選ぶ =======================
  private regionCfg: { sketchId: string; pts: () => [number, number][] | undefined; toggle: (p: [number, number]) => void } | null = null;
  private regionHover = -1;
  regionPick(cfg: { sketchId: string; pts: () => [number, number][] | undefined; toggle: (p: [number, number]) => void } | null) {
    this.regionCfg = cfg;
    this.regionHover = -1;
    const sk = cfg ? store.feature<SketchFeature>(cfg.sketchId) : undefined;
    const loops = sk ? findLoops(sk.sketch) : [];
    // 領域が 1 つしかなければ、選ぶ必要はないので何もしない
    if (!cfg || !sk || allRegions(loops).length <= 1) {
      if (this.vp.pointerHandler && (this.vp.pointerHandler as { region?: boolean }).region) this.vp.pointerHandler = null;
      this.vp.setRegionOverlay(null);
      return;
    }
    const at = (ev: { clientX: number; clientY: number }) => {
      const p = this.vp.planePoint(ev, sk.plane);
      return p ? { p, i: regionAt(loops, p) } : null;
    };
    const handler = {
      region: true,
      down: (ev: PointerEvent) => {
        const r = at(ev);
        if (!r || r.i < 0) return false; // 領域の外：ふだんどおり
        cfg.toggle(r.p);
        return true;
      },
      move: (ev: PointerEvent) => {
        const r = at(ev);
        const i = r?.i ?? -1;
        if (i !== this.regionHover) {
          this.regionHover = i;
          this.drawRegions(sk, loops);
        }
        return false;
      },
      passClicks: true,
    };
    this.vp.pointerHandler = handler;
    this.drawRegions(sk, loops);
  }
  private drawRegions(sk: SketchFeature, loops: ReturnType<typeof findLoops>) {
    const cfg = this.regionCfg;
    if (!cfg) return this.vp.setRegionOverlay(null);
    const all = allRegions(loops);
    const chosen = new Set(selectRegions(loops, cfg.pts()));
    this.vp.setRegionOverlay(
      sk.plane,
      all.map((r, i) => ({ outer: loops[r.outer].poly, holes: r.holes.map((hh) => loops[hh].poly), on: chosen.has(r) || [...chosen].some((c) => c.outer === r.outer), hover: i === this.regionHover })),
    );
  }

  /** 面から自動で作ったスケッチ（押し出しを取り消したら、いっしょに消す） */
  private faceSketchId: string | null = null;

  /** 選んだ平らな面の輪郭（エッジ）を写したスケッチを作り、それを押し出す */
  private async extrudeFace(kind: CommandKind, face: FaceInfo) {
    const plane = planeFromFace(face);
    this.vp.clearSelection();
    let ents: DxfEnt[] | null = null;
    try {
      ents = await this.kernel.outline(store.doc, { center: face.center, normal: face.normal! }, plane);
    } catch {
      ents = null;
    }
    if (!ents?.length) {
      snackbar("この面の形を読み取れませんでした。面を選んで「スケッチ」で描いてから押し出してください。", { kind: "warn" });
      return this.startCommand(kind);
    }
    const rad = (d: number) => (d * Math.PI) / 180;
    const shapes: Shape2D[] = ents.map((e) =>
      e.kind === "arc" ? { kind: "arc", c: e.c, r: e.r, a0: rad(e.a0), a1: rad(e.a1 < e.a0 ? e.a1 + 360 : e.a1) } : e.kind === "poly" ? { kind: "poly", pts: e.pts, closed: !!e.closed } : e,
    );
    const sketch = emptySketch();
    addShapesToSketch(sketch, shapes, 1, 0, 0);
    const f: SketchFeature = { id: uid("s"), type: "sketch", name: store.nextName("スケッチ"), plane, sketch };
    const at = store.insertIndex();
    store.commit(`${f.name} を作成（面の形から）`, (d) => d.features.splice(at, 0, f));
    if (store.rollback) store.rollback = f.id;
    this.faceSketchId = f.id;
    this.treeSel = f.id;
    snackbar(`選んだ面の形から「${f.name}」を作って、${COMMAND_INFO[kind].label}します。`);
    this.startCommand(kind);
  }

  private previewTimer = 0;
  /** コマンド中に、3D 画面のつまみ（押し出しの距離・平面のオフセット）を出す */
  private updateHandles(draft: Feature | null) {
    const list: DragHandle[] = [];
    const cmd = this.cmd;
    if (draft && cmd && cmd.draft.id === draft.id) {
      if (draft.type === "extrude" && !(draft.op === "cut" && draft.through) && !draft.upTo) {
        const sk = store.doc.features.find((f) => f.id === draft.sketchId) as SketchFeature | undefined;
        if (sk && sk.sketch.points.length) {
          const xs = sk.sketch.points.map((p) => p.x), ys = sk.sketch.points.map((p) => p.y);
          const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
          const { origin: o, xDir: X, normal: N } = sk.plane;
          const Y: Vec3 = [N[1] * X[2] - N[2] * X[1], N[2] * X[0] - N[0] * X[2], N[0] * X[1] - N[1] * X[0]];
          const base: Vec3 = [0, 1, 2].map((k) => o[k] + X[k] * cx + Y[k] * cy) as Vec3;
          const s = draft.direction === "reverse" ? -1 : 1;
          list.push({
            id: "distance",
            base,
            dir: [N[0] * s, N[1] * s, N[2] * s],
            value: draft.distance,
            scale: draft.direction === "symmetric" ? 0.5 : 1,
            min: 0.1,
            label: "距離",
            unit: "mm",
            onChange: (v) => this.cmd?.setField("distance", v),
          });
        }
      } else if (draft.type === "refplane") {
        const s = draft.flip ? -1 : 1;
        const N = draft.base.normal;
        list.push({ id: "offset", base: draft.base.origin, dir: [N[0] * s, N[1] * s, N[2] * s], value: draft.offset, min: 0, label: "オフセット", unit: "mm", onChange: (v) => this.cmd?.setField("offset", v) });
      }
    }
    this.handles.set(list);
  }

  private previewDraft(draft: Feature) {
    this.updateHandles(draft);
    clearTimeout(this.previewTimer);
    // パネルを閉じた直後の change イベントなどで、終了後にプレビューが走らないようにする
    if (this.cmd && this.cmd.draft.id !== draft.id) return;
    this.previewTimer = window.setTimeout(() => {
      if (this.cmd?.draft.id === draft.id) this.runPreview(draft);
    }, 120);
  }

  /**
   * コマンド中のプレビュー。
   * 押し出し・回転：結果をそのまま表示（Fusion と同じ）。
   * フィレット・面取り・シェル：元の形状を表示して選択できるようにし、結果は半透明で重ねる（SOLIDWORKS と同じ）。
   */
  private async runPreview(draft: Feature) {
    const doc = structuredClone(store.doc);
    const empty = ((draft.type === "fillet" || draft.type === "chamfer") && !draft.edges.length && !draft.faces?.length) || ((draft.type === "shell" || draft.type === "draft") && !draft.faces.length);
    const i = doc.features.findIndex((f) => f.id === draft.id);
    const at = i >= 0 ? i : store.insertIndex();
    if (i >= 0) doc.features[i] = draft;
    else doc.features.splice(at, 0, draft);
    // 既存形状を選んで使うコマンドは、元の形状を表示して結果を半透明で重ねる
    if (["fillet", "chamfer", "shell", "draft", "linpattern", "circpattern", "mirror", "move"].includes(draft.type)) {
      const prevId = doc.features[at - 1]?.id;
      const base = { ...doc, features: doc.features.slice(0, at) };
      await this.rebuild(base, prevId ?? null);
      if (this.cmd?.draft.id !== draft.id) return;
      if (empty) {
        this.vp.setPreview(null);
        return;
      }
      this.busy.classList.add("on");
      try {
        const gen = this.buildGen;
        const res = await this.kernel.build({ ...doc, features: doc.features.slice(0, at + 1) });
        if (this.cmd?.draft.id !== draft.id || gen !== this.buildGen) return;
        const st = res.status.find((s) => s.id === draft.id);
        this.cmd.setBuildStatus(st?.ok ?? true, st?.message);
        this.vp.setPreview(st?.ok ? res.mesh : null);
        if (st?.ok && res.volume !== undefined) this.volume = res.volume;
        this.renderStatus();
      } finally {
        this.busy.classList.remove("on");
      }
      return;
    }
    const upTo = store.rollback && i < 0 ? draft.id : store.rollback;
    this.rebuild(doc, upTo);
  }

  private finishCommand(draft: Feature | null, editingId: string | null) {
    const cmd = this.cmd;
    this.cmd = null;
    this.regionPick(null);
    this.handles.clear();
    clearTimeout(this.previewTimer);
    cmd?.el.remove();
    this.vp.clearSelection();
    this.vp.setPreview(null);
    // 面から自動で作ったスケッチは、押し出しを取り消したら消す（使わなかったスケッチを残さない）
    const auto = this.faceSketchId;
    this.faceSketchId = null;
    if (!draft && auto && store.feature(auto)) {
      const name = store.feature(auto)!.name;
      store.commit(`${name} を削除（押し出しを取り消した）`, (d) => void (d.features = d.features.filter((x) => x.id !== auto)));
      if (store.rollback === auto) store.rollback = null;
      this.treeSel = null;
    }
    // 作り終えたら選択を解除（使ったスケッチの強調も消える）
    if (draft) this.treeSel = null;
    if (draft) {
      if (editingId) {
        store.commit(`${draft.name} を編集`, (d) => {
          const i = d.features.findIndex((f) => f.id === editingId);
          d.features[i] = draft;
        });
      } else {
        const at = store.insertIndex();
        store.commit(`${draft.name} を作成`, (d) => d.features.splice(at, 0, draft));
        if (store.rollback) store.rollback = draft.id;
      }
      setTimeout(() => {
        const st = this.lastStatus.get(draft.id);
        if (st && !st.ok) snackbar(`${draft.name}: ${st.message}`, { kind: "warn", action: { label: "編集", run: () => this.editFeature(draft.id) } });
      }, 400);
    } else {
      this.rebuild();
    }
    this.renderAll();
  }

  editFeature(id: string) {
    const f = store.feature(id);
    if (!f) return;
    if (f.type === "sketch") return this.enterSketch(id);
    const kind = (f.type === "extrude" ? (f.op === "cut" ? "extrude-cut" : "extrude") : f.type === "revolve" ? (f.op === "cut" ? "revolve-cut" : "revolve") : f.type) as CommandKind;
    this.startCommand(kind, f);
  }

  private pickKinds: ("face" | "edge" | "plane")[] = [];
  /** アセンブリで「部品を選ぶ」状態か（ほかの面選び・合致の最中ではない） */
  private asmSelecting = false;
  /** 最初のスケッチの平面を選ぶあいだだけ、隠していた基準面を出しているか */
  private tempPlanes = false;
  setPickMode(kinds: ("face" | "edge" | "plane")[], handler: ((p: Pick) => void) | null) {
    if (this.tempPlanes) {
      this.tempPlanes = false;
      this.applyHidden();
      if (this.mode === "model") this.vp.setPlanesVisible(this.prefs.display.planes);
    }
    // アセンブリでは、ほかの選択モードを終えたら「部品を選ぶ」に戻す
    this.asmSelecting = false;
    if (!handler && this.mode === "assembly" && this.asm) {
      const asm = this.asm;
      kinds = ["face"];
      handler = (p) => asm.onSelectPick(p);
      this.asmSelecting = true;
    }
    this.pickHandler = handler;
    this.pickKinds = kinds;
    this.vp.pickable = new Set(handler ? kinds : ["face", "edge", "plane"]);
  }

  // ======================= キーボード =======================
  private onKey(e: KeyboardEvent) {
    // メニューが開いていたら、Esc はメニューを閉じるだけ（押し出しなどを取り消さない）
    if (e.key === "Escape" && menuOpen()) return closeMenu();
    // 画面下のボタンで左ドラッグを回転などにしていたら、Esc はそれを戻すだけ
    if (e.key === "Escape" && this.vp.leftNav) return this.setLeftNav(null);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      return this.openPalette();
    }
    // Ctrl + / Ctrl - / Ctrl 0：画面の大きさ（ブラウザの拡大の代わりに、アプリの設定として覚える）
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ["+", "=", ";", "-", "0"].includes(e.key)) {
      e.preventDefault();
      return this.setUiScale(stepScale(this.prefs.uiScale, e.key === "0" ? 0 : e.key === "-" ? -1 : 1), true);
    }
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      if (e.key === "Enter" && this.cmd && tag === "INPUT") this.cmd.ok();
      if (e.key === "Escape" && this.cmd) this.cmd.cancel();
      return;
    }
    const k = e.key.toLowerCase();
    if (this.playback?.active) {
      if (e.key === "Escape") return this.playback.close();
      if (e.key === "ArrowLeft") return (e.preventDefault(), this.playback.step(-1));
      if (e.key === "ArrowRight") return (e.preventDefault(), this.playback.step(1));
      if (e.key === " ") return (e.preventDefault(), this.playback.playing ? this.playback.pause() : this.playback.play());
    }
    if ((e.ctrlKey || e.metaKey) && k === "z" && this.mode !== "assembly") return (e.preventDefault(), this.undo());
    if ((e.ctrlKey || e.metaKey) && (k === "y" || (e.shiftKey && k === "z")) && this.mode !== "assembly") return (e.preventDefault(), this.redo());
    if ((e.ctrlKey || e.metaKey) && k === "s" && this.mode !== "assembly") return (e.preventDefault(), e.shiftKey ? this.saveFileAs() : this.saveFile());
    if ((e.ctrlKey || e.metaKey) && k === "o" && this.mode !== "assembly") return (e.preventDefault(), this.openFile());
    if ((e.ctrlKey || e.metaKey) && k === "b" && this.mode === "model") return (e.preventDefault(), void this.forceRebuild());
    if (e.key === "F1") {
      e.preventDefault();
      // ツールチップ表示中ならその用語を開く
      const t = currentTipTerm();
      if (t) return (hideTip(true), this.learn.openTerm(t));
      return this.learn.setOpen(!this.learn.open);
    }
    if (e.key === "?") return this.shortcuts();
    if (this.mode === "assembly" && this.asm) {
      if ((e.ctrlKey || e.metaKey) && k === "z") return (e.preventDefault(), this.asm.undo());
      if ((e.ctrlKey || e.metaKey) && k === "y") return (e.preventDefault(), this.asm.redo());
      if ((e.ctrlKey || e.metaKey) && k === "s") return (e.preventDefault(), this.asm.save(e.shiftKey));
      if (e.key === "Escape" && this.asm.mateTool) return this.asm.cancelMate();
      if (e.key === "Escape" && this.measureTool) return this.closeMeasure();
      if (k === "f") return this.vp.fit();
      return;
    }
    if (this.mode === "sketch") {
      const ed = this.editor;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") return this.exitSketch(true);
      if (e.key === "Escape") return ed.cancel();
      if (e.key === "Enter") return ed.enter();
      if (e.key === "Delete" || e.key === "Backspace") return ed.deleteSelection();
      if ((e.ctrlKey || e.metaKey) && k === "a") return (e.preventDefault(), ed.selectAll());
      if ((e.ctrlKey || e.metaKey) && k === "c") return (e.preventDefault(), void ed.copySelection());
      if ((e.ctrlKey || e.metaKey) && k === "v") return (e.preventDefault(), void ed.paste());
      const map: Record<string, SketchTool> = { l: "line", r: "rect", c: "circle", a: "arc", d: "dimension", t: "trim", o: "offset" };
      if (map[k] && !e.ctrlKey) return ed.setTool(map[k]);
      if (k === "x") return ed.toggleConstruction();
      if (k === "q" && !e.ctrlKey) return ed.setConstructionMode(!ed.constructionMode);
      if (k === "f") return this.vp.fit();
      return;
    }
    if (e.key === "Escape") {
      if (this.cmd) return this.cmd.cancel();
      if (this.measureTool) return this.closeMeasure();
      if (this.paintTool) return this.closePaint();
      if (this.printTool) return this.closePrintCheck();
      if (this.pickHandler) {
        this.setPickMode([], null);
        return this.renderHint();
      }
      this.vp.clearSelection();
      this.treeSel = null;
      return this.renderAll();
    }
    if (e.key === "Enter" && this.cmd) return this.cmd.ok();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === "s") return this.startSketch();
    if (k === "e" && store.sketches().length) return this.startCommand("extrude");
    if (k === "h" && this.hasBody()) return this.startCommand("hole");
    if (k === "f") return this.vp.fit();
    if (e.key === "Delete" && this.treeSel) {
      const f = store.feature(this.treeSel);
      if (f) this.deleteFeature(f);
    }
    const views: Record<string, ViewName> = { "1": "front", "3": "right", "7": "top", "0": "iso" };
    if (views[e.key]) this.vp.setView(views[e.key]);
  }

  private undo() {
    if (!store.canUndo()) return;
    const label = store.undoLabel();
    store.undo();
    snackbar(`元に戻しました：${label}`, { ms: 2000 });
  }
  private redo() {
    store.redo();
  }

  // ======================= メニュー・ダイアログ =======================
  private viewMenu(anchor?: HTMLElement) {
    const el = anchor ?? this.ribbon.querySelector<HTMLElement>('[data-cmd="view-menu"]')!;
    const b = el.getBoundingClientRect();
    const keys: Partial<Record<ViewName, string>> = { front: "1", right: "3", top: "7", iso: "0" };
    const views = this.mode === "assembly" ? [] : (store.doc.views ?? []);
    const items: MenuItem[] = [
      { heading: "標準ビュー" },
      ...(Object.keys(VIEW_DIRS) as ViewName[]).map((v) => ({ label: `${VIEW_DIRS[v].label}${keys[v] ? `（${keys[v]}）` : ""}`, icon: v === "iso" ? "deployed_code" : "crop_square", action: () => this.vp.setView(v) })),
    ];
    if (this.mode !== "assembly") {
      items.push({ sep: true }, { heading: "名前付きビュー" });
      for (const v of views) items.push({ label: v.name, icon: "bookmark", action: () => this.vp.setCameraState(v) });
      items.push({ label: "いまの向きを保存…", icon: "bookmark_add", action: () => void this.saveNamedView() });
      if (views.length) items.push({ label: "名前付きビューを削除…", icon: "bookmark_remove", action: () => this.deleteViewMenu(b.left, b.bottom + 4) });
    }
    items.push({ sep: true }, { label: "標準ビューとは？", icon: "help", action: () => this.learn.openTerm("standard-views") });
    // 画面下のボタンから開いたときは、上に向かって開く
    const below = b.bottom + 4 + items.length * 36 < window.innerHeight;
    openMenu(b.left, below ? b.bottom + 4 : Math.max(8, b.top - 4 - items.length * 36), items);
  }

  private deleteViewMenu(x: number, y: number) {
    openMenu(x, y, [{ heading: "削除する名前付きビュー" }, ...(store.doc.views ?? []).map((v) => ({ label: v.name, icon: "bookmark_remove", danger: true, action: () => this.deleteNamedView(v.name) }))]);
  }

  private async fileMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const recent = await recentFiles("part");
    openMenu(r.left, r.bottom + 4, [
      { label: "新規パーツ", icon: "note_add", action: () => this.newDoc() },
      { label: "開く…", icon: "folder_open", kbd: "Ctrl+O", action: () => this.openFile() },
      { label: this.fileHandle ? `上書き保存（${this.fileHandle.name}）` : "保存", icon: "save", kbd: "Ctrl+S", action: () => this.saveFile() },
      { label: "名前を付けて保存…", icon: "save_as", kbd: "Ctrl+Shift+S", action: () => this.saveFileAs() },
      { label: "ファイルから読み直す", icon: "sync", disabled: !this.fileHandle, action: () => void this.reloadFile() },
      { label: "再構築（形を計算し直す）", icon: "refresh", kbd: "Ctrl+B", action: () => void this.forceRebuild() },
      ...(recent.length ? [{ sep: true }, { heading: "最近使ったファイル" }, ...recent.slice(0, 6).map((f) => ({ label: f.name, icon: "draft", action: () => this.openRecent(f) }))] : []),
      { sep: true },
      { heading: "インポート" },
      { label: "STEP / STL を読み込む…", icon: "input", action: () => this.importStep() },
      { label: "標準部品を開く（ボルト・ベアリングなど）…", icon: "hardware", action: () => this.openStdPart() },
      { sep: true },
      { heading: "エクスポート" },
      { label: "スライサーに送る（3D プリント）…", icon: "print", action: () => void this.sendToSlicer() },
      { label: "STEP（他の CAD 用）", icon: "deployed_code_update", action: () => this.exportAs("step") },
      { label: "STL（3D プリンター用）", icon: "print", action: () => this.exportAs("stl") },
      { label: "3MF（3D プリンター用・単位つき）", icon: "view_in_ar", action: () => this.exportMeshAs("3mf") },
      { label: "OBJ（3D ソフト用）", icon: "deployed_code", action: () => this.exportMeshAs("obj") },
      { label: "glTF（Web・3D ビューアー用 .glb）", icon: "language", action: () => this.exportMeshAs("glb") },
      { label: "DXF（レーザー加工用の 2D 図面）", icon: "polyline", action: () => this.exportDxf() },
      { sep: true },
      { label: "サンプルを開く", icon: "category", action: () => this.loadSample() },
      ...(isDesktop ? [{ label: "アップデートを確認", icon: "system_update_alt", action: () => void this.checkUpdate() }] : []),
    ]);
  }

  private themeMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const st = themeState();
    const sw = h(
      "div",
      { class: "swatches" },
      SEEDS.map((s) => tip(h("button", { class: `swatch${st.seed === s.hex ? " on" : ""}`, style: { background: s.hex }, "aria-label": s.name, onclick: () => (applyTheme(s.hex), closeMenu(), this.afterTheme()) }), { title: s.name })),
    );
    openMenu(r.right - 240, r.bottom + 4, [
      { heading: "シードカラー（ここから配色全体を生成）" },
      { node: sw },
      { sep: true },
      { label: "ライト", icon: st.mode === "light" ? "radio_button_checked" : "radio_button_unchecked", action: () => (applyTheme(undefined, "light"), this.afterTheme()) },
      { label: "ダーク", icon: st.mode === "dark" ? "radio_button_checked" : "radio_button_unchecked", action: () => (applyTheme(undefined, "dark"), this.afterTheme()) },
      { label: "システムに合わせる", icon: st.mode === "system" ? "radio_button_checked" : "radio_button_unchecked", action: () => (applyTheme(undefined, "system"), this.afterTheme()) },
      { sep: true },
      { heading: "ダークモードの背景" },
      { label: "ネイビー（紺）", icon: (st.tone ?? "navy") === "navy" ? "radio_button_checked" : "radio_button_unchecked", action: () => (applyTheme(undefined, undefined, "navy"), this.afterTheme()) },
      { label: "ブラック", icon: st.tone === "black" ? "radio_button_checked" : "radio_button_unchecked", action: () => (applyTheme(undefined, undefined, "black"), this.afterTheme()) },
    ]);
  }
  private afterTheme() {
    if (this.mode === "sketch") this.editor.redraw();
  }

  // ======================= 表示と操作の設定 =======================
  private applyPrefs() {
    this.vp.setNavPreset(this.prefs.nav);
    this.vp.wheelInvert = this.prefs.wheelInvert;
    applyUiScale(this.prefs.uiScale);
    this.editor.scaleOnFirstDim = this.prefs.scaleFirstDim;
    this.editor.showGrid = this.prefs.sketchGrid;
    this.editor.gridSnap = this.prefs.gridSnap;
    if (this.mode === "sketch") this.editor.redraw();
    this.applyDisplay();
  }

  /** 表示の設定（基準面・座標軸・方眼・表示スタイル・投影・タイムライン・ビューキューブ）を画面に当てはめる */
  private applyDisplay() {
    const d = this.prefs.display;
    // スケッチ中は基準面を隠している（終わったときに、この設定に戻す）
    if (this.mode === "model" && !this.tempPlanes) this.vp.setPlanesVisible(d.planes);
    this.vp.setAxesVisible(d.axes);
    this.vp.setFloorGrid(d.grid);
    this.vp.setDisplayStyle(d.style);
    if (this.vp.projection !== d.projection) this.vp.setProjection(d.projection);
    this.vp.setViewCubeVisible(d.viewCube);
    this.syncTimeline();
  }

  /** 表示の設定を変える（覚えておいて、次に起動したときも同じにする） */
  setDisplay(p: Partial<DisplayPrefs>) {
    this.setPrefs({ display: { ...this.prefs.display, ...p } });
    this.renderRibbon();
  }

  setPrefs(p: Partial<Prefs>) {
    this.prefs = { ...this.prefs, ...p };
    savePrefs(this.prefs);
    this.applyPrefs();
    this.renderStatus();
  }

  setUiScale(s: number, notify = false) {
    this.setPrefs({ uiScale: s });
    if (notify) snackbar(`画面の大きさ：${Math.round(s * 100)}%（Ctrl + 0 で 100% に戻す）`);
  }

  /** 表示スタイルを選ぶメニュー */
  private displayStyleMenu() {
    const b = document.querySelector('[data-cmd="display-style"]')?.getBoundingClientRect();
    openMenu(b?.left ?? 200, (b?.bottom ?? 120) + 4, [
      { heading: "表示スタイル" },
      ...DISPLAY_STYLES.map((s) => ({ label: s.label, icon: this.prefs.display.style === s.id ? "radio_button_checked" : s.icon, action: () => this.setDisplay({ style: s.id }) })),
    ]);
    this.learn.setNow("display-style", "表示：表示スタイル");
  }

  /** 表示の項目（プリセットで切り替える中身） */
  private displaySection(rerender: () => void): HTMLElement[] {
    const d = this.prefs.display;
    const set = (p: Partial<DisplayPrefs>) => (this.setDisplay(p), rerender());
    const presetBtn = (label: string, ic: string, text: string, disp: DisplayPrefs, key: string, del?: () => void) =>
      h(
        "div",
        { class: `disp-preset${sameDisplay(d, disp) ? " on" : ""}`, "data-disp-preset": key },
        h("button", { class: "disp-preset-main", onclick: () => (this.setDisplay(disp), rerender(), snackbar(`表示プリセット「${label}」にしました。`)) }, icon(ic), h("span", { class: "t" }, label), h("span", { class: "s" }, text)),
        del ? tip(h("button", { class: "icon-btn small", "aria-label": `${label} を削除`, onclick: () => (del(), rerender()) }, icon("delete")), { title: "このプリセットを削除" }) : null,
      );
    const nameIn = h("input", { type: "text", placeholder: "プリセットの名前（例：レビュー用）", "aria-label": "プリセットの名前", "data-disp": "name", maxlength: "30" });
    nameIn.addEventListener("keydown", (e) => e.stopPropagation());
    const save = () => {
      const name = (nameIn as HTMLInputElement).value.trim();
      if (!name) return snackbar("プリセットの名前を入れてください。", { kind: "warn" });
      const list = this.prefs.userPresets.filter((x) => x.name !== name);
      this.setPrefs({ userPresets: [...list, { name, display: { ...this.prefs.display } }].slice(-12) });
      snackbar(`いまの表示を、プリセット「${name}」として保存しました。`);
      rerender();
    };
    return [
      h("h3", { id: "settings-display" }, "表示のプリセット"),
      h("p", { class: "hint-text" }, "基準面・座標軸・方眼・表示スタイル・投影・タイムライン・ビューキューブを、まとめて切り替えます。選んだ表示は覚えておき、次に起動したときも同じになります。"),
      h(
        "div",
        { class: "disp-presets" },
        ...DISPLAY_PRESETS.map((p) => presetBtn(p.label, p.icon, p.text, p.display, p.id)),
        ...this.prefs.userPresets.map((u, i) => presetBtn(u.name, "bookmark", "自分で保存したプリセット", u.display, `user:${i}`, () => this.setPrefs({ userPresets: this.prefs.userPresets.filter((_, j) => j !== i) }))),
      ),
      h("div", { class: "disp-save" }, nameIn, h("button", { class: "btn tonal small", "data-disp": "save", onclick: save }, icon("bookmark_add"), "いまの表示を保存")),
      h("h3", {}, "表示の項目"),
      switchRow("基準面（正面・平面・右側面）を表示する", d.planes, (v) => set({ planes: v })),
      switchRow("原点の座標軸を表示する", d.axes, (v) => set({ axes: v })),
      switchRow("3D 画面の床に方眼（グリッド）を表示する", d.grid, (v) => set({ grid: v })),
      switchRow("画面下のタイムライン（履歴）を表示する", d.timeline, (v) => set({ timeline: v })),
      switchRow("ビューキューブ（右上の立方体）を表示する", d.viewCube, (v) => set({ viewCube: v })),
      h("div", { class: "field-label" }, "表示スタイル"),
      segmented(DISPLAY_STYLES.map((s) => ({ value: s.id, label: s.label.replace("シェーディング＋エッジ", "面＋エッジ"), icon: s.icon })), d.style, (v) => set({ style: v })),
      h("div", { class: "field-label" }, "投影"),
      segmented<"ortho" | "persp">(
        [
          { value: "ortho", label: "平行投影", icon: "deployed_code", tip: { title: "平行投影", termId: "orthographic" } },
          { value: "persp", label: "透視投影", icon: "view_in_ar_new", tip: { title: "透視投影", termId: "perspective" } },
        ],
        d.projection,
        (v) => set({ projection: v }),
      ),
    ];
  }

  /** テーマ（ダークモードの色） */
  private themeSection(rerender: () => void): HTMLElement[] {
    const st = themeState();
    return [
      h("h3", {}, "テーマ"),
      h("div", { class: "field-label" }, "明るさ"),
      segmented<"light" | "dark" | "system">(
        [
          { value: "light", label: "ライト", icon: "light_mode" },
          { value: "dark", label: "ダーク", icon: "dark_mode" },
          { value: "system", label: "システム", icon: "contrast" },
        ],
        st.mode,
        (v) => (applyTheme(undefined, v), this.afterTheme(), rerender()),
      ),
      h("div", { class: "field-label" }, "ダークモードの背景の色"),
      segmented<DarkTone>(
        [
          { value: "navy", label: "ネイビー（紺）", icon: "water" },
          { value: "black", label: "ブラック", icon: "contrast" },
        ],
        st.tone ?? "navy",
        (v) => (applyTheme(undefined, undefined, v), this.afterTheme(), rerender()),
      ),
      h("p", { class: "hint-text" }, "ネイビーは、黒よりも少し明るい紺色の背景です。長い時間見ても目が疲れにくくなります。色の系統（シードカラー）は、右上のパレットのボタンで選べます。"),
    ];
  }

  settingsDialog(focus?: "display") {
    const body = h("div", { class: "settings" });
    const render = () => {
      const p = this.prefs;
      const nav = NAV_PRESETS.find((x) => x.id === p.nav)!;
      body.replaceChildren(
        h("h2", {}, "表示と操作の設定"),
        ...this.displaySection(render),
        ...this.themeSection(render),
        h("h3", {}, "マウス操作の型"),
        h("p", { class: "hint-text" }, "使い慣れた CAD と同じマウス操作にできます。タッチパッドの操作（2本指で回転・ピンチでズーム・スペース＋カーソル）は、どの型でも同じです。"),
        h(
          "div",
          { class: "nav-presets", role: "radiogroup", "aria-label": "マウス操作の型" },
          NAV_PRESETS.map((x) =>
            h("button", { class: `nav-preset${x.id === p.nav ? " on" : ""}`, role: "radio", "aria-checked": String(x.id === p.nav), "data-nav": x.id, onclick: () => (this.setPrefs({ nav: x.id }), render()) }, x.label),
          ),
        ),
        h("table", { class: "kbd-table", "data-nav-rows": "" }, nav.rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", {}, b)))),
        switchRow("ホイールのズームの向きを逆にする（手前に回すと拡大）", p.wheelInvert, (v) => (this.setPrefs({ wheelInvert: v }), render())),
        h("h3", {}, "スケッチ"),
        switchRow("3D 画面の下に、視点のボタン（回転・移動・ズーム・全体表示など）を出す", p.navBar, (v) => (this.setPrefs({ navBar: v }), this.renderNavBar(), render()), { title: "視点のボタン", text: "タッチパッドでも、ボタンを押してから左ドラッグで回転・移動・ズームできます。" }),
        switchRow("方眼（グリッド）とマウスの位置の座標を出す", p.sketchGrid, (v) => (this.setPrefs({ sketchGrid: v }), this.applyPrefs(), render()), { title: "方眼", text: "スケッチの背景に方眼を出し、マウスのそばに座標（mm）を表示します。" }),
        switchRow("方眼の交点に吸い付く", p.gridSnap, (v) => (this.setPrefs({ gridSnap: v }), this.applyPrefs(), render()), { title: "方眼に吸い付く", text: "点や線に吸い付かないところでは、方眼の交点に吸い付きます。" }),
        switchRow("最初の寸法で、スケッチ全体を拡大・縮小する（見た目の大きさはそのまま）", p.scaleFirstDim, (v) => (this.setPrefs({ scaleFirstDim: v }), render()), { title: "最初の寸法で全体を拡大・縮小", termId: "dimension-constraint", text: "スケッチに最初に寸法を付けたとき、スケッチ全体をその比率で大きく（小さく）します。描いたときの大きさのまま 1000 mm と入れても、形がつぶれたり画面から飛び出したりしません（SOLIDWORKS と同じ）。" }),
        h("h3", {}, "3D プリンター"),
        switchRow("STL・3MF は、画面の上（Y）がスライサーの上になるように書き出す", p.printZUp, (v) => (this.setPrefs({ printZUp: v }), render()), { title: "画面の上を、スライサーの上にする", text: "カタチラボは Y が上、スライサーは Z が上です。オンにすると、書き出すときに向きを合わせるので、画面の床（方眼）に置いた向きのままスライサーに入ります。" }),
        h("h3", {}, "操作のヒント"),
        h("p", { class: "hint-text" }, "3D 画面の上の、電球の吹き出しです。吹き出しはドラッグで動かせて、× で閉じられます。"),
        switchRow("操作のヒントを表示する", p.hints, (v) => (this.setPrefs({ hints: v }), this.renderHint(), render())),
        h("button", { class: "btn text small", "data-hint": "reset-pos", disabled: !p.hintPos[0] && !p.hintPos[1], onclick: () => (this.setPrefs({ hintPos: [0, 0] }), this.placeHint(), render()) }, icon("restart_alt"), "ヒントの位置を元に戻す"),
        h("h3", {}, "画面の大きさ"),
        h("p", { class: "hint-text" }, "文字やボタンが小さくて見にくいときは大きく、画面が狭いときは小さくします。Ctrl + ＋ / Ctrl + − / Ctrl + 0 でも変えられます。"),
        h(
          "div",
          { class: "nav-presets", role: "radiogroup", "aria-label": "画面の大きさ" },
          UI_SCALES.map((s) =>
            h("button", { class: `nav-preset${Math.abs(s - p.uiScale) < 1e-6 ? " on" : ""}`, role: "radio", "aria-checked": String(Math.abs(s - p.uiScale) < 1e-6), "data-scale": String(s), onclick: () => (this.setUiScale(s), render()) }, `${Math.round(s * 100)}%`),
          ),
        ),
      );
    };
    render();
    dialog([body]);
    if (focus === "display") setTimeout(() => body.querySelector("#settings-display")?.scrollIntoView({ block: "start" }));
    this.learn.setNow("mouse-preset", "表示と操作の設定");
  }

  private shortcuts() {
    const nav = NAV_PRESETS.find((x) => x.id === this.prefs.nav)!;
    const rows: [string, string][] = [
      ...nav.rows.map(([a, b]): [string, string] => [a, `${b}${b === "ズーム" ? "（カーソル位置を中心）" : ""}`]),
      ["Alt + 左ドラッグ", "回転（中ボタンがない場合）"],
      ["左ボタンを長押し", "ほかを選択（重なったものから選ぶ）"],
      ["Ctrl + K", "コマンド検索"],
      ["Ctrl + ＋ / − / 0", "画面の大きさ"],
      ["トラックパッド 2本指スクロール", "回転（オービット）"],
      ["Shift + 2本指スクロール", "移動（パン）"],
      ["スペースを押したままカーソル移動", "回転（向きが固定されず自由に回せる。Shift で移動）"],
      ["ピンチ（2本指で広げる・つまむ）", "ズーム"],
      ["F", "全体表示"],
      ["1 / 3 / 7 / 0", "正面 / 右側面 / 平面（上） / 等角"],
      ["S", "スケッチ"],
      ["E", "押し出し"],
      ["H", "穴ウィザード"],
      ["L / R / C / A", "スケッチ：線 / 矩形 / 円 / 円弧"],
      ["T", "スケッチ：トリム"],
      ["D", "スケッチ：スマート寸法"],
      ["X", "スケッチ：作図線の切り替え"],
      ["Esc", "キャンセル・選択ツールに戻る"],
      ["Delete", "削除"],
      ["Enter", "スケッチ：ミラー・パターンで、要素を選び終えて次へ"],
      ["Ctrl+Enter", "スケッチ終了"],
      ["Ctrl+A", "スケッチの要素をすべて選択"],
      ["Ctrl+Z / Ctrl+Y", "元に戻す / やり直し"],
      ["Ctrl+S", "上書き保存（初回は保存先を選ぶ）"],
      ["Ctrl+Shift+S", "名前を付けて保存"],
      ["Ctrl+O", "開く"],
      ["Ctrl+B", "再構築（形を計算し直す）"],
      ["F1", "学習パネル"],
    ];
    dialog([h("h2", {}, "マウス操作とショートカット"), h("p", { style: { marginTop: 0, fontSize: "13px" } }, `マウス操作の型：${nav.label}（右上の歯車の「表示と操作の設定」で変えられます）`), h("table", { class: "kbd-table" }, rows.map(([a, b]) => h("tr", {}, h("td", {}, a), h("td", {}, b))))]);
  }

  private welcome() {
    try {
      localStorage.setItem("welcomed", "1");
    } catch {
      /* ignore */
    }
    let close = () => {};
    const card = (ic: string, title: string, text: string, run: () => void) => h("button", { class: "welcome-card", onclick: () => (close(), run()) }, icon(ic), h("h4", {}, title), h("p", {}, text));
    close = dialog(
      [
        icon("waving_hand", "icon-hero"),
        h("h2", {}, "カタチラボへようこそ"),
        h("p", {}, "SOLIDWORKS や Fusion と同じ考え方で 3D モデルを作りながら、機能や用語を学べる CAD です。ボタンにマウスを乗せると説明が出て、右の学習パネルにくわしい解説が表示されます。"),
        h(
          "div",
          { class: "welcome-grid" },
          card("route", "チュートリアルで始める", "5分でブロックを作りながら基本の流れを学びます。", () => this.learn.startTutorial("first-block")),
          card("category", "サンプルを見る", "完成したモデルの履歴を見て、編集してみます。", () => this.loadSample()),
          card("menu_book", "用語辞典を開く", `${term("parametric") ? "パラメトリック、" : ""}拘束、フィレット…よく出る用語を解説。`, () => this.learn.show("glossary")),
          card("draw", "自由に作る", "白紙から始めます。", () => {}),
        ),
      ],
      [{ label: "閉じる" }],
    );
  }

  // ======================= アセンブリ =======================
  async enterAssembly() {
    this.playback.close();
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    if (this.sectionTool) this.closeSection();
    if (this.mode === "sketch") this.exitSketch(true);
    this.mode = "assembly";
    // パーツで隠した基準面・ボディは、アセンブリでは関係ない
    this.vp.setBodiesHidden(false);
    this.vp.setHiddenPlanes([]);
    // パーツのスケッチ表示と強調はアセンブリでは使わない
    this.vp.setSketches([]);
    this.vp.setFeatureFaces([]);
    this.vp.setThreads([]);
    this.sketchLayerKey = "asm";
    if (!this.asm) {
      this.asm = new AssemblyWorkspace({
        vp: this.vp,
        kernel: this.kernel,
        cmdBtn: (o) => this.cmdBtn(o),
        group: (l, items, c) => this.group(l, items, c),
        setPickMode: (k, fn) => this.setPickMode(k, fn),
        learnNow: (id, ctx) => this.learn.setNow(id, ctx),
        openTerm: (id) => this.learn.openTerm(id),
        busy: (on) => this.busy.classList.toggle("on", on),
        canDrag: () => this.mode === "assembly" && !this.measureTool && this.asmSelecting,
        currentPart: () => store.doc,
        currentPartRef: () => (this.fileHandle && this.fileRecentId ? { file: this.fileHandle.name, recentId: this.fileRecentId, kind: "part" } : null),
        editPart: (ref) => this.editPartFromAssembly(ref),
        changed: () => {
          this.renderRibbon();
          this.renderStatus();
          this.renderVpTop();
          this.renderTabs();
          this.renderHint();
          this.learn.update();
        },
        exit: () => this.exitAssembly(),
        makingVideo: () => void this.makingVideo(),
        aiButton: () => this.aiButton(),
      });
    }
    this.treePane.replaceWith(this.asm.pane);
    this.cfgPane.remove();
    // 部品ライブラリ（入れられる部品の一覧）を、左の列のタブに出す
    this.leftCol.append(this.asm.library);
    void this.asm.renderLibrary(asmSamples);
    // 部品をドラッグで動かす（クリックはふだんどおり選択になる）
    this.vp.pointerHandler = this.asm.dragHandler();
    this.vp.setPlanesVisible(false);
    this.vp.clearSelection();
    this.vp.setPreview(null);
    this.setPickMode([], null); // アセンブリでは「部品を選ぶ」になる
    this.learn.setNow("assembly", "アセンブリ");
    await this.asm.refresh();
    // パーツを直してから戻ってきたときは、参照している部品を最新にする
    const n = await this.asm.syncRefs(false);
    if (n) snackbar(`パーツの変更を反映して、${n} 個の部品を更新しました。`);
    this.renderAll();
    this.vp.setView("iso");
    if (!this.asm.asm.components.length) snackbar("アセンブリ画面です。「挿入」から部品を追加し、「一致」「同心」で組み合わせます。");
  }

  /** アセンブリの部品（参照）を開いて編集する。アセンブリは閉じずに残る */
  private async editPartFromAssembly(ref: PartRef) {
    if (this.fileRecentId === ref.recentId) {
      this.exitAssembly();
      return snackbar(`「${ref.file}」を編集中です。保存してから「アセンブリ」に戻ると反映されます。`);
    }
    const e = await recentById(ref.recentId);
    const file = e ? await readRecent(e) : null;
    if (!e || !file) return snackbar(`「${ref.file}」を開けませんでした。移動・削除されたか、アクセスが許可されませんでした。`, { kind: "warn" });
    this.exitAssembly();
    try {
      this.loadPart(await file.text(), e.handle, e.id);
      snackbar(`「${ref.file}」を開きました。直して保存し、「アセンブリ」に戻ると反映されます。`, { action: { label: "アセンブリに戻る", run: () => this.enterAssembly() } });
    } catch (err) {
      snackbar(`開けませんでした：${(err as Error).message}`, { kind: "warn" });
    }
  }

  exitAssembly() {
    if (this.mode !== "assembly") return;
    if (this.asm?.mateTool) this.asm.cancelMate();
    this.asm?.stopMotion();
    this.closeSideTools();
    if (this.sectionTool) this.closeSection();
    this.vp.setCogMarker(null);
    this.vp.pointerHandler = null;
    this.mode = "model";
    this.asm?.pane.replaceWith(this.treePane);
    this.treePane.after(this.cfgPane);
    this.asm?.library.remove();
    this.setPickMode([], null);
    this.vp.clearSelection();
    this.vp.setPlanesVisible(this.prefs.display.planes);
    this.fitAfterBuild = true;
    this.renderAll();
    this.rebuild();
  }

  // ======================= 計測・図面 =======================
  toggleMeasure() {
    if (this.measureTool) return this.closeMeasure();
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    if (this.mode === "sketch") this.exitSketch(true);
    if (this.asm?.mateTool) this.asm.cancelMate();
    this.measureTool = new MeasurePanel(
      async (refs, picks) => {
        const asm = this.mode === "assembly" ? this.asm : null;
        let r;
        if (asm) {
          // 部品の面・エッジは部品の中の座標なので、表示している位置・向きも一緒に送る
          const items = picks.map((p, i) => {
            const comp = asm.asm.components.find((c) => c.id === (p as { comp?: string }).comp);
            const pose = comp ? this.vp.componentPose(comp.id) : null;
            if (!comp || !pose) return null;
            return { id: comp.id, part: comp.part, pos: pose.pos, rot: pose.rot, ref: refs[i] };
          });
          if (items.some((x) => !x)) return { items: [{ label: "エラー", value: "部品が見つかりません" }] };
          r = await this.kernel.measureAsm(items as NonNullable<(typeof items)[number]>[]);
        } else r = await this.kernel.measure(store.doc, refs);
        if (refs.length === 2) this.measuredPair = true;
        setTimeout(() => this.learn.update());
        return r;
      },
      () => this.closeMeasure(),
      (id) => this.learn.openTerm(id),
      (picks) => {
        this.vp.selection = picks;
        this.vp.refreshHighlight();
      },
    );
    if (this.mode === "assembly" && this.asm) this.asm.pane.prepend(this.measureTool.el);
    else this.leftCol.prepend(this.measureTool.el);
    setTimeout(() => this.learn.update());
    this.setPickMode(["face", "edge"], (p) => this.measureTool?.add(p));
    this.learn.setNow("measure", "検査：計測");
    this.setHint(icon("square_foot"), h("span", {}, this.mode === "assembly" ? "測りたい部品の面・エッジをクリック（2つ選ぶと、部品どうしの距離・角度）" : "測りたい面・エッジをクリック（2つ選ぶと間の距離）"));
    this.renderRibbon();
  }
  /** 計測・色・印刷チェックのパネルを閉じる（ほかのことを始めるとき） */
  closeSideTools() {
    if (this.measureTool) this.closeMeasure();
    if (this.paintTool) this.closePaint();
    if (this.printTool) this.closePrintCheck();
  }

  // ======================= 色（外観） =======================
  togglePaint() {
    if (this.paintTool) return this.closePaint();
    if (this.cmd) this.cmd.cancel();
    if (this.mode !== "model") return;
    this.closeSideTools();
    this.paintTool = new PaintPanel({
      appearance: () => store.doc.appearance,
      commit: (label, ap) =>
        store.commit(label, (d) => {
          if (ap) d.appearance = ap;
          else delete d.appearance;
        }),
      onClose: () => this.closePaint(),
      openTerm: (id) => this.learn.openTerm(id),
    });
    this.leftCol.prepend(this.paintTool.el);
    this.setPickMode(["face"], (p) => this.paintTool?.paint(p));
    this.learn.setNow("appearance", "色（外観）");
    this.setHint(icon("palette"), h("span", {}, "色を選んでから、塗りたい面をクリック（同じ色でもう一度クリックすると外す）"));
    this.renderRibbon();
  }
  closePaint() {
    this.paintTool?.el.remove();
    this.paintTool = null;
    this.setPickMode([], null);
    this.vp.clearSelection();
    this.renderRibbon();
    this.renderHint();
  }

  // ======================= 印刷チェック =======================
  togglePrintCheck() {
    if (this.printTool) return this.closePrintCheck();
    if (this.cmd) this.cmd.cancel();
    if (this.mode !== "model") return;
    this.closeSideTools();
    this.printTool = new PrintCheckPanel({ vp: this.vp, onClose: () => this.closePrintCheck(), openTerm: (id) => this.learn.openTerm(id), zUp: () => this.prefs.printZUp });
    this.leftCol.prepend(this.printTool.el);
    this.learn.setNow("overhang", "検査：印刷チェック");
    this.renderRibbon();
  }
  closePrintCheck() {
    this.printTool?.dispose();
    this.printTool?.el.remove();
    this.printTool = null;
    this.renderRibbon();
  }

  closeMeasure() {
    this.measureTool?.el.remove();
    this.measureTool = null;
    this.setPickMode([], null);
    this.vp.clearSelection();
    this.renderRibbon();
    this.renderHint();
  }

  // ======================= 断面表示 =======================
  toggleSection() {
    if (this.sectionTool) return this.closeSection();
    const panel = new SectionPanel({
      vp: this.vp,
      onClose: () => this.closeSection(),
      openTerm: (id) => this.learn.openTerm(id),
      pickPlane: (cb) => {
        // いまの選択モードを覚えておき、1 つ選んだら戻す
        const prev = { kinds: this.pickKinds, handler: this.pickHandler };
        this.setPickMode(["face", "plane"], (p) => {
          if (p.kind === "face" && !this.vp.worldNormal(p)) return snackbar("曲面では切れません。平らな面か基準面を選んでください。", { kind: "warn" });
          this.setPickMode(prev.kinds, prev.handler);
          cb(p);
          this.renderHint();
        });
        this.setHint(icon("splitscreen_left"), h("span", {}, "切る位置にする平らな面か基準面をクリック"));
      },
    });
    this.sectionTool = panel;
    if (this.mode === "assembly" && this.asm) this.asm.pane.prepend(panel.el);
    else this.leftCol.prepend(panel.el);
    this.learn.setNow("section-view-3d", "表示：断面表示");
    this.renderRibbon();
  }
  closeSection() {
    this.sectionTool?.el.remove();
    this.sectionTool = null;
    this.vp.setSection(null);
    this.renderRibbon();
  }

  async openDrawing() {
    this.busy.classList.add("on");
    try {
      const dr = await this.kernel.drawing(store.doc);
      if (!dr) return snackbar("図面にするボディがありません。", { kind: "warn" });
      this.learn.setNow("drawing", "図面");
      this.drawingOpened = true;
      this.learn.update();
      const doc = structuredClone(store.doc);
      openDrawingViewer(dr, store.doc.name, (id) => this.learn.openTerm(id), () => {}, (section) => {
        if (section) this.learn.setNow("section-view", "図面：断面図");
        return this.kernel.drawing(doc, section ?? undefined);
      });
    } catch (e) {
      snackbar(`図面を作れませんでした：${(e as Error).message}`, { kind: "warn" });
    } finally {
      this.busy.classList.remove("on");
    }
  }

  private async massDialog() {
    const mp = await this.kernel.mass(store.doc);
    if (!mp) return snackbar("ボディがありません。", { kind: "warn" });
    const v = mp.volume;
    // 材料はパーツに保存する（アセンブリの重さ・重心でも、この材料が使われる）
    const massCell = h("td", { "data-mass": "part" });
    const noteCell = h("p", { class: "hint-text" });
    const show = (id: string) => {
      const m = materialOf(id);
      massCell.textContent = `${fmtMass(massOf(v, id))}（密度 ${m.density} g/cm³）`;
      noteCell.textContent = `${m.name}：${m.note}`;
    };
    const cur = store.doc.material ?? DEFAULT_MATERIAL;
    const sel = h("select", { "aria-label": "材料", "data-mass": "material" }, MATERIALS.map((m) => h("option", { value: m.id, ...(m.id === cur ? { selected: "" } : {}) }, m.name)));
    sel.addEventListener("change", () => {
      const id = (sel as HTMLSelectElement).value;
      show(id);
      store.commit(`材料：${materialOf(id).name}`, (d) => (d.material = id));
    });
    show(cur);
    dialog([
      h("h2", {}, "質量特性"),
      h("div", { class: "field" }, h("label", {}, "材料"), sel),
      noteCell,
      h(
        "table",
        { class: "kbd-table" },
        h("tr", {}, h("td", {}, "質量"), massCell),
        h("tr", {}, h("td", {}, "体積"), h("td", {}, `${fmtNum(v)} mm³（${fmtNum(v / 1000)} cm³）`)),
        h("tr", {}, h("td", {}, "表面積"), h("td", {}, `${fmtNum(mp.area)} mm²`)),
        h("tr", {}, h("td", {}, "重心 (X, Y, Z)"), h("td", {}, mp.center.map((c) => fmtNum(c)).join(", ") + " mm")),
      ),
      h("p", { style: { fontSize: "12.5px", color: "var(--md-sys-color-on-surface-variant)" } }, "重心は、部品をその1点で支えるとつり合う点です。重心が回転軸からずれていると、回転時に振動の原因になります。選んだ材料はパーツに保存され、アセンブリの「重さ・重心」でも使われます。"),
      h("button", { class: "btn text small", style: { marginLeft: "-12px" }, onclick: () => this.learn.openTerm("mass-properties") }, icon("menu_book"), "質量特性とは？"),
    ]);
  }

  // ======================= ファイル =======================
  /** 開いているファイル（上書き保存先）。未保存・非対応ブラウザなら null */
  fileHandle: Handle | null = null;
  /** 開いているファイルの「最近使ったファイル」id（アセンブリの参照に使う） */
  fileRecentId: string | null = null;
  private setFile(handle: Handle | null, recentId: string | null) {
    this.fileHandle = handle;
    this.fileRecentId = handle ? recentId : null;
    if (recentId) localStorage.setItem("currentFile", recentId);
    else localStorage.removeItem("currentFile");
  }
  /** 保存していない変更があれば確認する。続けてよければ true */
  private async confirmDiscard(title: string, okLabel: string) {
    if (!store.dirty || !store.doc.features.length) return true;
    return confirmDialog(title, `「${store.doc.name}」には保存していない変更があります。閉じると変更は失われます（元に戻すこともできません）。`, okLabel, true);
  }
  updateTitle() {
    document.title = `${store.dirty ? "● " : ""}${store.doc.name} - カタチラボ`;
    setWindowTitle(document.title);
    localStorage.setItem("autosaveDirty", store.dirty ? "1" : "0");
    if (!this.docName) return;
    this.renderTabs();
    this.dirtyChip.hidden = !store.dirty;
    this.docName.title = this.fileHandle ? `ファイル：${this.fileHandle.name}${store.dirty ? "（保存していない変更あり）" : ""}` : store.dirty ? "まだファイルに保存していません" : "";
  }
  private markSaved() {
    store.dirty = false;
    this.updateTitle();
  }

  private async newDoc() {
    if (this.mode === "assembly") this.exitAssembly();
    if (this.mode === "sketch") this.exitSketch(true);
    if (!this.isBlankTab()) return this.newTab();
    this.setFile(null, null);
    store.load(newDocument());
    this.vp.setView("iso");
  }

  // ======================= タブ（複数のパーツを開く） =======================
  /** いまのタブが、何もしていない新しいパーツか（それなら、開くファイルをこのタブに読み込む） */
  private isBlankTab() {
    return !store.doc.features.length && !store.dirty && !this.fileHandle;
  }
  private tab(id: string) {
    return this.tabs.find((t) => t.id === id)!;
  }
  /** いまのタブの状態を預ける */
  private stashActive() {
    const cur = this.tab(this.activeTab);
    if (this.cmd) this.cmd.cancel();
    if (this.mode === "sketch") this.exitSketch(true);
    if (this.playback?.active) this.playback.close();
    Object.assign(cur, { snap: store.snapshot(), handle: this.fileHandle, recentId: this.fileRecentId, cam: this.vp.cameraState(), name: store.doc.name });
  }
  /** タブを切り替える（save=false：いまのタブは預けずに捨てる。閉じるとき） */
  switchTab(id: string, save = true) {
    if (id === this.activeTab && save) return;
    if (this.mode === "assembly") this.exitAssembly();
    if (save) this.stashActive();
    const next = this.tab(id);
    this.activeTab = id;
    this.treeSel = null;
    this.vp.clearSelection();
    this.setFile(next.handle, next.recentId);
    const cam = next.cam;
    if (next.snap) store.restore(next.snap);
    next.snap = undefined;
    if (cam) this.vp.setCameraState(cam);
    else this.fitAfterBuild = true;
    this.renderTabs(true);
    this.saveTabs();
  }
  /** 新しいタブを開いて、空のパーツにする */
  newTab() {
    if (this.mode === "assembly") this.exitAssembly();
    this.stashActive();
    const id = uid("t");
    this.tabs.splice(this.tabs.findIndex((t) => t.id === this.activeTab) + 1, 0, { id, handle: null, recentId: null, name: "" });
    this.activeTab = id;
    this.treeSel = null;
    this.vp.clearSelection();
    this.setFile(null, null);
    store.load(newDocument());
    this.vp.setView("iso");
    this.renderTabs(true);
    this.saveTabs();
  }
  /** タブを閉じる（保存していない変更があれば確認） */
  async closeTab(id: string) {
    const t = this.tab(id);
    const active = id === this.activeTab;
    const dirty = active ? store.dirty && store.doc.features.length > 0 : !!(t.snap?.dirty && t.snap.doc.features.length);
    const name = active ? store.doc.name : (t.snap?.doc.name ?? t.name);
    if (dirty && !(await confirmDialog("タブを閉じる", `「${name}」には保存していない変更があります。閉じると変更は失われます（元に戻すこともできません）。`, "閉じる", true))) return;
    if (this.tabs.length === 1) {
      if (this.mode === "sketch") this.exitSketch(false);
      this.setFile(null, null);
      store.load(newDocument());
      this.vp.setView("iso");
      return this.renderTabs(true);
    }
    const i = this.tabs.indexOf(t);
    this.tabs.splice(i, 1);
    if (active) {
      if (this.cmd) this.cmd.cancel();
      if (this.mode === "sketch") this.exitSketch(false);
      this.switchTab(this.tabs[Math.min(i, this.tabs.length - 1)].id, false);
    } else {
      this.renderTabs(true);
      this.saveTabs();
    }
  }
  /** ファイル（やサンプル）を開くとき：いまのタブが空ならそこへ、そうでなければ新しいタブへ。すでに開いていれば、そのタブへ切り替えて false */
  private tabForOpen(recentId: string | null): boolean {
    if (recentId) {
      const t = this.tabs.find((x) => x.id !== this.activeTab && x.recentId === recentId);
      if (t) {
        this.switchTab(t.id);
        snackbar(`「${t.name || store.doc.name}」はもう開いています。そのタブに切り替えました。`);
        return false;
      }
    }
    if (!this.isBlankTab()) this.newTab();
    return true;
  }

  /** アセンブリのタブを出すか（アセンブリ画面にいる・部品が入っている・ファイルから開いた） */
  private asmTabOpen() {
    return !!this.asm && (this.mode === "assembly" || this.asm.asm.components.length > 0 || !!this.asm.fileHandle);
  }
  /** アセンブリのタブを閉じる（保存していない変更があれば確認） */
  private async closeAsmTab() {
    if (!this.asm) return;
    if (this.asm.dirty && this.asm.asm.components.length && !(await confirmDialog("アセンブリを閉じる", `「${this.asm.asm.name}」には保存していない変更があります。閉じると変更は失われます。`, "閉じる", true))) return;
    if (this.mode === "assembly") this.exitAssembly();
    await this.asm.reset();
    this.renderTabs(true);
  }

  private renderTabs(force = false) {
    if (!this.docName) return;
    const inAsm = this.mode === "assembly";
    const asmOpen = this.asmTabOpen();
    const sig = JSON.stringify([
      this.activeTab,
      inAsm,
      asmOpen ? [this.asm!.asm.name, this.asm!.dirty] : null,
      this.tabs.map((t) => [t.id, t.id === this.activeTab ? store.doc.name : t.name, t.id === this.activeTab ? store.dirty : !!t.snap?.dirty]),
    ]);
    if (!force && sig === this.tabSig) return;
    this.tabSig = sig;
    const many = this.tabs.length > 1;
    const close = (t: { id: string }, name: string) =>
      tip(h("button", { class: "icon-btn small tab-close", "aria-label": `「${name}」のタブを閉じる`, onclick: (e: MouseEvent) => (e.stopPropagation(), void this.closeTab(t.id)) }, icon("close")), { title: "タブを閉じる" });
    const els: HTMLElement[] = this.tabs.map((t) => {
      // アセンブリ画面にいるときは、パーツのタブはどれも「切り替え先」（いまのパーツのタブを押すと、アセンブリからそのパーツに戻る）
      if (t.id === this.activeTab && !inAsm) return h("div", { class: `doc-tab active${many ? " many" : ""}`, role: "tab", "aria-selected": "true", "data-tab": t.id }, this.docName, many ? close(t, store.doc.name) : null);
      const cur = t.id === this.activeTab;
      const name = cur ? store.doc.name : (t.snap?.doc.name ?? t.name ?? "無題");
      const dirty = cur ? store.dirty : !!t.snap?.dirty;
      const handle = cur ? this.fileHandle : t.handle;
      const go = () => {
        if (cur) {
          this.exitAssembly();
          this.renderTabs(true);
        } else this.switchTab(t.id);
      };
      return tip(
        h("button", { class: "doc-tab", role: "tab", "aria-selected": "false", "data-tab": t.id, onclick: go, onauxclick: (e: MouseEvent) => e.button === 1 && void this.closeTab(t.id) }, dirty ? h("span", { class: "dot", "aria-label": "未保存" }, "●") : null, h("span", { class: "t" }, name), close(t, name)),
        { title: name, text: `${handle ? `ファイル：${handle.name}` : "まだファイルに保存していません"}${dirty ? "（保存していない変更あり）" : ""}。クリックでこのパーツに切り替えます。` },
      );
    });
    if (asmOpen) {
      const a = this.asm!;
      const name = a.asm.name || "アセンブリ";
      const closeA = tip(h("button", { class: "icon-btn small tab-close", "aria-label": `アセンブリ「${name}」を閉じる`, onclick: (e: MouseEvent) => (e.stopPropagation(), void this.closeAsmTab()) }, icon("close")), { title: "アセンブリを閉じる" });
      const body = [a.dirty ? h("span", { class: "dot", "aria-label": "未保存" }, "●") : null, icon("widgets"), h("span", { class: "t" }, name), closeA];
      els.push(
        inAsm
          ? h("div", { class: "doc-tab active asm many", role: "tab", "aria-selected": "true", "data-tab": "assembly" }, ...body)
          : tip(h("button", { class: "doc-tab asm", role: "tab", "aria-selected": "false", "data-tab": "assembly", onclick: () => void this.enterAssembly() }, ...body), {
              title: name,
              text: `アセンブリ${a.fileHandle ? `（ファイル：${a.fileHandle.name}）` : ""}。クリックでアセンブリ画面に戻ります。`,
            }),
      );
    }
    const add = tip(h("button", { class: "icon-btn small doc-tab-add", "aria-label": "新しいタブ", "data-cmd": "new-tab", onclick: () => this.newTab() }, icon("add")), { title: "新しいタブ（新規パーツ）", text: "いまのパーツは閉じずに、新しいタブで新規パーツを作ります。" });
    this.tabStrip.replaceChildren(...els, add);
  }

  /** ほかのタブのパーツも自動保存しておく（ブラウザを閉じても、次に開いたときに戻せる） */
  private saveTabs() {
    try {
      const list = this.tabs.map((t) => (t.id === this.activeTab ? { active: true, recentId: this.fileRecentId } : { doc: t.snap?.doc, dirty: !!t.snap?.dirty, recentId: t.recentId, cam: t.cam }));
      if (list.length > 1) localStorage.setItem("autosaveTabs", JSON.stringify(list));
      else localStorage.removeItem("autosaveTabs");
    } catch {
      /* 入りきらないときは、いまのタブだけ（autosave）を残す */
    }
  }
  private async restoreTabs() {
    try {
      const list = JSON.parse(localStorage.getItem("autosaveTabs") ?? "null");
      if (!Array.isArray(list) || list.length < 2) return;
      const tabs: typeof this.tabs = [];
      for (const it of list) {
        if (it?.active) {
          tabs.push({ ...this.tab(this.activeTab) });
          continue;
        }
        if (it?.doc?.version !== 1 || !Array.isArray(it.doc.features)) continue;
        const e = it.recentId ? await recentById(it.recentId) : null;
        tabs.push({ id: uid("t"), snap: { doc: it.doc, rollback: null, undo: [], redo: [], dirty: !!it.dirty }, handle: e?.handle ?? null, recentId: e ? e.id : null, cam: it.cam, name: it.doc.name });
      }
      if (tabs.length > 1 && tabs.some((t) => t.id === this.activeTab)) this.tabs = tabs;
    } catch {
      /* 戻せなければ、いまのタブだけ */
    }
    this.renderTabs(true);
  }

  private docJSON() {
    return JSON.stringify(store.doc, null, 2);
  }

  // ======================= ファイルの変更の見張り・再構築 =======================
  /** ファイルごとに、最後に見た中身（ほかのアプリが書き換えたかを見分ける） */
  private fileSeen = new WeakMap<object, string>();
  private watching = false;
  /** 開いているファイルを 1.5 秒ごとに読み、ほかのアプリ（AI・エディターなど）が書き換えていたら読み直す */
  private startFileWatch() {
    window.setInterval(() => void this.checkFileChanged(), 1500);
  }
  async checkFileChanged() {
    const fh = this.fileHandle;
    if (!fh || this.watching || document.hidden || this.mode !== "model" || this.cmd || this.playback?.active) return;
    this.watching = true;
    try {
      if (!(await hasPermission(fh, "read"))) return;
      let text: string;
      try {
        text = await (await readHandle(fh)).text();
      } catch {
        return; // 消された・動かされた（何もしない）
      }
      if (fh !== this.fileHandle) return;
      const prev = this.fileSeen.get(fh);
      if (prev === text) return;
      this.fileSeen.set(fh, text);
      let d: CadDocument;
      try {
        d = JSON.parse(text);
      } catch {
        return; // 書いている途中など
      }
      if (d.version !== 1 || !Array.isArray(d.features)) return;
      linkSketchPlanes(d);
      if (sameDoc(d, store.doc)) return;
      // 初めて見たときに、保存していない変更があるのはふつう（ファイルとちがうのは当たり前）
      if (prev === undefined && store.dirty) return;
      if (!store.dirty) return this.reloadFromFile(d, fh.name, true);
      snackbar(`「${fh.name}」が、ほかのアプリ（AI など）で書き換えられました。いまの画面には、保存していない変更があります。`, {
        kind: "warn",
        ms: 15000,
        action: { label: "ファイルを読み直す", run: () => this.reloadFromFile(d, fh.name, false) },
      });
    } finally {
      this.watching = false;
    }
  }
  /** ファイルの中身に置き換える（元に戻すで、前の状態に戻せる） */
  private reloadFromFile(d: CadDocument, name: string, auto: boolean) {
    if (this.mode === "sketch") this.exitSketch(true);
    this.cmd?.cancel();
    store.rollback = null;
    store.commit(`ファイルを読み直す：${name}`, (doc) => {
      for (const k of Object.keys(doc)) delete (doc as unknown as Record<string, unknown>)[k];
      Object.assign(doc, structuredClone(d));
    });
    this.markSaved();
    snackbar(auto ? `「${name}」がほかのアプリ（AI など）で書き換えられたので、読み直しました。` : `「${name}」を読み直しました。`, { action: { label: "元に戻す", run: () => this.undo() } });
  }
  /** ファイルから読み直す（メニュー） */
  async reloadFile() {
    const fh = this.fileHandle;
    if (!fh) return snackbar("ファイルに保存していないので、読み直せません。", { kind: "warn" });
    if (this.mode === "assembly") return;
    try {
      const text = await (await readHandle(fh)).text();
      const d = JSON.parse(text) as CadDocument;
      if (d.version !== 1 || !Array.isArray(d.features)) throw new Error("カタチラボのパーツファイルではありません");
      if (store.dirty && store.doc.features.length && !(await confirmDialog("ファイルから読み直す", `「${store.doc.name}」の保存していない変更は消えます（読み直したあと、元に戻すで戻せます）。`, "読み直す", true))) return;
      this.fileSeen.set(fh, text);
      linkSketchPlanes(d);
      this.reloadFromFile(d, fh.name, false);
    } catch (e) {
      snackbar(`読み直せませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }
  /** 再構築：履歴を先頭から計算し直して、3D 画面を描き直す */
  async forceRebuild() {
    if (this.mode === "assembly") return;
    this.shapeKey = "";
    const res = await this.rebuild();
    if (res) snackbar(`再構築しました（${res.ms.toFixed(0)} ms）。`);
  }

  /** 上書き保存（初回は保存先を選ぶ） */
  async saveFile() {
    if (this.mode === "sketch") return snackbar("スケッチを終了してから保存してください（Ctrl+Enter）。", { kind: "warn" });
    if (!this.fileHandle) return this.saveFileAs();
    try {
      this.fileSeen.set(this.fileHandle, this.docJSON());
      await writeTo(this.fileHandle, this.docJSON());
      const id = await rememberFile(this.fileHandle, "part");
      this.setFile(this.fileHandle, id);
      this.markSaved();
      this.thumbNow(id);
      snackbar(`上書き保存しました：${this.fileHandle.name}`);
    } catch (e) {
      snackbar(`保存できませんでした：${(e as Error).message}。「名前を付けて保存」を試してください。`, { kind: "warn" });
    }
  }

  async saveFileAs() {
    if (this.mode === "sketch") return snackbar("スケッチを終了してから保存してください（Ctrl+Enter）。", { kind: "warn" });
    try {
      const r = await saveAs("part", store.doc.name, this.docJSON());
      if (!r) return;
      const id = r.handle ? await rememberFile(r.handle, "part") : null;
      this.setFile(r.handle, id);
      this.markSaved();
      this.thumbNow(id);
      snackbar(r.handle ? `保存しました：${r.name}` : `保存しました（ダウンロードフォルダ：${r.name}）。このブラウザでは上書き保存ができないため、毎回新しいファイルになります。`);
    } catch (e) {
      snackbar(`保存できませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  private loadPart(text: string, handle: Handle | null, recentId: string | null) {
    const doc = JSON.parse(text) as CadDocument;
    if (doc.version !== 1 || !Array.isArray(doc.features)) throw new Error("カタチラボのパーツファイルではありません");
    if (this.mode === "sketch") this.exitSketch(true);
    if (!this.tabForOpen(recentId)) return;
    this.fitAfterBuild = true;
    this.setFile(handle, recentId);
    store.load(doc);
    // 開いたファイルの絵を、形ができたころに撮っておく（ホームの「最近のファイル」用）
    if (recentId) setTimeout(() => this.fileRecentId === recentId && this.thumbNow(recentId), 2500);
  }

  /** いまの 3D 画面を、ファイルの絵として覚える */
  private thumbNow(id: string | null) {
    if (!id || this.mode !== "model" || !store.doc.features.length) return;
    const url = this.vp.thumbnail();
    if (url) saveThumb(id, url);
  }

  // ======================= ホーム =======================
  readonly home = new Home({
    newPart: () => {
      if (this.mode === "assembly") this.exitAssembly();
      void this.newDoc();
    },
    newAssembly: () => void (async () => {
      await this.enterAssembly();
      if (this.asm && this.asm.asm.components.length) {
        if (this.asm.dirty && !(await confirmDialog("新しいアセンブリ", "いまのアセンブリに保存していない変更があります。閉じて新しく作りますか？", "新しく作る", true))) return;
        await this.asm.reset();
      }
      this.asm?.renderLibrary(asmSamples);
      if (this.asm) this.showLeftPane(this.asm.library);
    })(),
    openFile: () => {
      if (this.mode === "assembly") this.exitAssembly();
      void this.openFile();
    },
    openRecent: (e) => void (async () => {
      if (e.kind === "assembly") {
        const file = await readRecent(e);
        if (!file) return snackbar(`「${e.name}」を開けませんでした。移動・削除されたか、アクセスが許可されませんでした。`, { kind: "warn" });
        await this.enterAssembly();
        await this.asm?.openAssembly({ file, handle: e.handle });
        return;
      }
      if (this.mode === "assembly") this.exitAssembly();
      await this.openRecent(e);
    })(),
    loadSample: () => {
      if (this.mode === "assembly") this.exitAssembly();
      this.loadSample();
    },
    startTutorial: (id) => {
      if (this.mode === "assembly") this.exitAssembly();
      this.learn.startTutorial(id);
    },
    startExercise: (id) => {
      if (this.mode === "assembly") this.exitAssembly();
      this.learn.startExercise(id);
    },
    openGlossary: () => this.learn.show("glossary"),
    current: () =>
      this.mode === "assembly" && this.asm
        ? { name: this.asm.asm.name ?? "アセンブリ", kind: "assembly" as const, features: this.asm.asm.components.length }
        : { name: store.doc.name, kind: "part" as const, features: store.doc.features.length },
  });

  async openFile() {
    try {
      const r = await openPicker(["part"]);
      if (!r) return;
      const id = r.handle ? await rememberFile(r.handle, "part") : null;
      this.loadPart(await r.file.text(), r.handle, id);
    } catch (e) {
      snackbar(`開けませんでした：${(e as Error).message}`, { kind: "warn" });
    }
  }

  private async openRecent(e: RecentEntry) {
    const file = await readRecent(e);
    if (!file) {
      await forgetFile(e.id);
      return snackbar(`「${e.name}」を開けませんでした。移動・削除されたか、アクセスが許可されませんでした。一覧から外しました。`, { kind: "warn" });
    }
    try {
      this.loadPart(await file.text(), e.handle, e.id);
      await rememberFile(e.handle, "part");
    } catch (err) {
      snackbar(`開けませんでした：${(err as Error).message}`, { kind: "warn" });
    }
  }

  /** STEP / STL を読み込んで、インポートフィーチャーとして追加する */
  async importStep(file?: File) {
    if (this.mode === "sketch") this.exitSketch(true);
    let f = file;
    if (!f) {
      const r = await openPicker(["step", "stl"]).catch(() => null);
      if (!r) return;
      f = r.file;
    }
    const isStl = /\.stl$/i.test(f.name);
    let data: string;
    if (isStl) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const { stlTriangleCount, STL_MAX_TRIANGLES } = await import("../kernel/stlinfo");
      const n = stlTriangleCount(bytes);
      if (!n) return snackbar(`「${f.name}」に三角形が見つかりませんでした。STL ファイルではないか、壊れている可能性があります。`, { kind: "warn" });
      if (n > STL_MAX_TRIANGLES) return snackbar(`「${f.name}」は三角形が多すぎます（${n.toLocaleString()} 個、上限 ${STL_MAX_TRIANGLES.toLocaleString()} 個）。3D プリンタ用ソフトなどで間引いてから読み込んでください。`, { kind: "warn" });
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      data = btoa(bin);
    } else {
      data = await f.text();
      if (!/ISO-10303-21/.test(data.slice(0, 2000))) return snackbar(`「${f.name}」は STEP ファイルではないようです（先頭に ISO-10303-21 がありません）。`, { kind: "warn" });
    }
    const id = uid("f");
    const name = f.name.replace(/\.(step|stp|stl)$/i, "");
    const first = !store.doc.features.length;
    store.commit(`インポート：${f.name}`, (d) => {
      d.features.splice(store.insertIndex(), 0, { id, type: "import", name, format: isStl ? "stl" : "step", fileName: f!.name, data, op: this.hasBody() ? "join" : "new" });
      if (first && d.name === "無題のパーツ") d.name = name;
    });
    this.fitAfterBuild = true;
    // 形状計算が終わるまで待ってから結果を知らせる（STL は少し時間がかかる）
    for (let i = 0; i < 120 && !this.lastStatus.has(id); i++) await new Promise((r) => setTimeout(r, 250));
    const st = this.lastStatus.get(id);
    const fmt = isStl ? "stl" : "step";
    if (st && !st.ok) snackbar(`${f.name}：${st.message}`, { kind: "warn" });
    else
      snackbar(
        isStl
          ? `「${f.name}」を読み込みました。STL は三角形の集まりなので、平らな部分は 1 枚の面にまとめています。穴あけやカットなど、ほかのフィーチャーと組み合わせられます。`
          : `「${f.name}」を読み込みました。履歴のない形状として、ツリーに「インポート」で入っています。`,
        { action: { label: `${fmt.toUpperCase()} とは？`, run: () => this.learn.openTerm(fmt) } },
      );
  }

  /**
   * DXF の書き出し（レーザー加工機などで板を切り出す用）。
   * 平らな面を選んでいれば、その面の輪郭（外形と穴）。スケッチを選んでいれば、そのスケッチ（作図線は除く）
   */
  async exportDxf(target?: { face: FaceInfo } | { sketchId: string }) {
    if (!target) {
      const sel = this.vp.selection[0];
      const tf = this.treeSel ? store.feature(this.treeSel) : null;
      if (sel?.kind === "face" && sel.face.normal) target = { face: sel.face };
      else if (tf?.type === "sketch") target = { sketchId: tf.id };
      else if (store.sketches().length === 1 && !this.hasBody()) target = { sketchId: store.sketches()[0].id };
      else
        return snackbar("DXF にしたい「平らな面」を 3D 画面でクリックするか、ツリーで「スケッチ」を選んでから、もう一度選んでください。", { kind: "warn", action: { label: "DXF とは？", run: () => this.learn.openTerm("dxf") } });
    }
    let ents: DxfEnt[] | null;
    let label: string;
    if ("face" in target) {
      if (!target.face.normal) return snackbar("曲面は DXF にできません。平らな面を選んでください。", { kind: "warn" });
      const plane = planeFromFace(target.face);
      this.busy.classList.add("on");
      try {
        ents = await this.kernel.outline(store.doc, { center: target.face.center, normal: target.face.normal }, plane);
      } finally {
        this.busy.classList.remove("on");
      }
      label = "面";
    } else {
      const sf = store.feature<SketchFeature>(target.sketchId);
      if (!sf) return;
      ents = sketchToDxf(sf.sketch);
      label = sf.name;
    }
    if (!ents?.length) return snackbar("DXF に書き出す線がありません（作図線だけのスケッチは書き出せません）。", { kind: "warn" });
    const size = dxfBounds(ents);
    const r = await saveAs("dxf", `${store.doc.name}-${label}`, toDxf(ents));
    if (!r) return;
    this.learn.setNow("dxf", "ファイル：DXF");
    snackbar(`DXF を書き出しました（${size ? `${fmtNum(size.w)} × ${fmtNum(size.h)} mm、` : ""}線 ${ents.length} 本）。レーザー加工機のソフトで、単位が mm になっているか確かめてください。`, { action: { label: "DXF とは？", run: () => this.learn.openTerm("dxf") } });
  }

  /** 板金の展開図：曲げる前の平らな形を表示して、DXF で保存する */
  async flatPatternDialog() {
    let bendLines = false;
    this.busy.classList.add("on");
    let res: Awaited<ReturnType<KernelClient["flat"]>>;
    try {
      res = await this.kernel.flat(store.doc, false);
    } catch (e) {
      return snackbar(`展開図を作れませんでした：${(e as Error).message}`, { kind: "warn" });
    } finally {
      this.busy.classList.remove("on");
    }
    if (!res) return snackbar("展開図にする板金がありません。押し出しで板を作り、「フランジ」で縁を曲げてから使います。", { kind: "warn", action: { label: "板金とは？", run: () => this.learn.openTerm("sheet-metal") } });
    const size = dxfBounds(res.ents)!;
    const ba = res.bendAllowance.map((v) => fmtNum(v)).join("、");
    const svgBox = h("div", { class: "flat-svg", "data-flat": "svg" });
    const draw = (ents: DxfEnt[]) => svgBox.replaceChildren(dxfSvg(ents));
    draw(res.ents);
    let ents = res.ents;
    dialog(
      [
        h("h2", {}, icon("unfold_more_double"), " 展開図"),
        h("p", { class: "hint-text" }, `曲げる前の平らな板の形です。大きさ ${fmtNum(size.w)} × ${fmtNum(size.h)} mm、曲げ ${res.bendAllowance.length} か所（曲げ代 ${ba} mm）。`),
        svgBox,
        switchRow("曲げ線を入れる（BEND という別の画層。加工機で切らないよう注意）", false, async (v) => {
          bendLines = v;
          const r2 = await this.kernel.flat(store.doc, v).catch(() => null);
          if (r2) ((ents = r2.ents), draw(ents));
        }),
        h("button", { class: "btn text small", style: { marginLeft: "-12px" }, onclick: () => this.learn.openTerm("bend-allowance") }, icon("menu_book"), "曲げ代と K 係数とは？"),
      ],
      [
        { label: "閉じる", kind: "text" },
        {
          label: "DXF で保存",
          kind: "filled",
          run: () => {
            void saveAs("dxf", `${store.doc.name}-展開図`, toDxf(ents)).then((r) => r && snackbar(`展開図を DXF で保存しました（${fmtNum(size.w)} × ${fmtNum(size.h)} mm${bendLines ? "、曲げ線は BEND 画層" : ""}）。`));
            return false;
          },
        },
      ],
    );
    this.learn.setNow("flat-pattern", "板金：展開図");
  }

  /** DXF・SVG を、編集中のスケッチに読み込む */
  async import2d() {
    if (this.mode !== "sketch") return;
    const r = await openPicker(["dxf", "svg"]);
    if (!r) return;
    const text = await r.file.text();
    let res: Import2D;
    try {
      res = /\.svg$/i.test(r.file.name) || /^\s*<(\?xml|svg)/i.test(text) ? parseSvg(text) : parseDxf(text);
    } catch (e) {
      return snackbar(`読み込めませんでした：${(e as Error).message}`, { kind: "warn" });
    }
    if (!res.shapes.length) return snackbar("線・円などの図形が見つかりませんでした。", { kind: "warn" });
    const b = shapesBounds(res.shapes)!;
    let mult = 1;
    let place: "keep" | "corner" | "center" = "corner";
    const info = h("p", { class: "hint-text", "data-imp": "info" });
    const showInfo = () => {
      const k = res.unitScale * mult;
      info.textContent = `図形 ${res.shapes.length} 個、大きさ ${fmtNum((b.x1 - b.x0) * k)} × ${fmtNum((b.y1 - b.y0) * k)} mm（単位：${res.unitName}）。${Object.keys(res.skipped).length ? `読み込めないもの：${Object.entries(res.skipped).map(([k2, v]) => `${k2} ${v} 個`).join("、")}` : ""}`;
    };
    showInfo();
    const scaleIn = h("input", { type: "text", inputmode: "decimal", value: "1", "aria-label": "倍率", "data-imp": "scale" });
    scaleIn.addEventListener("keydown", (e) => e.stopPropagation());
    scaleIn.addEventListener("input", () => {
      const v = evalExpr((scaleIn as HTMLInputElement).value);
      if (v && v > 0) ((mult = v), showInfo());
    });
    dialog(
      [
        h("h2", {}, icon("upload_file"), " DXF・SVG の読み込み"),
        h("p", {}, r.file.name),
        info,
        h("div", { class: "field" }, h("label", {}, "倍率（大きさを何倍にするか）"), scaleIn),
        h("div", { class: "field-label" }, "置く位置"),
        segmented<"keep" | "corner" | "center">(
          [
            { value: "corner", label: "左下を原点に" },
            { value: "center", label: "中心を原点に" },
            { value: "keep", label: "ファイルのまま" },
          ],
          place,
          (v) => (place = v),
        ),
        h("p", { class: "hint-text" }, "曲線（ベジェ・スプライン）は、短い線の集まりとして読み込みます。読み込んだ線には拘束が付かないので、必要なら寸法や拘束を付けてください。"),
      ],
      [
        { label: "キャンセル", kind: "text" },
        {
          label: "読み込む",
          kind: "filled",
          run: () => {
            const k = res.unitScale * mult;
            const dx = place === "keep" ? 0 : place === "corner" ? -b.x0 * k : (-(b.x0 + b.x1) / 2) * k;
            const dy = place === "keep" ? 0 : place === "corner" ? -b.y0 * k : (-(b.y0 + b.y1) / 2) * k;
            const n = this.editor.importShapes(res.shapes, k, dx, dy, `${r.file.name} を読み込み`);
            snackbar(`${n} 本の線・円などを読み込みました。`);
            this.vp.normalTo(this.editor.feature.plane, this.sketchWorldPoints({ ...this.editor.feature, sketch: this.editor.sk }));
          },
        },
      ],
    );
  }

  // ======================= 数式曲線 =======================
  /** 数式曲線のダイアログ。editId があれば、その曲線の式を変える */
  eqCurveDialog(editId?: string) {
    if (this.mode !== "sketch") return;
    const ed = this.editor;
    const old = editId ? ed.sk.entities.find((e) => e.id === editId) : undefined;
    const eq: EqCurve = old?.type === "spline" && old.eq ? { ...old.eq } : { mode: "xy", x: "t", y: "10*sin(x*12)", t0: "0", t1: "60", n: 41 };
    const lookup = variableLookup(store.doc);
    const body = h("div", { class: "eqc" });
    const preview = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    preview.setAttribute("class", "eqc-preview");
    preview.setAttribute("data-eqc", "preview");
    const msg = h("div", { class: "eqc-msg", "data-eqc": "msg" });
    let pts: [number, number][] | null = null;
    const update = () => {
      try {
        pts = sampleEqCurve(eq, lookup);
        msg.className = "eqc-msg";
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const x0 = Math.min(...xs, 0), x1 = Math.max(...xs, 0), y0 = Math.min(...ys, 0), y1 = Math.max(...ys, 0);
        msg.textContent = `点 ${pts.length} 個・大きさ ${fmt(x1 - x0)} × ${fmt(y1 - y0)} mm`;
        const pad = Math.max(x1 - x0, y1 - y0, 1) * 0.08;
        preview.setAttribute("viewBox", `${x0 - pad} ${-y1 - pad} ${x1 - x0 + pad * 2} ${y1 - y0 + pad * 2}`);
        const sw = Math.max(x1 - x0, y1 - y0, 1) / 150;
        // 原点の十字と曲線（SVG は y が下向きなので反転）
        preview.innerHTML =
          `<line x1="${x0 - pad}" y1="0" x2="${x1 + pad}" y2="0" class="ax" stroke-width="${sw / 2}"/><line x1="0" y1="${-y1 - pad}" x2="0" y2="${-y0 + pad}" class="ax" stroke-width="${sw / 2}"/>` +
          `<polyline fill="none" class="cv" stroke-width="${sw}" points="${pts.map((p) => `${p[0]},${-p[1]}`).join(" ")}"/>`;
      } catch (e) {
        pts = null;
        msg.className = "eqc-msg err";
        msg.textContent = (e as Error).message;
        preview.innerHTML = "";
      }
    };
    const field = (label: string, key: "x" | "y" | "t0" | "t1", hint?: string) => {
      const inp = h("input", { type: "text", value: eq[key], class: "eqc-in", "aria-label": label, "data-eqc": key, spellcheck: "false" });
      inp.addEventListener("input", () => ((eq[key] = inp.value), update()));
      inp.addEventListener("keydown", (e) => e.stopPropagation());
      return h("label", { class: key === "x" || key === "y" ? "eqc-field wide" : "eqc-field" }, h("span", {}, label), inp, hint ? h("small", {}, hint) : null);
    };
    const nIn = h("input", { type: "number", min: String(EQ_MIN_N), max: String(EQ_MAX_N), value: String(eq.n), class: "eqc-in", "aria-label": "点の数", "data-eqc": "n" });
    nIn.addEventListener("input", () => ((eq.n = Number(nIn.value)), update()));
    nIn.addEventListener("keydown", (e) => e.stopPropagation());
    const render = () => {
      const v = eq.mode === "xy" ? "x" : "t";
      body.replaceChildren(
        segmented<EqCurve["mode"]>(
          [
            { value: "xy", label: "y = f(x)" },
            { value: "param", label: "x = f(t), y = g(t)" },
          ],
          eq.mode,
          (m) => ((eq.mode = m), render()),
        ),
        h(
          "div",
          { class: "eqc-grid" },
          ...(eq.mode === "param" ? [field("x =", "x", "t の式")] : []),
          field("y =", "y", eq.mode === "xy" ? "x の式" : "t の式"),
          field(`${v} の始まり`, "t0"),
          field(`${v} の終わり`, "t1"),
          h("label", { class: "eqc-field" }, h("span", {}, "点の数"), nIn, h("small", {}, "多いほどなめらか")),
        ),
        preview,
        msg,
        h("p", { class: "hint-text" }, "sin・cos・tan は度で計算します（例：sin(x*12) は x が 30 mm で 1 周）。pi（π）、sqrt、^（べき乗）、変数（パラメータ）も使えます。曲線は式の上の点を通るスプラインになり、点は固定されます（ダブルクリックで式を変更）。"),
      );
      update();
    };
    render();
    dialog(
      [h("h2", {}, icon("function"), editId ? " 数式曲線を変更" : " 数式曲線"), body],
      [
        { label: "キャンセル", kind: "text" },
        {
          label: editId ? "変更" : "描く",
          kind: "filled",
          run: () => {
            if (!pts) {
              snackbar("式を直してください。", { kind: "warn" });
              return false;
            }
            ed.putEqCurve(eq, pts, editId);
            snackbar(editId ? "数式曲線を変えました。" : `数式曲線を描きました（点 ${pts.length} 個）。`);
          },
        },
      ],
    );
    this.learn.setNow("equation-curve", "スケッチ：数式曲線");
  }

  // ======================= 履歴の再生 =======================
  // ======================= メイキング映像 =======================
  /** パーツができていく様子・アセンブリが組み上がる様子を MP4 にする。大きさと字幕を選んでから作る */
  async makingVideo() {
    const asmMode = this.mode === "assembly";
    if (!asmMode && !store.doc.features.some((f) => !f.suppressed)) return snackbar("まだフィーチャーがありません。形を作ってから試してください。", { kind: "warn" });
    if (asmMode && !this.asm?.asm.components.length) return snackbar("まだ部品がありません。部品を入れてから試してください。", { kind: "warn" });
    if (!canMakeVideo()) return snackbar("この環境では動画を作れません（Chrome・Edge の新しい版か、デスクトップ版で使えます）。", { kind: "warn" });
    const prev = (() => {
      try {
        return JSON.parse(localStorage.getItem("making-opts") ?? "{}") as { size?: string; captions?: boolean };
      } catch {
        return {};
      }
    })();
    let size = prev.size === "1080" ? "1080" : "720";
    let captions = prev.captions ?? true;
    const ok = await new Promise<boolean>((res) =>
      dialog(
        [
          h("h2", {}, "メイキング映像"),
          h("p", {}, asmMode ? "部品が 1 つずつ飛んできて組み上がっていく様子を、カメラを回しながら動画（MP4）にします。" : "スケッチが描かれ、押し出しが伸び、角が丸まって…と、この形ができていく様子を、カメラを回しながら動画（MP4）にします。パーツの中身は変わりません。"),
          h("div", { class: "field-label" }, "大きさ"),
          segmented(
            [
              { value: "720", label: "1280×720（HD）" },
              { value: "1080", label: "1920×1080（フル HD）" },
            ],
            size,
            (v) => (size = v),
          ),
          switchRow("字幕（いまの手順の名前）を入れる", captions, (v) => (captions = v)),
        ],
        [
          { label: "キャンセル", kind: "text", run: () => res(false) },
          { label: "作る", kind: "filled", run: () => res(true) },
        ],
        () => res(false),
      ),
    );
    if (!ok) return;
    try {
      localStorage.setItem("making-opts", JSON.stringify({ size, captions }));
    } catch {
      /* 覚えられなくても作れる */
    }
    const [W, H] = size === "1080" ? [1920, 1080] : [1280, 720];
    const title = asmMode ? this.asm!.asm.name : store.doc.name;

    // 作っているあいだの表示（やめるボタンつき）
    const bar = h("div", { class: "making-bar", "data-making": "progress" }, h("div", { class: "making-fill" }));
    const text = h("p", { class: "making-text" }, "準備中…");
    let rec: MakingRecorder | null = null;
    const closeProgress = dialog([h("h2", {}, "メイキング映像を作っています"), text, bar], [{ label: "やめる", kind: "text", run: () => (rec?.cancel(), false) }], () => rec?.cancel());
    const progress = (r: number, label: string) => {
      (bar.firstChild as HTMLElement).style.width = `${Math.round(r * 100)}%`;
      text.textContent = `${Math.round(r * 100)}%　${label}`;
    };

    // ふだんの表示を預けて、録画用に
    if (this.playback.active) this.playback.close();
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    const cam = this.vp.cameraState();
    this.vp.clearSelection();
    this.vp.setPlanesVisible(false);
    this.vp.setAxesVisible(false);
    if (!asmMode) {
      this.vp.setRefPlanes([]);
      this.vp.setThreads([]);
      this.vp.setFeatureFaces([]);
    }
    this.vp.beginCapture(W, H);
    rec = new MakingRecorder(this.vp, { width: W, height: H, captions, title }, progress);
    let blob: Blob | null = null;
    try {
      if (asmMode) {
        const a = this.asm!;
        a.stopMotion();
        blob = await rec.recordAssembly(a.asm.components.map((c) => ({ id: c.id, name: c.name, pos: c.pos, rot: c.rot, grounded: c.grounded })));
      } else {
        const doc = store.doc;
        blob = await rec.recordPart(
          doc,
          async (d) => (await this.kernel.trial(d)).mesh,
          (f) => term(FEATURE_TERM[f.type])?.term ?? f.type,
        );
      }
    } catch (e) {
      if (!(e instanceof MakingCancelled)) snackbar(`メイキング映像を作れませんでした：${(e as Error).message}`, { kind: "warn" });
    } finally {
      this.vp.endCapture();
      closeProgress();
      // 表示を元に戻す
      this.vp.setPlanesVisible(this.prefs.display.planes);
      this.vp.setAxesVisible(this.prefs.display.axes);
      if (asmMode) {
        this.vp.setComponentsShown(() => true);
        await this.asm?.refresh();
      } else {
        this.sketchLayerKey = "";
        this.renderSketchLayer();
        this.shapeKey = "";
        await this.rebuild();
      }
      this.vp.setCameraState(cam);
    }
    if (!blob) return;
    const name = `${safeName(title)}_メイキング.mp4`;
    download(blob, name);
    const secs = Math.round(rec.lengthSec);
    snackbar(isDesktop ? `メイキング映像（${secs} 秒）ができました。保存先を選んでください。` : `メイキング映像（${secs} 秒）を「${name}」としてダウンロードしました。`);
    this.learn.setNow("making-video", "メイキング映像");
  }

  togglePlayback() {
    if (this.playback.active) return this.playback.close();
    if (this.mode !== "model") return;
    if (this.cmd) this.cmd.cancel();
    this.closeSideTools();
    this.pbStart = { doc: store.doc, rollback: store.rollback };
    // 全体が見える向きにしてから始める（途中でカメラが動かないように）
    this.vp.fit();
    if (this.playback.open()) {
      this.learn.setNow("history", "履歴の再生");
      this.renderRibbon();
      this.renderVpTop();
    }
  }

  // ======================= コマンド検索 =======================
  openPalette() {
    closeMenu();
    hideTip(true);
    openPalette((q) => this.paletteItems(q));
    this.learn.setNow("command-search", "コマンド検索");
  }

  /** 検索の候補：リボンのコマンド（隠れたタブの中も）・フィーチャー・寸法・用語・スクリプト */
  private paletteItems(q: string): PaletteItem[] {
    const out: PaletteItem[] = [];
    const aka = (id?: string | null) => {
      const t = id ? term(id) : undefined;
      return t ? [t.term, t.reading, t.en, t.aka?.solidworks, t.aka?.fusion, ...(t.aka?.other ?? [])].filter(Boolean).join(" ") : "";
    };
    const tabLabel = (id?: string) => (id ? this.ribbonTabs.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.textContent ?? "" : "");
    const seen = new Set<string>();
    for (const b of this.ribbon.querySelectorAll<HTMLButtonElement>("button.cmd[data-cmd]")) {
      const id = b.dataset.cmd!;
      const label = b.getAttribute("aria-label") ?? id;
      if (seen.has(id)) continue;
      seen.add(id);
      const g = b.closest<HTMLElement>(".ribbon-group");
      const where = [tabLabel(g?.dataset.tab), g?.querySelector(".ribbon-group-label")?.textContent].filter(Boolean).join(" › ");
      out.push({
        label,
        sub: b.dataset.tip ? `${where}：${b.dataset.tip}` : where,
        icon: b.querySelector(".material-symbols-rounded")?.textContent ?? "bolt",
        kind: "cmd",
        keywords: `${aka(b.dataset.term)} ${b.dataset.tip ?? ""} ${id}`,
        disabled: b.disabled,
        why: "いまは使えません（必要なものが無いか、別のモードです）",
        run: () => {
          this.revealCmd(id);
          this.ribbon.querySelector<HTMLButtonElement>(`button.cmd[data-cmd="${id}"]`)?.click();
        },
      });
    }
    if (this.mode !== "assembly") {
      out.push({ label: "再構築", sub: "ファイル：履歴を先頭から計算し直して、形を描き直す（Ctrl+B）", icon: "refresh", kind: "cmd", keywords: "rebuild regenerate 再生成 リジェネレート すべてを計算 さいこうちく", run: () => void this.forceRebuild() });
      out.push({ label: "ファイルから読み直す", sub: "ファイル：ほかのアプリで変えたファイルの中身にする", icon: "sync", kind: "cmd", keywords: "reload revert 再読み込み 読み込み直す", disabled: !this.fileHandle, why: "ファイルに保存していません", run: () => void this.reloadFile() });
      out.push({ label: "アップデートを確認", sub: "ファイル：新しい版があれば、ダウンロードして入れる（デスクトップ版）", icon: "system_update_alt", kind: "cmd", keywords: "update upgrade 更新 新しい版 バージョン あっぷでーと", run: () => void this.checkUpdate() });
      for (const f of store.doc.features)
        out.push({ label: `${f.name} を編集`, sub: `フィーチャーツリー（${term(FEATURE_TERM[f.type])?.term ?? f.type}）`, icon: FEATURE_ICON[f.type], kind: "feature", keywords: `${f.name} ${aka(FEATURE_TERM[f.type])}`, run: () => this.editFeature(f.id) });
      for (const p of listParams(store.doc)) {
        const v = getParam(store.doc, p.key);
        out.push({
          label: `${p.label} = ${fmtNum(v ?? 0)} ${p.unit}`,
          sub: "寸法の値を変える",
          icon: "straighten",
          kind: "param",
          keywords: p.label,
          run: async () => {
            const nv = await askNumber(p.label, "新しい値", v ?? 0, p.unit);
            if (nv === null) return;
            store.commit(`${p.label} = ${fmtNum(nv)}`, (d) => {
              const sid = setParam(d, p.key, nv);
              if (sid) solveSketch((d.features.find((x) => x.id === sid) as SketchFeature).sketch);
            });
          },
        });
      }
    }
    out.push(
      { label: "表示と操作の設定", sub: "マウス操作の型（SOLIDWORKS・Fusion など）・ホイールの向き・画面の大きさ", icon: "settings", kind: "cmd", keywords: `${aka("mouse-preset")} 設定 マウス 環境設定 preferences settings`, run: () => this.settingsDialog() },
      { label: "画面を大きくする", sub: `いま ${Math.round(this.prefs.uiScale * 100)}%（Ctrl + ＋）`, icon: "zoom_in", kind: "cmd", keywords: "拡大 文字 大きさ zoom scale", run: () => this.setUiScale(stepScale(this.prefs.uiScale, 1), true) },
      { label: "画面を小さくする", sub: `いま ${Math.round(this.prefs.uiScale * 100)}%（Ctrl + −）`, icon: "zoom_out", kind: "cmd", keywords: "縮小 文字 大きさ zoom scale", run: () => this.setUiScale(stepScale(this.prefs.uiScale, -1), true) },
      { label: "マウス操作とショートカット", sub: "操作ガイド", icon: "keyboard", kind: "cmd", keywords: "キー ショートカット 操作 help", run: () => this.shortcuts() },
    );
    for (const t of GLOSSARY) out.push({ label: t.term, sub: `用語辞典：${t.short}`, icon: "menu_book", kind: "term", keywords: aka(t.id), run: () => this.learn.openTerm(t.id) });
    const s = q.trim();
    if (this.mode !== "assembly" && (s.startsWith("{") || s.startsWith("["))) {
      out.push({
        label: "スクリプトのコマンドとして実行",
        sub: s.length > 80 ? `${s.slice(0, 80)}…` : s,
        icon: "data_object",
        kind: "script",
        run: () => {
          let cmds: ScriptCommand[];
          try {
            const v = JSON.parse(s);
            cmds = Array.isArray(v) ? v : [v];
          } catch (e) {
            return snackbar(`JSON として読めません：${(e as Error).message}`, { kind: "warn" });
          }
          const work = structuredClone(store.doc);
          void runScript(work, cmds, { build: (d) => this.kernel.build(d) }).then((r) => {
            const done = r.results.filter((x) => x.ok).length;
            if (done) store.commit(`スクリプト（${done} 個）`, (d) => Object.assign(d, { name: work.name, features: work.features, variables: work.variables, equations: work.equations, material: work.material }));
            snackbar(r.ok ? `実行しました：${r.results.map((x) => x.message).join(" / ")}` : `止まりました：${r.results[r.results.length - 1]?.message}`, { kind: r.ok ? "info" : "warn" });
          });
        },
      });
    }
    return out;
  }

  // ======================= スクリプト・AI 連携 =======================
  /** 記録を始めたときのパーツ（記録中でなければ null） */
  private recBase: CadDocument | null = null;
  ai = new AiLink({
    kernel: this.kernel,
    doc: () => store.doc,
    commit: (label, work) =>
      store.commit(label, (d) => {
        d.name = work.name;
        d.features = work.features;
        d.variables = work.variables;
        d.equations = work.equations;
        d.material = work.material;
        d.configs = work.configs;
        d.activeConfig = work.activeConfig;
      }),
    undo: () => {
      if (!store.canUndo()) return "取り消せる操作がありません。";
      const l = store.undoLabel();
      store.undo();
      return `取り消しました：${l}`;
    },
    load: (d, path) => {
      store.load(d);
      this.fitAfterBuild = true;
      // デスクトップ版：MCP が読んだファイルにつなぐ（上書き保存も、ファイルの変更の見張りも、そのファイルで）
      if (isDesktop && path) {
        const fh = handleFromPath(path);
        this.setFile(fh, null);
        void rememberFile(fh, "part").then((id) => this.fileHandle === fh && this.setFile(fh, id));
      } else this.setFile(null, null);
      this.updateTitle();
    },
    saved: (path, text) => {
      if (!isDesktop) return;
      const cur = handlePath(this.fileHandle);
      if (cur && cur.toLowerCase() !== path.toLowerCase()) return;
      let d: CadDocument;
      try {
        d = JSON.parse(text);
      } catch {
        return;
      }
      if (!sameDoc(d, store.doc)) return;
      if (!cur) {
        const fh = handleFromPath(path);
        this.setFile(fh, null);
        void rememberFile(fh, "part").then((id) => this.fileHandle === fh && this.setFile(fh, id));
      }
      if (this.fileHandle) this.fileSeen.set(this.fileHandle, text);
      this.markSaved();
    },
    screenshot: async (view, look) => {
      // 部品を隠す・半透明にする・この部品に合わせる（アセンブリのとき）。写したら元に戻す
      const asmLook = this.mode === "assembly" && look && (look.focus?.length || look.hide?.length || look.ghost?.length);
      if (asmLook) this.vp.setComponentLook({ focus: look.focus, hide: look.hide, ghost: look.ghost });
      try {
        // 動かさずにすぐその向きにする（窓が裏にあると、動きのアニメーションが進まず、前の向きのまま写ってしまう）
        this.vp.setView(view, true, undefined, true);
        if (look?.zoom && look.zoom > 0) this.vp.zoomBy(look.zoom);
        await new Promise((r) => setTimeout(r, 300));
        return this.vp.snapshot();
      } finally {
        if (asmLook) this.vp.setComponentLook(null);
      }
    },
    showPart: () => {
      if (this.mode === "assembly") this.exitAssembly();
    },
    showAssembly: async (d) => {
      if (this.mode !== "assembly") await this.enterAssembly();
      await this.asm!.showFromAi(d);
    },
    assembly: () => (this.asm && (this.asm.asm.components.length || this.mode === "assembly") ? this.asm.asm : null),
    highlightInterference: async () => {
      if (this.mode === "assembly" && this.asm && this.asm.asm.components.length > 1) await this.asm.checkInterference();
    },
    status: (s, note) => {
      this.aiChip.hidden = s === "off";
      this.aiChip.textContent = s === "on" ? "AI 連携中" : "AI を待っています";
      this.aiChip.classList.toggle("on", s === "on");
      if (note) snackbar(note, { ms: 2500 });
      this.renderRibbon();
    },
  });

  private toggleAi() {
    if (this.ai.on) {
      this.ai.stop();
      return snackbar("AI 連携をやめました。");
    }
    this.ai.start();
    this.learn.setNow("mcp", "自動化：AI 連携");
    const cmd = "claude mcp add katachi -- npx tsx <カタチラボのフォルダ>/scripts/mcp/katachi-mcp.ts";
    dialog([
      h("h2", {}, icon("smart_toy"), " AI 連携"),
      h("p", {}, "Claude Code などの AI から、この画面のパーツを作ってもらえるようにします。AI がコマンドを送ると、ここでモデルができていきます（AI の変更は Ctrl+Z で取り消せます）。AI がアセンブリを組むと、アセンブリのタブに表示します（画面で動かした分も AI に伝わります）。"),
      h("div", { class: "field-label" }, "はじめての準備（1 回だけ）：git clone したカタチラボのフォルダで、Node.js を入れてから次を実行"),
      h("div", { class: "code-line" }, h("code", {}, "npm install"), h("br"), h("code", {}, cmd)),
      h("p", { class: "hint-text" }, "そのあと Claude Code で「カタチラボで、60×40×5 の板に ⌀6 の穴を 2 つあけて」のように頼むと、AI がカタチラボの道具（MCP）を使って作ります。AI のほうを先に起動しておくと、すぐにつながります。"),
      h("button", { class: "btn text small", style: { marginLeft: "-12px" }, onclick: () => this.learn.openTerm("mcp") }, icon("menu_book"), "MCP とは？"),
    ]);
  }

  private toggleRecord() {
    if (!this.recBase) {
      this.recBase = structuredClone(store.doc);
      snackbar("操作の記録を始めました。止めると、記録した操作をスクリプトにします。");
      return this.renderRibbon();
    }
    const base = this.recBase;
    this.recBase = null;
    this.renderRibbon();
    const cmds: ScriptCommand[] = [];
    const before = new Map(base.features.map((f) => [f.id, f]));
    for (const f of store.doc.features) {
      const b = before.get(f.id);
      if (!b) cmds.push({ do: "feature", feature: structuredClone(f) });
      else if (JSON.stringify(b) !== JSON.stringify(f)) cmds.push({ do: "feature", feature: structuredClone(f), replace: true });
    }
    for (const f of base.features) if (!store.doc.features.some((x) => x.id === f.id)) cmds.push({ do: "delete", feature: f.name });
    if (!cmds.length) return snackbar("記録した操作はありませんでした。");
    this.scriptDialog(cmds, `記録した操作（${cmds.length} 個）`);
  }

  /** スクリプトの画面：JSON を書いて実行する／いまのパーツをスクリプトにする */
  scriptDialog(initial?: ScriptCommand[], title = "スクリプト") {
    const area = h("textarea", { class: "script-area", spellcheck: "false", "aria-label": "スクリプト（JSON）", "data-script": "text" }) as HTMLTextAreaElement;
    area.value = JSON.stringify(initial ?? docToScript(store.doc), null, 2);
    area.addEventListener("keydown", (e) => e.stopPropagation());
    const out = h("div", { class: "script-out", "data-script": "out" });
    const run = async () => {
      let cmds: ScriptCommand[];
      try {
        const v = JSON.parse(area.value);
        cmds = Array.isArray(v) ? v : [v];
      } catch (e) {
        return out.replaceChildren(h("div", { class: "status-msg error" }, icon("error"), h("div", {}, `JSON として読めません：${(e as Error).message}`)));
      }
      out.replaceChildren(h("div", { class: "status-msg info" }, icon("hourglass_top"), "実行中…"));
      const work = structuredClone(store.doc);
      const r = await runScript(work, cmds, { build: (d) => this.kernel.build(d) });
      const done = r.results.filter((x) => x.ok).length;
      if (done)
        store.commit(`スクリプト（${done} 個）`, (d) => {
          d.name = work.name;
          d.features = work.features;
          d.variables = work.variables;
          d.equations = work.equations;
          d.material = work.material;
        });
      out.replaceChildren(
        h("div", { class: `status-msg ${r.ok ? "ok" : "error"}`, "data-script": r.ok ? "ok" : "ng" }, icon(r.ok ? "check_circle" : "error"), h("div", {}, r.ok ? `${done} 個のコマンドを実行しました（Ctrl+Z で取り消せます）。` : "途中で止まりました。")),
        h("ol", { class: "script-results" }, r.results.map((x) => h("li", { class: x.ok ? "" : "ng" }, x.message))),
      );
      this.fitAfterBuild = true;
    };
    dialog(
      [
        h("h2", {}, icon("data_object"), ` ${title}`),
        h("p", { class: "hint-text" }, "コマンドを JSON の配列で書いて「実行」します。最初は、いまのパーツを作り直すスクリプトが入っています（new_part から始まるので、実行するとパーツが作り直されます）。"),
        area,
        h("div", { class: "script-btns" },
          h("button", { class: "btn filled small", "data-script": "run", onclick: () => void run() }, icon("play_arrow"), "実行"),
          h("button", { class: "btn tonal small", onclick: () => ((area.value = JSON.stringify(docToScript(store.doc), null, 2)), out.replaceChildren()) }, icon("restart_alt"), "いまのパーツをスクリプトに"),
          h("button", {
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
          }, icon("content_copy"), h("span", {}, "コピー")),
        ),
        out,
        h("details", { class: "script-help" }, h("summary", {}, "コマンドの書き方"), h("pre", {}, SCRIPT_HELP)),
      ],
      [{ label: "閉じる", kind: "text" }],
    );
    this.learn.setNow("script", "自動化：スクリプト");
  }

  /** 三角形の形式（3MF・OBJ・glTF）で書き出す */
  /** 書き出すファイルの中身（保存はしない）。スライサーへ送るときにも使う */
  private async exportBlob(fmt: "3mf" | "obj" | "glb" | "stl" | "step"): Promise<{ blob: Blob; triangles?: number } | null> {
    if (fmt === "stl" || fmt === "step") {
      const blob = await this.kernel.export(store.doc, fmt, fmt === "stl" && this.prefs.printZUp);
      return blob ? { blob } : null;
    }
    const m = await this.kernel.mesh(store.doc, fmt === "3mf" && this.prefs.printZUp);
    if (!m) return null;
    const name = store.doc.name;
    const data = fmt === "obj" ? toObj(m, name) : fmt === "3mf" ? to3mf(m, name) : toGlb(m, name);
    return { blob: new Blob([data as BlobPart], { type: fmt === "obj" ? "text/plain" : "application/octet-stream" }), triangles: m.triangles.length / 3 };
  }

  // ======================= スライサーへ送る =======================
  /**
   * いまのパーツを 3MF・STL などにして、スライサー（3D プリンター用のソフト）で直接開く。
   * デスクトップ版：インストールされているスライサーを探して、一時フォルダに書いたファイルを渡す。
   * ブラウザ版：ほかのアプリを起動できないので、ファイルを保存してもらう
   */
  async sendToSlicer() {
    if (this.mode !== "model") return snackbar("パーツの画面で使えます（スケッチ中なら、スケッチを終了してください）。", { kind: "warn" });
    if (!this.hasBody()) return snackbar("送るボディがありません。先に形を作ってください。", { kind: "warn" });
    type Fmt = "3mf" | "stl" | "obj" | "step";
    const FMTS: { id: Fmt; label: string; text: string }[] = [
      { id: "3mf", label: "3MF", text: "おすすめ。単位（mm）と部品の名前が入るので、大きさがずれません" },
      { id: "stl", label: "STL", text: "どのスライサーでも読める、いちばん広く使われる形式（単位は入りません）" },
      { id: "obj", label: "OBJ", text: "STL と同じく三角形の形。ほかの 3D ソフトでも開けます" },
      { id: "step", label: "STEP", text: "三角形にしない本当の形（曲面がなめらか）。Bambu・Orca・Prusa など一部のスライサーが読めます" },
    ];
    const noStep = new Set(["cura", "cura-old"]);
    let saved: { path?: string; fmt?: Fmt } = {};
    try {
      saved = JSON.parse(localStorage.getItem("katachi-slicer") ?? "{}");
    } catch {
      /* ignore */
    }
    const apps = await findSlicers();
    let custom: SlicerApp | null = saved.path && saved.path !== "default" && !apps.some((a) => a.path === saved.path) ? { id: "custom", name: baseName(saved.path), path: saved.path } : null;
    let target = saved.path && (saved.path === "default" || apps.some((a) => a.path === saved.path) || custom) ? saved.path : (apps[0]?.path ?? "default");
    let fmt: Fmt = FMTS.some((f) => f.id === saved.fmt) ? saved.fmt! : "3mf";
    const body = h("div", { class: "slicer" });
    const appOf = (p: string) => [...apps, ...(custom ? [custom] : [])].find((a) => a.path === p);
    const render = () => {
      const a = appOf(target);
      if (a && noStep.has(a.id) && fmt === "step") fmt = "3mf";
      const appBtn = (path: string, ic: string, name: string, sub: string, key: string) =>
        h(
          "button",
          { class: `slicer-app${target === path ? " on" : ""}`, role: "radio", "aria-checked": String(target === path), "data-slicer": key, onclick: () => ((target = path), render()) },
          icon(target === path ? "radio_button_checked" : ic),
          h("span", { class: "t" }, name, h("small", {}, sub)),
        );
      body.replaceChildren(
        ...(isDesktop
          ? ([

              h("div", { class: "field-label" }, "送り先のスライサー"),
              h(
                "div",
                { class: "slicer-apps", role: "radiogroup" },
                ...apps.map((x) => appBtn(x.path, "print", x.name, x.path, x.id)),
                ...(custom ? [appBtn(custom.path, "print", custom.name, custom.path, "custom")] : []),
                appBtn("default", "open_in_new", "既定のアプリで開く", "Windows でこの形式に決めてあるアプリ（3D ビューアーなど）", "default"),
              ),
              apps.length ? null : h("p", { class: "hint-text" }, "よく使われるスライサー（Bambu Studio・OrcaSlicer・PrusaSlicer・UltiMaker Cura・Creality Print・Anycubic Slicer）は見つかりませんでした。下の「ほかのスライサーを選ぶ」で、スライサーの .exe を選んでください。"),
              h(
                "button",
                {
                  class: "btn text small",
                  "data-slicer": "browse",
                  onclick: async () => {
                    const p = await openDialog([{ name: "プログラム", extensions: ["exe"] }]);
                    if (!p) return;
                    custom = { id: "custom", name: baseName(p), path: p };
                    target = p;
                    render();
                  },
                },
                icon("folder_open"),
                "ほかのスライサーを選ぶ…",
              ),
            ].filter((x) => x !== null) as HTMLElement[])
          : [h("p", { class: "hint-text slicer-web" }, icon("info"), "ブラウザ版では、ほかのアプリを直接開けません。ファイルを保存して、スライサーの「開く」かドラッグ＆ドロップで読み込んでください。デスクトップ版なら、スライサーで直接開けます。")]),
        h("div", { class: "field-label" }, "ファイルの形式"),
        h(
          "div",
          { class: "slicer-fmts", role: "radiogroup" },
          FMTS.map((f) => {
            const off = f.id === "step" && !!a && noStep.has(a.id);
            return h(
              "button",
              { class: `slicer-fmt${fmt === f.id ? " on" : ""}`, role: "radio", "aria-checked": String(fmt === f.id), disabled: off, "data-slicer-fmt": f.id, title: off ? "このスライサーは STEP を読めません" : "", onclick: () => ((fmt = f.id), render()) },
              h("span", { class: "t" }, f.label),
              h("span", { class: "s" }, f.text),
            );
          }),
        ),
      );
    };
    render();
    dialog(
      [h("h2", {}, icon("print"), " スライサーに送る"), h("p", { class: "hint-text" }, `「${store.doc.name}」を 3D プリンター用のソフト（スライサー）で開きます。`), body],
      [
        { label: "キャンセル", kind: "text" },
        {
          label: isDesktop ? "送る" : "ファイルを保存",
          kind: "filled",
          run: () => {
            try {
              localStorage.setItem("katachi-slicer", JSON.stringify({ path: target, fmt }));
            } catch {
              /* ignore */
            }
            void (async () => {
              this.busy.classList.add("on");
              try {
                const r = await this.exportBlob(fmt);
                if (!r) return snackbar("ファイルを作れませんでした。", { kind: "warn" });
                const fileName = `${store.doc.name}.${fmt}`;
                if (!isDesktop) {
                  const s = await saveAs(fmt, store.doc.name, r.blob);
                  if (s) snackbar(`${fmt.toUpperCase()} を保存しました。スライサーで開いてください。`);
                  return;
                }
                const app = target === "default" ? null : target;
                await openInApp(app, fileName, r.blob);
                snackbar(`${app ? (appOf(target)?.name ?? "スライサー") : "既定のアプリ"}で「${fileName}」を開きました。`, { action: { label: "形式のちがい", run: () => this.learn.openTerm("file-formats") } });
              } catch (e) {
                snackbar(`送れませんでした：${(e as Error).message ?? e}`, { kind: "warn" });
              } finally {
                this.busy.classList.remove("on");
              }
            })();
          },
        },
      ],
    );
    this.learn.setNow("slicer", "スライサーに送る");
  }

  async exportMeshAs(fmt: "3mf" | "obj" | "glb") {
    if (!this.hasBody()) return snackbar("エクスポートするボディがありません。", { kind: "warn" });
    this.busy.classList.add("on");
    try {
      const m = await this.kernel.mesh(store.doc, fmt === "3mf" && this.prefs.printZUp);
      if (!m) return snackbar("エクスポートできませんでした。", { kind: "warn" });
      const name = store.doc.name;
      const data = fmt === "obj" ? toObj(m, name) : fmt === "3mf" ? to3mf(m, name) : toGlb(m, name);
      const blob = new Blob([data as BlobPart], { type: fmt === "obj" ? "text/plain" : "application/octet-stream" });
      const r = await saveAs(fmt, name, blob);
      if (!r) return;
      snackbar(`${fmt === "glb" ? "glTF" : fmt.toUpperCase()} を書き出しました（三角形 ${(m.triangles.length / 3).toLocaleString("ja-JP")} 枚）。`, { action: { label: "形式のちがい", run: () => this.learn.openTerm("file-formats") } });
    } finally {
      this.busy.classList.remove("on");
    }
  }

  private async exportAs(fmt: "step" | "stl") {
    if (!this.hasBody()) return snackbar("エクスポートするボディがありません。", { kind: "warn" });
    this.busy.classList.add("on");
    try {
      const blob = await this.kernel.export(store.doc, fmt, fmt === "stl" && this.prefs.printZUp);
      if (!blob) return snackbar("エクスポートできませんでした。", { kind: "warn" });
      const r = await saveAs(fmt, store.doc.name, blob);
      if (!r) return;
      snackbar(`${fmt.toUpperCase()} を書き出しました。`, { action: { label: `${fmt.toUpperCase()}とは？`, run: () => this.learn.openTerm(fmt) } });
    } finally {
      this.busy.classList.remove("on");
    }
  }

  /** 標準部品を、パーツとして開く（寸法を見たり、直したりできる） */
  openStdPart() {
    stdPartDialog("パーツとして開く", async (r) => {
      if (this.mode === "sketch") this.exitSketch(true);
      this.tabForOpen(null);
      store.load(r.doc);
      this.setFile(null, null);
      this.fitAfterBuild = true;
      this.learn.setNow("standard-parts", "標準部品");
      snackbar(`「${r.name}」を開きました。保存すれば、アセンブリに参照として挿入できます。`);
    });
  }

  /** ask=false：未保存の確認をしない（自動テスト用） */
  async loadSample(ask = true) {
    const { sampleDocument } = await import("../model/sample");
    if (this.mode === "sketch") this.exitSketch(ask);
    // ふつうは新しいタブで開く（自動テストでは、いまのタブに読み込む）
    if (ask) this.tabForOpen(null);
    this.fitAfterBuild = true;
    this.setFile(null, null);
    store.load(sampleDocument());
    snackbar("サンプル「取り付けブラケット」を開きました。ツリーのフィーチャーをダブルクリックして編集してみましょう。");
  }

  // ======================= チュートリアル用の状態 =======================
  private tutCtx(): TutCtx {
    const kinds = this.vp ? this.vp.selection.map((s) => s.kind) : [];
    return {
      doc: store.doc,
      mode: this.mode,
      sketchTool: this.mode === "sketch" ? this.editor.tool : null,
      sketchStatus: this.mode === "sketch" ? (this.editor.result?.status ?? null) : null,
      sketch: this.mode === "sketch" ? { ...this.editor.feature, sketch: this.editor.sk } : null,
      command: this.cmd ? (this.cmd.kind.replace("-cut", "") === "extrude" || this.cmd.kind.replace("-cut", "") === "revolve" ? this.cmd.kind.replace("-cut", "") : this.cmd.kind) : null,
      viewSelectionKinds: kinds,
      measuring: !!this.measureTool,
      measuredPair: this.measuredPair,
      drawingOpened: this.drawingOpened,
      asm: this.asm ? { open: this.mode === "assembly", components: this.asm.asm.components.map((c) => c.part.name), mates: this.asm.asm.mates.map((m) => m.type) } : null,
    };
  }
}

/** アセンブリのサンプル部品（必要になったときに読み込む） */
async function asmSamples() {
  const m = await import("../model/sample");
  return { bracket: m.sampleDocument(), pin: m.samplePin() };
}

/** 拘束のアイコン（リボンとプロパティで共通） */
const CON_ICONS: Partial<Record<ConstraintType, string>> = {
  horizontal: "horizontal_rule",
  vertical: "more_vert",
  coincident: "join_inner",
  parallel: "density_large",
  perpendicular: "keyboard_capslock",
  equal: "equal",
  tangent: "line_curve",
  concentric: "adjust",
  midpoint: "align_horizontal_center",
  fix: "keep",
  pointOnLine: "commit",
  pointOnCircle: "radio_button_partial",
  symmetric: "compare_arrows",
};

// ---- ユーティリティ ----
export function planeFromFace(f: FaceInfo): PlaneDef {
  const n = f.normal!;
  // 面内の X 方向：ワールド X を面に投影（ほぼ平行ならワールド Z を使う）
  const ref: Vec3 = Math.abs(n[0]) > 0.9 ? [0, 0, -Math.sign(n[0])] : [1, 0, 0];
  const d = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
  const x: Vec3 = [ref[0] - d * n[0], ref[1] - d * n[1], ref[2] - d * n[2]];
  const len = Math.hypot(...x);
  return { label: "モデルの面", origin: f.center, xDir: [x[0] / len, x[1] / len, x[2] / len], normal: n };
}

/** DXF の図形を、画面に表示する SVG にする（y は上向きなので反転） */
function dxfSvg(ents: DxfEnt[]): SVGSVGElement {
  const b = dxfBounds(ents) ?? { w: 1, h: 1 };
  let x0 = Infinity, y0 = Infinity;
  for (const e of ents) {
    const pts = e.kind === "line" ? [e.a, e.b] : e.kind === "poly" ? e.pts : [[e.c[0] - e.r, e.c[1] - e.r]];
    for (const p of pts) ((x0 = Math.min(x0, p[0])), (y0 = Math.min(y0, p[1])));
  }
  const pad = Math.max(b.w, b.h) * 0.04 + 1;
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `${x0 - pad} ${-(y0 + b.h) - pad} ${b.w + pad * 2} ${b.h + pad * 2}`);
  const sw = Math.max(b.w, b.h) / 400;
  const add = (tag: string, attrs: Record<string, string | number>, bend: boolean) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    el.setAttribute("fill", "none");
    el.setAttribute("stroke", bend ? "var(--md-sys-color-tertiary)" : "var(--md-sys-color-on-surface)");
    el.setAttribute("stroke-width", String(sw));
    if (bend) el.setAttribute("stroke-dasharray", `${sw * 6} ${sw * 4}`);
    svg.append(el);
  };
  for (const e of ents) {
    const bend = e.layer === "BEND";
    if (e.kind === "line") add("line", { x1: e.a[0], y1: -e.a[1], x2: e.b[0], y2: -e.b[1] }, bend);
    else if (e.kind === "circle") add("circle", { cx: e.c[0], cy: -e.c[1], r: e.r }, bend);
    else if (e.kind === "arc") {
      const p = (deg: number) => [e.c[0] + e.r * Math.cos((deg * Math.PI) / 180), -(e.c[1] + e.r * Math.sin((deg * Math.PI) / 180))];
      const [sx, sy] = p(e.a0), [ex, ey] = p(e.a1);
      const span = (((e.a1 - e.a0) % 360) + 360) % 360;
      // y を反転しているので、反時計回りの円弧は SVG では時計回り（sweep = 0）
      add("path", { d: `M ${sx} ${sy} A ${e.r} ${e.r} 0 ${span > 180 ? 1 : 0} 0 ${ex} ${ey}` }, bend);
    } else add("polyline", { points: e.pts.map((q) => `${q[0]},${-q[1]}`).join(" ") }, bend);
  }
  return svg;
}

function fmtNum(v: number) {
  return v.toLocaleString("ja-JP", { maximumFractionDigits: 2 });
}


function saveAutosave(doc: CadDocument) {
  try {
    localStorage.setItem("autosave", JSON.stringify(doc));
  } catch {
    /* ignore */
  }
}
function loadAutosave(): CadDocument | null {
  try {
    const d = JSON.parse(localStorage.getItem("autosave") ?? "null");
    return d?.version === 1 && d.features?.length ? d : null;
  } catch {
    return null;
  }
}

/** フィーチャー（抑制していないもの）に使われているスケッチの id */
export function consumedSketchIds(doc: CadDocument): Set<string> {
  const used = new Set<string>();
  for (const f of doc.features) {
    if (f.suppressed) continue;
    const o = f as any;
    for (const k of ["sketchId", "profileId", "pathId"]) if (typeof o[k] === "string") used.add(o[k]);
    if (Array.isArray(o.sketchIds)) o.sketchIds.forEach((s: string) => used.add(s));
  }
  return used;
}

/** 2 つのパーツが同じ形の中身か（名前・フィーチャー・変数・式・材料。表示の向きなどは見ない） */
function sameDoc(a: CadDocument, b: CadDocument) {
  const key = (d: CadDocument) => JSON.stringify([d.name, d.features, d.variables ?? null, d.equations ?? null, d.material ?? null]);
  return key(a) === key(b);
}
