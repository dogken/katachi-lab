// サンプル：取り付けブラケット（完全定義のスケッチ・押し出し・カット・フィレット）
import type { CadDocument, SketchFeature } from "./types";
import { addCenterRectangle, addCircle, addConstraint, addRectangle, emptySketch, STD_PLANES } from "../sketch/ops";
import { solveSketch } from "../sketch/solver";

export function sampleDocument(): CadDocument {
  // ベースプレート 80×50（平面 = XZ、原点中心）
  const s1 = emptySketch();
  const r1 = addCenterRectangle(s1, "o", [40, 25]);
  addConstraint(s1, "distance", [r1[0].id], 80, { labelPos: [0, -32] });
  addConstraint(s1, "distance", [r1[1].id], 50, { labelPos: [48, 0] });
  solveSketch(s1);

  // 立ち上がり壁（正面 = XY）
  const s2 = emptySketch();
  const r2 = addRectangle(s2, [-40, 0], [-32, 48]);
  const p0 = (r2[0] as any).p1 as string;
  addConstraint(s2, "distance", [r2[0].id], 8, { labelPos: [-36, -6] });
  addConstraint(s2, "distance", [r2[1].id], 48, { labelPos: [-24, 24] });
  // 左下の角：原点から左へ 40、高さは原点と同じ（水平）
  addConstraint(s2, "hdistance", ["o", p0], 40, { labelPos: [-20, -10] });
  addConstraint(s2, "horizontal", ["o", p0]);
  solveSketch(s2);

  // 取り付け穴 ⌀8 ×2（平面 = XZ）
  const s3 = emptySketch();
  const c1 = addCircle(s3, [20, 12], 4);
  const c2 = addCircle(s3, [20, -12], 4);
  addConstraint(s3, "diameter", [c1.id], 8, { labelPos: [30, 20] });
  addConstraint(s3, "equal", [c1.id, c2.id]);
  addConstraint(s3, "vertical", [(c1 as any).c, (c2 as any).c]);
  addConstraint(s3, "hdistance", ["o", (c1 as any).c], 20, { labelPos: [10, 26] });
  addConstraint(s3, "vdistance", [(c1 as any).c, (c2 as any).c], 24, { labelPos: [36, 0] });
  addConstraint(s3, "vdistance", ["o", (c1 as any).c], 12, { labelPos: [6, 6] });
  solveSketch(s3);

  const sk = (id: string, name: string, plane: keyof typeof STD_PLANES, sketch: ReturnType<typeof emptySketch>): SketchFeature => ({ id, type: "sketch", name, plane: STD_PLANES[plane], sketch });
  return {
    version: 1,
    name: "取り付けブラケット",
    features: [
      sk("s1", "スケッチ1", "XZ", s1),
      { id: "e1", type: "extrude", name: "ベース押し出し", sketchId: "s1", distance: 8, direction: "normal", op: "new" },
      sk("s2", "スケッチ2", "XY", s2),
      { id: "e2", type: "extrude", name: "壁の押し出し", sketchId: "s2", distance: 50, direction: "symmetric", op: "join" },
      sk("s3", "スケッチ3", "XZ", s3),
      { id: "e3", type: "extrude", name: "取り付け穴", sketchId: "s3", distance: 8, direction: "symmetric", through: true, op: "cut" },
      {
        id: "f1",
        type: "fillet",
        name: "フィレット1",
        radius: 6,
        edges: [
          { a: [40, 0, 25], b: [40, 8, 25], mid: [40, 4, 25] },
          { a: [40, 0, -25], b: [40, 8, -25], mid: [40, 4, -25] },
        ],
      },
    ],
  };
}

/** サンプル：段付きピン（頭 ⌀14×5、軸 ⌀8×40）。ブラケットの ⌀8 穴に入る */
export function samplePin(): CadDocument {
  const head = emptySketch();
  const h = addCircle(head, "o", 7);
  addConstraint(head, "diameter", [h.id], 14, { labelPos: [10, 10] });
  const shaft = emptySketch();
  const s = addCircle(shaft, "o", 4);
  addConstraint(shaft, "diameter", [s.id], 8, { labelPos: [8, 8] });
  return {
    version: 1,
    name: "段付きピン",
    features: [
      { id: "s1", type: "sketch", name: "頭のスケッチ", plane: STD_PLANES.XZ, sketch: head },
      { id: "e1", type: "extrude", name: "頭", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
      { id: "s2", type: "sketch", name: "軸のスケッチ", plane: STD_PLANES.XZ, sketch: shaft },
      { id: "e2", type: "extrude", name: "軸", sketchId: "s2", distance: 40, direction: "reverse", op: "join" },
      { id: "c1", type: "chamfer", name: "先端の面取り", edges: [{ a: [4, -40, 0], b: [4, -40, 0], mid: [-4, -40, 0] }], distance: 1 },
    ],
  };
}
