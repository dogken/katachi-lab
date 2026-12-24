// タイムライン（Fusion の画面下の履歴）：フィーチャーを作った順に左から並べ、ロールバックの位置（つまみ）を動かせる。
// クリックで選択、ダブルクリックで編集、右クリックでメニュー（フィーチャーツリーと同じ）。
import { h, icon, tip } from "./components";
import type { Feature } from "../model/types";

export interface TimelineHost {
  features(): Feature[];
  /** ここまでを計算する（null なら最後まで） */
  rollback(): string | null;
  setRollback(id: string | null): void;
  /** エラーの説明（なければ null） */
  error(id: string): string | null;
  selected(): string | null;
  select(id: string): void;
  edit(id: string): void;
  menu(f: Feature, x: number, y: number): void;
  icon(f: Feature): string;
  describe(f: Feature): string;
  termOf(f: Feature): string | undefined;
}

export class Timeline {
  readonly el = h("div", { class: "timeline", role: "toolbar", "aria-label": "タイムライン（履歴）" });
  private list = h("div", { class: "tl-list" });
  private dragging = false;

  constructor(private host: TimelineHost) {
    const btn = (ic: string, title: string, key: string, run: () => void) => tip(h("button", { class: "icon-btn small", "aria-label": title, "data-tl": key, onclick: run }, icon(ic)), { title });
    const go = (d: number | "start" | "end") => {
      const fs = this.host.features();
      if (!fs.length) return;
      const cur = this.index();
      const i = d === "start" ? 0 : d === "end" ? fs.length - 1 : Math.max(0, Math.min(fs.length - 1, cur + d));
      this.host.setRollback(i >= fs.length - 1 ? null : fs[i].id);
    };
    this.el.append(
      tip(h("div", { class: "tl-label" }, icon("history"), h("span", {}, "タイムライン")), { title: "タイムライン（履歴）", termId: "timeline", text: "フィーチャーを作った順に並べています。右の ▼ のつまみをドラッグすると、その時点まで巻き戻して見られます（ロールバック）。ダブルクリックで編集、右クリックでメニュー。" }),
      h("div", { class: "tl-btns" }, btn("first_page", "最初まで戻す", "start", () => go("start")), btn("chevron_left", "1 つ戻す", "prev", () => go(-1)), btn("chevron_right", "1 つ進める", "next", () => go(1)), btn("last_page", "最後まで進める", "end", () => go("end"))),
      this.list,
    );
    // 縦のホイールで横にスクロール
    this.list.addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && this.list.scrollWidth > this.list.clientWidth) {
          this.list.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false },
    );
  }

  /** ロールバックの位置（何番目のフィーチャーまで計算するか） */
  private index(): number {
    const fs = this.host.features();
    const rb = this.host.rollback();
    const i = rb ? fs.findIndex((f) => f.id === rb) : -1;
    return i < 0 ? fs.length - 1 : i;
  }

  render() {
    if (this.dragging) return;
    const fs = this.host.features();
    const at = this.index();
    const sel = this.host.selected();
    const items: HTMLElement[] = [];
    fs.forEach((f, i) => {
      const err = this.host.error(f.id);
      const chip = h(
        "button",
        {
          class: `tl-item${i > at ? " rolled" : ""}${f.suppressed ? " suppressed" : ""}${err ? " error" : ""}${sel === f.id ? " selected" : ""}${f.type === "sketch" ? " sketch" : ""}`,
          "data-tl-feature": f.id,
          "aria-label": f.name,
          onclick: () => this.host.select(f.id),
          ondblclick: () => this.host.edit(f.id),
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            this.host.select(f.id);
            this.host.menu(f, e.clientX, e.clientY);
          },
        },
        icon(this.host.icon(f)),
        err ? h("span", { class: "tl-err" }) : null,
      );
      tip(chip, () => ({ title: `${i + 1}. ${f.name}`, text: err ? `⚠ ${err}` : `${this.host.describe(f)}（ダブルクリックで編集）`, termId: this.host.termOf(f) }));
      items.push(chip);
      if (i === at) items.push(this.marker());
    });
    if (!fs.length) items.push(h("span", { class: "tl-empty" }, "フィーチャーを作ると、ここに作った順に並びます。"));
    this.list.replaceChildren(...items);
    // つまみが見えるようにスクロール
    const mk = this.list.querySelector<HTMLElement>(".tl-marker");
    if (mk && (mk.offsetLeft < this.list.scrollLeft || mk.offsetLeft > this.list.scrollLeft + this.list.clientWidth - 20)) this.list.scrollLeft = mk.offsetLeft - this.list.clientWidth / 2;
  }

  /** ロールバックのつまみ（ドラッグで、フィーチャーの間に動かす） */
  private marker(): HTMLElement {
    const mk = h("div", { class: "tl-marker", role: "slider", "aria-label": "ロールバックの位置", tabindex: "0", "data-tl": "marker" });
    tip(mk, { title: "ロールバックのつまみ", termId: "rollback", text: "左右にドラッグすると、その時点まで巻き戻して見られます。右端まで戻すと、すべてのフィーチャーが計算されます。← → キーでも動かせます。" });
    mk.addEventListener("keydown", (e) => {
      const fs = this.host.features();
      const at = this.index();
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      e.stopPropagation();
      const i = Math.max(0, Math.min(fs.length - 1, at + (e.key === "ArrowLeft" ? -1 : 1)));
      this.host.setRollback(i >= fs.length - 1 ? null : fs[i].id);
      setTimeout(() => this.list.querySelector<HTMLElement>(".tl-marker")?.focus());
    });
    mk.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      mk.setPointerCapture(e.pointerId);
      this.dragging = true;
      mk.classList.add("dragging");
      const fs = this.host.features();
      let last = this.index();
      const x0 = e.clientX;
      const move = (ev: PointerEvent) => {
        // つまみは DOM の中で動かさない（動かすとマウスの追跡が外れる）。見た目だけ横にずらす
        mk.style.transform = `translateX(${ev.clientX - x0}px)`;
        // マウスの位置に一番近い「フィーチャーとフィーチャーの間」を探す
        const chips = [...this.list.querySelectorAll<HTMLElement>(".tl-item")];
        let best = last, bd = Infinity;
        chips.forEach((c, i) => {
          const r = c.getBoundingClientRect();
          const d = Math.abs(ev.clientX - (r.right + 4));
          if (d < bd) (bd = d), (best = i);
        });
        if (best === last) return;
        last = best;
        chips.forEach((c, i) => c.classList.toggle("rolled", i > best));
        this.host.setRollback(best >= fs.length - 1 ? null : fs[best].id);
      };
      const up = () => {
        mk.removeEventListener("pointermove", move);
        mk.removeEventListener("pointerup", up);
        mk.removeEventListener("pointercancel", up);
        mk.classList.remove("dragging");
        mk.style.transform = "";
        this.dragging = false;
        this.render();
      };
      mk.addEventListener("pointermove", move);
      mk.addEventListener("pointerup", up);
      mk.addEventListener("pointercancel", up);
    });
    return mk;
  }
}
