// 履歴の再生：フィーチャーを 1 つずつ順に作り直して、「この形はどうやって作られたか」を見せる。
// ロールバックの位置（store.rollback）を一時的に動かすだけなので、パーツの中身は変わらない（Undo の履歴にも残らない）。
import { h, icon } from "./components";
import type { Feature } from "../model/types";

export interface PlaybackHost {
  /** 再生するフィーチャー（抑制していないもの、作った順） */
  features(): Feature[];
  /** そのフィーチャーまでを計算して表示し、表示し終わるまで待つ */
  show(id: string): Promise<void>;
  /** 再生を終えて、元のロールバック位置に戻す */
  restore(): void;
  /** フィーチャーの種類の名前・アイコン・説明 */
  describe(f: Feature): { kind: string; icon: string; short: string; termId?: string };
  /** 説明の用語をクリックしたとき */
  openTerm(id: string): void;
  /** 再生の画面の表示が変わったとき（ツリーの強調など） */
  onStep?(f: Feature | null): void;
}

const SPEEDS = [
  { label: "ゆっくり", ms: 2600 },
  { label: "ふつう", ms: 1500 },
  { label: "速い", ms: 700 },
];

export class Playback {
  readonly el: HTMLElement;
  active = false;
  playing = false;
  i = 0;
  private list: Feature[] = [];
  private timer = 0;
  private speed = 1;
  /** 表示の要求の世代（スライダーを速く動かしたとき、古い要求を捨てる） */
  private gen = 0;

  constructor(private host: PlaybackHost) {
    this.el = h("div", { class: "playback", hidden: true, role: "region", "aria-label": "履歴の再生", "data-playback": "bar" });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") (e.stopPropagation(), this.close());
    });
  }

  open() {
    this.list = this.host.features();
    if (!this.list.length) return false;
    this.active = true;
    this.el.hidden = false;
    this.i = 0;
    void this.go(0).then(() => this.play());
    return true;
  }

  close() {
    if (!this.active) return;
    this.pause();
    this.active = false;
    this.el.hidden = true;
    this.gen++;
    this.host.onStep?.(null);
    this.host.restore();
  }

  play() {
    if (!this.active) return;
    if (this.i >= this.list.length - 1) void this.go(0);
    this.playing = true;
    this.render();
    this.schedule();
  }

  pause() {
    this.playing = false;
    clearTimeout(this.timer);
    this.render();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!this.playing) return;
    this.timer = window.setTimeout(async () => {
      if (!this.playing) return;
      if (this.i >= this.list.length - 1) return this.pause();
      await this.go(this.i + 1);
      this.schedule();
    }, SPEEDS[this.speed].ms);
  }

  /** n 番目のフィーチャーまでを表示する */
  async go(n: number) {
    if (!this.active) return;
    this.i = Math.max(0, Math.min(this.list.length - 1, n));
    const f = this.list[this.i];
    const g = ++this.gen;
    this.render();
    this.host.onStep?.(f);
    await this.host.show(f.id);
    if (g !== this.gen) return;
  }

  step(d: number) {
    this.pause();
    void this.go(this.i + d);
  }

  private render() {
    if (!this.active) return;
    const f = this.list[this.i];
    const d = this.host.describe(f);
    const n = this.list.length;
    const btn = (id: string, ic: string, label: string, run: () => void, disabled = false) =>
      h("button", { class: "icon-btn", "data-pb": id, "aria-label": label, title: label, disabled, onclick: run }, icon(ic));
    const slider = h("input", { type: "range", class: "pb-slider", min: "0", max: String(n - 1), step: "1", value: String(this.i), "aria-label": "何番目のフィーチャーまで表示するか", "data-pb": "slider" }) as HTMLInputElement;
    slider.addEventListener("input", () => {
      this.pause();
      void this.go(Number(slider.value));
    });
    this.el.replaceChildren(
      h(
        "div",
        { class: "pb-caption" },
        h("span", { class: "pb-count", "data-pb": "count" }, `${this.i + 1} / ${n}`),
        icon(d.icon),
        h(
          "div",
          { class: "pb-text" },
          h("div", { class: "pb-title" }, h("strong", { "data-pb": "name" }, f.name), h("span", { class: "pb-kind" }, d.kind)),
          h("div", { class: "pb-short" }, d.short, d.termId ? h("button", { class: "pb-more", onclick: () => this.host.openTerm(d.termId!) }, "くわしく") : null),
        ),
      ),
      h(
        "div",
        { class: "pb-controls" },
        btn("first", "first_page", "最初へ", () => (this.pause(), void this.go(0)), this.i === 0),
        btn("prev", "chevron_left", "1 つ前へ", () => this.step(-1), this.i === 0),
        h(
          "button",
          { class: "btn filled small pb-play", "data-pb": "play", onclick: () => (this.playing ? this.pause() : this.play()) },
          icon(this.playing ? "pause" : "play_arrow"),
          this.playing ? "止める" : this.i >= n - 1 ? "もう一度" : "再生",
        ),
        btn("next", "chevron_right", "1 つ先へ", () => this.step(1), this.i >= n - 1),
        btn("last", "last_page", "最後へ", () => (this.pause(), void this.go(n - 1)), this.i >= n - 1),
        slider,
        h(
          "div",
          { class: "pb-speed", role: "group", "aria-label": "再生の速さ" },
          ...SPEEDS.map((s, k) =>
            h(
              "button",
              {
                class: `pb-speed-btn${k === this.speed ? " on" : ""}`,
                "aria-pressed": String(k === this.speed),
                onclick: () => {
                  this.speed = k;
                  this.render();
                  this.schedule();
                },
              },
              s.label,
            ),
          ),
        ),
        btn("close", "close", "再生を終える（Esc）", () => this.close()),
      ),
    );
  }
}
