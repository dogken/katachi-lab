// 断面表示のパネル：切る平面（正面・平面・右側面・選んだ面）と位置を選ぶ。形は変えずに、表示だけを切る
import type { Vec3 } from "../model/types";
import type { Pick, Viewport } from "../viewer/viewport";
import { fmt } from "../sketch/editor";
import { h, icon, segmented, switchRow, tip } from "./components";

type PlaneKey = "XY" | "XZ" | "YZ" | "custom";
const STD: Record<Exclude<PlaneKey, "custom">, { label: string; n: Vec3 }> = {
  XY: { label: "正面", n: [0, 0, 1] },
  XZ: { label: "平面（上）", n: [0, 1, 0] },
  YZ: { label: "右側面", n: [1, 0, 0] },
};

export interface SectionHost {
  vp: Viewport;
  onClose(): void;
  openTerm(id: string): void;
  /** 面か平面を 1 つ選んでもらう（選ばれたら cb を呼ぶ） */
  pickPlane(cb: (p: Pick) => void): void;
}

export class SectionPanel {
  el: HTMLElement;
  private body = h("div", { class: "pane-body" });
  plane: PlaneKey = "XY";
  normal: Vec3 = [0, 0, 1];
  offset = 0;
  flip = false;
  private picking = false;

  constructor(private host: SectionHost) {
    this.el = h(
      "section",
      { class: "pane prop", "aria-label": "断面表示", "data-panel": "section" },
      h(
        "div",
        { class: "pane-header" },
        icon("splitscreen_left"),
        tip(h("span", { class: "grow" }, "断面表示"), { title: "断面表示", termId: "section-view-3d" }),
        tip(h("button", { class: "icon-btn small", onclick: () => this.host.onClose(), "data-cmd": "close-section" }, icon("close")), { title: "閉じる（断面表示をやめる）" }),
      ),
      this.body,
    );
    this.setPlane("XY");
  }

  /** 切る平面を選ぶ。位置はモデルの真ん中から始める */
  setPlane(k: PlaneKey, n?: Vec3, offset?: number) {
    this.plane = k;
    if (k !== "custom") this.normal = STD[k].n;
    else if (n) this.normal = n;
    const [lo, hi] = this.host.vp.extentAlong(this.normal);
    this.offset = offset ?? (lo + hi) / 2;
    this.apply();
    this.render();
  }

  /** ビューに反映（反転なら、法線と位置の符号を逆にして反対側を残す） */
  apply() {
    const s = this.flip ? -1 : 1;
    this.host.vp.setSection({ normal: this.normal.map((v) => v * s) as Vec3, offset: this.offset * s });
  }

  private render() {
    const [lo, hi] = this.host.vp.extentAlong(this.normal);
    const pad = Math.max(1, (hi - lo) * 0.02);
    const min = Math.min(lo - pad, this.offset), max = Math.max(hi + pad, this.offset);
    const step = Math.max(0.01, (max - min) / 400);
    const num = h("input", { type: "text", inputmode: "decimal", value: fmt(this.offset), class: "sec-num", "aria-label": "断面の位置", "data-sec": "offset" });
    const range = h("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(this.offset), class: "sec-range", "aria-label": "断面の位置（スライダー）", "data-sec": "range" });
    range.addEventListener("input", () => {
      this.offset = Number(range.value);
      num.value = fmt(Math.round(this.offset * 100) / 100);
      this.apply();
    });
    const setNum = () => {
      const v = Number(num.value.replace(/mm$/, ""));
      if (!Number.isFinite(v)) return num.classList.add("error");
      num.classList.remove("error");
      this.offset = v;
      range.value = String(v);
      this.apply();
    };
    num.addEventListener("change", setNum);
    num.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") setNum();
    });
    const opts = (Object.keys(STD) as (keyof typeof STD)[]).map((k) => ({ value: k as PlaneKey, label: STD[k].label }));
    this.body.replaceChildren(
      h("p", { class: "measure-help" }, "モデルを平面で切ったように表示して、中のようすを見ます（形は変わりません）。切り口は色で塗られます。"),
      h("div", { class: "field-label" }, "切る平面"),
      segmented(this.plane === "custom" ? [...opts, { value: "custom" as PlaneKey, label: "選んだ面" }] : opts, this.plane, (v) => v !== "custom" && this.setPlane(v)),
      h(
        "button",
        {
          class: `btn ${this.picking ? "filled" : "tonal"} small sec-pick`,
          "data-sec": "pick",
          onclick: () => {
            this.picking = true;
            this.render();
            this.host.pickPlane((p) => {
              this.picking = false;
              const r = this.fromPick(p);
              if (r) this.setPlane("custom", r.n, r.offset);
              else this.render();
            });
          },
        },
        icon("ads_click"),
        this.picking ? "平らな面か基準面をクリック…" : "面・基準面を選んで切る",
      ),
      h("div", { class: "field-label" }, "位置（mm）"),
      h("div", { class: "sec-row" }, range, num),
      switchRow("反対側を残す（反転）", this.flip, (v) => ((this.flip = v), this.apply())),
    );
  }

  /** 選んだ面・平面から、切る平面（法線と位置）を作る */
  private fromPick(p: Pick): { n: Vec3; offset: number } | null {
    if (p.kind === "plane") {
      const n = p.def.normal;
      return { n, offset: n[0] * p.def.origin[0] + n[1] * p.def.origin[1] + n[2] * p.def.origin[2] };
    }
    if (p.kind === "face") {
      const n = this.host.vp.worldNormal(p);
      if (!n) return null;
      return { n, offset: n[0] * p.point[0] + n[1] * p.point[1] + n[2] * p.point[2] };
    }
    return null;
  }

  /** モデルが変わったとき（位置の範囲を更新） */
  refresh() {
    this.apply();
    this.render();
  }
}
