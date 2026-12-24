// 計測ツール：面・エッジを1つ選ぶとその情報、2つ選ぶと距離・角度を表示
import type { MeasureRef, MeasureResult } from "../model/types";
import type { Pick } from "../viewer/viewport";
import { h, icon, tip } from "./components";

export class MeasurePanel {
  el: HTMLElement;
  picks: Pick[] = [];
  private body = h("div", { class: "pane-body" });
  private result: MeasureResult | null = null;
  private busy = false;

  constructor(
    private run: (refs: MeasureRef[], picks: Pick[]) => Promise<MeasureResult>,
    private onClose: () => void,
    private openTerm: (id: string) => void,
    private showSel: (picks: Pick[]) => void,
  ) {
    this.el = h(
      "section",
      { class: "pane prop", "aria-label": "計測" },
      h("div", { class: "pane-header" }, icon("square_foot"), h("span", { class: "grow" }, "計測"), tip(h("button", { class: "icon-btn small", onclick: () => this.onClose(), "data-cmd": "close-measure" }, icon("close")), { title: "閉じる", key: "Esc" })),
      this.body,
    );
    this.render();
  }

  async add(p: Pick) {
    if (p.kind === "plane") return;
    if (this.picks.length >= 2) this.picks = [];
    this.picks.push(p);
    this.showSel(this.picks);
    this.result = null;
    this.busy = true;
    this.render();
    const refs: MeasureRef[] = this.picks.map((q) => (q.kind === "face" ? { kind: "face", face: { center: q.face.center, normal: q.face.normal ?? [0, 0, 0] } } : { kind: "edge", edge: { a: (q as any).edge.a, b: (q as any).edge.b, mid: (q as any).edge.mid } }));
    try {
      this.result = await this.run(refs, this.picks);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  clear() {
    this.picks = [];
    this.result = null;
    this.showSel([]);
    this.render();
  }

  private label(p: Pick) {
    if (p.kind === "face") return p.face.type === "PLANE" ? "面（平面）" : p.face.type === "CYLINDRE" ? "面（円筒）" : "面（曲面）";
    if (p.kind === "edge") return p.edge.type === "LINE" ? "エッジ（直線）" : p.edge.type === "CIRCLE" ? "エッジ（円）" : "エッジ";
    return "平面";
  }

  private render() {
    this.body.replaceChildren(
      h("p", { class: "measure-help" }, "面やエッジをクリックすると情報を表示します。2つ目を選ぶと、2つの間の距離や角度を測ります。3つ目で選び直しになります。"),
      h(
        "div",
        { class: `sel-list active`, "data-sel": "measure" },
        this.picks.length
          ? this.picks.map((p, i) => h("span", { class: "chip" }, `${i + 1}: ${this.label(p)}`))
          : h("span", { style: { color: "var(--md-sys-color-on-surface-variant)" } }, "面またはエッジをクリック"),
        this.picks.length ? h("button", { class: "btn text small", onclick: () => this.clear() }, "クリア") : null,
      ),
      ...(this.busy ? [h("div", { class: "status-msg info" }, icon("hourglass_top"), "計算中…")] : []),
      ...(this.result
        ? [h(
            "table",
            { class: "measure-table", "data-measure": "result" },
            this.result.items.map((it) =>
              h(
                "tr",
                {},
                h("td", {}, it.term ? h("span", { class: "term-link", onclick: () => this.openTerm(it.term!) }, it.label) : it.label),
                h("td", {}, it.value),
              ),
            ),
          )]
        : []),
    );
  }
}
