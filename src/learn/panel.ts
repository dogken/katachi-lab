// 学習パネル：いまの操作 / チュートリアル / 用語辞典
import { markTermSeen } from "../ui/home";
import { GLOSSARY, type GlossaryCategory, type GlossaryTerm } from "./glossary";
import { isTutorialDone, markTutorialDone, TUTORIALS, type Tutorial, type TutCtx } from "./tutorials";
import { h, icon, term, TERMS } from "../ui/components";
import { EXERCISES, grade, isExerciseDone, markExerciseDone, type Exercise, type GradeResult, type ShapeMetrics } from "./exercises";
import { TERM_MAP } from "./termmap";
import type { CadDocument } from "../model/types";

/** 演習で使う、アプリ側の機能 */
export interface ExerciseHost {
  /** お手本の図面を開く */
  showDrawing(doc: CadDocument, title: string): void;
  /** 形の数値（体積・表面積・外形）。ボディがなければ null */
  metrics(doc: CadDocument): Promise<ShapeMetrics | null>;
  /** いま編集中のパーツ */
  currentDoc(): CadDocument;
  /** 新しいパーツを始める */
  newPart(name: string): Promise<void>;
}

const CATS: { id: GlossaryCategory | "all"; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "basic", label: "基本" },
  { id: "sketch", label: "スケッチ" },
  { id: "constraint", label: "拘束" },
  { id: "feature", label: "フィーチャー" },
  { id: "view", label: "表示" },
  { id: "manufacturing", label: "製造" },
  { id: "file", label: "ファイル" },
];

type Tab = "now" | "tutorial" | "glossary";

/** 用語名を長い順に並べた自動リンク用の表 */
const LINKABLE = GLOSSARY.flatMap((t) => [t.term.replace(/（.*?）/g, ""), ...(t.aka?.other ?? [])].filter((s) => s.length >= 2).map((s) => ({ s, id: t.id }))).sort((a, b) => b.s.length - a.s.length);

export class LearnPanel {
  el: HTMLElement;
  private body: HTMLElement;
  private tabs: HTMLElement;
  tab: Tab = "now";
  private q = "";
  private cat: GlossaryCategory | "all" = "all";
  private termId: string | null = null;
  private history: string[] = [];
  private nowTerm: string | null = null;
  private nowContext = "";
  tutorial: Tutorial | null = null;
  private tutStep = 0;
  private highlighted: Element | null = null;
  onToggle: (open: boolean) => void = () => {};
  exHost: ExerciseHost | null = null;
  exercise: Exercise | null = null;
  private exResult: GradeResult | null = null;
  private exBusy = false;
  private targetCache = new Map<string, ShapeMetrics | null>();
  /** 用語辞典タブの表示：用語一覧 / SOLIDWORKS・Fusion 対応表 */
  private gView: "list" | "map" = "list";
  getCtx: () => TutCtx | null = () => null;

  constructor() {
    this.tabs = h("div", { class: "tabs", role: "tablist" });
    this.body = h("div", { class: "pane-body" });
    this.el = h(
      "aside",
      { class: "pane learn", "aria-label": "学習パネル" },
      h(
        "div",
        { class: "pane-header" },
        icon("school", "filled"),
        h("span", { class: "grow" }, "学習パネル"),
        h("button", { class: "icon-btn small", title: "閉じる", onclick: () => this.setOpen(false) }, icon("close")),
      ),
      this.tabs,
      this.body,
    );
    this.render();
  }

  get open() {
    return !this.el.classList.contains("closed");
  }
  setOpen(v: boolean) {
    this.el.classList.toggle("closed", !v);
    this.onToggle(v);
  }

  show(tab: Tab) {
    this.tab = tab;
    this.setOpen(true);
    this.render();
  }

  openTerm(id: string) {
    if (!TERMS.has(id)) return;
    markTermSeen(id);
    if (this.termId && this.termId !== id) this.history.push(this.termId);
    this.termId = id;
    this.show("glossary");
    this.body.scrollTop = 0;
  }

  /** 今の操作に関係する用語を表示（学習モード） */
  setNow(termId: string | null, context = "") {
    if (termId === this.nowTerm && context === this.nowContext) return;
    this.nowTerm = termId;
    this.nowContext = context;
    if (this.tab === "now") this.render();
  }

  // ---------- チュートリアル ----------
  startTutorial(id: string) {
    this.tutorial = TUTORIALS.find((t) => t.id === id) ?? null;
    this.tutStep = 0;
    this.show("tutorial");
    this.update();
  }

  stopTutorial() {
    this.tutorial = null;
    this.setHighlight(null);
    this.render();
  }

  /** アプリの状態が変わるたびに呼ばれる：ステップの達成判定 */
  update() {
    if (!this.tutorial) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const steps = this.tutorial.steps;
    let advanced = false;
    while (this.tutStep < steps.length && steps[this.tutStep].check(ctx)) {
      this.tutStep++;
      advanced = true;
    }
    if (this.tutStep >= steps.length) markTutorialDone(this.tutorial.id);
    const cur = steps[this.tutStep];
    this.setHighlight(cur?.highlight ?? null);
    if (advanced || this.tab === "tutorial") this.render();
  }

  private setHighlight(sel: string | null) {
    this.highlighted?.classList.remove("tut-highlight");
    let el = sel ? document.querySelector<HTMLElement>(sel) : null;
    // ボタンが別のタブにあって見えないときは、そのタブを強調する（「まずこのタブを開く」）
    const g = el?.closest<HTMLElement>(".ribbon-group");
    if (el && g?.hidden && g.dataset.tab) el = document.querySelector<HTMLElement>(`.ribbon-tab[data-tab="${g.dataset.tab}"]`) ?? el;
    this.highlighted = el;
    this.highlighted?.classList.add("tut-highlight");
  }
  /** リボン再描画後に強調を付け直す */
  refreshHighlight() {
    const cur = this.tutorial?.steps[this.tutStep];
    this.setHighlight(cur?.highlight ?? null);
  }

  // ---------- 描画 ----------
  render() {
    const tabBtn = (id: Tab, label: string, ic: string) =>
      h("button", { class: `tab${this.tab === id ? " on" : ""}`, role: "tab", "aria-selected": String(this.tab === id), onclick: () => ((this.tab = id), this.render()) }, icon(ic), label);
    this.tabs.replaceChildren(tabBtn("now", "いまの操作", "lightbulb"), tabBtn("tutorial", "チュートリアル", "route"), tabBtn("glossary", "用語辞典", "menu_book"));
    if (this.tab === "now") this.renderNow();
    else if (this.tab === "tutorial") this.renderTutorial();
    else this.renderGlossary();
  }

  private renderNow() {
    const t = this.nowTerm ? term(this.nowTerm) : null;
    if (!t) {
      this.body.replaceChildren(
        h(
          "div",
          { class: "now-card" },
          h("div", { class: "label" }, "学習モード"),
          h("h4", {}, "操作に合わせて解説します"),
          h("p", {}, "ボタンにマウスを乗せたり、コマンドを使ったりすると、ここに関係する用語の説明が表示されます。"),
          h("p", {}, "はじめての方は「チュートリアル」タブから始めるのがおすすめです。"),
          h("button", { class: "btn tonal", onclick: () => this.show("tutorial") }, icon("route"), "チュートリアルを見る"),
        ),
      );
      return;
    }
    this.body.replaceChildren(
      h("div", { class: "now-card" }, h("div", { class: "label" }, this.nowContext || "いま使っている機能"), h("h4", {}, t.term), h("div", {}, t.short)),
      this.termDetail(t, false),
    );
  }

  // ======================= 演習問題 =======================
  startExercise(id: string) {
    this.exercise = EXERCISES.find((e) => e.id === id) ?? null;
    this.exResult = null;
    this.tutorial = null;
    this.tab = "tutorial";
    this.setOpen(true);
    this.render();
  }

  private async gradeExercise() {
    const ex = this.exercise;
    if (!ex || !this.exHost || this.exBusy) return;
    this.exBusy = true;
    this.render();
    try {
      if (!this.targetCache.has(ex.id)) this.targetCache.set(ex.id, await this.exHost.metrics(ex.doc()));
      const target = this.targetCache.get(ex.id)!;
      const yours = await this.exHost.metrics(this.exHost.currentDoc());
      this.exResult = target ? grade(target, yours) : { pass: false, items: [], advice: "お手本を計算できませんでした。" };
      if (this.exResult.pass) markExerciseDone(ex.id);
    } finally {
      this.exBusy = false;
      this.render();
    }
  }

  private renderExercise(ex: Exercise) {
    const r = this.exResult;
    this.body.replaceChildren(
      h(
        "div",
        { class: "tut-run ex-run", "data-ex-run": ex.id },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "4px" } },
          h("button", { class: "icon-btn small", title: "一覧に戻る", onclick: () => ((this.exercise = null), (this.exResult = null), this.render()) }, icon("arrow_back")),
          h("strong", { style: { flex: "1", fontSize: "14.5px" } }, `演習：${ex.title}`),
          h("span", { class: "ex-level" }, ex.level),
        ),
        h("div", { class: "ex-task" }, ...this.richText(ex.task)),
        h(
          "div",
          { class: "ex-actions" },
          h("button", { class: "btn tonal small", "data-ex": "drawing", onclick: () => this.exHost?.showDrawing(ex.doc(), `演習：${ex.title}`) }, icon("description"), "お手本の図面"),
          h("button", { class: "btn text small", "data-ex": "new", onclick: () => this.exHost?.newPart(ex.title) }, icon("note_add"), "新しいパーツで始める"),
        ),
        h("details", { class: "ex-hints" }, h("summary", {}, "ヒントを見る"), h("ol", {}, ex.hints.map((s) => h("li", {}, ...this.richText(s))))),
        h(
          "button",
          { class: "btn filled", "data-ex": "grade", disabled: this.exBusy, onclick: () => this.gradeExercise() },
          icon(this.exBusy ? "hourglass_top" : "task_alt"),
          this.exBusy ? "採点中…" : "採点する",
        ),
        r
          ? h(
              "div",
              { class: `ex-result ${r.pass ? "pass" : "fail"}`, "data-ex-result": r.pass ? "pass" : "fail" },
              h("div", { class: "ex-verdict" }, icon(r.pass ? "celebration" : "error", "filled"), r.pass ? "合格！" : "もう少し"),
              r.items.length
                ? h(
                    "table",
                    { class: "ex-table" },
                    h("tr", {}, h("th", {}, ""), h("th", {}, "お手本"), h("th", {}, "あなた")),
                    r.items.map((it) => h("tr", { class: it.ok ? "ok" : "ng" }, h("td", {}, icon(it.ok ? "check" : "close"), it.label), h("td", {}, it.target), h("td", {}, it.yours))),
                  )
                : null,
              h("p", {}, r.advice),
              r.pass ? h("div", { class: "related" }, h("span", { style: { fontSize: "12px" } }, "この演習で使った用語："), ...ex.learn.map((id) => this.termChip(id))) : null,
            )
          : h("p", { class: "ex-note" }, "採点では、外形の大きさ・体積・表面積をお手本と比べます。作る順番や向き・位置は自由です。"),
      ),
    );
  }

  private renderTutorial() {
    if (this.exercise) return this.renderExercise(this.exercise);
    const t = this.tutorial;
    if (!t) {
      const exCards = EXERCISES.map((ex) =>
        h(
          "div",
          { class: `tut-card${isExerciseDone(ex.id) ? " done" : ""}`, role: "button", tabindex: "0", onclick: () => this.startExercise(ex.id), "data-ex-card": ex.id },
          h("div", { class: "num" }, isExerciseDone(ex.id) ? icon("check") : icon("edit_note")),
          h("div", {}, h("h4", {}, ex.title), h("p", {}, ex.summary), h("div", { class: "tut-meta" }, `${ex.level} ・ 自動採点`)),
        ),
      );
      this.body.replaceChildren(
        h("p", { style: { margin: "12px 8px 4px", fontSize: "13px", color: "var(--md-sys-color-on-surface-variant)", lineHeight: "1.7" } }, "手を動かしながら学べるガイドです。各ステップは、操作を終えると自動で次に進みます。"),
        ...TUTORIALS.map((tt, i) =>
          h(
            "div",
            { class: `tut-card${isTutorialDone(tt.id) ? " done" : ""}`, role: "button", tabindex: "0", onclick: () => this.startTutorial(tt.id), "data-tut": tt.id },
            h("div", { class: "num" }, isTutorialDone(tt.id) ? icon("check") : String(i + 1)),
            h(
              "div",
              {},
              h("h4", {}, tt.title),
              h("p", {}, tt.summary),
              h("div", { class: "tut-meta" }, `${tt.level} ・ 約${tt.minutes}分 ・ 学べる用語: ${tt.learn.map((id) => term(id)?.term ?? id).join("、")}`),
            ),
          ),
        ),
        h("h3", { class: "ex-head" }, icon("edit_note"), "演習問題（自動採点）"),
        h("p", { style: { margin: "0 8px 4px", fontSize: "13px", color: "var(--md-sys-color-on-surface-variant)", lineHeight: "1.7" } }, "お手本の図面を見て、手順を見ずに自分で作ってみましょう。できたら「採点する」で、形が合っているかを自動で判定します。"),
        ...exCards,
      );
      return;
    }
    const done = this.tutStep >= t.steps.length;
    this.body.replaceChildren(
      h(
        "div",
        { class: "tut-run" },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "4px" } },
          h("button", { class: "icon-btn small", title: "一覧に戻る", onclick: () => this.stopTutorial() }, icon("arrow_back")),
          h("strong", { style: { flex: "1", fontSize: "14.5px" } }, t.title),
        ),
        h("div", { class: "tut-progress" }, h("div", { style: { width: `${(Math.min(this.tutStep, t.steps.length) / t.steps.length) * 100}%` } })),
        done
          ? h(
              "div",
              { class: "tut-celebrate" },
              icon("celebration", "filled"),
              h("h3", {}, "チュートリアル完了！"),
              h("p", {}, "このチュートリアルで出てきた用語："),
              h("div", { class: "related", style: { justifyContent: "center" } }, t.learn.map((id) => this.termChip(id))),
              h("div", { style: { marginTop: "16px" } }, h("button", { class: "btn filled", onclick: () => this.stopTutorial() }, "ほかのチュートリアルへ")),
            )
          : null,
        ...t.steps.map((s, i) =>
          h(
            "div",
            { class: `tut-step${i === this.tutStep ? " current" : i < this.tutStep ? " done" : ""}` },
            h("div", { class: "dot" }, i < this.tutStep ? icon("check") : String(i + 1)),
            h(
              "div",
              {},
              h("div", { class: "title" }, s.title),
              i === this.tutStep ? h("div", {}, ...this.richText(s.body)) : null,
              i === this.tutStep && s.why ? h("div", { class: "why" }, h("strong", {}, "なぜ？ "), ...this.richText(s.why)) : null,
            ),
          ),
        ),
        !done
          ? h(
              "div",
              { style: { display: "flex", justifyContent: "flex-end", marginTop: "8px" } },
              h(
                "button",
                {
                  class: "btn text small",
                  title: "うまく判定されないときは手動で進めます",
                  onclick: () => {
                    this.tutStep++;
                    this.update();
                    this.render();
                  },
                },
                "このステップをスキップ",
                icon("skip_next"),
              ),
            )
          : null,
      ),
    );
  }

  /** SOLIDWORKS / Fusion との対応表 */
  private renderTermMap(head: HTMLElement) {
    const search = h("input", {
      type: "search",
      placeholder: "コマンド名で検索（どのソフトの名前でも）",
      value: this.q,
      "aria-label": "対応表の検索",
      oninput: () => ((this.q = search.value), renderRows()),
      onkeydown: (e: KeyboardEvent) => e.stopPropagation(),
    });
    const table = h("table", { class: "map-table" });
    const renderRows = () => {
      const q = this.q.trim().toLowerCase();
      const rows: HTMLElement[] = [h("tr", {}, h("th", {}, "このアプリ"), h("th", {}, "SOLIDWORKS"), h("th", {}, "Fusion"))];
      for (const g of TERM_MAP) {
        const list = g.rows
          .map((r) => ({ r, t: term(r.term) }))
          .filter(({ r, t }) => !q || [r.app, t?.term, t?.en, t?.aka?.solidworks, t?.aka?.fusion].some((s) => s?.toLowerCase().includes(q)));
        if (!list.length) continue;
        rows.push(h("tr", { class: "grp" }, h("td", { colspan: "3" }, g.group)));
        for (const { r, t } of list)
          rows.push(
            h(
              "tr",
              { class: "row", onclick: () => this.openTerm(r.term), title: `${r.where}（クリックで用語の説明）`, "data-map": r.term },
              h("td", {}, h("div", { class: "map-app" }, r.app), h("div", { class: "where" }, r.where)),
              h("td", {}, t?.aka?.solidworks ?? h("span", { class: "none" }, "—")),
              h("td", {}, t?.aka?.fusion ?? h("span", { class: "none" }, "—")),
            ),
          );
      }
      if (rows.length === 1) rows.push(h("tr", {}, h("td", { colspan: "3", class: "tree-empty" }, "見つかりませんでした。")));
      table.replaceChildren(...rows);
    };
    renderRows();
    this.body.replaceChildren(head, h("p", { class: "map-note" }, "このアプリのコマンドが、SOLIDWORKS と Fusion では何という名前なのかの一覧です。行をクリックすると用語の説明を開きます。「—」は同じ名前のコマンドがないか、確かでないものです。"), h("div", { class: "search" }, icon("search"), search), table);
    if (this.q) setTimeout(() => search.focus());
  }

  private renderGlossary() {
    if (this.termId) {
      const t = term(this.termId)!;
      this.body.replaceChildren(
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "4px", padding: "6px 0 0" } },
          h(
            "button",
            {
              class: "icon-btn small",
              title: "戻る",
              onclick: () => {
                this.termId = this.history.pop() ?? null;
                this.render();
              },
            },
            icon("arrow_back"),
          ),
          h("span", { style: { fontSize: "12px", color: "var(--md-sys-color-on-surface-variant)" } }, "用語辞典"),
        ),
        this.termDetail(t, true),
      );
      return;
    }
    const viewSwitch = h(
      "div",
      { class: "filter-chips gview" },
      h("button", { class: `filter-chip${this.gView === "list" ? " on" : ""}`, "data-gview": "list", onclick: () => ((this.gView = "list"), this.render()) }, icon("menu_book"), "用語一覧"),
      h("button", { class: `filter-chip${this.gView === "map" ? " on" : ""}`, "data-gview": "map", onclick: () => ((this.gView = "map"), this.render()) }, icon("swap_horiz"), "SW・Fusion 対応表"),
    );
    if (this.gView === "map") return this.renderTermMap(viewSwitch);
    const search = h("input", {
      type: "search",
      placeholder: "用語を検索（日本語・英語・SOLIDWORKS/Fusion 名）",
      value: this.q,
      "aria-label": "用語検索",
      oninput: () => {
        this.q = search.value;
        renderList();
      },
      onkeydown: (e: KeyboardEvent) => e.stopPropagation(),
    });
    const list = h("ul", { class: "term-list" });
    const renderList = () => {
      const q = this.q.trim().toLowerCase();
      // 名前が一致するものを先に、説明文だけに出てくるものを後に並べる
      const score = (t: GlossaryTerm) => {
        if (!q) return 1;
        const name = [t.term, t.reading, t.en].map((s) => s?.toLowerCase() ?? "");
        if (name.some((s) => s === q)) return 5;
        if (name.some((s) => s.startsWith(q))) return 4;
        if (name.some((s) => s.includes(q))) return 3;
        if ([t.aka?.solidworks, t.aka?.fusion, ...(t.aka?.other ?? [])].some((s) => s?.toLowerCase().includes(q))) return 2;
        return t.short.toLowerCase().includes(q) || t.body.toLowerCase().includes(q) ? 1 : 0;
      };
      const items = GLOSSARY.filter((t) => this.cat === "all" || t.category === this.cat)
        .map((t) => ({ t, s: score(t) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.t);
      list.replaceChildren(
        ...items.map((t) =>
          h("li", { class: "term-row", onclick: () => this.openTerm(t.id), "data-term": t.id }, h("span", { class: "t" }, t.term), h("span", { class: "en" }, t.en), h("div", { class: "s" }, t.short)),
        ),
        ...(items.length === 0 ? [h("li", { class: "tree-empty" }, "見つかりませんでした。")] : []),
      );
    };
    renderList();
    const chips = h(
      "div",
      { class: "filter-chips" },
      CATS.map((c) =>
        h(
          "button",
          {
            class: `filter-chip${this.cat === c.id ? " on" : ""}`,
            onclick: () => {
              this.cat = c.id;
              this.render();
            },
          },
          c.label,
        ),
      ),
    );
    this.body.replaceChildren(viewSwitch, h("div", { class: "search" }, icon("search"), search), chips, list);
    if (this.q) setTimeout(() => search.focus());
  }

  private termChip(id: string) {
    const t = term(id);
    return t ? h("button", { class: "filter-chip", onclick: () => this.openTerm(id) }, t.term) : null;
  }

  private termDetail(t: GlossaryTerm, full: boolean) {
    return h(
      "article",
      { class: "term-detail" },
      full ? h("div", { class: "reading" }, t.reading ?? "") : null,
      full ? h("h2", {}, t.term) : null,
      full ? h("div", { class: "reading" }, t.en) : null,
      full ? h("div", { class: "lead" }, t.short) : null,
      t.aka && (t.aka.solidworks || t.aka.fusion || t.aka.other?.length)
        ? h(
            "dl",
            { class: "aka" },
            t.aka.solidworks ? [h("dt", {}, "SOLIDWORKS"), h("dd", {}, t.aka.solidworks)] : null,
            t.aka.fusion ? [h("dt", {}, "Fusion"), h("dd", {}, t.aka.fusion)] : null,
            t.aka.other?.length ? [h("dt", {}, "別名"), h("dd", {}, t.aka.other.join("、"))] : null,
          )
        : null,
      ...t.body.split("\n\n").map((p) => h("p", {}, ...this.autoLink(p, t.id))),
      t.example ? [h("h3", {}, icon("lightbulb"), "例"), h("p", {}, ...this.autoLink(t.example, t.id))] : null,
      t.tips?.length ? [h("h3", {}, icon("tips_and_updates"), "コツ・よくある間違い"), h("ul", {}, t.tips.map((x) => h("li", {}, ...this.autoLink(x, t.id))))] : null,
      t.related?.length ? [h("h3", {}, icon("link"), "関連する用語"), h("div", { class: "related" }, t.related.map((id) => this.termChip(id)))] : null,
    );
  }

  /** [[id]] / [[id|text]] 記法をリンクに */
  richText(s: string): (Node | string)[] {
    const out: (Node | string)[] = [];
    const re = /\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g;
    let last = 0;
    for (let m; (m = re.exec(s)); ) {
      out.push(s.slice(last, m.index));
      const id = m[1];
      out.push(h("span", { class: "term-link", role: "link", tabindex: "0", onclick: () => this.openTerm(id) }, m[2] ?? term(id)?.term ?? id));
      last = re.lastIndex;
    }
    out.push(s.slice(last));
    return out;
  }

  /** 説明文中の用語を自動でリンクにする（各用語1回まで） */
  autoLink(s: string, selfId?: string): (Node | string)[] {
    const used = new Set<string>(selfId ? [selfId] : []);
    let parts: (Node | string)[] = [s];
    for (const { s: word, id } of LINKABLE) {
      if (used.has(id)) continue;
      const next: (Node | string)[] = [];
      let done = false;
      for (const p of parts) {
        if (done || typeof p !== "string") {
          next.push(p);
          continue;
        }
        const i = p.indexOf(word);
        if (i < 0) {
          next.push(p);
          continue;
        }
        next.push(p.slice(0, i), h("span", { class: "term-link", role: "link", tabindex: "0", onclick: () => this.openTerm(id) }, word), p.slice(i + word.length));
        done = true;
        used.add(id);
      }
      parts = next;
    }
    return parts.filter((p) => p !== "");
  }
}
