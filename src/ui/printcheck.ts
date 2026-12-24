// 印刷チェック：3D プリンターで印刷するときに困りそうなところ（オーバーハング・薄い壁・小さい穴）を、色で示す
import type { PrintCheckResult, Viewport } from "../viewer/viewport";
import { h, icon, numberField, switchRow, tip } from "./components";
import { evalExpr } from "../sketch/editor";

export interface PrintCheckHost {
  vp: Viewport;
  onClose(): void;
  openTerm(id: string): void;
  /** 書き出すとき、画面の上（Y）をスライサーの上にしているか */
  zUp(): boolean;
}

const fmtArea = (v: number) => `${Math.round(v).toLocaleString("ja-JP")} mm²`;
const fmtLen = (v: number) => (Math.round(v * 10) / 10).toLocaleString("ja-JP");

export class PrintCheckPanel {
  el: HTMLElement;
  opts = { overhang: 45, wall: 0.8, hole: 1.5, show: { overhang: true, wall: true, hole: true } };
  result: PrintCheckResult | null = null;
  private body = h("div", { class: "pane-body" });
  private onModel = () => this.run();

  constructor(private host: PrintCheckHost) {
    this.el = h(
      "section",
      { class: "pane prop print-pane", "aria-label": "印刷チェック" },
      h(
        "div",
        { class: "pane-header" },
        icon("print"),
        h("span", { class: "grow" }, "印刷チェック"),
        tip(h("button", { class: "icon-btn small", onclick: () => this.host.onClose(), "data-cmd": "close-printcheck" }, icon("close")), { title: "閉じる", key: "Esc" }),
      ),
      this.body,
    );
    host.vp.el.addEventListener("modelchange", this.onModel);
    this.run();
  }

  dispose() {
    this.host.vp.el.removeEventListener("modelchange", this.onModel);
    this.host.vp.clearPrintCheck();
  }

  run() {
    this.result = this.host.vp.printCheck(this.opts);
    this.render();
  }

  private item(kind: "overhang" | "wall" | "hole", color: string, title: string, ok: boolean, text: string, termId?: string) {
    return h(
      "div",
      { class: `pc-item ${ok ? "ok" : "warn"}`, "data-pc": kind },
      h("span", { class: "pc-dot", style: { background: color } }),
      h("div", { class: "grow" }, h("div", { class: "pc-title" }, icon(ok ? "check_circle" : "warning"), title), h("div", { class: "pc-text" }, text)),
      ...(termId ? [tip(h("button", { class: "icon-btn small", onclick: () => this.host.openTerm(termId), "aria-label": "くわしく" }, icon("menu_book")), { title: "用語辞典でくわしく" })] : []),
    );
  }

  render() {
    const r = this.result;
    const o = this.opts;
    const num = (label: string, v: number, unit: string, lo: number, hi: number, set: (v: number) => void, key: string) => {
      const f = numberField(label, v, unit, (x) => (set(x), this.run()), (s) => {
        const x = evalExpr(s);
        return x !== null && x >= lo && x <= hi ? x : null;
      }).el;
      f.dataset.field = key;
      return f;
    };
    const show = (k: keyof typeof o.show, label: string) => switchRow(label, o.show[k], (v) => ((o.show[k] = v), this.run()));
    if (!r) {
      this.body.replaceChildren(h("p", { class: "hint-text" }, "調べる形がありません。先に形を作ってください。"));
      return;
    }
    const bedSmall = r.bedArea < Math.max(20, r.footprint * 0.05);
    this.body.replaceChildren(
      h("p", { class: "hint-text" }, "画面の上（Y）を上にして、床（方眼）の上で印刷するとして調べます。色の付いたところが、気をつけるところです。"),
      this.item(
        "overhang",
        "#ff5722",
        "オーバーハング（下向きの面）",
        r.overhangArea < 1,
        r.overhangArea < 1 ? `垂直から ${o.overhang}° より寝ている下向きの面はありません。サポートなしで印刷できそうです。` : `${fmtArea(r.overhangArea)}。宙に浮いた面なので、サポート（支え）が要ります。向きを変える（移動・コピー）と減らせることがあります。`,
        "overhang",
      ),
      this.item("wall", "#d500f9", "薄い壁", !r.thinFound, r.thinFound ? `厚さ ${fmtLen(o.wall)} mm より薄いところがあります。ノズルの太さ（ふつう 0.4 mm）の 2 倍くらいはないと、うまく出ません。` : `厚さ ${fmtLen(o.wall)} mm より薄いところはありません。`),
      this.item("hole", "#2979ff", "小さい穴", r.smallHoles === 0, r.smallHoles ? `直径 ${fmtLen(o.hole)} mm より小さい穴が ${r.smallHoles} つあります。つぶれやすいので、印刷したあとにドリルで広げるか、穴を大きくします。` : `直径 ${fmtLen(o.hole)} mm より小さい穴はありません。`),
      h(
        "div",
        { class: `pc-item ${bedSmall ? "warn" : "ok"}`, "data-pc": "bed" },
        h("span", { class: "pc-dot", style: { background: "transparent", border: "1px solid currentColor" } }),
        h(
          "div",
          { class: "grow" },
          h("div", { class: "pc-title" }, icon(bedSmall ? "warning" : "check_circle"), "床に接する面"),
          h("div", { class: "pc-text" }, bedSmall ? `${fmtArea(r.bedArea)}。床に接するところが小さいと、印刷中にはがれたり倒れたりします。広い平らな面を下にするか、ブリム（縁）を付けます。` : `${fmtArea(r.bedArea)}。しっかり床に乗ります。`),
        ),
      ),
      h("div", { class: "pc-size dim" }, `大きさ：幅 ${fmtLen(r.size[0])} × 奥行き ${fmtLen(r.size[2])} × 高さ ${fmtLen(r.size[1])} mm`),
      ...(this.host.zUp() ? [] : [h("p", { class: "status-msg warn" }, icon("warning"), "設定で「画面の上を、スライサーの上にする」がオフです。スライサーでは、この向きと違って見えます。")]),
      h("div", { class: "field-label" }, "調べる条件"),
      num("オーバーハングの角度（垂直から）", o.overhang, "°", 10, 80, (v) => (o.overhang = v), "pc-overhang"),
      num("薄い壁の厚さ", o.wall, "mm", 0.1, 10, (v) => (o.wall = v), "pc-wall"),
      num("小さい穴の直径", o.hole, "mm", 0.1, 20, (v) => (o.hole = v), "pc-hole"),
      h("div", { class: "field-label" }, "色で示すもの"),
      show("overhang", "オーバーハング（オレンジ）"),
      show("wall", "薄い壁（紫）"),
      show("hole", "小さい穴（青）"),
    );
  }
}
