// ホーム画面：新規作成・最近のファイル・サンプルとチュートリアル・学習の進み具合・お知らせ。
// 起動したときに出し、上のバーの「ホーム」ボタンでいつでも開ける。
import { h, icon, tip } from "./components";
import { recentFiles, type RecentEntry } from "./files";
import { TUTORIALS, isTutorialDone } from "../learn/tutorials";
import { EXERCISES, isExerciseDone } from "../learn/exercises";
import { GLOSSARY } from "../learn/glossary";
import { NEWS, cmpVersion } from "./news";

declare const __APP_VERSION__: string;
export const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";

export interface HomeHost {
  newPart(): void;
  newAssembly(): void;
  openFile(): void;
  openRecent(e: RecentEntry): void;
  loadSample(): void;
  startTutorial(id: string): void;
  startExercise(id: string): void;
  openGlossary(): void;
  /** いま開いているもの（ホームを閉じて戻る先） */
  current(): { name: string; kind: "part" | "assembly"; features: number };
}

// ---------- サムネイル（最近のファイルの絵） ----------
const THUMB_KEY = "katachi-thumbs";
const THUMB_MAX = 30;
type Thumbs = Record<string, { at: number; url: string }>;
function loadThumbs(): Thumbs {
  try {
    return JSON.parse(localStorage.getItem(THUMB_KEY) ?? "{}");
  } catch {
    return {};
  }
}
/** ファイルの絵を覚える（古いものから消して、30 個まで） */
export function saveThumb(id: string, url: string) {
  const t = loadThumbs();
  t[id] = { at: Date.now(), url };
  const keys = Object.keys(t).sort((a, b) => t[b].at - t[a].at);
  for (const k of keys.slice(THUMB_MAX)) delete t[k];
  try {
    localStorage.setItem(THUMB_KEY, JSON.stringify(t));
  } catch {
    /* いっぱいなら覚えない */
  }
}

// ---------- 学習の記録 ----------
const SEEN_KEY = "terms-seen";
/** 用語辞典で読んだ用語を覚える */
export function markTermSeen(id: string) {
  try {
    const s = new Set<string>(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]"));
    if (s.has(id)) return;
    s.add(id);
    localStorage.setItem(SEEN_KEY, JSON.stringify([...s]));
  } catch {
    /* 覚えられなくても続ける */
  }
}
export function termsSeen(): number {
  try {
    const ids = new Set(GLOSSARY.map((g) => g.id));
    return (JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]).filter((x) => ids.has(x)).length;
  } catch {
    return 0;
  }
}

// ---------- 起動時に出すか ----------
const SHOW_KEY = "katachi-home";
/** 起動時にホームを出すか。自動テスト（webdriver）では、"on" のときだけ出す */
export function homeAtStartup(): boolean {
  try {
    const v = localStorage.getItem(SHOW_KEY);
    if (v === "off") return false;
    if (navigator.webdriver) return v === "on";
    return true;
  } catch {
    return true;
  }
}
function setHomeAtStartup(on: boolean) {
  try {
    localStorage.setItem(SHOW_KEY, on ? "on" : "off");
  } catch {
    /* ignore */
  }
}

const fmtDate = (t: number) => {
  const d = new Date(t);
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return `今日 ${d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}`;
  if (days === 1) return "昨日";
  if (days < 7) return `${days} 日前`;
  return d.toLocaleDateString("ja-JP");
};

export class Home {
  readonly el = h("div", { class: "home", role: "dialog", "aria-label": "ホーム", hidden: true });
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.isOpen) {
      e.stopPropagation();
      this.close();
    }
  };
  constructor(private host: HomeHost) {
    document.body.append(this.el);
  }

  get isOpen() {
    return !this.el.hidden;
  }

  /** 開いたときに、それまでに見たお知らせの版（描き直しても NEW の印が消えないように、開く時に覚えておく） */
  private seenNews = "0.0.0";

  async open() {
    if (!this.isOpen) {
      try {
        this.seenNews = localStorage.getItem("news-seen") ?? "0.0.0";
      } catch {
        this.seenNews = "0.0.0";
      }
    }
    await this.render();
    this.el.hidden = false;
    document.addEventListener("keydown", this.onKey, true);
    // お知らせを見たことにする（次の版まで「新しい」の印を出さない）
    try {
      localStorage.setItem("news-seen", NEWS[0].version);
    } catch {
      /* ignore */
    }
  }

  /** 開いていれば、いまの状態で描き直す */
  async refresh() {
    if (this.isOpen) await this.render();
  }

  close() {
    this.el.hidden = true;
    document.removeEventListener("keydown", this.onKey, true);
  }

  /**
   * 起動の準備（形状カーネルの読み込み・前回の作業の復元）が終わる時。
   * ホームは準備より先に出すので、それまでに押されたボタンは、準備が終わってから実行する（復元で上書きされないように）
   */
  ready: Promise<void> = Promise.resolve();
  private acting = false;

  /** ボタンを押したら、ホームを閉じてから実行する */
  private act(run: () => void) {
    return async () => {
      if (this.acting) return;
      this.acting = true;
      this.el.classList.add("home-wait");
      try {
        await this.ready;
      } finally {
        this.acting = false;
        this.el.classList.remove("home-wait");
      }
      this.close();
      run();
    };
  }

  private async render() {
    const host = this.host;
    const cur = host.current();
    const recent = (await recentFiles()).filter((e) => e.kind === "part" || e.kind === "assembly").slice(0, 12);
    const thumbs = loadThumbs();
    const seenNews = this.seenNews;

    const startCard = (ic: string, title: string, sub: string, run: () => void, attrs: Record<string, string> = {}, primary = false) =>
      h("button", { class: `home-start${primary ? " primary" : ""}`, onclick: this.act(run), ...attrs }, icon(ic), h("span", { class: "t" }, title), h("span", { class: "s" }, sub));

    // ---- はじめる ----
    const start = h(
      "div",
      { class: "home-starts" },
      cur.features > 0 ? startCard("arrow_back", "作業に戻る", `${cur.kind === "assembly" ? "アセンブリ" : "パーツ"}「${cur.name}」`, () => {}, { "data-home": "back" }, true) : null,
      startCard("note_add", "新しいパーツ", "スケッチから形を作る", () => host.newPart(), { "data-home": "new-part" }, cur.features === 0),
      startCard("widgets", "新しいアセンブリ", "部品を組み立てる", () => host.newAssembly(), { "data-home": "new-asm" }),
      startCard("folder_open", "ファイルを開く", "パーツ（.mcad.json）", () => host.openFile(), { "data-home": "open" }),
    );

    // ---- 最近のファイル ----
    const recentCards = recent.map((e) => {
      const th = thumbs[e.id]?.url;
      return h(
        "button",
        { class: "home-file", "data-home-recent": e.id, onclick: this.act(() => host.openRecent(e)), title: e.name },
        h("div", { class: "home-thumb" }, th ? h("img", { src: th, alt: "" }) : icon(e.kind === "assembly" ? "widgets" : "deployed_code")),
        h("span", { class: "home-file-name" }, e.name.replace(/\.(mcad\.json|masm\.json|json)$/i, "")),
        h("span", { class: "home-file-sub" }, icon(e.kind === "assembly" ? "widgets" : "deployed_code"), e.kind === "assembly" ? "アセンブリ" : "パーツ", "・", fmtDate(e.at)),
      );
    });
    const recentSec = h(
      "section",
      { class: "home-sec home-recent" },
      h("h3", {}, icon("history"), "最近のファイル"),
      recentCards.length ? h("div", { class: "home-files" }, recentCards) : h("p", { class: "home-empty" }, "まだありません。保存したり開いたりしたファイルが、ここに絵つきで並びます。"),
    );

    // ---- サンプルとチュートリアル ----
    const nextTut = TUTORIALS.find((t) => !isTutorialDone(t.id));
    const tutItem = (t: (typeof TUTORIALS)[number]) => {
      const done = isTutorialDone(t.id);
      return h(
        "button",
        { class: `home-learn-item${done ? " done" : ""}`, "data-home-tut": t.id, onclick: this.act(() => host.startTutorial(t.id)) },
        icon(done ? "check_circle" : "play_circle"),
        h("span", { class: "t" }, t.title, h("small", {}, `${t.level}・${t.minutes} 分`)),
      );
    };
    const exItem = (x: (typeof EXERCISES)[number]) => {
      const done = isExerciseDone(x.id);
      return h(
        "button",
        { class: `home-learn-item${done ? " done" : ""}`, "data-home-ex": x.id, onclick: this.act(() => host.startExercise(x.id)) },
        icon(done ? "check_circle" : "edit_note"),
        h("span", { class: "t" }, x.title, h("small", {}, x.level)),
      );
    };
    const learnSec = h(
      "section",
      { class: "home-sec home-learn" },
      h("h3", {}, icon("school"), "サンプルとチュートリアル"),
      h(
        "div",
        { class: "home-learn-top" },
        h("button", { class: "home-feature", "data-home": "sample", onclick: this.act(() => host.loadSample()) }, icon("category"), h("span", { class: "t" }, "サンプルを開く"), h("span", { class: "s" }, "取り付けブラケットの作り方を、履歴で見られます")),
        h("button", { class: "home-feature", "data-home": "glossary", onclick: this.act(() => host.openGlossary()) }, icon("menu_book"), h("span", { class: "t" }, "用語辞典"), h("span", { class: "s" }, `${GLOSSARY.length} 語。SOLIDWORKS・Fusion での呼び名つき`)),
      ),
      h("div", { class: "home-learn-cols" }, h("div", {}, h("h4", {}, "チュートリアル"), ...TUTORIALS.map(tutItem)), h("div", {}, h("h4", {}, "練習問題"), ...EXERCISES.map(exItem))),
    );

    // ---- 学習の進み具合 ----
    const tDone = TUTORIALS.filter((t) => isTutorialDone(t.id)).length;
    const eDone = EXERCISES.filter((x) => isExerciseDone(x.id)).length;
    const seen = termsSeen();
    const bar = (label: string, n: number, all: number, key: string) =>
      h(
        "div",
        { class: "home-bar", "data-home-progress": key },
        h("div", { class: "home-bar-label" }, h("span", {}, label), h("span", { class: "n" }, `${n} / ${all}`)),
        h("div", { class: "home-bar-track" }, h("div", { class: "home-bar-fill", style: { width: `${all ? Math.round((n / all) * 100) : 0}%` } })),
      );
    const progressSec = h(
      "section",
      { class: "home-sec home-progress" },
      h("h3", {}, icon("trending_up"), "学習の進み具合"),
      bar("チュートリアル", tDone, TUTORIALS.length, "tutorials"),
      bar("練習問題", eDone, EXERCISES.length, "exercises"),
      bar("読んだ用語", seen, GLOSSARY.length, "terms"),
      nextTut
        ? h("button", { class: "home-next", "data-home": "next", onclick: this.act(() => host.startTutorial(nextTut.id)) }, icon("flag"), h("span", {}, h("small", {}, "次のおすすめ"), nextTut.title))
        : h("p", { class: "home-empty" }, "チュートリアルはすべて終わりました。練習問題にも挑戦してみましょう。"),
    );

    // ---- お知らせ ----
    const newsSec = h(
      "section",
      { class: "home-sec home-news" },
      h("h3", {}, icon("campaign"), "お知らせ・新しい機能"),
      ...NEWS.slice(0, 3).map((n) =>
        h(
          "article",
          { class: "home-news-item", "data-home-news": n.version },
          h("div", { class: "home-news-head" }, h("span", { class: "v" }, `v${n.version}`), cmpVersion(n.version, seenNews) > 0 ? h("span", { class: "new" }, "NEW") : null, h("span", { class: "d" }, n.date)),
          h("div", { class: "home-news-title" }, n.title),
          h("ul", {}, n.items.map((it) => h("li", {}, it))),
        ),
      ),
    );

    // ---- 起動時に出すか ----
    const sw = h("input", { type: "checkbox", role: "switch", "data-home": "startup", "aria-label": "起動時にホームを表示" });
    sw.checked = (() => {
      try {
        return localStorage.getItem(SHOW_KEY) !== "off";
      } catch {
        return true;
      }
    })();
    sw.addEventListener("change", () => setHomeAtStartup(sw.checked));

    this.el.replaceChildren(
      h(
        "div",
        { class: "home-inner" },
        h(
          "header",
          { class: "home-head" },
          h("img", { class: "home-logo", src: `${import.meta.env.BASE_URL}icon.svg`, alt: "" }),
          h("div", { class: "home-title" }, h("h2", {}, "カタチラボ"), h("span", {}, `v${APP_VERSION}・作りながら学べる 3D CAD`)),
          h("div", { class: "grow" }),
          tip(h("button", { class: "icon-btn", "aria-label": "ホームを閉じる", "data-home": "close", onclick: () => this.close() }, icon("close")), { title: "ホームを閉じる", key: "Esc" }),
        ),
        start,
        h("div", { class: "home-grid" }, h("div", { class: "home-main" }, recentSec, learnSec), h("div", { class: "home-side" }, progressSec, newsSec)),
        h("footer", { class: "home-foot" }, h("label", { class: "switch-row" }, h("span", {}, "起動したときにホームを表示する"), h("span", { class: "switch" }, sw, h("span", { class: "track" })))),
      ),
    );
  }
}
