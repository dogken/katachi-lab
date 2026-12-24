// コマンド検索（Ctrl+K）：名前の一部を打つと、リボンのコマンド・フィーチャー・寸法・用語を探して、すぐに実行できる。
// SOLIDWORKS や Fusion での呼び名（「ボス」「Extrude」など）でも見つかる。
import { h, icon } from "./components";
import { score } from "../model/search";

export interface PaletteItem {
  /** 表示名 */
  label: string;
  /** 場所や説明（「フィーチャー › 仕上げ」など） */
  sub: string;
  icon: string;
  /** 種類（並び順と、見出しの印） */
  kind: "cmd" | "feature" | "param" | "term" | "script";
  /** 検索に使う言葉（ほかの CAD での呼び名、英語など） */
  keywords?: string;
  disabled?: boolean;
  /** 押せないときの理由 */
  why?: string;
  run: () => void;
}

const KIND_LABEL: Record<PaletteItem["kind"], string> = { cmd: "コマンド", feature: "フィーチャー", param: "寸法", term: "用語", script: "スクリプト" };
const KIND_ORDER: PaletteItem["kind"][] = ["script", "cmd", "feature", "param", "term"];

/** 検索の画面を開く。items は開くたびに集め直す（いまの状態で押せるかが変わるため） */
export function openPalette(collect: (query: string) => PaletteItem[]) {
  document.querySelector(".palette-scrim")?.remove();
  const input = h("input", { type: "text", class: "palette-input", placeholder: "コマンド・フィーチャー・寸法・用語を検索（例：押し出し、fillet、ボス）", "aria-label": "コマンドを検索", "data-palette": "input", autocomplete: "off" }) as HTMLInputElement;
  const list = h("ul", { class: "palette-list", role: "listbox", "data-palette": "list" });
  const scrim = h("div", { class: "palette-scrim", onpointerdown: (e: Event) => e.target === scrim && close() }, h("div", { class: "palette", role: "dialog", "aria-label": "コマンドを検索" }, h("div", { class: "palette-head" }, icon("search"), input, h("span", { class: "kbd" }, "Esc")), list, h("div", { class: "palette-foot" }, "↑↓ で選ぶ ・ Enter で実行 ・ { で始めるとスクリプトのコマンドを実行")));
  let shown: PaletteItem[] = [];
  let sel = 0;
  const close = () => scrim.remove();
  const render = () => {
    const q = input.value;
    const items = collect(q)
      .map((it) => ({ it, s: it.kind === "script" ? 1000 : score(it, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || KIND_ORDER.indexOf(a.it.kind) - KIND_ORDER.indexOf(b.it.kind))
      .slice(0, 40)
      .map((x) => x.it);
    // 何も打っていないときは、種類ごとにまとめて見せる
    if (!q.trim()) items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
    shown = items;
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.replaceChildren(
      ...(items.length
        ? items.map((it, i) =>
            h(
              "li",
              {
                class: `palette-item${i === sel ? " sel" : ""}${it.disabled ? " disabled" : ""}`,
                role: "option",
                "aria-selected": String(i === sel),
                "data-palette-item": it.label,
                onpointermove: () => {
                  if (sel !== i) ((sel = i), render());
                },
                onclick: () => runAt(i),
              },
              icon(it.icon),
              h("span", { class: "pl-main" }, h("span", { class: "pl-label" }, it.label), h("span", { class: "pl-sub" }, it.disabled && it.why ? it.why : it.sub)),
              h("span", { class: "pl-kind" }, KIND_LABEL[it.kind]),
            ),
          )
        : [h("li", { class: "palette-empty" }, "見つかりません。別の言葉で探してみてください（ほかの CAD での呼び名や、英語でも探せます）。")]),
    );
    list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  };
  const runAt = (i: number) => {
    const it = shown[i];
    if (!it || it.disabled) return;
    close();
    it.run();
  };
  input.addEventListener("input", () => ((sel = 0), render()));
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "ArrowDown") ((sel = Math.min(shown.length - 1, sel + 1)), render(), e.preventDefault());
    else if (e.key === "ArrowUp") ((sel = Math.max(0, sel - 1)), render(), e.preventDefault());
    else if (e.key === "Enter") runAt(sel);
    else if (e.key === "Escape") close();
  });
  document.body.append(scrim);
  render();
  setTimeout(() => input.focus(), 0);
}
