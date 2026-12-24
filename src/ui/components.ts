// 小さな UI 部品：DOM ヘルパー・リッチツールチップ・メニュー・スナックバー・ダイアログ
import { GLOSSARY, type GlossaryTerm } from "../learn/glossary";

type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k in el && typeof v !== "string") (el as any)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export const icon = (name: string, cls = "") => h("span", { class: `material-symbols-rounded ${cls}`, "aria-hidden": "true" }, name);

export const TERMS = new Map(GLOSSARY.map((t) => [t.id, t]));
export const term = (id: string): GlossaryTerm | undefined => TERMS.get(id);

// ---- リッチツールチップ ----
let tipEl: HTMLDivElement | null = null;
let tipTimer = 0;
let hideTimer = 0;
let openTerm: (id: string) => void = () => {};
export function setTermOpener(fn: (id: string) => void) {
  openTerm = fn;
}

export interface TipSpec {
  title: string;
  key?: string;
  text?: string;
  termId?: string;
}

/** クリック直後はツールチップを出さない（ボタンを押した後に説明が被らないように） */
let lastPress = 0;
document.addEventListener("pointerdown", () => (lastPress = performance.now()), true);

function showTip(target: HTMLElement, spec: TipSpec) {
  hideTip(true);
  if (performance.now() - lastPress < 1500 || !target.isConnected) return;
  const t = spec.termId ? term(spec.termId) : undefined;
  const plain = !t && !spec.text;
  const el = h(
    "div",
    { class: `tooltip${plain ? " plain" : ""}`, role: "tooltip" },
    h("div", { class: "tt-title" }, spec.title, spec.key ? h("span", { class: "tt-key" }, spec.key) : null),
    spec.text || t ? h("div", {}, spec.text ?? t!.short) : null,
    t?.aka && (t.aka.solidworks || t.aka.fusion)
      ? h(
          "div",
          { class: "tt-aka" },
          t.aka.solidworks ? `SOLIDWORKS: ${t.aka.solidworks}` : "",
          t.aka.solidworks && t.aka.fusion ? " ／ " : "",
          t.aka.fusion ? `Fusion: ${t.aka.fusion}` : "",
        )
      : null,
    t ? h("div", { class: "tt-more" }, h("span", { class: "tt-key" }, "F1"), ` で「${t.term}」の詳しい説明`) : null,
  );
  tipTerm = t?.id ?? null;
  document.body.appendChild(el);
  const r = target.getBoundingClientRect();
  const w = el.offsetWidth, hh = el.offsetHeight;
  let x = r.left + r.width / 2 - w / 2;
  let y = r.bottom + 8;
  if (y + hh > innerHeight - 8) y = r.top - hh - 8;
  x = Math.max(8, Math.min(innerWidth - w - 8, x));
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  requestAnimationFrame(() => el.classList.add("show"));
  tipEl = el;
}

/** いま表示中のツールチップの用語（F1 で開く） */
let tipTerm: string | null = null;
export function currentTipTerm() {
  return tipEl ? tipTerm : null;
}

export function hideTip(now = false) {
  clearTimeout(tipTimer);
  clearTimeout(hideTimer);
  const el = tipEl;
  if (!el) return;
  const kill = () => {
    el.remove();
    if (tipEl === el) tipEl = null;
  };
  void openTerm;
  if (now) kill();
  else hideTimer = window.setTimeout(kill, 180);
}

/** 要素にツールチップを付ける（用語 id があれば用語辞典とつながる） */
export function tip<T extends HTMLElement>(el: T, spec: TipSpec | (() => TipSpec)): T {
  el.addEventListener("mouseenter", () => {
    clearTimeout(tipTimer);
    clearTimeout(hideTimer);
    tipTimer = window.setTimeout(() => showTip(el, typeof spec === "function" ? spec() : spec), 450);
  });
  el.addEventListener("mouseleave", () => {
    clearTimeout(tipTimer);
    hideTip();
  });
  el.addEventListener("mousedown", () => hideTip(true));
  return el;
}

// ---- メニュー ----
export interface MenuItem {
  label?: string;
  icon?: string;
  danger?: boolean;
  sep?: boolean;
  heading?: string;
  node?: HTMLElement;
  action?: () => void;
  disabled?: boolean;
  /** 右端に表示するショートカット */
  kbd?: string;
}
let menuEl: HTMLElement | null = null;
export function closeMenu() {
  menuEl?.remove();
  menuEl = null;
}
/** 右クリックメニューが開いているか（Esc はメニューを閉じるだけにするため） */
export function menuOpen() {
  return !!menuEl;
}
export function openMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const el = h(
    "div",
    // 自作メニューの上では、ブラウザ標準の右クリックメニューを出さない
    // （右ボタンを離した瞬間にこのメニューが開くので、そのあとの contextmenu はメニューの上で起きる）
    { class: "menu", role: "menu", oncontextmenu: (e: Event) => e.preventDefault() },
    items.map((it) =>
      it.sep
        ? h("div", { class: "sep" })
        : it.heading
          ? h("div", { class: "menu-label" }, it.heading)
          : it.node
            ? it.node
            : h(
                "button",
                {
                  role: "menuitem",
                  class: it.danger ? "danger" : "",
                  disabled: it.disabled,
                  onclick: () => {
                    closeMenu();
                    it.action?.();
                  },
                },
                it.icon ? icon(it.icon) : null,
                it.label,
                it.kbd ? h("span", { class: "menu-kbd" }, it.kbd) : null,
              ),
    ),
  );
  document.body.appendChild(el);
  const w = el.offsetWidth, hh = el.offsetHeight;
  el.style.left = `${Math.min(x, innerWidth - w - 8)}px`;
  el.style.top = `${Math.min(y, innerHeight - hh - 8)}px`;
  menuEl = el;
  setTimeout(() => {
    const off = (e: Event) => {
      if (menuEl && !menuEl.contains(e.target as Node)) {
        closeMenu();
        document.removeEventListener("pointerdown", off, true);
      }
    };
    document.addEventListener("pointerdown", off, true);
  });
}

// ---- スナックバー ----
let snackEl: HTMLElement | null = null;
let snackTimer = 0;
/** 出ている通知をすぐ消す（直したあとに古い警告が残らないように） */
export function hideSnackbar() {
  clearTimeout(snackTimer);
  snackEl?.remove();
  snackEl = null;
}

export function snackbar(msg: string, opts: { kind?: "info" | "warn"; action?: { label: string; run: () => void }; ms?: number } = {}) {
  snackEl?.remove();
  clearTimeout(snackTimer);
  const el = h(
    "div",
    { class: `snackbar ${opts.kind ?? "info"}`, role: "status" },
    icon(opts.kind === "warn" ? "warning" : "info"),
    h("div", { style: { flex: "1" } }, msg),
    opts.action
      ? h(
          "button",
          {
            class: "btn text small",
            onclick: () => {
              opts.action!.run();
              el.remove();
            },
          },
          opts.action.label,
        )
      : null,
  );
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add("show"));
  snackEl = el;
  snackTimer = window.setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 250);
  }, opts.ms ?? (opts.kind === "warn" ? 6000 : 3500));
}

// ---- ダイアログ ----
/** onDismiss：ボタンを使わずに閉じたとき（外側のクリック・Esc）に呼ぶ */
export function dialog(content: HTMLElement | (Node | string)[], actions: { label: string; kind?: string; run?: () => void | boolean }[] = [{ label: "閉じる", kind: "text" }], onDismiss?: () => void) {
  const close = () => {
    scrim.remove();
    document.removeEventListener("keydown", onKey);
  };
  const dismiss = () => {
    if (!scrim.isConnected) return;
    close();
    onDismiss?.();
  };
  const scrim = h(
    "div",
    { class: "scrim", onpointerdown: (e: Event) => e.target === scrim && dismiss() },
    h(
      "div",
      { class: "dialog", role: "dialog", "aria-modal": "true" },
      ...(Array.isArray(content) ? content : [content]),
      h(
        "div",
        { class: "actions" },
        actions.map((a) =>
          h(
            "button",
            {
              class: `btn ${a.kind ?? "text"}`,
              onclick: () => {
                if (a.run?.() !== false) close();
              },
            },
            a.label,
          ),
        ),
      ),
    ),
  );
  document.body.appendChild(scrim);
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") dismiss();
  }
  document.addEventListener("keydown", onKey);
  return close;
}

export function confirmDialog(title: string, body: string, okLabel: string, danger = false): Promise<boolean> {
  return new Promise((res) => {
    dialog(
      [h("h2", {}, title), h("p", {}, body)],
      [
        { label: "キャンセル", kind: "text", run: () => res(false) },
        { label: okLabel, kind: danger ? "filled" : "filled", run: () => res(true) },
      ],
      () => res(false),
    );
  });
}

/** 数値を1つ入力してもらうダイアログ（キャンセルで null） */
export function askNumber(title: string, label: string, value: number, unit: string): Promise<number | null> {
  return new Promise((res) => {
    let done = false;
    const input = h("input", { type: "text", inputmode: "decimal", value: String(value), "aria-label": label });
    const wrap = h("div", { class: "field" }, h("label", {}, label), input, h("span", { class: "suffix" }, unit));
    const finish = (v: number | null) => {
      if (done) return;
      done = true;
      res(v);
    };
    const parse = () => {
      const v = Number(input.value.replace(/[０-９．－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)));
      return Number.isFinite(v) ? v : null;
    };
    const close = dialog([h("h2", {}, title), wrap], [
      { label: "キャンセル", run: () => finish(null) },
      {
        label: "OK",
        kind: "filled",
        run: () => {
          const v = parse();
          if (v === null) {
            wrap.classList.add("error");
            return false;
          }
          finish(v);
        },
      },
    ]);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        finish(null);
        close();
      }
      if (e.key === "Enter") {
        const v = parse();
        if (v !== null) {
          finish(v);
          close();
        }
      }
    });
    setTimeout(() => input.select());
  });
}

/** 文字列を1つ入力してもらうダイアログ（キャンセルで null） */
export function askText(title: string, label: string, value: string): Promise<string | null> {
  return new Promise((res) => {
    let done = false;
    const input = h("input", { type: "text", value, "aria-label": label });
    const wrap = h("div", { class: "field" }, h("label", {}, label), input);
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      res(v);
    };
    const ok = () => {
      const v = input.value.trim();
      if (!v) {
        wrap.classList.add("error");
        return false;
      }
      finish(v);
    };
    const close = dialog([h("h2", {}, title), wrap], [
      { label: "キャンセル", run: () => finish(null) },
      { label: "OK", kind: "filled", run: ok },
    ]);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        finish(null);
        close();
      }
      if (e.key === "Enter" && ok() !== false) close();
    });
    setTimeout(() => input.select());
  });
}

// ---- フォーム部品 ----
export function segmented<T extends string>(options: { value: T; label: string; icon?: string; tip?: TipSpec }[], value: T, onChange: (v: T) => void) {
  // 4 つ以上は 1 列に入りきらないので、2 列に並べる
  const el = h("div", { class: options.length >= 4 ? "segmented grid" : "segmented", role: "radiogroup" });
  const render = (v: T) => {
    el.replaceChildren(
      ...options.map((o) => {
        const b = h(
          "button",
          { class: o.value === v ? "on" : "", role: "radio", "aria-checked": String(o.value === v), onclick: () => (render(o.value), onChange(o.value)) },
          o.value === v ? icon("check") : o.icon ? icon(o.icon) : null,
          o.label,
        );
        if (o.tip) tip(b, o.tip);
        return b;
      }),
    );
  };
  render(value);
  return el;
}

export function numberField(label: string, value: number, unit: string, onChange: (v: number) => void, parse: (s: string) => number | null) {
  const input = h("input", { type: "text", inputmode: "decimal", value: String(value), "aria-label": label });
  const wrap = h("div", { class: "field" }, h("label", {}, label), input, h("span", { class: "suffix" }, unit));
  const commit = () => {
    const v = parse(input.value);
    if (v === null) {
      wrap.classList.add("error");
      return;
    }
    wrap.classList.remove("error");
    onChange(v);
  };
  input.addEventListener("input", () => {
    const v = parse(input.value);
    wrap.classList.toggle("error", v === null);
    if (v !== null) onChange(v);
  });
  input.addEventListener("change", commit);
  // Enter で確定（アプリ側のキー処理に渡す前に値を反映）
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
  });
  // ホイールで値を増減（Shift で 10 倍）
  input.addEventListener("wheel", (e) => {
    if (document.activeElement !== input) return;
    e.preventDefault();
    const v = parse(input.value) ?? 0;
    const step = (e.shiftKey ? 10 : 1) * (e.deltaY < 0 ? 1 : -1);
    const nv = Math.round((v + step) * 1000) / 1000;
    input.value = String(nv);
    commit();
  });
  return { el: wrap, input };
}

export function switchRow(label: string, checked: boolean, onChange: (v: boolean) => void, tipSpec?: TipSpec) {
  const input = h("input", { type: "checkbox", role: "switch", checked, onchange: () => onChange(input.checked), "aria-label": label });
  const text = h("span", {}, label);
  if (tipSpec) tip(text, tipSpec);
  return h("label", { class: "switch-row" }, text, h("span", { class: "switch" }, input, h("span", { class: "track" })));
}

export function selectField(label: string, options: { value: string; label: string }[], value: string, onChange: (v: string) => void) {
  const sel = h("select", { onchange: () => onChange(sel.value), "aria-label": label }, options.map((o) => h("option", { value: o.value, selected: o.value === value }, o.label)));
  return h("div", { class: "field" }, h("label", {}, label), sel);
}
