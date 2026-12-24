// 3D 画面の上の「つまみ」：押し出しの距離などを、形を見ながらドラッグで変える。
// 3D の中に部品を作らず、画面の上に HTML の丸ボタンを重ねて、3D の位置に合わせて動かしている（描くたびに位置を計算し直す）。
import type { Vec3 } from "../model/types";
import type { Viewport } from "../viewer/viewport";
import { h } from "./components";

export interface DragHandle {
  id: string;
  /** 矢印の根元（3D） */
  base: Vec3;
  /** 矢印の向き（長さ 1） */
  dir: Vec3;
  /** 根元から、つまみまでの長さ（mm）＝ いまの値 × scale */
  value: number;
  /** 値 1 あたり、つまみが何 mm 動くか（両側に押し出すときは 0.5） */
  scale?: number;
  min?: number;
  label: string;
  unit: string;
  /** ドラッグ中（値が変わるたび） */
  onChange(v: number): void;
}

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** 画面の上の動き（dx, dy）を、矢印の向きの値の変化に直す。sx, sy は「値が 1 増えたときに画面でどれだけ動くか」 */
export function dragDelta(dx: number, dy: number, sx: number, sy: number): number {
  const L2 = sx * sx + sy * sy;
  if (L2 < 1e-6) return 0;
  return (dx * sx + dy * sy) / L2;
}

/** ドラッグの値を、きりのよい数にそろえる（Shift で細かく、Alt でそろえない） */
export function snapValue(v: number, opt: { fine?: boolean; free?: boolean } = {}): number {
  if (opt.free) return Math.round(v * 1000) / 1000;
  const step = opt.fine ? 0.1 : 1;
  return Math.round(v / step) * step;
}

export class DragHandles {
  readonly el: HTMLElement;
  list: DragHandle[] = [];
  private dragging: string | null = null;

  constructor(private vp: Viewport) {
    this.el = h("div", { class: "drag-handles" });
    vp.el.append(this.el);
    vp.el.addEventListener("rendered", () => this.place());
  }

  set(list: DragHandle[]) {
    // ドラッグ中は、同じつまみを作り直さない（指の下から消えないように）
    if (this.dragging && list.some((x) => x.id === this.dragging)) {
      const cur = this.list.find((x) => x.id === this.dragging)!;
      const nx = list.find((x) => x.id === this.dragging)!;
      Object.assign(cur, { ...nx, value: cur.value });
      const same = list.length === this.list.length && list.every((x) => this.list.some((y) => y.id === x.id));
      this.list = list.map((x) => (x.id === cur.id ? cur : x));
      // 同じつまみの組なら、要素は作り直さずに位置だけ直す（ドラッグ中のつまみを消さない）
      if (same) return (this.place(), this.vp.requestRender());
    } else this.list = list;
    this.rebuild();
    this.vp.requestRender();
  }

  clear() {
    this.dragging = null;
    this.set([]);
  }

  private rebuild() {
    this.el.replaceChildren(
      ...this.list.map((hd) => {
        const grip = h("button", { class: "dh-grip", "aria-label": `${hd.label}（ドラッグで変える）`, "data-handle": hd.id, title: `${hd.label}：ドラッグで変える（Shift で細かく、Alt でそろえない）` });
        const tag = h("span", { class: "dh-tag", "data-handle-tag": hd.id }, `${hd.label} ${fmt(hd.value)} ${hd.unit}`);
        const line = h("div", { class: "dh-line", "data-handle-line": hd.id });
        grip.addEventListener("pointerdown", (e) => this.startDrag(hd, e, grip, tag));
        return h("div", { class: "dh", "data-handle-wrap": hd.id }, line, grip, tag);
      }),
    );
    this.place();
  }

  private tip(hd: DragHandle, v = hd.value): Vec3 {
    const k = v * (hd.scale ?? 1);
    return [hd.base[0] + hd.dir[0] * k, hd.base[1] + hd.dir[1] * k, hd.base[2] + hd.dir[2] * k];
  }

  /** 3D の位置を画面の位置に直して、つまみ・線・数字を置く */
  private place() {
    if (!this.list.length) return;
    const r = this.vp.el.getBoundingClientRect();
    for (const hd of this.list) {
      const wrap = this.el.querySelector<HTMLElement>(`[data-handle-wrap="${hd.id}"]`);
      if (!wrap) continue;
      const [bx, by] = this.vp.worldToScreen(hd.base);
      const [tx, ty] = this.vp.worldToScreen(this.tip(hd));
      const x0 = bx - r.left, y0 = by - r.top, x1 = tx - r.left, y1 = ty - r.top;
      const line = wrap.children[0] as HTMLElement, grip = wrap.children[1] as HTMLElement, tag = wrap.children[2] as HTMLElement;
      const len = Math.hypot(x1 - x0, y1 - y0);
      line.style.cssText = `left:${x0}px;top:${y0}px;width:${len}px;transform:rotate(${Math.atan2(y1 - y0, x1 - x0)}rad)`;
      grip.style.left = `${x1}px`;
      grip.style.top = `${y1}px`;
      tag.style.left = `${x1 + 16}px`;
      tag.style.top = `${y1 - 30}px`;
    }
  }

  private startDrag(hd: DragHandle, e: PointerEvent, grip: HTMLElement, tag: HTMLElement) {
    e.preventDefault();
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    this.dragging = hd.id;
    grip.classList.add("on");
    // 値が 1 増えたとき、画面でどちらへどれだけ動くか（ドラッグを始めたときのカメラで計算）
    const [ax, ay] = this.vp.worldToScreen(this.tip(hd, 0));
    const [bx, by] = this.vp.worldToScreen(this.tip(hd, 1));
    const sx = bx - ax, sy = by - ay;
    const start = hd.value, x0 = e.clientX, y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      let v = snapValue(start + dragDelta(ev.clientX - x0, ev.clientY - y0, sx, sy), { fine: ev.shiftKey, free: ev.altKey });
      if (hd.min !== undefined) v = Math.max(hd.min, v);
      if (v === hd.value) return;
      hd.value = v;
      tag.textContent = `${hd.label} ${fmt(v)} ${hd.unit}`;
      this.place();
      hd.onChange(v);
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      grip.classList.remove("on");
      this.dragging = null;
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  }
}
