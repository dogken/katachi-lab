// 標準部品を選ぶ画面：種類 → サイズ → 長さ（ある部品だけ）→ 個数
import { makeStdPart, STD_CATEGORIES, type StdCategory } from "../model/stdparts";
import { materialOf } from "../model/materials";
import { dialog, h, icon, snackbar } from "./components";

export function stdPartDialog(okLabel: string, onOk: (r: ReturnType<typeof makeStdPart>, count: number) => void, first: StdCategory = "bolt") {
  let cat: StdCategory = first;
  const firstInfo = STD_CATEGORIES.find((c) => c.id === first) ?? STD_CATEGORIES[0];
  let size = firstInfo.sizes[0].size;
  let length: number | undefined = firstInfo.defaultLength;
  let count = 1;
  const body = h("div", { class: "std-body" });
  const render = () => {
    const info = STD_CATEGORIES.find((c) => c.id === cat)!;
    const opt = info.sizes.find((s) => s.size === size) ?? info.sizes[0];
    size = opt.size;
    const cats = h(
      "div",
      { class: "std-cats", role: "radiogroup" },
      STD_CATEGORIES.map((c) =>
        h(
          "button",
          {
            class: `std-cat${c.id === cat ? " on" : ""}`,
            role: "radio",
            "aria-checked": String(c.id === cat),
            "data-std": c.id,
            onclick: () => {
              cat = c.id;
              size = c.sizes[0].size;
              length = c.defaultLength;
              render();
            },
          },
          icon(c.icon),
          h("span", {}, c.label),
        ),
      ),
    );
    const sizeSel = h("select", { "aria-label": "サイズ", "data-std": "size" }, info.sizes.map((s) => h("option", { value: s.size, ...(s.size === size ? { selected: "" } : {}) }, s.size)));
    sizeSel.addEventListener("change", () => ((size = (sizeSel as HTMLSelectElement).value), render()));
    let lenField: HTMLElement | null = null;
    if (opt.lengths) {
      const input = h("input", { type: "number", min: "1", step: "1", value: String(length ?? opt.lengths[0]), list: "std-lengths", "aria-label": "長さ", "data-std": "length" });
      input.addEventListener("keydown", (e) => e.stopPropagation());
      input.addEventListener("change", () => {
        const v = Number((input as HTMLInputElement).value);
        if (v > 0) length = v;
        render();
      });
      lenField = h("div", { class: "field" }, h("label", {}, "長さ（mm）"), input, h("datalist", { id: "std-lengths" }, opt.lengths.map((l) => h("option", { value: String(l) }))));
    }
    const cnt = h("input", { type: "number", min: "1", max: "50", step: "1", value: String(count), "aria-label": "個数", "data-std": "count" });
    cnt.addEventListener("keydown", (e) => e.stopPropagation());
    cnt.addEventListener("change", () => (count = Math.max(1, Math.min(50, Math.round(Number((cnt as HTMLInputElement).value) || 1)))));
    const r = makeStdPart(cat, size, opt.lengths ? length : undefined);
    body.replaceChildren(
      cats,
      h("p", { class: "hint-text" }, info.note),
      h("div", { class: "std-row" }, h("div", { class: "field" }, h("label", {}, "サイズ"), sizeSel), lenField, okLabel === "挿入" ? h("div", { class: "field" }, h("label", {}, "個数"), cnt) : null),
      h("div", { class: "std-result", "data-std": "name" }, icon("check_circle"), h("strong", {}, r.name), h("span", { class: "sub" }, `材料：${materialOf(r.doc.material).name}${r.mass ? `／質量の目安 ${r.mass} g` : ""}`)),
    );
  };
  render();
  dialog(
    [h("h2", {}, icon("hardware"), " 標準部品"), body],
    [
      { label: "キャンセル", kind: "text" },
      {
        label: okLabel,
        kind: "filled",
        run: () => {
          const info = STD_CATEGORIES.find((c) => c.id === cat)!;
          const opt = info.sizes.find((s) => s.size === size)!;
          try {
            onOk(makeStdPart(cat, size, opt.lengths ? length : undefined), count);
          } catch (e) {
            snackbar(`作れませんでした：${(e as Error).message}`, { kind: "warn" });
            return false;
          }
        },
      },
    ],
  );
}
