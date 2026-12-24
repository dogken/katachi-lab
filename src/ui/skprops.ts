// スケッチのプロパティ（SOLIDWORKS の PropertyManager）：選んだ線・円・点・寸法の情報を左の列に出し、その場で変えられるようにする。
// 線などを描いている間は、「描く線の種類」（普通の線／作図線）を選べる。
import { dialog, h, icon, numberField, segmented, switchRow, tip } from "./components";
import { evalExpr, fmtDim, TOOL_INFO, type SketchEditor } from "../sketch/editor";
import { CONSTRAINT_LABEL, CONSTRAINT_TERM, entityPointIds, isDimension } from "../sketch/ops";
import type { ConstraintType, SkConstraint, SkEntity } from "../model/types";

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);
const TYPE_LABEL: Record<SkEntity["type"], { label: string; icon: string; term: string }> = {
  line: { label: "線", icon: "horizontal_rule", term: "line" },
  circle: { label: "円", icon: "circle", term: "circle" },
  arc: { label: "円弧", icon: "line_curve", term: "arc" },
  spline: { label: "スプライン", icon: "gesture", term: "spline" },
  text: { label: "文字", icon: "title", term: "sketch-text" },
  ellipse: { label: "楕円", icon: "egg", term: "ellipse" },
};

export interface SkPropsHost {
  editor: SketchEditor;
  openTerm(id: string): void;
  /** その種類の拘束を、選んでいる要素に付けられるか（リボンと同じ判定） */
  constraintIcon(t: ConstraintType): string;
}

export class SketchProps {
  readonly el = h("section", { class: "pane prop sk-props", "aria-label": "プロパティ", "data-tab-label": "プロパティ", "data-tab-icon": "info", "data-panel": "sk-props" });
  private body = h("div", { class: "pane-body sk-props-body" });
  private sig = "";
  private selSig = "";
  private forceNext = false;

  constructor(private host: SkPropsHost) {
    this.el.append(
      h(
        "div",
        { class: "pane-header" },
        icon("info"),
        tip(h("span", { class: "grow" }, "プロパティ"), { title: "プロパティ", text: "選んだ線・円・点・寸法の情報です。値を変えると、その場でスケッチが変わります（SOLIDWORKS の PropertyManager）。" }),
        tip(h("button", { class: "icon-btn small", "aria-label": "選択を解除", "data-cmd": "close-props", onclick: () => this.clear() }, icon("close")), { title: "選択を解除", key: "Esc" }),
      ),
      this.body,
    );
  }

  private clear() {
    const ed = this.host.editor;
    if (ed.isDrawTool()) ed.setTool("select");
    ed.selection.clear();
    ed.redraw();
    ed.onChange();
  }

  /** 出すべきか（スケッチ中で、何かを選んでいるか、線などを描いているか、ミラーなどの操作中） */
  wanted(): boolean {
    const ed = this.host.editor;
    return ed.selection.size > 0 || ed.isDrawTool() || ed.isStepTool();
  }

  /** 中身を作り直す。入力中（フォーカスがこの中にある）で、選んでいるものが同じなら作り直さない */
  update(force = false) {
    const ed = this.host.editor;
    const sel = [...ed.selection];
    const sig = JSON.stringify([sel, ed.tool, ed.constructionMode, ed.toolStatus(), sel.map((id) => {
      const e = ed.entity(id);
      // 要素の点の位置も見る（点を動かしたら作り直す）
      return [e ?? ed.point(id) ?? ed.constraint(id), e ? entityPointIds(e).map((p) => ed.point(p)) : null, ed.constraintsOf(id).length];
    }), ed.result?.dof]);
    if (!force && sig === this.sig) return;
    // 入力中で、選んでいるものが同じなら作り直さない（入力が消えないように）
    const same = JSON.stringify([sel, ed.tool]) === this.selSig;
    this.sig = sig;
    this.selSig = JSON.stringify([sel, ed.tool]);
    if (!force && !this.forceNext && same && this.el.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
    this.body.replaceChildren(...this.content().filter((n): n is Node => !!n));
  }

  // ---------- 中身 ----------
  private content(): (Node | null)[] {
    const ed = this.host.editor;
    const sel = [...ed.selection];
    const out: (Node | null)[] = [];
    // ミラー・パターンなど、何段階かで進む操作：いまの段階と、選んでいるものを出す
    const ts = ed.toolStatus();
    if (ts) return this.toolContent(ts);
    if (!sel.length && ed.isDrawTool()) {
      const info = TOOL_INFO[ed.tool];
      out.push(
        h("div", { class: "skp-title" }, icon(info.icon), h("span", {}, info.label)),
        h("p", { class: "skp-help" }, info.steps.join(" → ")),
      );
      if (ed.tool !== "text" && ed.tool !== "centerline") out.push(this.kindRow(ed.constructionMode, (on) => ed.setConstructionMode(on), "描く線の種類", "draw-kind"));
      if (ed.tool === "centerline") out.push(h("p", { class: "skp-help" }, "中心線は、いつも作図線（形にならない線）として描きます。回転の軸やミラーの軸に使います。"));
      return out;
    }
    if (sel.length === 1) {
      const id = sel[0];
      const k = ed.kindOf(id);
      if (k === "entity") out.push(...this.entityProps(id), this.moveButton());
      else if (k === "point") out.push(...this.pointProps(id));
      else if (k === "constraint") out.push(...this.constraintProps(id));
      return out;
    }
    // 複数
    const ents = sel.map((id) => ed.entity(id)).filter((e): e is SkEntity => !!e);
    out.push(h("div", { class: "skp-title" }, icon("select_all"), h("span", {}, `${sel.length} 個を選択中`)));
    if (ents.length) out.push(this.moveButton());
    const lines = ents.filter((e) => e.type !== "text");
    if (lines.length) {
      const allCons = lines.every((e) => e.construction);
      const noneCons = lines.every((e) => !e.construction);
      out.push(this.kindRow(allCons ? true : noneCons ? false : null, (on) => ed.setConstruction(lines.map((e) => e.id), on), "線の種類", "kind"));
    }
    const avail = ed.availableConstraints();
    if (avail.length) {
      out.push(
        h("div", { class: "skp-sec" }, "拘束を付ける"),
        h(
          "div",
          { class: "skp-cons-add" },
          avail.map((t) =>
            tip(h("button", { class: "btn tonal small", "data-prop-con": t, onclick: () => ed.applyConstraint(t) }, icon(this.host.constraintIcon(t)), CONSTRAINT_LABEL[t]), { title: CONSTRAINT_LABEL[t], termId: CONSTRAINT_TERM[t] }),
          ),
        ),
      );
    } else out.push(h("p", { class: "skp-help" }, "この組み合わせに付けられる拘束はありません。"));
    return out;
  }

  /** 選んだ要素を、数字でずらす・回すボタン */
  private moveButton() {
    return h(
      "div",
      { class: "skp-cons-add" },
      tip(h("button", { class: "btn tonal small", "data-cmd": "sk-move", onclick: () => this.moveDialog() }, icon("open_with"), "移動・回転…"), {
        title: "移動・回転",
        text: "選んだ線・円などを、数字でずらしたり回したりします。「元を残す」をオンにすると、動かしたコピーを足します。",
      }),
    );
  }

  private moveDialog() {
    const ed = this.host.editor;
    const v = { dx: 0, dy: 0, angle: 0, pivot: "center" as "center" | "origin", copy: false };
    const num = (label: string, key: "dx" | "dy" | "angle", unit: string) => {
      const el = numberField(label, v[key], unit, (x) => (v[key] = x), (s) => {
        const x = evalExpr(s);
        return x !== null && Math.abs(x) <= 100000 ? x : null;
      }).el;
      el.dataset.field = `move-${key}`;
      el.querySelector("input")?.addEventListener("keydown", (e) => e.stopPropagation());
      return el;
    };
    const msg = h("p", { class: "status-msg warn", hidden: true });
    dialog(
      [
        h("h2", {}, "移動・回転"),
        h("p", { class: "dim" }, `選んでいる ${[...ed.selection].filter((id) => ed.entity(id)).length} 個の要素を動かします。`),
        h("div", { class: "xyz-row two" }, num("X（右へ）", "dx", "mm"), num("Y（上へ）", "dy", "mm")),
        num("回す角度（反時計回り）", "angle", "°"),
        h("div", { class: "field-label" }, "回す中心"),
        segmented<"center" | "origin">(
          [
            { value: "center", label: "選んだ形の中心" },
            { value: "origin", label: "原点" },
          ],
          v.pivot,
          (x) => (v.pivot = x),
        ),
        switchRow("元を残す（動かしたコピーを足す）", v.copy, (x) => (v.copy = x)),
        msg,
      ],
      [
        { label: "キャンセル" },
        {
          label: "動かす",
          kind: "filled",
          run: () => {
            // 入れかけの欄の値も使う
            for (const el of document.querySelectorAll<HTMLElement>("[data-field^='move-'] input")) el.dispatchEvent(new Event("change"));
            const r = ed.moveSelection(v);
            if (r) {
              msg.textContent = r;
              msg.hidden = false;
              return false;
            }
          },
        },
      ],
    );
  }

  /** 何段階かで進む操作の、いまの状態 */
  private toolContent(ts: NonNullable<ReturnType<SketchEditor["toolStatus"]>>): (Node | null)[] {
    const ed = this.host.editor;
    const info = TOOL_INFO[ed.tool];
    const out: (Node | null)[] = [
      h("div", { class: "skp-title" }, icon(info.icon), tip(h("span", {}, info.label), { title: info.label, termId: info.term })),
    ];
    // 選ぶもの・決めるもの（押し出しの「スケッチ」欄のように）
    if (ts.fields.length)
      out.push(
        h(
          "div",
          { class: "skp-fields" },
          ts.fields.map((f) =>
            h(
              "div",
              { class: `skp-field ${f.state}`, "data-tool-field": f.key, "data-state": f.state },
              h("div", { class: "skp-field-label" }, icon(f.state === "done" ? "check_circle" : f.state === "active" ? "radio_button_checked" : "radio_button_unchecked"), f.label, f.state === "active" ? h("span", { class: "now" }, "いまここ") : null),
              h("div", { class: "skp-field-value" }, f.value),
            ),
          ),
        ),
      );
    // 手順（いまの段階を強調）
    out.push(
      h("div", { class: "skp-sec" }, "手順"),
      h(
        "ol",
        { class: "skp-steps" },
        ts.steps.map((s, i) => h("li", { class: i < ts.step ? "done" : i === ts.step ? "now" : "", "data-tool-step": String(i) }, s)),
      ),
    );
    const btns: HTMLElement[] = [];
    if (ts.canNext) btns.push(h("button", { class: "btn filled small", "data-prop": "tool-next", onclick: () => ed.enter() }, icon("arrow_forward"), "次へ（Enter）"));
    if (ts.step > 0 || ed.selection.size) btns.push(h("button", { class: "btn text small", "data-prop": "tool-restart", onclick: () => ed.restartTool() }, icon("restart_alt"), "最初から"));
    btns.push(h("button", { class: "btn text small", "data-prop": "tool-quit", onclick: () => ed.setTool("select") }, icon("close"), "やめる"));
    out.push(h("div", { class: "skp-actions" }, btns));
    return out;
  }

  /** 普通の線／作図線 */
  private kindRow(on: boolean | null, set: (on: boolean) => void, label: string, key: string): HTMLElement {
    const seg = segmented<"normal" | "cons">(
      [
        { value: "normal", label: "普通の線", icon: "horizontal_rule" },
        { value: "cons", label: "作図線", icon: "line_style", tip: { title: "作図線", termId: "construction-geometry", text: "領域（プロファイル）を作らない線です。寸法の基準や、形を決めるための目安に使います。押し出しなどには使われません。" } },
      ],
      on === null ? ("mixed" as "normal") : on ? "cons" : "normal",
      (v) => set(v === "cons"),
    );
    seg.dataset.prop = key;
    return h("div", { class: "skp-row-block" }, h("div", { class: "field-label" }, label), seg);
  }

  private num(label: string, v: number, unit: string, onSet: ((v: number) => void) | null, key: string, why?: string): HTMLElement {
    const inp = h("input", { type: "text", inputmode: "decimal", value: fmt(v), "aria-label": label, "data-prop": key, disabled: !onSet, title: !onSet ? (why ?? "") : "" });
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") (inp as HTMLInputElement).blur();
      if (e.key === "Escape") ((inp as HTMLInputElement).value = fmt(v)), (inp as HTMLInputElement).blur();
    });
    inp.addEventListener("change", () => {
      const x = evalExpr((inp as HTMLInputElement).value);
      if (x === null || !onSet) {
        (inp as HTMLInputElement).value = fmt(v);
        return;
      }
      // 値を確定した直後は、入力欄にフォーカスが残っていても作り直す（新しい値を出す）
      this.forceNext = true;
      onSet(x);
      this.forceNext = false;
    });
    return h("label", { class: "skp-num" }, h("span", {}, label), inp, h("span", { class: "u" }, unit));
  }
  private ro(label: string, v: string): HTMLElement {
    v = v.replace(/-?\d+\.\d{3,}/g, (n) => fmtDim(Number(n)));
    return h("div", { class: "skp-num ro" }, h("span", {}, label), h("output", {}, v));
  }

  private status(defined: boolean): HTMLElement {
    return tip(h("span", { class: `skp-chip ${defined ? "full" : "under"}` }, icon(defined ? "lock" : "lock_open"), defined ? "完全定義" : "未定義"), {
      title: defined ? "完全定義" : "未定義",
      termId: defined ? "fully-defined" : "under-defined",
      text: defined ? "寸法や拘束で、位置と大きさが全部決まっています。" : "まだ動かせる所があります（ドラッグで形が変わります）。寸法や拘束を足すと決まります。",
    });
  }

  private pointRows(pid: string, label: string): HTMLElement[] {
    const ed = this.host.editor;
    const p = ed.point(pid);
    if (!p) return [];
    const fixed = !!ed.result?.fixedPoints.has(pid);
    const why = "寸法や拘束で決まっているので、ここでは変えられません。寸法の値を変えてください。";
    return [
      h("div", { class: "skp-sub" }, label, fixed ? h("span", { class: "skp-lock", title: why }, icon("lock")) : null),
      h("div", { class: "skp-xy" }, this.num("X", p.x, "mm", fixed ? null : (x) => ed.movePoint(pid, x, p.y), `${pid}.x`, why), this.num("Y", p.y, "mm", fixed ? null : (y) => ed.movePoint(pid, p.x, y), `${pid}.y`, why)),
    ];
  }

  private entityProps(id: string): (Node | null)[] {
    const ed = this.host.editor;
    const e = ed.entity(id)!;
    const info = e.type === "spline" && e.eq ? { label: "数式曲線", icon: "function", term: "equation-curve" } : TYPE_LABEL[e.type];
    const defined = !!ed.result?.fixedEntities.has(id);
    const out: (Node | null)[] = [
      h("div", { class: "skp-title" }, icon(info.icon), tip(h("span", {}, e.construction && e.type === "line" ? "作図線" : info.label), { title: info.label, termId: info.term }), h("span", { class: "grow" }), this.status(defined)),
    ];
    if (e.type !== "text") out.push(this.kindRow(!!e.construction, (on) => ed.setConstruction([id], on), "線の種類", "kind"));
    const P = (pid: string) => ed.point(pid)!;
    if (e.type === "line") {
      const a = P(e.p1), b = P(e.p2);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ang = ((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 360) % 180;
      out.push(...this.pointRows(e.p1, "始点"), ...this.pointRows(e.p2, "終点"), h("div", { class: "skp-xy" }, this.ro("長さ", `${fmt(len)} mm`), this.ro("角度", `${fmt(ang)}°`)));
    } else if (e.type === "circle" || e.type === "arc") {
      const c = P(e.c);
      const r = e.type === "circle" ? e.r : Math.hypot(P(e.p1).x - c.x, P(e.p1).y - c.y);
      const why = "寸法や拘束で決まっているので、ここでは変えられません。";
      out.push(
        ...this.pointRows(e.c, "中心"),
        h("div", { class: "skp-xy" }, this.num("半径", r, "mm", defined ? null : (v) => ed.setRadius(id, v), `${id}.r`, why), this.ro("直径", `${fmt(r * 2)} mm`)),
      );
      if (e.type === "arc") {
        const a0 = Math.atan2(P(e.p1).y - c.y, P(e.p1).x - c.x), a1 = Math.atan2(P(e.p2).y - c.y, P(e.p2).x - c.x);
        const sweep = ((((a1 - a0) * 180) / Math.PI) % 360 + 360) % 360;
        out.push(h("div", { class: "skp-xy" }, this.ro("中心角", `${fmt(sweep)}°`), this.ro("弧の長さ", `${fmt((r * sweep * Math.PI) / 180)} mm`)));
      }
    } else if (e.type === "ellipse") {
      const c = P(e.c), p = P(e.p);
      out.push(...this.pointRows(e.c, "中心"), h("div", { class: "skp-xy" }, this.ro("半径 1", `${fmt(Math.hypot(p.x - c.x, p.y - c.y))} mm`), this.ro("半径 2", `${fmt(Math.abs(e.r))} mm`)));
    } else if (e.type === "spline") {
      out.push(h("div", { class: "skp-xy" }, this.ro("通る点", `${e.pts.length} 個`)));
      if (e.eq) out.push(h("p", { class: "skp-help" }, e.eq.mode === "xy" ? `y = ${e.eq.y}（x：${e.eq.t0}〜${e.eq.t1}）` : `x = ${e.eq.x}, y = ${e.eq.y}（t：${e.eq.t0}〜${e.eq.t1}）`), h("button", { class: "btn tonal small", "data-prop": "eq-edit", onclick: () => ed.onEqCurve(id) }, icon("edit"), "式を変える"));
    } else if (e.type === "text") {
      out.push(h("div", { class: "skp-xy" }, this.ro("文字", e.text), this.ro("高さ", `${fmt(e.size)} mm`)), ...this.pointRows(e.p, "基点"));
    }
    out.push(...this.consList(ed.constraintsOf(id)));
    return out;
  }

  private pointProps(id: string): (Node | null)[] {
    const ed = this.host.editor;
    const defined = !!ed.result?.fixedPoints.has(id);
    return [h("div", { class: "skp-title" }, icon("fiber_manual_record"), h("span", {}, id === "o" ? "原点" : "点"), h("span", { class: "grow" }), this.status(defined)), ...this.pointRows(id, "位置"), ...this.consList(ed.constraintsOf(id))];
  }

  private constraintProps(id: string): (Node | null)[] {
    const ed = this.host.editor;
    const c = ed.constraint(id)!;
    const out: (Node | null)[] = [h("div", { class: "skp-title" }, icon(isDimension(c.type) ? "straighten" : "link"), tip(h("span", {}, `${CONSTRAINT_LABEL[c.type]}${isDimension(c.type) ? "寸法" : "拘束"}`), { title: CONSTRAINT_LABEL[c.type], termId: CONSTRAINT_TERM[c.type] ?? "geometric-constraint" }))];
    if (isDimension(c.type)) {
      const eq = ed.equationOf(c.id);
      if (eq) out.push(this.ro("値", `${fmt(c.value ?? 0)}${c.type === "angle" ? "°" : " mm"}`), h("p", { class: "skp-help" }, `式で決まっています：= ${eq}（寸法をダブルクリックで変更）`));
      else out.push(this.num("値", c.value ?? 0, c.type === "angle" ? "°" : "mm", (v) => void ed.setDimension(c.id, v), `${c.id}.value`));
    }
    out.push(h("button", { class: "btn text small skp-del", "data-prop": "del-constraint", onclick: () => ed.removeConstraint(c.id) }, icon("delete"), "この拘束を削除"));
    return out;
  }

  private consList(list: SkConstraint[]): (Node | null)[] {
    const ed = this.host.editor;
    if (!list.length) return [h("div", { class: "skp-sec" }, "拘束・寸法"), h("p", { class: "skp-help" }, "まだありません。")];
    return [
      h("div", { class: "skp-sec" }, `拘束・寸法（${list.length}）`),
      h(
        "ul",
        { class: "skp-cons" },
        list.map((c) =>
          h(
            "li",
            { "data-prop-cons": c.id, class: ed.result?.conflicting.has(c.id) ? "conflict" : "" },
            icon(isDimension(c.type) ? "straighten" : this.host.constraintIcon(c.type)),
            h("span", { class: "grow" }, CONSTRAINT_LABEL[c.type], isDimension(c.type) ? h("b", {}, ` ${fmt(c.value ?? 0)}${c.type === "angle" ? "°" : ""}`) : null),
            tip(h("button", { class: "icon-btn small", "aria-label": `${CONSTRAINT_LABEL[c.type]} を削除`, onclick: () => ed.removeConstraint(c.id) }, icon("close")), { title: "この拘束を削除" }),
          ),
        ),
      ),
    ];
  }
}
