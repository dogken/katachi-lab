// 色（外観）：パーツ全体の色と、面ごとの色を付けるパネル
import type { Appearance, FaceRef } from "../model/types";
import type { Pick } from "../viewer/viewport";
import { h, icon, tip } from "./components";

/** よく使う色（3D プリンターのフィラメントにある色） */
export const PALETTE: { color: string; name: string }[] = [
  { color: "#e53935", name: "赤" },
  { color: "#fb8c00", name: "オレンジ" },
  { color: "#fdd835", name: "黄" },
  { color: "#43a047", name: "緑" },
  { color: "#00897b", name: "青緑" },
  { color: "#1e88e5", name: "青" },
  { color: "#3949ab", name: "藍" },
  { color: "#8e24aa", name: "紫" },
  { color: "#d81b60", name: "ピンク" },
  { color: "#6d4c41", name: "茶" },
  { color: "#f5f5f5", name: "白" },
  { color: "#9e9e9e", name: "灰" },
  { color: "#303030", name: "黒" },
];

const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.01;
const nameOf = (c: string) => PALETTE.find((p) => p.color === c.toLowerCase())?.name ?? c;

export interface PaintHost {
  appearance(): Appearance | undefined;
  /** 色を変える（元に戻すの履歴に積む） */
  commit(label: string, ap: Appearance | undefined): void;
  onClose(): void;
  openTerm(id: string): void;
}

export class PaintPanel {
  el: HTMLElement;
  /** 面に塗る色 */
  brush = PALETTE[0].color;
  private body = h("div", { class: "pane-body" });

  constructor(private host: PaintHost) {
    this.el = h(
      "section",
      { class: "pane prop paint-pane", "aria-label": "色" },
      h(
        "div",
        { class: "pane-header" },
        icon("palette"),
        h("span", { class: "grow" }, "色（外観）"),
        tip(h("button", { class: "icon-btn small", onclick: () => this.host.onClose(), "data-cmd": "close-paint" }, icon("close")), { title: "閉じる", key: "Esc" }),
      ),
      this.body,
    );
    this.render();
  }

  private swatches(cur: string | undefined, onPick: (c: string | undefined) => void, withNone: boolean, attr: string) {
    const row = h("div", { class: "swatches" });
    if (withNone)
      row.append(
        tip(h("button", { class: `swatch none${cur ? "" : " on"}`, [attr]: "none", "aria-label": "色なし（ふつうの灰色）", onclick: () => onPick(undefined) }, icon("format_color_reset")), { title: "色なし", text: "ふつうの灰色に戻します。" }),
      );
    for (const p of PALETTE)
      row.append(
        tip(h("button", { class: `swatch${cur?.toLowerCase() === p.color ? " on" : ""}`, [attr]: p.color, "aria-label": p.name, style: { background: p.color }, onclick: () => onPick(p.color) }), { title: p.name }),
      );
    // ほかの色（好きな色を選ぶ）
    const custom = h("input", { type: "color", class: "swatch-custom", value: cur ?? "#888888", "aria-label": "ほかの色", onchange: () => onPick(custom.value) });
    row.append(tip(h("label", { class: "swatch more" }, icon("colorize"), custom), { title: "ほかの色", text: "好きな色を選びます。" }));
    return row;
  }

  render() {
    const ap = this.host.appearance();
    const faces = ap?.faces?.length ?? 0;
    this.body.replaceChildren(
      h("div", { class: "field-label" }, "パーツ全体の色"),
      this.swatches(ap?.color, (c) => this.setPart(c), true, "data-part-color"),
      h("div", { class: "field-label" }, "面に塗る色（3D 画面の面をクリック）"),
      this.swatches(this.brush, (c) => ((this.brush = c ?? PALETTE[0].color), this.render()), false, "data-brush"),
      h("p", { class: "hint-text" }, `いまの色：${nameOf(this.brush)}。面をクリックすると、この色を塗ります。同じ色の面をもう一度クリックすると、色を外します。`),
      h(
        "div",
        { class: "paint-foot" },
        h("span", { class: "grow dim", "data-paint-count": String(faces) }, faces ? `色を付けた面：${faces} 面` : "色を付けた面はありません"),
        h("button", { class: "btn text small", disabled: !faces, "data-cmd": "paint-clear", onclick: () => this.clearFaces() }, icon("delete_sweep"), "面の色をすべて消す"),
      ),
      h("p", { class: "hint-text" }, "色は 3MF に入るので、多色印刷のできるスライサー（Bambu Studio・OrcaSlicer など）で、そのまま色分けできます。"),
    );
  }

  private save(label: string, next: Appearance) {
    const clean: Appearance = {};
    if (next.color) clean.color = next.color;
    if (next.faces?.length) clean.faces = next.faces;
    this.host.commit(label, clean.color || clean.faces ? clean : undefined);
    this.render();
  }

  setPart(c: string | undefined) {
    const ap = this.host.appearance() ?? {};
    this.save(c ? `パーツの色を${nameOf(c)}に` : "パーツの色をなしに", { ...ap, color: c });
  }

  paint(p: Pick) {
    if (p.kind !== "face") return;
    const ref: FaceRef = { center: p.face.center, normal: p.face.normal ?? [0, 0, 0] };
    const ap = this.host.appearance() ?? {};
    const faces = [...(ap.faces ?? [])];
    const i = faces.findIndex((f) => near(f.face.center, ref.center));
    if (i >= 0 && faces[i].color.toLowerCase() === this.brush.toLowerCase()) {
      faces.splice(i, 1);
      return this.save("面の色を外す", { ...ap, faces });
    }
    if (i >= 0) faces[i] = { face: ref, color: this.brush };
    else faces.push({ face: ref, color: this.brush });
    this.save(`面を${nameOf(this.brush)}に塗る`, { ...ap, faces });
  }

  clearFaces() {
    const ap = this.host.appearance() ?? {};
    this.save("面の色をすべて消す", { ...ap, faces: [] });
  }
}
