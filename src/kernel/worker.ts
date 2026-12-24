// 形状計算を UI スレッドから切り離して実行する Web Worker
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { setOC } from "replicad";
import { buildModel, exportMesh, exportModel, faceOwners, interference, makeDrawing, faceOutline, flatPattern, massProps, measure, measureAsm, stepBodies, type PlacedPart } from "./build";
import type { CadDocument, FaceRef, MeasureRef, PlaneDef, SectionSpec, Vec3 } from "../model/types";

export type WorkerRequest =
  | { id: number; kind: "build"; doc: CadDocument; upTo?: string }
  | { id: number; kind: "export"; doc: CadDocument; format: "step" | "stl"; zUp?: boolean }
  | { id: number; kind: "mesh"; doc: CadDocument; zUp?: boolean }
  | { id: number; kind: "measure"; doc: CadDocument; refs: MeasureRef[] }
  | { id: number; kind: "measureAsm"; items: (PlacedPart & { ref: MeasureRef })[] }
  | { id: number; kind: "mass"; doc: CadDocument }
  | { id: number; kind: "outline"; doc: CadDocument; face: FaceRef; plane: PlaneDef }
  | { id: number; kind: "flat"; doc: CadDocument; bendLines: boolean }
  | { id: number; kind: "drawing"; doc: CadDocument; section?: SectionSpec }
  | { id: number; kind: "interference"; items: PlacedPart[] }
  | { id: number; kind: "stepBodies"; data: string }
  | { id: number; kind: "owners"; doc: CadDocument; samples: { faceId: number; p: Vec3 }[]; upTo?: string };

const ready = (async () => {
  const oc = await (opencascade as any)({ locateFile: () => wasmUrl });
  setOC(oc);
})();

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    await ready;
    if (req.kind === "build") {
      const result = buildModel(req.doc, req.upTo);
      const m = result.mesh;
      const transfer = m ? [m.vertices.buffer, m.normals.buffer, m.triangles.buffer, m.lines.buffer] : [];
      (self as any).postMessage({ id: req.id, ok: true, result }, transfer);
    } else if (req.kind === "export") {
      const blob = exportModel(req.doc, req.format, !!req.zUp);
      (self as any).postMessage({ id: req.id, ok: true, result: blob });
    } else if (req.kind === "mesh") {
      (self as any).postMessage({ id: req.id, ok: true, result: exportMesh(req.doc, { zUp: !!req.zUp }) });
    } else if (req.kind === "measure") {
      (self as any).postMessage({ id: req.id, ok: true, result: measure(req.doc, req.refs) });
    } else if (req.kind === "measureAsm") {
      (self as any).postMessage({ id: req.id, ok: true, result: measureAsm(req.items) });
    } else if (req.kind === "flat") {
      (self as any).postMessage({ id: req.id, ok: true, result: flatPattern(req.doc, req.bendLines) });
    } else if (req.kind === "outline") {
      (self as any).postMessage({ id: req.id, ok: true, result: faceOutline(req.doc, req.face, req.plane) });
    } else if (req.kind === "mass") {
      (self as any).postMessage({ id: req.id, ok: true, result: massProps(req.doc) });
    } else if (req.kind === "interference") {
      (self as any).postMessage({ id: req.id, ok: true, result: interference(req.items) });
    } else if (req.kind === "stepBodies") {
      (self as any).postMessage({ id: req.id, ok: true, result: stepBodies(req.data) });
    } else if (req.kind === "owners") {
      (self as any).postMessage({ id: req.id, ok: true, result: faceOwners(req.doc, req.samples, req.upTo) });
    } else if (req.kind === "drawing") {
      (self as any).postMessage({ id: req.id, ok: true, result: makeDrawing(req.doc, req.section) });
    }
  } catch (err) {
    (self as any).postMessage({ id: req.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
(self as any).postMessage({ id: 0, ok: true, result: "loading" });
ready.then(() => (self as any).postMessage({ id: -1, ok: true, result: "ready" }));
