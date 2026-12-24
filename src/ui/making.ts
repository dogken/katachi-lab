// メイキング映像：パーツができていく様子（スケッチが描かれ、押し出しがにょきっと伸びる…）や、
// アセンブリが組み立てられていく様子を、カメラをゆっくり回しながら MP4 の動画にする。
// こまは 1 枚ずつ作って並べるので（実時間の録画ではない）、計算に時間がかかる形でも動画はなめらか。
import type { Viewport } from "../viewer/viewport";
import type { CadDocument, Feature, MeshResult, PlaneDef, Vec3 } from "../model/types";
import { entityPolys, polysToSegs } from "../sketch/geom2d";
import { Mp4Writer } from "./mp4";

export interface MakingOptions {
  width: number;
  height: number;
  /** 字幕（いまの手順の名前）を入れる */
  captions: boolean;
  /** 最初と最後に出す名前 */
  title: string;
}

/** 進み具合（0〜1）といまの作業 */
export type MakingProgress = (ratio: number, label: string) => void;

export class MakingCancelled extends Error {
  constructor() {
    super("やめました");
  }
}

const FPS = 30;
const sec = (s: number) => Math.max(1, Math.round(s * FPS));
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** 少しずつ大きくして「伸びる・削れる・丸まる」を見せられるフィーチャーなら、割合 t の版を返す */
export function scaledFeature(f: Feature, t: number): Feature | null {
  const k = Math.max(0.02, t);
  switch (f.type) {
    case "extrude":
      if (f.through || f.upTo || !(f.distance > 0)) return null;
      return { ...f, distance: f.distance * k };
    case "revolve":
      return f.angle > 0 ? { ...f, angle: Math.max(1, f.angle * k) } : null;
    case "fillet":
      return f.radius > 0 ? { ...f, radius: f.radius * k } : null;
    case "chamfer":
      return f.distance > 0 ? { ...f, distance: f.distance * k } : null;
    default:
      return null;
  }
}

/** フィーチャーが使っているスケッチ（押し出しの元・ロフトの断面など） */
function sketchRefs(f: Feature, sketchIds: Set<string>): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      if (sketchIds.has(v)) out.push(v);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const [k, v] of Object.entries(f)) if (k !== "id" && k !== "sketch") walk(v);
  return out;
}

interface Caption {
  step?: string;
  text: string;
}

export class MakingRecorder {
  cancelled = false;
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private writer!: Mp4Writer;
  private az = 35;
  private el = 24;
  /** 1 こまごとに回す角度（度） */
  private azStep = 0.25;
  private center: Vec3 = [0, 0, 0];
  private radius = 50;
  private total = 1;
  private titleUntil = 0;
  private endTitle = false;

  constructor(
    private vp: Viewport,
    private opt: MakingOptions,
    private progress: MakingProgress,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = opt.width;
    this.canvas.height = opt.height;
    this.g = this.canvas.getContext("2d")!;
  }

  private check() {
    if (this.cancelled) throw new MakingCancelled();
  }

  /** 1 こま描いて動画に足す */
  private async frame(cap: Caption | null, label: string) {
    this.check();
    this.vp.orbitTo(this.center, this.radius, this.az, this.el);
    const gl = this.vp.renderNow();
    const { width: W, height: H } = this.opt;
    this.g.drawImage(gl, 0, 0, W, H);
    this.overlay(cap);
    await this.writer.add(this.canvas);
    this.az += this.azStep;
    this.progress(Math.min(0.99, this.writer.frames / this.total), label);
  }

  private overlay(cap: Caption | null) {
    const g = this.g;
    const { width: W, height: H } = this.opt;
    const u = H / 720;
    const n = this.writer.frames;
    // 最初と最後の題名
    if (n < this.titleUntil || this.endTitle) {
      const a = this.endTitle ? 1 : Math.min(1, (this.titleUntil - n) / sec(0.4));
      g.save();
      g.globalAlpha = a;
      g.fillStyle = "rgba(10, 20, 40, 0.55)";
      g.fillRect(0, H * 0.4, W, H * 0.2);
      g.fillStyle = "#fff";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = `700 ${Math.round(52 * u)}px "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
      g.fillText(this.opt.title, W / 2, H * 0.48);
      g.font = `500 ${Math.round(22 * u)}px "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
      g.fillText(this.endTitle ? "完成" : "メイキング", W / 2, H * 0.555);
      g.restore();
    }
    // 字幕（いまの手順）
    if (this.opt.captions && cap) {
      g.save();
      g.font = `600 ${Math.round(26 * u)}px "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
      g.textBaseline = "middle";
      const pad = 18 * u;
      const stepW = cap.step ? g.measureText(cap.step).width + pad : 0;
      const tw = g.measureText(cap.text).width;
      const bw = stepW + tw + pad * 2, bh = 52 * u;
      const x = 32 * u, y = H - bh - 32 * u;
      g.fillStyle = "rgba(10, 20, 40, 0.62)";
      g.beginPath();
      g.roundRect(x, y, bw, bh, bh / 2);
      g.fill();
      if (cap.step) {
        g.fillStyle = "#8fc3ff";
        g.fillText(cap.step, x + pad, y + bh / 2);
      }
      g.fillStyle = "#fff";
      g.fillText(cap.text, x + pad + stepW, y + bh / 2);
      g.restore();
    }
    // 右下の小さな名前
    g.save();
    g.font = `600 ${Math.round(18 * u)}px "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
    g.textAlign = "right";
    g.textBaseline = "bottom";
    g.fillStyle = "rgba(128, 140, 160, 0.75)";
    g.fillText("カタチラボ", W - 24 * u, H - 20 * u);
    g.restore();
  }

  /** n こま、同じ表示のまま（カメラだけ回る） */
  private async hold(n: number, cap: Caption | null, label: string) {
    for (let i = 0; i < n; i++) await this.frame(cap, label);
  }

  private async start() {
    this.writer = await Mp4Writer.create(this.opt.width, this.opt.height, FPS);
  }

  /** 最後：完成した形をぐるっと一周 */
  private async finale(cap: Caption) {
    const n = sec(4.5);
    const step = this.azStep;
    this.azStep = 360 / n;
    for (let i = 0; i < n; i++) {
      this.endTitle = i > n - sec(1.6);
      await this.frame(this.endTitle ? null : cap, "仕上げ");
    }
    this.azStep = step;
    this.endTitle = false;
  }

  // ======================= パーツ =======================
  async recordPart(doc: CadDocument, build: (d: CadDocument) => Promise<MeshResult | null>, kindOf: (f: Feature) => string): Promise<Blob> {
    const feats = doc.features.filter((f) => !f.suppressed);
    if (!feats.length) throw new Error("フィーチャーがありません");
    this.progress(0, "準備中");
    // 完成した形で、カメラの位置（中心と大きさ）を決める。途中で動かないよう、最後まで同じ
    const final = await build(doc);
    this.check();
    this.vp.setSketches([]);
    this.vp.setMesh(final);
    const fi = this.vp.frameInfo();
    this.center = fi.center;
    this.radius = fi.radius;
    // 長さ：フィーチャーが多いときは、1 つあたりを短く
    const pace = Math.max(0.35, Math.min(1, 14 / feats.length));
    const dSketch = sec(1.0 * pace), dGrow = sec(1.3 * pace), dPop = sec(0.8 * pace), steps = Math.max(4, Math.round(10 * pace));
    this.total = sec(1.6) + feats.reduce((s, f) => s + (f.type === "sketch" ? dSketch + sec(0.2) : dGrow + sec(0.25)), 0) + sec(4.5);
    // 全体で 1 周の 1/3 くらい回る
    this.azStep = 120 / this.total;
    await this.start();

    const sketchIds = new Set(doc.features.filter((f) => f.type === "sketch").map((f) => f.id));
    const shown = new Map<string, { plane: PlaneDef; solid: number[]; construction: number[] }>();
    const showSketches = (active?: string, partial?: { solid: number[]; construction: number[] }) =>
      this.vp.setSketches(
        [...shown.entries()].map(([id, s]) => ({ id, plane: s.plane, highlight: id === active, ...(id === active && partial ? partial : { solid: s.solid, construction: s.construction }) })),
      );

    // はじめ：何もない所に題名
    this.vp.setMesh(null);
    showSketches();
    this.titleUntil = sec(1.6);
    await this.hold(sec(1.6), null, "はじまり");

    let mesh: MeshResult | null = null;
    const upto = (i: number, f?: Feature) => {
      const idx = doc.features.indexOf(feats[i]);
      const list = doc.features.slice(0, idx + 1);
      if (f) list[idx] = f;
      return { ...doc, features: list };
    };
    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      const cap: Caption = { step: `${i + 1}/${feats.length}`, text: `${kindOf(f)}：${f.name}` };
      const label = `${i + 1}/${feats.length} ${f.name}`;
      if (f.type === "sketch") {
        // 線・円が、描いた順に 1 本ずつ伸びていく
        const pts = new Map(f.sketch.points.map((p) => [p.id, p]));
        const segsOf = (construction: boolean) => {
          const out: number[] = [];
          for (const e of f.sketch.entities)
            if (!!e.construction === construction)
              try {
                polysToSegs(entityPolys(f.sketch, e, pts), out);
              } catch {
                /* 壊れた要素は描かない */
              }
          return out;
        };
        const solid = segsOf(false), construction = segsOf(true);
        shown.set(f.id, { plane: f.plane, solid, construction });
        const ns = solid.length / 6, nc = construction.length / 6;
        for (let k = 1; k <= dSketch; k++) {
          const t = easeInOut(k / dSketch);
          showSketches(f.id, { solid: solid.slice(0, Math.ceil(ns * t) * 6), construction: construction.slice(0, Math.ceil(nc * t) * 6) });
          await this.frame(cap, label);
        }
        showSketches();
        await this.hold(sec(0.2), cap, label);
        continue;
      }
      // 形を変えるフィーチャー：伸びる・削れる・丸まる（できないものは、ぱっと出す）
      const used = sketchRefs(f, sketchIds);
      showSketches(used[0]);
      const canGrow = !!scaledFeature(f, 0.5);
      if (canGrow) {
        for (let s = 1; s <= steps; s++) {
          const t = easeInOut(s / steps);
          const g = s === steps ? f : scaledFeature(f, t)!;
          try {
            const m = await build(upto(i, g));
            if (m) mesh = m;
          } catch {
            /* 途中の大きさで作れないときは、前のこまのまま */
          }
          this.check();
          this.vp.setMesh(mesh);
          const n = Math.round((dGrow * s) / steps) - Math.round((dGrow * (s - 1)) / steps);
          await this.hold(n, cap, label);
        }
      } else {
        try {
          const m = await build(upto(i));
          if (m) mesh = m;
        } catch {
          /* 作れないときは前のまま */
        }
        this.check();
        this.vp.setMesh(mesh);
        await this.hold(dPop, cap, label);
      }
      for (const id of used) shown.delete(id);
      showSketches();
      await this.hold(sec(0.25), cap, label);
    }
    // 仕上げ：使い終わったスケッチは消して、完成形をぐるっと
    shown.clear();
    showSketches();
    this.vp.setMesh(final);
    await this.finale({ text: `完成：${this.opt.title}` });
    this.progress(1, "動画にまとめています");
    return this.writer.finish();
  }

  // ======================= アセンブリ =======================
  /** 部品が 1 つずつ飛んできて、組み上がっていく */
  async recordAssembly(comps: { id: string; name: string; pos: Vec3; rot: [number, number, number, number]; grounded?: boolean }[]): Promise<Blob> {
    if (!comps.length) throw new Error("部品がありません");
    this.progress(0, "準備中");
    // 完成した姿で、カメラの位置を決める
    this.vp.setComponentPoses(comps.map((c) => ({ id: c.id, pos: c.pos, rot: c.rot })));
    this.vp.setComponentsShown(() => true);
    const fi = this.vp.frameInfo();
    this.center = fi.center;
    this.radius = fi.radius;
    const centers = new Map(comps.map((c) => [c.id, this.vp.componentCenter(c.id) ?? c.pos]));
    // 固定の部品から順に
    const order = [...comps.filter((c) => c.grounded), ...comps.filter((c) => !c.grounded)];
    const pace = Math.max(0.35, Math.min(1, 12 / order.length));
    const dFly = sec(1.1 * pace), dRest = sec(0.3 * pace);
    this.total = sec(1.6) + order.length * (dFly + dRest) + sec(4.5);
    this.azStep = 120 / this.total;
    await this.start();

    const arrived = new Set<string>();
    const flying = new Set<string>();
    const showNow = () => this.vp.setComponentsShown((id) => arrived.has(id) || flying.has(id));
    showNow();
    this.titleUntil = sec(1.6);
    await this.hold(sec(1.6), null, "はじまり");

    for (let i = 0; i < order.length; i++) {
      const c = order[i];
      const cap: Caption = { step: `${i + 1}/${order.length}`, text: `部品：${c.name}` };
      const label = `${i + 1}/${order.length} ${c.name}`;
      // 全体の中心から外へ、少し上から飛んでくる（最初の部品は、上から降りてくる）
      const cc = centers.get(c.id)!;
      let d: Vec3 = [cc[0] - this.center[0], cc[1] - this.center[1], cc[2] - this.center[2]];
      const len = Math.hypot(...d);
      d = i === 0 || len < this.radius * 0.05 ? [0, 1, 0] : [d[0] / len, d[1] / len + 0.6, d[2] / len];
      const dl = Math.hypot(...d);
      const far = this.radius * (i === 0 ? 0.6 : 1.6);
      const off: Vec3 = [(d[0] / dl) * far, (d[1] / dl) * far, (d[2] / dl) * far];
      flying.add(c.id);
      showNow();
      for (let k = 1; k <= dFly; k++) {
        const t = 1 - easeOut(k / dFly);
        this.vp.setComponentPoses([{ id: c.id, pos: [c.pos[0] + off[0] * t, c.pos[1] + off[1] * t, c.pos[2] + off[2] * t], rot: c.rot }]);
        await this.frame(cap, label);
      }
      flying.delete(c.id);
      arrived.add(c.id);
      showNow();
      await this.hold(dRest, cap, label);
    }
    await this.finale({ text: `完成：${this.opt.title}` });
    this.progress(1, "動画にまとめています");
    return this.writer.finish();
  }

  /** できた動画の長さ（秒） */
  get lengthSec() {
    return (this.writer?.frames ?? 0) / FPS;
  }

  cancel() {
    this.cancelled = true;
    this.writer?.cancel();
  }
}
