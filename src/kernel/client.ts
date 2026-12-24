// Worker とのやりとり。build は最新の要求だけを処理する（連続入力時の無駄な計算を省く）
import type { BuildResult, CadDocument, DrawingResult, FaceRef, MeasureRef, MeasureResult, PlaneDef, SectionSpec, Vec3 } from "../model/types";
import type { DxfEnt } from "../model/dxf";
import KernelWorker from "./worker?worker";
import type { Interference, PlacedPart } from "./build";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

export class KernelClient {
  private worker = new KernelWorker();
  private seq = 1;
  private pending = new Map<number, Pending>();
  private queued: { doc: CadDocument; upTo?: string; waiters: Pending[] } | null = null;
  private building = false;
  readyPromise: Promise<void>;

  constructor() {
    let onReady!: () => void;
    this.readyPromise = new Promise((r) => (onReady = r));
    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      if (id === -1) return onReady();
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      ok ? p.resolve(result) : p.reject(new Error(error));
    };
  }

  private call<T>(msg: any): Promise<T> {
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id });
    });
  }

  /** 再構築。処理中に新しい要求が来たら、古い待ち要求は最新結果で解決する */
  build(doc: CadDocument, upTo?: string): Promise<BuildResult> {
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      if (this.queued) {
        this.queued.doc = doc;
        this.queued.upTo = upTo;
        this.queued.waiters.push(waiter);
      } else {
        this.queued = { doc, upTo, waiters: [waiter] };
      }
      this.pump();
    });
  }

  private async pump() {
    if (this.building || !this.queued) return;
    const job = this.queued;
    this.queued = null;
    this.building = true;
    try {
      const res = await this.call<BuildResult>({ kind: "build", doc: job.doc, upTo: job.upTo });
      job.waiters.forEach((w) => w.resolve(res));
    } catch (e) {
      job.waiters.forEach((w) => w.reject(e as Error));
    } finally {
      this.building = false;
      this.pump();
    }
  }

  /** 試しの再構築（画面の表示用の build の待ち行列とは別。削除の影響を調べるときなどに使う） */
  trial(doc: CadDocument): Promise<BuildResult> {
    return this.call({ kind: "build", doc });
  }

  export(doc: CadDocument, format: "step" | "stl", zUp = false): Promise<Blob | null> {
    return this.call({ kind: "export", doc, format, zUp });
  }
  /** 書き出し用のメッシュ（zUp：3D プリンター用に、画面の上が Z になるように回す。colors：色を付けた面があるときの三角形ごとの色） */
  mesh(doc: CadDocument, zUp = false): Promise<{ vertices: number[]; normals: number[]; triangles: number[]; colors?: { palette: string[]; tri: number[] } } | null> {
    return this.call({ kind: "mesh", doc, zUp });
  }
  measure(doc: CadDocument, refs: MeasureRef[]): Promise<MeasureResult> {
    return this.call({ kind: "measure", doc, refs });
  }
  /** アセンブリの計測（部品の位置・向きを反映して測る） */
  measureAsm(items: (PlacedPart & { ref: MeasureRef })[]): Promise<MeasureResult> {
    return this.call({ kind: "measureAsm", items });
  }
  /** 平らな面の輪郭（DXF 用の 2D 図形） */
  outline(doc: CadDocument, face: FaceRef, plane: PlaneDef): Promise<DxfEnt[] | null> {
    return this.call({ kind: "outline", doc, face, plane });
  }
  /** 板金の展開図（曲げる前の平らな形） */
  flat(doc: CadDocument, bendLines: boolean): Promise<{ ents: DxfEnt[]; flanges: number; bendAllowance: number[] } | null> {
    return this.call({ kind: "flat", doc, bendLines });
  }
  mass(doc: CadDocument): Promise<{ volume: number; area: number; center: Vec3; size: [number, number, number] } | null> {
    return this.call({ kind: "mass", doc });
  }
  interference(items: PlacedPart[]): Promise<Interference[]> {
    return this.call({ kind: "interference", items });
  }
  /** STEP の中のボディ（ソリッド）の一覧 */
  stepBodies(data: string): Promise<{ index: number; volume: number; min: Vec3; max: Vec3 }[]> {
    return this.call({ kind: "stepBodies", data });
  }
  /** 面 id → その面を作ったフィーチャー id */
  owners(doc: CadDocument, samples: { faceId: number; p: Vec3 }[], upTo?: string): Promise<Record<number, string>> {
    return this.call({ kind: "owners", doc, samples, upTo });
  }
  drawing(doc: CadDocument, section?: SectionSpec): Promise<DrawingResult | null> {
    return this.call({ kind: "drawing", doc, section });
  }
}
