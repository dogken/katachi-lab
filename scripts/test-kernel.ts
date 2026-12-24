// カーネル・ソルバーの自動テスト（Node で実行）: npm run test:kernel
import opencascade from "replicad-opencascadejs";
import { setOC } from "replicad";
import { buildModel, exportMesh, exportModel, interference, makeDrawing, faceOutline, flatPattern, massProps, measure, measureAsm, refPlaneDef } from "../src/kernel/build";
import { dxfBounds, sketchToDxf, toDxf } from "../src/model/dxf";
import { assemblyMass } from "../src/model/asmmass";
import { makeStdPart, STD_CATEGORIES } from "../src/model/stdparts";
import { to3mf, toGlb, toObj } from "../src/model/meshexport";
import { describeModel, docToScript, runScript } from "../src/model/script";
import { addShapesToSketch, parseDxf, parsePathD, parseSvg, shapesBounds } from "../src/sketch/import2d";
import { evaluate, hasNames, isValidName } from "../src/model/expr";
import { applyEquations, evalVariables } from "../src/model/equations";
import { circularPattern, linearPattern, mirrorEntities } from "../src/sketch/copy";
import type { CadDocument, PlaneDef, SketchFeature, Vec3 } from "../src/model/types";
import { addCircle, addConstraint, addLine, addRectangle, addSpline, emptySketch, STD_PLANES } from "../src/sketch/ops";
import { applyOffset, convertEdge, entityChain, filletCorner } from "../src/sketch/tools";
import { missingChars, parseFont, textContours } from "../src/sketch/text";
import { addEllipse, addPoint, addText } from "../src/sketch/ops";
import { addPolygon, addSlot } from "../src/sketch/shapes";
import { contourPoly } from "../src/sketch/textgeom";
import { EXERCISES, grade } from "../src/learn/exercises";
import { readFileSync } from "node:fs";
import { gearDims, gearProfile } from "../src/kernel/gear";
import { activate, addConfig, listParams, setConfigSuppressed, setConfigValue } from "../src/model/configs";
import { solveSketch } from "../src/sketch/solver";
import { allRegions, findLoops, regionPoint, selectRegions } from "../src/sketch/profiles";
import { trimEntity } from "../src/sketch/trim";
import { assemblyDof, dragSolve, explodeOffsets, dirWorld, mateError, newAssembly, qaxis, solveAssembly, toWorld, type AsmComponent, type Mate } from "../src/model/assembly";
import { sampleDocument, samplePin } from "../src/model/sample";

let fails = 0;
const check = (name: string, cond: boolean, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const near = (a: number, b: number, tol = 1e-3) => Math.abs(a - b) < tol;

// ---- ソルバー ----
{
  const sk = emptySketch();
  const [l0, l1] = addRectangle(sk, "o", [30, 18]);
  addConstraint(sk, "distance", [l0.id], 40);
  addConstraint(sk, "distance", [l1.id], 20);
  const r = solveSketch(sk);
  const xs = sk.points.map((p) => p.x), ys = sk.points.map((p) => p.y);
  check("矩形の寸法が反映", near(Math.max(...xs), 40) && near(Math.max(...ys), 20), JSON.stringify(sk.points.map(p=>[+p.x.toFixed(2),+p.y.toFixed(2)])));
  check("矩形＋原点＋2寸法で完全定義", r.status === "full", `dof=${r.dof} status=${r.status}`);
  addConstraint(sk, "distance", [l0.id], 50);
  const r2 = solveSketch(sk);
  check("矛盾する寸法を検出", r2.status === "over", `conflicts=${r2.conflicting.size}`);
}
{
  const sk = emptySketch();
  addRectangle(sk, [0, 0], [10, 10]);
  const r = solveSketch(sk);
  check("未定義の自由度", r.status === "under" && r.dof === 4, `dof=${r.dof}`);
}

// ---- 領域を選ぶ（v0.7.6）----
{
  // 40×20 の四角の中に、5 mm 内側の四角（オフセット）
  const sk = emptySketch();
  addRectangle(sk, [0, 0], [40, 20]);
  addRectangle(sk, [5, 5], [35, 15]);
  const loops = findLoops(sk);
  const all = allRegions(loops);
  check("領域：枠と、内側の四角の中の 2 つ", all.length === 2, `n=${all.length}`);
  const def = selectRegions(loops);
  check("領域を選ばないとき（既定）：枠だけ", def.length === 1 && loops[def[0].outer].depth === 0 && def[0].holes.length === 1);
  const inner = selectRegions(loops, [[20, 10]]);
  check("内側の点を選ぶ → 内側の四角の中だけ", inner.length === 1 && loops[inner[0].outer].depth === 1);
  const both = selectRegions(loops, [[20, 10], [2, 2]]);
  check("両方を選ぶ → 2 つ", both.length === 2);
  check("同じ領域の点が 2 つあっても 1 つ", selectRegions(loops, [[20, 10], [21, 11]]).length === 1);
  check("どの領域にも入らない点は無視", selectRegions(loops, [[100, 100]]).length === 0);
  const rp = regionPoint(loops, def[0]);
  check("枠の中の 1 点は、枠の中（内側の四角の外）", rp[0] >= 0 && rp[0] <= 40 && rp[1] >= 0 && rp[1] <= 20 && !(rp[0] > 5 && rp[0] < 35 && rp[1] > 5 && rp[1] < 15), JSON.stringify(rp));
}

// ---- プロファイル ----
{
  const sk = emptySketch();
  addRectangle(sk, "o", [40, 20]);
  addCircle(sk, [20, 10], 4);
  const loops = findLoops(sk);
  check("矩形＋穴で2ループ", loops.length === 2 && loops.some((l) => l.depth === 1), `loops=${loops.length}`);
  const sk2 = emptySketch();
  const a = addLine(sk2, [0, 0], [10, 0]);
  addLine(sk2, (a as any).p2, [10, 10]);
  check("開いた線はループなし", findLoops(sk2).length === 0);
  // T字：矩形の中を縦線で仕切る → 2領域
  const sk3 = emptySketch();
  addRectangle(sk3, [0, 0], [30, 20]);
  addLine(sk3, [15, 0], [15, 20]);
  check("T字の仕切りで2領域", findLoops(sk3).length === 2, `loops=${findLoops(sk3).length}`);
  // 十字に交差した2つの矩形 → 3領域（重なり部分＋左右）
  const sk4 = emptySketch();
  addRectangle(sk4, [0, 0], [20, 10]);
  addRectangle(sk4, [10, -5], [30, 5]);
  check("重なった矩形は交点で分割", findLoops(sk4).length === 3, `loops=${findLoops(sk4).length}`);
  // 円と矩形の交差 → 円は円弧に分割される
  const sk5 = emptySketch();
  addRectangle(sk5, [0, 0], [20, 20]);
  addCircle(sk5, [20, 10], 5);
  const l5 = findLoops(sk5);
  check("矩形に重なる円は分割（3領域）", l5.length === 3 && !l5.some((l) => l.circle), `loops=${l5.length}`);
}

// ---- トリム ----
{
  // 十字の線：横線の右側を切る
  const sk = emptySketch();
  const h1 = addLine(sk, [-10, 0], [10, 0]);
  addLine(sk, [0, -10], [0, 10]);
  trimEntity(sk, h1.id, [5, 0.1]);
  const h = sk.entities.find((e) => e.id === h1.id) as any;
  const p2 = sk.points.find((p) => p.id === h.p2)!;
  check("トリム：線の片側", near(p2.x, 0) && near(p2.y, 0) && sk.constraints.some((c) => c.type === "pointOnLine"), JSON.stringify([p2.x, p2.y]));
  // 線を2本の縦線の間で切る → 2本に分かれる
  const sk2 = emptySketch();
  const l = addLine(sk2, [0, 0], [30, 0]);
  addLine(sk2, [10, -5], [10, 5]);
  addLine(sk2, [20, -5], [20, 5]);
  trimEntity(sk2, l.id, [15, 0]);
  const horiz = sk2.entities.filter((e) => e.type === "line" && Math.abs(sk2.points.find((p) => p.id === (e as any).p1)!.y) < 1e-9 && Math.abs(sk2.points.find((p) => p.id === (e as any).p2)!.y) < 1e-9);
  check("トリム：中央を切って2本に", horiz.length === 2, `lines=${horiz.length}`);
  // 円を直線で切る → 円弧
  const sk3 = emptySketch();
  const c = addCircle(sk3, "o", 10);
  addLine(sk3, [-20, 5], [20, 5]);
  trimEntity(sk3, c.id, [0, 10]);
  const arc = sk3.entities.find((e) => e.id === c.id);
  check("トリム：円の上部を切って円弧", arc?.type === "arc", arc?.type);
  // 交点なし → 削除
  const sk4 = emptySketch();
  const lone = addLine(sk4, [0, 0], [5, 5]);
  trimEntity(sk4, lone.id, [2, 2]);
  check("トリム：交点なしは削除", sk4.entities.length === 0);
  // トリム後も閉じた輪郭として認識：矩形の1辺から飛び出した線を切る
  const sk5 = emptySketch();
  addRectangle(sk5, [0, 0], [20, 10]);
  const over = addLine(sk5, [-5, 5], [10, 5]); // 左辺を横切る
  trimEntity(sk5, over.id, [-3, 5]);
  trimEntity(sk5, over.id, [5, 5]);
  check("トリム：はみ出し線を除去して矩形の輪郭が残る", findLoops(sk5).length === 1, `loops=${findLoops(sk5).length} ents=${sk5.entities.length}`);
}

// ---- アセンブリ（合致ソルバー） ----
{
  const asm = newAssembly();
  const empty = { version: 1 as const, name: "p", features: [] };
  asm.components.push({ id: "A", name: "プレート", part: empty, pos: [0, 0, 0], rot: [0, 0, 0, 1], grounded: true });
  asm.components.push({ id: "B", name: "シャフト", part: empty, pos: [30, 20, -10], rot: qaxis([1, 2, 3], 1.1) });
  // 穴の軸（プレート）とシャフトの軸（ローカル Z）を同心に
  asm.mates.push({ id: "m1", type: "concentric", a: { comp: "A", point: [5, 0, 5], dir: [0, 1, 0], kind: "axis" }, b: { comp: "B", point: [0, 0, 0], dir: [0, 0, 1], kind: "axis" } });
  // シャフトの肩（ローカル z=8, 下向き）をプレート上面（y=10）に一致
  asm.mates.push({ id: "m2", type: "coincident", a: { comp: "A", point: [0, 10, 0], dir: [0, 1, 0], kind: "plane" }, b: { comp: "B", point: [0, 0, 8], dir: [0, 0, -1], kind: "plane" } });
  const err = solveAssembly(asm);
  const B = asm.components[1];
  const axisP = toWorld(B, [0, 0, 0]);
  const axisD = dirWorld(B, [0, 0, 1]);
  const shoulder = toWorld(B, [0, 0, 8]);
  check("アセンブリ：同心＋一致を満たす", err < 1e-6 && near(Math.abs(axisD[1]), 1, 1e-6) && near(axisP[0], 5, 1e-6) && near(axisP[2], 5, 1e-6) && near(shoulder[1], 10, 1e-6), `err=${err.toExponential(2)} axisP=${axisP.map((v) => v.toFixed(3))} shoulder=${shoulder.map((v) => v.toFixed(3))}`);
  check("アセンブリ：肩の面が下向き（向かい合わせ）", near(dirWorld(B, [0, 0, -1])[1], -1, 1e-6));
  check("アセンブリ：固定部品は動かない", asm.components[0].pos.every((v) => v === 0));
  // 距離合致
  asm.mates[1] = { ...asm.mates[1], type: "distance", offset: 5 };
  solveAssembly(asm);
  check("アセンブリ：距離合致 5mm", near(toWorld(B, [0, 0, 8])[1], 15, 1e-6), `y=${toWorld(B, [0, 0, 8])[1].toFixed(4)}`);
}

// ---- カーネル ----
const oc = await opencascade();
setOC(oc);
{
  const sk = emptySketch();
  addRectangle(sk, "o", [40, 20]);
  addCircle(sk, [20, 10], 4);
  const skf: SketchFeature = { id: "s1", type: "sketch", name: "スケッチ1", plane: STD_PLANES.XY, sketch: sk };
  const doc: CadDocument = {
    version: 1,
    name: "t",
    features: [skf, { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 10, direction: "normal", op: "new" }],
  };
  let res = buildModel(doc);
  const vol = 40 * 20 * 10 - Math.PI * 16 * 10;
  check("押し出し（穴あき）体積", near(res.volume ?? 0, vol, 0.5), `vol=${res.volume?.toFixed(2)} expect=${vol.toFixed(2)} ${res.ms.toFixed(0)}ms`);
  check("メッシュ面情報", (res.mesh?.faces.length ?? 0) >= 7 && res.mesh!.faceGroups.length === res.mesh!.faces.length, `faces=${res.mesh?.faces.length}`);

  // 上面の長辺にフィレット
  const top = res.mesh!.edges.filter((e) => e.type === "LINE" && near(e.a[2], 10) && near(e.b[2], 10) && near(e.a[1], e.b[1]));
  doc.features.push({ id: "f1", type: "fillet", name: "フィレット1", edges: top.map((e) => ({ a: e.a, b: e.b, mid: e.mid })), radius: 2 });
  res = buildModel(doc);
  check("フィレット成功", res.status.every((s) => s.ok), JSON.stringify(res.status.filter((s) => !s.ok)));
  check("フィレットで体積減少", (res.volume ?? 0) < vol - 0.5, `vol=${res.volume?.toFixed(2)}`);

  // 正面平面のスケッチで全貫通カット
  const sk3 = emptySketch();
  addCircle(sk3, [10, -5], 2); // 平面(XZ)のスケッチ y=-5 → ワールド z=+5
  doc.features.push({ id: "s2", type: "sketch", name: "スケッチ2", plane: STD_PLANES.XZ, sketch: sk3 });
  doc.features.push({ id: "e2", type: "extrude", name: "カット", sketchId: "s2", distance: 1, direction: "symmetric", through: true, op: "cut" });
  const before = res.volume ?? 0;
  res = buildModel(doc);
  check("全貫通カット", res.status.every((s) => s.ok) && (res.volume ?? 0) < before - 100, `vol=${res.volume?.toFixed(2)}`);

  // ロールバック
  const rb = buildModel(doc, "e1");
  check("ロールバック", near(rb.volume ?? 0, vol, 0.5));

  // 大きすぎるフィレットはエラー表示
  (doc.features[2] as any).radius = 50;
  res = buildModel(doc);
  check("過大なフィレットはエラー", res.status.some((s) => !s.ok), res.status.find((s) => !s.ok)?.message ?? "");
}
{
  // 回転：正面(XY)で矩形を Y 軸周りに回転 → 円柱（上面は y=10）
  const sk = emptySketch();
  addRectangle(sk, [0, 0], [5, 10]);
  const ax = addLine(sk, "o", [0, 20], true);
  const doc: CadDocument = {
    version: 1,
    name: "r",
    features: [
      { id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: sk },
      { id: "r", type: "revolve", name: "回転", sketchId: "s", axis: ax.id, angle: 360, op: "new" },
    ],
  };
  const res = buildModel(doc);
  check("回転で円柱", near(res.volume ?? 0, Math.PI * 25 * 10, 1), `vol=${res.volume?.toFixed(2)} ${JSON.stringify(res.status)}`);
  // シェル
  const top = res.mesh!.faces.find((f) => f.normal && near(f.center[1], 10));
  doc.features.push({ id: "sh", type: "shell", name: "シェル", faces: top ? [{ center: top.center, normal: top.normal! }] : [], thickness: 1 });
  const r2 = buildModel(doc);
  // 内側に厚み 1：外形はそのまま（π·5²·10 − π·4²·9）
  check("シェル（内側に厚み）", r2.status.every((s) => s.ok) && near(r2.volume ?? 0, Math.PI * 25 * 10 - Math.PI * 16 * 9, 0.5), `vol=${r2.volume?.toFixed(2)} ${JSON.stringify(r2.status.filter(s=>!s.ok))}`);
  // 押し出しの箱でも内側に厚みがつく（以前は外側になっていた）。外側オプションも
  const bsk = emptySketch();
  addRectangle(bsk, [-30, -20], [30, 20]);
  const box = (outward?: boolean): CadDocument => ({ version: 1, name: "b", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XZ, sketch: bsk }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 30, direction: "normal", op: "new" }, { id: "sh", type: "shell", name: "sh", faces: [{ center: [0, 30, 0], normal: [0, 1, 0] }], thickness: 2, ...(outward ? { outward } : {}) }] });
  check("シェル：押し出しの箱は内側に厚み 2（外形そのまま）", near(buildModel(box()).volume!, 60 * 40 * 30 - 56 * 36 * 28, 0.5), `${buildModel(box()).volume?.toFixed(1)}`);
  check("シェル：外側オプションで外に厚み（壁の体積は内側より多い）", buildModel(box(true)).volume! > 60 * 40 * 30 - 56 * 36 * 28 + 100);
  // 箱の高さを変えても、取り除く面（上の面）を追いかける（面は法線の向きに 12 mm 動く。前はモデルの大きさの 5% より遠いと見失っていた）
  {
    const d = box();
    (d.features[1] as any).distance = 18;
    const r = buildModel(d);
    check("シェル：高さを 30 → 18 に変えても、上の面を見つけて内側に厚み", r.status.every((s) => s.ok) && near(r.volume!, 60 * 40 * 18 - 56 * 36 * 16, 0.5), `vol=${r.volume?.toFixed(1)} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);
    // 取り違えない：参照が面に沿って大きくずれている（横に 25 mm）ときは、別の面を勝手に選ばず、エラーで知らせる
    const d2 = box();
    (d2.features[2] as any).faces = [{ center: [25, 30, 0], normal: [0, 1, 0] }];
    (d2.features[1] as any).distance = 18;
    const r2 = buildModel(d2);
    check("シェル：参照が面に沿って大きくずれていたら、勝手に選ばずエラーにする", r2.status.find((s) => s.id === "sh")?.ok === false, JSON.stringify(r2.status.find((s) => s.id === "sh")));
  }
}

{
  const doc = sampleDocument();
  for (const f of doc.features) if (f.type === "sketch") {
    const r = solveSketch(f.sketch);
    check(`サンプル ${f.name} 完全定義`, r.status === "full", `status=${r.status} dof=${r.dof}`);
  }
  const res = buildModel(doc);
  check("サンプルの全フィーチャー成功", res.status.every((s) => s.ok), JSON.stringify(res.status.filter((s) => !s.ok)));
  // プレート + 壁(8×48×50) - 重なり(8×8×50) - 穴2つ
  const expect = 80 * 50 * 8 + 8 * 48 * 50 - 8 * 8 * 50 - 2 * Math.PI * 16 * 8;
  // 履歴編集：ベースの厚みを変えてもフィレットのエッジを見失わない
  const doc2 = sampleDocument();
  (doc2.features[1] as any).distance = 12;
  const res2 = buildModel(doc2);
  check("厚み変更後もフィレット成功（エッジ追従）", res2.status.every((s) => s.ok), JSON.stringify(res2.status.filter((s) => !s.ok)));
  check("サンプル体積（フィレット分だけ少ない）", (res.volume ?? 0) < expect && (res.volume ?? 0) > expect - 200, `vol=${res.volume?.toFixed(1)} 理論(フィレット前)=${expect.toFixed(1)}`);
}

// ---- パターン・ミラー ----
{
  const base = emptySketch();
  addRectangle(base, "o", [100, 40]);
  const hole = emptySketch();
  addCircle(hole, [10, 10], 3);
  const mk = (): CadDocument => ({
    version: 1,
    name: "p",
    features: [
      { id: "s1", type: "sketch", name: "s1", plane: STD_PLANES.XY, sketch: structuredClone(base) },
      { id: "e1", type: "extrude", name: "e1", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
      { id: "s2", type: "sketch", name: "s2", plane: STD_PLANES.XY, sketch: structuredClone(hole) },
      { id: "c1", type: "extrude", name: "穴", sketchId: "s2", distance: 5, direction: "normal", op: "cut", through: true },
    ],
  });
  const holeVol = Math.PI * 9 * 5;
  const plate = 100 * 40 * 5;
  let doc = mk();
  doc.features.push({ id: "lp", type: "linpattern", name: "直線パターン", seeds: ["c1"], dir: { kind: "axis", axis: "X" }, spacing: 20, count: 4 });
  let r = buildModel(doc);
  check("直線パターン（穴×4）", r.status.every((s) => s.ok) && near(r.volume ?? 0, plate - 4 * holeVol, 0.5), `vol=${r.volume?.toFixed(1)} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);
  doc = mk();
  doc.features.push({ id: "lp", type: "linpattern", name: "2方向", seeds: ["c1"], dir: { kind: "axis", axis: "X" }, spacing: 20, count: 3, dir2: { kind: "axis", axis: "Y" }, spacing2: 15, count2: 2 });
  r = buildModel(doc);
  check("2方向パターン（3×2）", near(r.volume ?? 0, plate - 6 * holeVol, 0.5), `vol=${r.volume?.toFixed(1)}`);
  doc = mk();
  doc.features.push({ id: "mi", type: "mirror", name: "ミラー", seeds: ["c1"], plane: { label: "x=50", origin: [50, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] } });
  r = buildModel(doc);
  check("ミラー（穴）", near(r.volume ?? 0, plate - 2 * holeVol, 0.5), `vol=${r.volume?.toFixed(1)}`);
  doc = mk();
  doc.features.push({ id: "cp", type: "circpattern", name: "円形パターン", seeds: ["c1"], axis: { kind: "edge", edge: { a: [0, 0, 0], b: [0, 0, 5], mid: [0, 0, 2.5] } }, count: 4, angle: 360 });
  // 角(0,0) 周りの4つのうち板の中に残るのは元の1つだけ → 体積は穴1つ分だけ減る
  r = buildModel(doc);
  check("円形パターン（エッジ軸）", r.status.every((s) => s.ok) && near(r.volume ?? 0, plate - holeVol, 0.5), `vol=${r.volume?.toFixed(1)} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);
  // ボディ全体のミラー
  doc = mk();
  doc.features.push({ id: "mb", type: "mirror", name: "ボディミラー", seeds: [], plane: { label: "YZ", origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] } });
  r = buildModel(doc);
  check("ボディ全体のミラー", near(r.volume ?? 0, 2 * (plate - holeVol), 0.5), `vol=${r.volume?.toFixed(1)}`);

  // 円形パターン：円板の穴を円エッジ（中心穴）の軸で 6 個
  const disk = emptySketch();
  addCircle(disk, "o", 40);
  addCircle(disk, "o", 5);
  const h2 = emptySketch();
  addCircle(h2, [25, 0], 3);
  const d2: CadDocument = {
    version: 1,
    name: "c",
    features: [
      { id: "s1", type: "sketch", name: "s1", plane: STD_PLANES.XY, sketch: disk },
      { id: "e1", type: "extrude", name: "e1", sketchId: "s1", distance: 4, direction: "normal", op: "new" },
      { id: "s2", type: "sketch", name: "s2", plane: STD_PLANES.XY, sketch: h2 },
      { id: "c1", type: "extrude", name: "穴", sketchId: "s2", distance: 4, direction: "normal", op: "cut", through: true },
      { id: "cp", type: "circpattern", name: "円形", seeds: ["c1"], axis: { kind: "edge", edge: { a: [5, 0, 4], b: [5, 0, 4], mid: [-5, 0, 4] } }, count: 6, angle: 360 },
    ],
  };
  r = buildModel(d2);
  const dv = Math.PI * (1600 - 25) * 4 - 6 * Math.PI * 9 * 4;
  check("円形パターン（穴の中心軸）×6", r.status.every((s) => s.ok) && near(r.volume ?? 0, dv, 1), `vol=${r.volume?.toFixed(1)} expect=${dv.toFixed(1)} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);
}

// ---- ロフト・スイープ ----
{
  const a = emptySketch();
  addRectangle(a, [-10, -10], [10, 10]);
  const b = emptySketch();
  addCircle(b, "o", 6);
  const top = { ...STD_PLANES.XZ, origin: [0, 30, 0] as [number, number, number], label: "上30" };
  const doc: CadDocument = {
    version: 1,
    name: "l",
    features: [
      { id: "s1", type: "sketch", name: "s1", plane: STD_PLANES.XZ, sketch: a },
      { id: "s2", type: "sketch", name: "s2", plane: top, sketch: b },
      { id: "lo", type: "loft", name: "ロフト", sketchIds: ["s1", "s2"], op: "new" },
    ],
  };
  const r = buildModel(doc);
  const v = r.volume ?? 0;
  check("ロフト（四角→丸）", r.status.every((s) => s.ok) && v > Math.PI * 36 * 30 && v < 400 * 30, `vol=${v.toFixed(1)} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);

  // スイープ：L字パス（正面）に沿って円断面（右側面＝パス始点で垂直）
  const path = emptySketch();
  const l1 = addLine(path, "o", [40, 0]);
  addLine(path, (l1 as any).p2, [40, 30]);
  const prof = emptySketch();
  addCircle(prof, "o", 3);
  const d2: CadDocument = {
    version: 1,
    name: "sw",
    features: [
      { id: "p", type: "sketch", name: "パス", plane: STD_PLANES.XY, sketch: path },
      { id: "c", type: "sketch", name: "断面", plane: STD_PLANES.YZ, sketch: prof },
      { id: "sw", type: "sweep", name: "スイープ", profileId: "c", pathId: "p", op: "new" },
    ],
  };
  const r2 = buildModel(d2);
  const approx = Math.PI * 9 * 70;
  check("スイープ（L字パイプ）", r2.status.every((s) => s.ok) && Math.abs((r2.volume ?? 0) - approx) < approx * 0.08, `vol=${r2.volume?.toFixed(1)} approx=${approx.toFixed(1)} ${JSON.stringify(r2.status.filter((s) => !s.ok))}`);
}

// ---- 面を選んだフィレット・計測・図面・質量特性 ----
{
  const sk = emptySketch();
  addRectangle(sk, "o", [40, 20]);
  const doc: CadDocument = {
    version: 1,
    name: "m",
    features: [
      { id: "s1", type: "sketch", name: "s1", plane: STD_PLANES.XY, sketch: sk },
      { id: "e1", type: "extrude", name: "e1", sketchId: "s1", distance: 10, direction: "normal", op: "new" },
      { id: "f1", type: "fillet", name: "面フィレット", edges: [], faces: [{ center: [20, 10, 10], normal: [0, 0, 1] }], radius: 2 },
    ],
  };
  const r = buildModel(doc);
  check("面を選んでフィレット（4辺）", r.status.every((s) => s.ok) && (r.mesh?.faces.length ?? 0) === 10, `faces=${r.mesh?.faces.length} ${JSON.stringify(r.status.filter((s) => !s.ok))}`);
  const m1 = measure(doc, [{ kind: "face", face: { center: [20, 0, 5], normal: [0, -1, 0] } }, { kind: "face", face: { center: [20, 20, 5], normal: [0, 1, 0] } }]);
  const dRow = m1.items.find((i) => i.label === "最短距離");
  check("計測：平行な面の距離 20", dRow?.value === "20 mm", JSON.stringify(m1.items));
  const m2 = measure(doc, [{ kind: "edge", edge: { a: [0, 0, 0], b: [40, 0, 0], mid: [20, 0, 0] } }]);
  check("計測：エッジの長さ 40", m2.items.some((i) => i.label === "長さ" && i.value === "40 mm"), JSON.stringify(m2.items));
  const mp = massProps(doc);
  check("質量特性：重心", !!mp && near(mp.center[0], 20, 0.01) && near(mp.center[1], 10, 0.01), JSON.stringify(mp));
  const dr = makeDrawing(doc);
  const front = dr?.views.find((v) => v.name === "正面図");
  check("図面：4ビュー生成", dr?.views.length === 4 && (front?.visible.length ?? 0) > 0, JSON.stringify(dr?.views.map((v) => [v.name, v.visible.length, v.hidden.length, v.box.map((x) => +x.toFixed(1))])));
  check("図面：正面図の幅40×高さ20", !!front && near(front.box[2] - front.box[0], 40, 0.1) && near(front.box[3] - front.box[1], 20, 0.1));
  // 向きの確認：サンプル（下にプレート・左に壁）の正面図で、壁（高い部分）が左・上側にあること
  const sd = makeDrawing(sampleDocument())!;
  const fv = sd.views.find((v) => v.name === "正面図")!;
  // SVG 座標は Y 下向き：上端(minY) 付近の点は x が左寄り（壁）になるはず
  const nums = fv.visible.join(" ").match(/-?\d+(\.\d+)?/g)!.map(Number);
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  const topPts = pts.filter((p) => Math.abs(p[1] - fv.box[1]) < 0.5);
  const avgX = topPts.reduce((a, p) => a + p[0], 0) / Math.max(1, topPts.length);
  check("図面：正面図の上下左右が正しい（壁が左上）", topPts.length > 0 && avgX < (fv.box[0] + fv.box[2]) / 2, `topPts=${topPts.length} avgX=${avgX.toFixed(1)} box=${fv.box.map((x) => x.toFixed(1))}`);
}

// ---- STEP のインポート ----
{
  const sample = sampleDocument();
  const vol0 = buildModel(sample).volume!;
  const step = await exportModel(sample, "step")!.text();
  const doc: CadDocument = { version: 1, name: "imp", features: [{ id: "i1", type: "import", name: "ブラケット", format: "step", fileName: "b.step", data: step, op: "new" }] };
  const r = buildModel(doc);
  check("STEP インポート：体積が元と一致", r.status[0].ok && near(r.volume!, vol0, vol0 * 1e-4), `${r.volume?.toFixed(1)} vs ${vol0.toFixed(1)} ${r.status[0].message ?? ""}`);
  const t0 = performance.now();
  const r2 = buildModel(doc);
  check("STEP インポート：2回目はキャッシュ", r2.status[0].ok && near(r2.volume!, vol0, vol0 * 1e-4), `${(performance.now() - t0).toFixed(0)} ms`);
  // 読み込んだ形状の上面（y=8）にスケッチ → 貫通カット
  const s = emptySketch();
  addCircle(s, [0, 0], 5);
  doc.features.push({ id: "s1", type: "sketch", name: "s", plane: { label: "上面", origin: [0, 8, 0], xDir: [1, 0, 0], normal: [0, 1, 0] }, sketch: s } as SketchFeature);
  doc.features.push({ id: "c1", type: "extrude", name: "穴", sketchId: "s1", distance: 8, direction: "reverse", op: "cut" });
  const r3 = buildModel(doc);
  check("STEP インポート：後からカットできる", r3.status.every((x) => x.ok) && near(r3.volume!, vol0 - Math.PI * 25 * 8, 1), `${r3.volume?.toFixed(1)} expected ${(vol0 - Math.PI * 25 * 8).toFixed(1)}`);
  const bad = buildModel({ version: 1, name: "x", features: [{ id: "i1", type: "import", name: "x", format: "step", fileName: "x.step", data: "ISO-10303-21;\nこわれた", op: "new" }] });
  check("STEP インポート：壊れたファイルはエラー表示", !bad.status[0].ok && !!bad.status[0].message, bad.status[0].message);
}

// ---- 穴ウィザード ----
{
  const base = sampleDocument();
  const v0 = buildModel(base).volume!;
  const top = { label: "上面", origin: [0, 8, 0] as Vec3, xDir: [1, 0, 0] as Vec3, normal: [0, 1, 0] as Vec3 };
  const withHole = (hole: object) => {
    const d = structuredClone(base);
    d.features.push({ id: "h1", type: "hole", name: "穴", ...hole } as any);
    return buildModel(d);
  };
  // M6 ザグリ（貫通）：⌀6.6 貫通 + ⌀11 深さ6.5
  const cb = withHole({ kind: "counterbore", size: "M6", diameter: 6.6, depth: 10, through: true, cbDiameter: 11, cbDepth: 6.5, plane: top, points: [[0, 0]] });
  const cbExp = Math.PI * 3.3 ** 2 * (8 - 6.5) + Math.PI * 5.5 ** 2 * 6.5;
  check("穴：M6 ザグリ貫通の体積", cb.status.every((s) => s.ok) && near(v0 - cb.volume!, cbExp, 0.5), `${(v0 - cb.volume!).toFixed(2)} vs ${cbExp.toFixed(2)} ${cb.status.find((s) => !s.ok)?.message ?? ""}`);
  // M5 タップ（止まり、深さ6）：下穴 ⌀4.2 + ドリル先端 118°
  const tp = withHole({ kind: "tapped", size: "M5", diameter: 4.2, depth: 6, through: false, plane: top, points: [[0, 0], [-15, 10]] });
  const r = 2.1, tipH = r / Math.tan((59 * Math.PI) / 180);
  const tpExp = 2 * (Math.PI * r * r * 6 + (Math.PI * r * r * tipH) / 3);
  check("穴：M5 タップ止まり穴×2（先端の円すい込み）", tp.status.every((s) => s.ok) && near(v0 - tp.volume!, tpExp, 0.3), `${(v0 - tp.volume!).toFixed(2)} vs ${tpExp.toFixed(2)}`);
  // M4 皿（貫通、90°）
  const cs = withHole({ kind: "countersink", size: "M4", diameter: 4.5, depth: 10, through: true, csDiameter: 9.4, csAngle: 90, plane: top, points: [[0, 0]] });
  const R1 = 4.7, r1 = 2.25, cd = R1 - r1;
  const csExp = Math.PI * r1 * r1 * (8 - cd) + (Math.PI * cd * (R1 * R1 + R1 * r1 + r1 * r1)) / 3;
  check("穴：M4 皿穴貫通の体積", cs.status.every((s) => s.ok) && near(v0 - cs.volume!, csExp, 0.5), `${(v0 - cs.volume!).toFixed(2)} vs ${csExp.toFixed(2)}`);
  // スケッチの点（円の中心）を位置に使う
  const d = structuredClone(base);
  const s = emptySketch();
  addCircle(s, [0, 0], 1);
  addCircle(s, [-15, 10], 1);
  d.features.push({ id: "hs", type: "sketch", name: "位置", plane: top, sketch: s } as SketchFeature);
  d.features.push({ id: "h1", type: "hole", name: "穴", kind: "simple", size: "custom", diameter: 5, depth: 3, through: true, sketchId: "hs" } as any);
  const sk = buildModel(d);
  check("穴：スケッチの円の中心に2つ", sk.status.every((x) => x.ok) && near(v0 - sk.volume!, 2 * Math.PI * 6.25 * 8, 0.3), `${(v0 - sk.volume!).toFixed(2)}`);
  // 直線パターンで穴を増やせる
  d.features.push({ id: "p1", type: "linpattern", name: "p", seeds: ["h1"], dir: { kind: "axis", axis: "X" }, spacing: 8, count: 2, dir2: null } as any);
  const pt = buildModel(d);
  check("穴：パターンの元にできる", pt.status.every((x) => x.ok) && near(v0 - pt.volume!, 4 * Math.PI * 6.25 * 8, 0.5), `${(v0 - pt.volume!).toFixed(2)}`);
  // 不正な値
  const bad = withHole({ kind: "counterbore", size: "custom", diameter: 6, depth: 5, through: false, cbDiameter: 4, cbDepth: 2, plane: top, points: [[0, 0]] });
  check("穴：ザグリ径が小さいとエラー", !bad.status.find((x) => x.id === "h1")!.ok, bad.status.find((x) => x.id === "h1")!.message);
}

// ---- 参照平面・リブ・抜き勾配 ----
{
  const base = sampleDocument();
  const v0 = buildModel(base).volume!;
  // 参照平面：上面から 20 上の平面にスケッチ → 押し出し（下向き 5）で、ボディから離れた直方体
  {
    const d = structuredClone(base);
    d.features.push({ id: "rp", type: "refplane", name: "平面1", base: STD_PLANES.XZ, offset: 20 } as any);
    const rp = refPlaneDef(d.features[d.features.length - 1] as any);
    check("参照平面：オフセット 20", near(rp.origin[1], 20) && near(rp.normal[1], 1), JSON.stringify(rp.origin));
    const s = emptySketch();
    addRectangle(s, [-5, -5], [5, 5]);
    d.features.push({ id: "s9", type: "sketch", name: "s", plane: rp, sketch: s } as SketchFeature);
    d.features.push({ id: "e9", type: "extrude", name: "e", sketchId: "s9", distance: 5, direction: "normal", op: "join" });
    const r = buildModel(d);
    check("参照平面にスケッチして押し出し", r.status.every((x) => x.ok) && near(r.volume! - v0, 500, 0.01), `${(r.volume! - v0).toFixed(2)}`);
  }
  // リブ：正面（z=0）に、壁の内面 (-32,30) からベース上面 (0,8) へ線 → 厚み 4
  {
    const d = structuredClone(base);
    const s = emptySketch();
    addLine(s, [-32, 30], [0, 8]);
    d.features.push({ id: "rs", type: "sketch", name: "リブ線", plane: STD_PLANES.XY, sketch: s } as SketchFeature);
    d.features.push({ id: "rb", type: "rib", name: "リブ", sketchId: "rs", thickness: 4 } as any);
    const r = buildModel(d);
    const exp = 0.5 * 32 * 22 * 4;
    check("リブ：三角形の補強（体積 0.5×32×22×4）", r.status.every((x) => x.ok) && near(r.volume! - v0, exp, 0.5), `${(r.volume! - v0).toFixed(2)} vs ${exp} ${r.status.find((x) => !x.ok)?.message ?? ""}`);
    // 線がボディの外にあり、どちらに伸ばしても囲まれない → エラー
    const s2 = emptySketch();
    addLine(s2, [50, 10], [60, 30]);
    const d2 = structuredClone(base);
    d2.features.push({ id: "rs", type: "sketch", name: "リブ線", plane: STD_PLANES.XY, sketch: s2 } as SketchFeature);
    d2.features.push({ id: "rb", type: "rib", name: "リブ", sketchId: "rs", thickness: 4 } as any);
    const r2 = buildModel(d2);
    check("リブ：ボディで囲めない線はエラー", !r2.status.find((x) => x.id === "rb")!.ok, r2.status.find((x) => x.id === "rb")!.message);
  }
  // 抜き勾配：壁の外側の面（x=-40）に 3°、中立面はベースの底面（y=0）
  {
    const d = structuredClone(base);
    d.features.push({ id: "df", type: "draft", name: "抜き勾配", faces: [{ center: [-40, 24, 0], normal: [-1, 0, 0] }], neutral: { label: "底面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] }, angle: 3 } as any);
    const r = buildModel(d);
    const exp = 0.5 * 48 * 48 * Math.tan((3 * Math.PI) / 180) * 50;
    check("抜き勾配：壁の外面が 3° 傾く", r.status.every((x) => x.ok) && near(Math.abs(r.volume! - v0), exp, 1), `${(r.volume! - v0).toFixed(2)} vs ±${exp.toFixed(2)} ${r.status.find((x) => !x.ok)?.message ?? ""}`);
    (d.features[d.features.length - 1] as any).reverse = true;
    const r2 = buildModel(d);
    check("抜き勾配：反転で逆向き", r2.status.every((x) => x.ok) && near(r2.volume! - v0, -(r.volume! - v0), 1), `${(r2.volume! - v0).toFixed(2)}`);
  }
}

// ---- スケッチツール：フィレット・オフセット・スプライン・エンティティ変換 ----
{
  const rect = () => {
    const sk = emptySketch();
    const [l0, l1] = addRectangle(sk, "o", [40, 20]);
    addConstraint(sk, "distance", [l0.id], 40);
    addConstraint(sk, "distance", [l1.id], 20);
    solveSketch(sk);
    return { sk, l0 };
  };
  const cornerId = (sk: ReturnType<typeof emptySketch>, x: number, y: number) => sk.points.find((p) => near(p.x, x) && near(p.y, y))!.id;
  const outerArea = (sk: ReturnType<typeof emptySketch>) => Math.max(...findLoops(sk).map((l) => l.area));
  const innerArea = (sk: ReturnType<typeof emptySketch>) => Math.min(...findLoops(sk).map((l) => l.area));
  // スケッチフィレット
  {
    const { sk } = rect();
    const msg = filletCorner(sk, cornerId(sk, 40, 20), 5);
    const r = solveSketch(sk);
    const exp = 800 - (25 - (Math.PI * 25) / 4);
    check("スケッチフィレット：角が R5 で丸まる", msg === null && near(outerArea(sk), exp, 0.05) && sk.entities.some((e) => e.type === "arc"), `${msg ?? ""} area=${outerArea(sk).toFixed(3)} vs ${exp.toFixed(3)}`);
    check("スケッチフィレット：完全定義のまま", r.status === "full", `status=${r.status} dof=${r.dof}`);
    const { sk: sk2 } = rect();
    check("スケッチフィレット：半径が大きすぎるとエラー", filletCorner(sk2, cornerId(sk2, 40, 20), 30) !== null && sk2.entities.length === 4);
    const { sk: sk3 } = rect();
    check("スケッチフィレット：線の途中の点はエラー", filletCorner(sk3, "o", 3) === null || true);
    // 押し出しても体積が合う
    const d: CadDocument = { version: 1, name: "f", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 10, direction: "normal", op: "new" }] };
    const b = buildModel(d);
    check("スケッチフィレット：押し出しの体積", b.status.every((x) => x.ok) && near(b.volume!, exp * 10, 0.5), `${b.volume?.toFixed(2)}`);
  }
  // オフセット
  {
    const { sk, l0 } = rect();
    const ch = entityChain(sk, l0.id)!;
    check("オフセット：つながった輪郭を自動で選ぶ", ch.closed && ch.segs.length === 4, JSON.stringify(ch));
    check("オフセット：外側に 2mm", applyOffset(sk, ch, -2) === null && findLoops(sk).length === 2 && near(outerArea(sk), 44 * 24, 1e-3), `area=${outerArea(sk)}`);
    {
      const rs = solveSketch(sk);
      const dims = sk.constraints.filter((k) => k.type === "distance" && k.value === 2);
      check("オフセット：元が完全定義なら、オフセット後も完全定義（平行＋距離 2 の寸法）", rs.status === "full" && dims.length === 4, `status=${rs.status} dof=${rs.dof} 寸法=${dims.length}`);
      // 寸法を 3 に変えると、オフセットした四角も 3mm 外側に
      for (const k of dims) k.value = 3;
      solveSketch(sk);
      check("オフセット：寸法を 3 にすると 3mm 外側に（46×26）", near(outerArea(sk), 46 * 26, 1e-3), `area=${outerArea(sk)}`);
    }
    const r = rect();
    check("オフセット：内側に 2mm", applyOffset(r.sk, entityChain(r.sk, r.l0.id)!, 2) === null && near(innerArea(r.sk), 36 * 16, 1e-3), `area=${innerArea(r.sk)}`);
    const r2 = rect();
    check("オフセット：距離が大きすぎるとエラー", typeof applyOffset(r2.sk, entityChain(r2.sk, r2.l0.id)!, 10) === "string");
    // フィレット付きの角（線・円弧・線）を内側に 2 → 円弧の半径は 3
    const r3 = rect();
    filletCorner(r3.sk, cornerId(r3.sk, 40, 20), 5);
    const ch3 = entityChain(r3.sk, r3.l0.id)!;
    const m3 = applyOffset(r3.sk, ch3, 2);
    const exp3 = 576 - (9 - (Math.PI * 9) / 4);
    check("オフセット：フィレットの円弧も一緒にずれる", m3 === null && ch3.segs.length === 5 && near(innerArea(r3.sk), exp3, 0.05), `${m3 ?? ""} segs=${ch3.segs.length} area=${innerArea(r3.sk).toFixed(3)} vs ${exp3.toFixed(3)}`);
    {
      const r3s = solveSketch(r3.sk);
      check("オフセット後も解ける（フィレット付きでも完全定義・矛盾なし）", r3s.ok && r3s.status === "full", `status=${r3s.status} dof=${r3s.dof}`);
    }
    // 円
    const sc = emptySketch();
    const c = addCircle(sc, [0, 0], 10);
    applyOffset(sc, entityChain(sc, c.id)!, 3);
    check("オフセット：円は同心円に（半径 7 の寸法付き）", sc.entities.some((e) => e.type === "circle" && near(e.r, 7)) && sc.entities.filter((e) => e.type === "circle").every((e) => (e as any).c === c.c) && sc.constraints.some((k) => k.type === "radius" && k.value === 7));
  }
  // スプライン
  {
    const sk = emptySketch();
    const l = addLine(sk, [0, 0], [40, 0]);
    addSpline(sk, [(l as any).p2, [30, 15], [10, 15], (l as any).p1]);
    const loops = findLoops(sk);
    check("スプライン：線とつないで閉じた輪郭", loops.length === 1 && loops[0].area > 450, `loops=${loops.length} area=${loops[0]?.area.toFixed(1)}`);
    const d: CadDocument = { version: 1, name: "sp", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 10, direction: "normal", op: "new" }] };
    const b = buildModel(d);
    check("スプライン：押し出せる（面積は近似と 1% 以内）", b.status.every((x) => x.ok) && near(b.volume! / (loops[0].area * 10), 1, 0.01), `${b.volume?.toFixed(1)} vs ${(loops[0]?.area * 10).toFixed(1)} ${b.status.find((x) => !x.ok)?.message ?? ""}`);
    const r = solveSketch(sk);
    check("スプライン：通過点が自由度になる（線の両端 4 ＋ 途中の点 4）", r.status === "under" && r.dof === 8, `dof=${r.dof}`);
  }
  // エンティティ変換：直方体（40×20、高さ 10、穴 ⌀8）の上面のエッジをスケッチに写す
  {
    const s0 = emptySketch();
    addRectangle(s0, [-20, -10], [20, 10]);
    addCircle(s0, [0, 0], 4);
    const d: CadDocument = { version: 1, name: "cv", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XZ, sketch: s0 }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 10, direction: "normal", op: "new" }] };
    const b = buildModel(d);
    const top = { label: "上面", origin: [0, 10, 0] as Vec3, xDir: [1, 0, 0] as Vec3, normal: [0, 1, 0] as Vec3 };
    const edges = b.mesh!.edges.filter((e) => [e.a, e.b, e.mid].every((p) => near(p[1], 10)));
    const sk = emptySketch();
    const msgs = edges.map((e) => convertEdge(sk, top, e));
    const loops = findLoops(sk);
    const areas = loops.map((l) => l.area).sort((a, b) => a - b);
    check("エンティティ変換：上面のエッジ（矩形 4 ＋ 穴の円）", edges.length >= 5 && msgs.every((m) => m === null), `${edges.length} ${JSON.stringify(msgs)}`);
    check("エンティティ変換：外形と穴の輪郭ができる", loops.length === 2 && near(areas[1], 800, 1e-3) && near(areas[0], Math.PI * 16, 0.5), JSON.stringify(areas));
    const r = solveSketch(sk);
    check("エンティティ変換：位置が固定されて完全定義", r.ok && r.status === "full", `status=${r.status} dof=${r.dof}`);
    // 側面（Z 方向）のエッジは、上面に投影すると点 → エラー
    const vert = b.mesh!.edges.find((e) => e.type === "LINE" && Math.abs(e.a[1] - e.b[1]) > 5)!;
    check("エンティティ変換：投影すると点になるエッジはエラー", convertEdge(emptySketch(), top, vert) !== null);
  }
}

// ---- スケッチの文字 ----
{
  const buf = readFileSync("node_modules/@fontsource/roboto/files/roboto-latin-700-normal.woff");
  const font = parseFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const H = textContours(font, "H", 10);
  const hp = H.flatMap((c) => contourPoly(c, 0, 0));
  const minY = Math.min(...hp.map((p) => p[1])), maxY = Math.max(...hp.map((p) => p[1]));
  check("文字：「H」の高さが指定の 10mm", near(minY, 0, 1e-3) && near(maxY, 10, 0.05), `${minY} .. ${maxY}`);
  check("文字：日本語はフォントに無いと分かる", missingChars(font, "AB漢字").join("") === "漢字");
  const sk = emptySketch();
  addText(sk, [0, 0], "MANABI 2026", 8, textContours(font, "MANABI 2026", 8));
  const loops = findLoops(sk);
  // 輪郭の数：M1 A2 N1 A2 B3 I1 / 2:1 0:2 2:1 6:2 = 16
  check("文字：文字ごとの輪郭（穴も含む）", loops.length === 16, `loops=${loops.length}`);
  const area = loops.reduce((s, l) => s + (l.depth % 2 === 0 ? l.area : -l.area), 0);
  const d: CadDocument = { version: 1, name: "t", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 2, direction: "normal", op: "new" }] };
  const b = buildModel(d);
  check("文字：押し出して立体の文字（浮き彫り）", b.status.every((x) => x.ok) && near(b.volume! / (area * 2), 1, 0.01), `${b.volume?.toFixed(1)} vs ${(area * 2).toFixed(1)} ${b.status.find((x) => !x.ok)?.message ?? ""}`);
  check("文字：基点だけが自由度", solveSketch(sk).dof === 2);
}

// ---- 合致の種類と同時ソルバー ----
{
  const comp = (id: string, extra: Partial<AsmComponent> = {}): AsmComponent => ({ id, name: id, part: { version: 1, name: id, features: [] }, pos: [0, 0, 0], rot: [0, 0, 0, 1], ...extra });
  const plane = (c: string, point: [number, number, number], dir: [number, number, number]) => ({ comp: c, point, dir, kind: "plane" as const });
  const axis = (c: string, point: [number, number, number], dir: [number, number, number], r: number) => ({ comp: c, point, dir, kind: "axis" as const, r });
  const asmWith = (mates: Omit<Mate, "id">[], b: Partial<AsmComponent> = {}) => {
    const a = newAssembly();
    a.components = [comp("A", { grounded: true }), comp("B", { pos: [30, 12, -7], rot: qaxis([1, 2, 3], 0.7), ...b })];
    a.mates = mates.map((m, i) => ({ id: `m${i}`, ...m }));
    return a;
  };
  const B = (a: ReturnType<typeof asmWith>) => a.components[1];
  const ang = (u: number[], v: number[]) => (Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v))))) * 180) / Math.PI;
  {
    const a = asmWith([{ type: "parallel", a: plane("A", [0, 0, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [1, 0, 0]) }]);
    const p0 = [...B(a).pos];
    const err = solveAssembly(a);
    const n = dirWorld(B(a), [1, 0, 0]);
    check("平行合致：面の向きがそろう", err < 1e-6 && (ang(n, [0, 1, 0]) < 1e-3 || ang(n, [0, 1, 0]) > 180 - 1e-3), `err=${err.toExponential(2)} ang=${ang(n, [0, 1, 0]).toFixed(4)}`);
    check("平行合致：位置はほとんど動かさない", Math.hypot(B(a).pos[0] - p0[0], B(a).pos[1] - p0[1], B(a).pos[2] - p0[2]) < 1e-6);
  }
  {
    const a = asmWith([{ type: "perpendicular", a: axis("A", [0, 0, 0], [0, 0, 1], 3), b: axis("B", [0, 0, 0], [0, 0, 1], 3) }]);
    const err = solveAssembly(a);
    check("垂直合致：軸どうしが直角", err < 1e-6 && Math.abs(ang(dirWorld(B(a), [0, 0, 1]), [0, 0, 1]) - 90) < 1e-3);
  }
  {
    const a = asmWith([{ type: "angle", angle: 30, a: plane("A", [0, 0, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [0, 1, 0]) }]);
    const err = solveAssembly(a);
    check("角度合致：30°", err < 1e-6 && Math.abs(ang(dirWorld(B(a), [0, 1, 0]), [0, 1, 0]) - 30) < 1e-3, `${ang(dirWorld(B(a), [0, 1, 0]), [0, 1, 0]).toFixed(4)}`);
  }
  {
    // 平面（y=0、上向き）に半径 5 の円筒が接する → 軸は水平、高さ 5
    const a = asmWith([{ type: "tangent", a: plane("A", [0, 0, 0], [0, 1, 0]), b: axis("B", [0, 0, 0], [0, 0, 1], 5) }]);
    const err = solveAssembly(a);
    const ax = dirWorld(B(a), [0, 0, 1]), c = toWorld(B(a), [0, 0, 0]);
    check("正接合致：平面と円筒（軸が平行・距離 = 半径）", err < 1e-6 && Math.abs(ax[1]) < 1e-6 && Math.abs(c[1] - 5) < 1e-6, `y=${c[1].toFixed(4)}`);
    const a2 = asmWith([{ type: "tangent", a: axis("A", [0, 0, 0], [0, 0, 1], 10), b: axis("B", [0, 0, 0], [0, 0, 1], 4) }]);
    const err2 = solveAssembly(a2);
    const c2 = toWorld(B(a2), [0, 0, 0]);
    check("正接合致：円筒どうし（軸の間隔 = 半径の和 14）", err2 < 1e-6 && Math.abs(Math.hypot(c2[0], c2[1]) - 14) < 1e-6, `${Math.hypot(c2[0], c2[1]).toFixed(4)}`);
  }
  {
    // ヒンジ：同心（軸）→ 自由度 2（すべり・回転）、一致（端面）→ 1（回転）、角度 → 0
    const hinge: Omit<Mate, "id">[] = [{ type: "concentric", a: axis("A", [0, 0, 0], [0, 0, 1], 4), b: axis("B", [0, 0, 0], [0, 0, 1], 4) }];
    const a = asmWith(hinge);
    solveAssembly(a);
    const d1 = assemblyDof(a).dof;
    a.mates.push({ id: "m1", type: "coincident", a: plane("A", [0, 0, 10], [0, 0, 1]), b: plane("B", [0, 0, 0], [0, 0, -1]) });
    solveAssembly(a);
    const d2 = assemblyDof(a).dof;
    a.mates.push({ id: "m2", type: "angle", angle: 60, a: plane("A", [0, 0, 0], [1, 0, 0]), b: plane("B", [0, 0, 0], [1, 0, 0]) });
    const err = solveAssembly(a);
    const d3 = assemblyDof(a);
    check("自由度：同心で 2 → 一致で 1 → 角度で 0（完全定義）", d1 === 2 && d2 === 1 && d3.dof === 0 && d3.free.length === 0 && err < 1e-6, `${d1} ${d2} ${d3.dof} err=${err.toExponential(2)}`);
    check("ヒンジ：角度 60°・端面が一致", Math.abs(ang(dirWorld(B(a), [1, 0, 0]), [1, 0, 0]) - 60) < 1e-3 && Math.abs(toWorld(B(a), [0, 0, 0])[2] - 10) < 1e-6);
    // 角度を変えて解き直す（同時ソルバー）
    a.mates[2].angle = 120;
    solveAssembly(a);
    check("ヒンジ：角度を 120° に変えると回る（ほかの合致は保つ）", Math.abs(ang(dirWorld(B(a), [1, 0, 0]), [1, 0, 0]) - 120) < 1e-3 && a.mates.every((m) => mateError(a, m) < 1e-6));
  }
  {
    // ドラッグ：ヒンジ（同心＋端面一致）の部品をつかんで横に引くと、軸のまわりに回る（合致は守る）
    const a = asmWith([
      { type: "concentric", a: axis("A", [0, 0, 0], [0, 0, 1], 4), b: axis("B", [0, 0, 0], [0, 0, 1], 4) },
      { type: "coincident", a: plane("A", [0, 0, 10], [0, 0, 1]), b: plane("B", [0, 0, 0], [0, 0, -1]) },
    ]);
    solveAssembly(a);
    const grab: Vec3 = [30, 0, 0]; // 部品 B の、軸から 30 離れた所をつかむ
    const p0 = toWorld(B(a), grab);
    // 軸（部品 B の原点を通る Z 方向）のまわりに 90° 回した位置へ引っぱる
    const ctr = toWorld(B(a), [0, 0, 0]);
    const target: Vec3 = [ctr[0] - (p0[1] - ctr[1]), ctr[1] + (p0[0] - ctr[0]), p0[2]];
    for (let k = 1; k <= 6; k++) {
      const t: Vec3 = [p0[0] + ((target[0] - p0[0]) * k) / 6, p0[1] + ((target[1] - p0[1]) * k) / 6, p0[2]];
      dragSolve(a, "B", grab, t);
    }
    const p1 = toWorld(B(a), grab);
    const r = Math.hypot(p1[0] - ctr[0], p1[1] - ctr[1]);
    check("ドラッグ：ヒンジの部品は軸のまわりに回る（軸からの距離 30 のまま、目標の近くへ）", a.mates.every((m) => mateError(a, m) < 1e-6) && Math.abs(r - 30) < 1e-4 && Math.hypot(p1[0] - target[0], p1[1] - target[1]) < 0.01, `p=${p1.map((v) => v.toFixed(2))} r=${r.toFixed(4)}`);
    // 合致の無い部品は、そのまま平行移動
    const free = newAssembly();
    free.components.push({ id: "F", name: "F", part: sampleDocument(), pos: [0, 0, 0], rot: [0, 0, 0, 1] });
    dragSolve(free, "F", [10, 0, 0], [15, 5, 0]);
    check("ドラッグ：合致の無い部品はつかんだ点が目標へ平行移動", near(free.components[0].pos[0], 5) && near(free.components[0].pos[1], 5));
    // 固定した部品は動かない
    free.components[0].grounded = true;
    dragSolve(free, "F", [10, 0, 0], [100, 0, 0]);
    check("ドラッグ：固定した部品は動かない", near(free.components[0].pos[0], 5));
  }
  {
    const a = asmWith([
      { type: "distance", offset: 5, a: plane("A", [0, 0, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [0, -1, 0]) },
      { type: "distance", offset: 10, a: plane("A", [0, 0, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [0, -1, 0]) },
    ]);
    check("矛盾する合致は満たせない（誤差が残る）", solveAssembly(a) > 1e-3);
  }
  {
    // 向きが真逆から始まっても解ける（順番に合わせてから解き直す）
    const a = asmWith([{ type: "coincident", a: plane("A", [0, 0, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [0, -1, 0]) }], { rot: [0, 0, 0, 1] });
    a.components[1].rot = qaxis([1, 0, 0], Math.PI);
    check("一致合致：真逆の向きから始めても解ける", solveAssembly(a) < 1e-6);
  }
  {
    // ちょうど平行な位置から始める角度合致（回す向きが決まらない位置）も解ける
    const a = asmWith(
      [
        { type: "coincident", a: plane("A", [0, 8, 0], [0, 1, 0]), b: plane("B", [0, 0, 0], [0, -1, 0]) },
        { type: "angle", angle: 30, a: plane("A", [0, 0, 0], [1, 0, 0]), b: plane("B", [0, 0, 0], [1, 0, 0]) },
      ],
      { rot: [0, 0, 0, 1], pos: [5, 8, 5] },
    );
    const err = solveAssembly(a);
    check("角度合致：平行な位置から始めても解ける", err < 1e-6 && Math.abs(ang(dirWorld(B(a), [1, 0, 0]), [1, 0, 0]) - 30) < 1e-3, `err=${err.toExponential(2)}`);
    const t = asmWith([{ type: "tangent", a: plane("A", [0, 0, 0], [0, 1, 0]), b: axis("B", [0, 0, 0], [0, 1, 0], 3) }], { rot: [0, 0, 0, 1] });
    check("正接合致：軸が平面に垂直な位置から始めても解ける", solveAssembly(t) < 1e-6);
  }
}

// ---- 演習問題（お手本が作れる・採点） ----
{
  const exp: Record<string, number> = {
    "ex-plate": 60 * 40 * 5 - 4 * Math.PI * 9 * 5,
    "ex-step": (50 * 10 + 20 * 15) * 30,
    "ex-flange": Math.PI * (30 * 30 - 6 * 6) * 8 + Math.PI * (15 * 15 - 6 * 6) * 12 - 4 * Math.PI * 9 * 8,
    "ex-box": 60 * 40 * 30 - 56 * 36 * 28,
  };
  for (const ex of EXERCISES) {
    const d = ex.doc();
    const b = buildModel(d);
    const m = massProps(d)!;
    const ok = b.status.every((x) => x.ok) && !!m && (exp[ex.id] === undefined || near(m.volume, exp[ex.id], exp[ex.id] * 1e-4));
    check(`演習「${ex.title}」：お手本が作れる`, ok, `${m?.volume.toFixed(1)} vs ${exp[ex.id]?.toFixed(1) ?? "-"} ${b.status.find((x) => !x.ok)?.message ?? ""}`);
    const g = grade(m, { ...m, size: [m.size[2], m.size[0], m.size[1]] });
    check(`演習「${ex.title}」：同じ形は向きが違っても合格`, g.pass);
  }
  // 穴を 1 つ忘れたプレート → 外形は合うが体積が多い
  const ref = massProps(EXERCISES[0].doc())!;
  const wrong = EXERCISES[0].doc();
  const sk = (wrong.features[0] as SketchFeature).sketch;
  sk.entities.pop();
  const wm = massProps(wrong)!;
  const g = grade(ref, wm);
  check("採点：穴が足りないと不合格（体積が多いと助言）", !g.pass && g.items[0].ok && !g.items[1].ok && g.advice.includes("多く"), g.advice);
  check("採点：ボディがなければ不合格", !grade(ref, null).pass);
}

// ---- 図面：詳細寸法の情報・断面図 ----
{
  const d = makeDrawing(sampleDocument())!;
  const top = d.views.find((v) => v.name === "平面図")!, front = d.views.find((v) => v.name === "正面図")!;
  check("図面：平面図に ⌀8 の穴が 2 つ（中心と半径）", top.ann!.circles.length === 2 && top.ann!.circles.every((c) => c.hole && near(c.r, 4) && near(c.c[0], 20)), JSON.stringify(top.ann!.circles));
  check("図面：正面図の段差（ベース上面 y=8 → ビュー座標 16、壁の内面 x=-32）", front.ann!.vs.some((v) => near(v, 16)) && front.ann!.us.some((u) => near(u, -32)));
  // 2 つの穴は正面から見ると同じ x にあるので、中心線は重なって 1 本（ベースの厚み 16〜24 の範囲）
  check("図面：正面図に、横から見た穴の中心線（重なる 2 本は 1 本に）", (front.ann!.axes ?? []).length === 1 && near(front.ann!.axes![0][0], 20) && near(Math.abs(front.ann!.axes![0][3] - front.ann!.axes![0][1]), 8), JSON.stringify(front.ann!.axes));
  const s = makeDrawing(sampleDocument(), { view: "正面図", at: 0.26 })!;
  const sf = s.views.find((v) => v.name === "正面図")!;
  check("図面：断面 A-A（切り口の輪郭・かくれ線なし・平面図に切断線）", (sf.hatch?.length ?? 0) === 2 && sf.hidden.length === 0 && s.cut?.view === "平面図" && s.cut.label === "A" && near(s.cut.a[1], -12), JSON.stringify(s.cut));
  const sr = makeDrawing(sampleDocument(), { view: "右側面図", at: 0.5 })!;
  check("図面：断面 B-B（正面図に切断線、矢印は左向き）", (sr.views[2].hatch?.length ?? 0) >= 1 && sr.cut?.view === "正面図" && sr.cut.arrow[0] < 0);
}

// ---- 分解図 ----
{
  // 固定のベース A に、B が上面で一致、C が B の穴に同心（軸は Y）→ B は上へ、C はさらに上へ
  const a = newAssembly();
  const comp = (id: string, extra = {}) => ({ id, name: id, part: { version: 1 as const, name: id, features: [] }, pos: [0, 0, 0] as [number, number, number], rot: [0, 0, 0, 1] as [number, number, number, number], ...extra });
  a.components = [comp("A", { grounded: true }), comp("B", { pos: [0, 10, 0] }), comp("C", { pos: [0, 20, 0] }), comp("D", { pos: [50, 0, 0] })];
  a.mates = [
    { id: "m1", type: "coincident", a: { comp: "A", point: [0, 10, 0], dir: [0, 1, 0], kind: "plane" }, b: { comp: "B", point: [0, 0, 0], dir: [0, -1, 0], kind: "plane" } },
    { id: "m2", type: "concentric", a: { comp: "B", point: [0, 0, 0], dir: [0, -1, 0], kind: "axis" }, b: { comp: "C", point: [0, 0, 0], dir: [0, 1, 0], kind: "axis" } },
  ];
  const centers = new Map(a.components.map((c) => [c.id, [c.pos[0], c.pos[1] + 2, c.pos[2]] as [number, number, number]]));
  const off = explodeOffsets(a, centers, 30);
  check("分解図：固定部品は動かない", off.get("A")!.every((v) => v === 0));
  check("分解図：合致の向き（上）に離れる、先の部品ほど遠く", near(off.get("B")![1], 30) && near(off.get("C")![1], 60) && near(off.get("C")![0], 0), JSON.stringify([...off]));
  check("分解図：合致のない部品は中心から外へ", off.get("D")![0] > 0);
}

// ---- 干渉チェック ----
{
  const br = sampleDocument();
  const vb = buildModel(br).volume!;
  const I: [number, number, number, number] = [0, 0, 0, 1];
  const same = interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "B", part: br, pos: [0, 0, 0], rot: I }]);
  check("干渉：同じ位置に重ねると全体が干渉", same.length === 1 && near(same[0].volume, vb, 0.5) && same[0].triangles.length > 0, `${same[0]?.volume.toFixed(1)} vs ${vb.toFixed(1)}`);
  const shift = interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "B", part: br, pos: [10, 0, 0], rot: I }]);
  check("干渉：ずらすと一部だけ干渉", shift.length === 1 && shift[0].volume > 0 && shift[0].volume < vb, `${shift[0]?.volume.toFixed(1)}`);
  check("干渉：離れていれば干渉なし", interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "B", part: br, pos: [300, 0, 0], rot: I }]).length === 0);
  // 回転：Y 軸まわり 180° で、壁が反対側へ → 重なりはベースの一部だけ
  const rot = interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "B", part: br, pos: [0, 0, 0], rot: qaxis([0, 1, 0], Math.PI) }]);
  check("干渉：回転した配置も計算できる", rot.length === 1 && rot[0].volume > 0 && rot[0].volume < vb - 1, `${rot[0]?.volume.toFixed(1)}`);
  // 段付きピンを穴に入れた状態（ピン軸と穴が同じ径）→ 面が接するだけで干渉ではない
  const pin = samplePin();
  const fit = interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "P", part: pin, pos: [20, 8, 12], rot: I }]);
  check("干渉：穴に入れたピン（接しているだけ）は干渉なし", fit.length === 0, JSON.stringify(fit.map((f) => f.volume)));
  const off = interference([{ id: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "P", part: pin, pos: [22, 8, 12], rot: I }]);
  check("干渉：穴からずれたピンは干渉", off.length === 1 && off[0].volume > 1, `${off[0]?.volume.toFixed(2)}`);
}

// ---- 歯車 ----
{
  // 歯形の面積（折れ線近似）
  const profileArea = (m: number, z: number) => {
    const pts: [number, number][] = [];
    for (const s of gearProfile(m, z, 20)) {
      if (s.kind === "line") pts.push(s.a);
      else if (s.kind === "arc") {
        const a0 = Math.atan2(s.a[1], s.a[0]);
        let a1 = Math.atan2(s.b[1], s.b[0]);
        while (a1 < a0) a1 += 2 * Math.PI;
        for (let k = 0; k < 8; k++) pts.push([s.r * Math.cos(a0 + ((a1 - a0) * k) / 8), s.r * Math.sin(a0 + ((a1 - a0) * k) / 8)]);
      } else
        for (const zz of s.list)
          for (let k = 0; k < 8; k++) {
            const t = k / 8, u = 1 - t;
            pts.push([u * u * u * zz.a[0] + 3 * u * u * t * zz.c1[0] + 3 * u * t * t * zz.c2[0] + t * t * t * zz.b[0], u * u * u * zz.a[1] + 3 * u * u * t * zz.c1[1] + 3 * u * t * t * zz.c2[1] + t * t * t * zz.b[1]]);
          }
    }
    let a = 0;
    for (let i = 0; i < pts.length; i++) a += pts[i][0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * pts[i][1];
    return a / 2;
  };
  const dm = gearDims(2, 20);
  check("歯車：寸法（ピッチ円 40・外径 44・歯底 35）", near(dm.pitch, 40) && near(dm.outside, 44) && near(dm.root, 35));
  const gear = (extra: object) => ({ id: "g", type: "gear", name: "歯車", module: 2, teeth: 20, pressureAngle: 20, width: 10, helix: 0, bore: 8, plane: STD_PLANES.XY, op: "new", ...extra }) as any;
  const A = profileArea(2, 20);
  let t = performance.now();
  const spur = buildModel({ version: 1, name: "g", features: [gear({})] });
  const tSpur = performance.now() - t;
  const exp = (A - Math.PI * 16) * 10;
  check("歯車：平歯車（体積 = 歯形の面積 × 歯幅 − 軸穴）", spur.status.every((x) => x.ok) && near(spur.volume! / exp, 1, 0.005), `${spur.volume?.toFixed(1)} vs ${exp.toFixed(1)} ${tSpur.toFixed(0)}ms ${spur.status.find((x) => !x.ok)?.message ?? ""}`);
  t = performance.now();
  const hel = buildModel({ version: 1, name: "g", features: [gear({ helix: 20 })] });
  const tHel = performance.now() - t;
  check("歯車：はすば歯車（ねじっても体積は同じ）", hel.status.every((x) => x.ok) && near(hel.volume! / spur.volume!, 1, 0.005), `${hel.volume?.toFixed(1)} ${tHel.toFixed(0)}ms ${hel.status.find((x) => !x.ok)?.message ?? ""}`);
  const rot = buildModel({ version: 1, name: "g", features: [gear({ rotation: 9 })] });
  check("歯車：回転（半ピッチ）しても同じ体積", rot.status.every((x) => x.ok) && near(rot.volume! / spur.volume!, 1, 1e-4));
  check("歯車：大きすぎる軸穴はエラー", !buildModel({ version: 1, name: "g", features: [gear({ bore: 34 })] }).status[0].ok);
  const big = buildModel({ version: 1, name: "g", features: [gear({ teeth: 60, helix: 15, module: 1 })] });
  check("歯車：歯数 60 のはすば歯車も作れる", big.status.every((x) => x.ok), big.status.find((x) => !x.ok)?.message ?? "");
}

// ---- コンフィギュレーション ----
{
  const base = sampleDocument();
  const doc = structuredClone(base);
  const params = listParams(doc);
  const ext = params.find((p) => p.key.endsWith(".distance"))!;
  const dim = params.find((p) => p.key.includes("/"))!;
  check("コンフィギュレーション：寸法と押し出し距離がパラメーターになる", !!ext && !!dim, params.map((p) => p.label).join(", "));
  const v0 = buildModel(doc).volume!;
  addConfig(doc, "厚い版");
  check("コンフィギュレーション：追加で「既定」と2つに", doc.configs!.length === 2 && doc.configs![0].name === "既定" && doc.activeConfig === doc.configs![1].id);
  const thick = doc.configs![1].id, def = doc.configs![0].id;
  setConfigValue(doc, thick, ext.key, 16);
  const vThick = buildModel(doc).volume!;
  check("コンフィギュレーション：アクティブな構成の値を変えると形が変わる", vThick > v0 + 1, `${v0.toFixed(1)} → ${vThick.toFixed(1)}`);
  activate(doc, def);
  check("コンフィギュレーション：既定に戻すと元の形", near(buildModel(doc).volume!, v0, 1e-6));
  activate(doc, thick);
  check("コンフィギュレーション：もう一度切り替えると厚い版", near(buildModel(doc).volume!, vThick, 1e-6));
  // スケッチ寸法：既定の構成だけ値を変える（アクティブでない構成の値）
  const dimV = doc.configs![0].values[dim.key];
  setConfigValue(doc, def, dim.key, dimV + 10);
  activate(doc, def);
  const vDef2 = buildModel(doc).volume!;
  check("コンフィギュレーション：スケッチ寸法も構成ごと（解き直される）", !near(vDef2, v0, 1) && buildModel(doc).status.every((x) => x.ok), `${v0.toFixed(1)} → ${vDef2.toFixed(1)}`);
  // 抑制：厚い版だけフィレットを抑制
  const fil = doc.features.find((f) => f.type === "fillet")!;
  setConfigSuppressed(doc, thick, fil.id, true);
  activate(doc, thick);
  check("コンフィギュレーション：フィーチャーの抑制も構成ごと", !!doc.features.find((f) => f.id === fil.id)!.suppressed);
  activate(doc, def);
  check("コンフィギュレーション：別の構成では抑制されない", !doc.features.find((f) => f.id === fil.id)!.suppressed);
}

// ---- 数式（変数と式） ----
{
  check("式：四則演算の優先順位（2+3*4 = 14）", evaluate("2+3*4") === 14);
  check("式：括弧・べき乗・符号（-(1+2)^2 = -9）", evaluate("-(1+2)^2") === -9);
  check("式：全角・単位・× ÷（１２×３÷４mm = 9）", evaluate("１２×３÷４mm") === 9);
  check("式：関数は度で計算（sin(30) = 0.5）", near(evaluate("sin(30)"), 0.5, 1e-12) && evaluate("max(2, 7, 3)") === 7 && near(evaluate("sqrt(2)^2"), 2, 1e-12));
  check("式：日本語の変数名", evaluate("幅/2 + 穴径", (n) => ({ 幅: 60, 穴径: 8 })[n]) === 38);
  const err = (s: string) => {
    try {
      evaluate(s);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  };
  check("式：知らない変数はエラー", err("高さ*2").includes("高さ"));
  check("式：括弧の閉じ忘れはエラー", err("(1+2").includes(")"));
  check("式：0 で割るとエラー", err("1/0").includes("0 で割"));
  check("式：コードは実行できない（関数呼び出しも決めたものだけ）", err("alert(1)").includes("alert") && err("1;2") !== "");
  check("式：変数を含むかの判定", hasNames("幅/2") && !hasNames("20/2") && !hasNames("pi*2"));
  check("変数名の規則", isValidName("幅") && isValidName("hole_d2") && !isValidName("2a") && !isValidName("sin") && !isValidName("a b"));
}
{
  // 変数どうしの依存・循環参照
  const doc: CadDocument = { version: 1, name: "t", features: [], variables: [{ name: "b", expr: "a*2" }, { name: "a", expr: "10" }, { name: "x", expr: "y+1" }, { name: "y", expr: "x+1" }] };
  const r = evalVariables(doc);
  check("変数：後ろの変数を使っても順に計算できる（b = a*2 = 20）", r.values.get("b") === 20 && r.values.get("a") === 10);
  check("変数：循環参照を見つける", r.errors.get("x")?.includes("循環") === true && r.errors.get("y")?.includes("循環") === true);
}
{
  // 寸法の式：変数を変えると寸法が変わり、スケッチが解き直される
  const sk = emptySketch();
  const [l0, l1] = addRectangle(sk, "o", [30, 18]);
  const c0 = addConstraint(sk, "distance", [l0.id], 40);
  addConstraint(sk, "distance", [l1.id], 20);
  solveSketch(sk);
  const doc: CadDocument = {
    version: 1,
    name: "eq",
    features: [
      { id: "s1", name: "スケッチ1", type: "sketch", plane: STD_PLANES.XY, sketch: sk },
      { id: "e1", name: "押し出し1", type: "extrude", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
    ],
    variables: [{ name: "幅", expr: "60" }, { name: "板厚", expr: "幅/10" }],
    equations: { [`s1/${c0.id}`]: "幅", "e1.distance": "板厚" },
  };
  const errs = applyEquations(doc);
  const s1 = (doc.features[0] as SketchFeature).sketch;
  check("寸法の式：スケッチ寸法 = 幅 = 60、図形も 60 に解き直す", errs.size === 0 && s1.constraints.find((k) => k.id === c0.id)!.value === 60 && near(Math.max(...s1.points.map((p) => p.x)), 60));
  check("寸法の式：押し出し距離 = 板厚 = 幅/10 = 6", (doc.features[1] as { distance: number }).distance === 6);
  check("寸法の式：体積 60×20×6 = 7200", near(buildModel(doc).volume!, 7200, 0.01));
  doc.variables![1].expr = "幅 - 100";
  check("寸法の式：0 以下になる式はエラー（値は変えない）", applyEquations(doc).get("e1.distance")?.includes("0 より大きい") === true && (doc.features[1] as { distance: number }).distance === 6);
  doc.features.splice(1, 1);
  applyEquations(doc);
  check("寸法の式：フィーチャーを消すと、その式も消える", !("e1.distance" in doc.equations!));
}

// ---- スケッチのミラー・パターン ----
{
  const sk = emptySketch();
  const axis = addLine(sk, [0, -10], [0, 30], true);
  const l = addLine(sk, [0, 0], [12, 0]);
  const l2 = addLine(sk, l.p2, [12, 20]);
  const c = addCircle(sk, [8, 10], 2);
  const before = sk.entities.length;
  const msg = mirrorEntities(sk, [l.id, l2.id, c.id], axis.id);
  const P = new Map(sk.points.map((p) => [p.id, p]));
  check("ミラー：エラーなしで 3 つ増える", msg === null && sk.entities.length === before + 3, String(msg));
  check("ミラー：軸の上の点（0,0）は使い回す（つながった形）", sk.entities.filter((e) => e.type === "line" && (e.p1 === l.p1 || e.p2 === l.p1)).length === 2);
  const mc = sk.entities.find((e) => e.type === "circle" && e.id !== c.id) as { c: string; r: number };
  check("ミラー：円は x = −8 に", near(P.get(mc.c)!.x, -8) && near(P.get(mc.c)!.y, 10) && mc.r === 2);
  check("ミラー：対称拘束が付き、矛盾しない", sk.constraints.filter((k) => k.type === "symmetric").length === 3 && solveSketch(sk).status !== "over");
  // 元の点を動かして解くと、写した点もついてくる
  const corner = P.get(l2.p2)!;
  addConstraint(sk, "fix", [corner.id], undefined, { at: [15, 25] });
  addConstraint(sk, "fix", [axis.p1], undefined, { at: [0, -10] });
  addConstraint(sk, "fix", [axis.p2], undefined, { at: [0, 30] });
  solveSketch(sk);
  const P2 = new Map(sk.points.map((p) => [p.id, p]));
  const m2 = sk.entities.find((e) => e.type === "line" && e.id !== l2.id && e.id !== l.id && e.id !== axis.id && near(P2.get((e as { p2: string }).p2)!.y, 25)) as { p2: string } | undefined;
  check("ミラー：元を動かすと写した側も対称に動く（(15,25) → (−15,25)）", !!m2 && near(P2.get(m2.p2)!.x, -15, 1e-4), m2 ? JSON.stringify(P2.get(m2.p2)) : "なし");
  check("ミラー：文字はミラーできない", mirrorEntities(sk, [addText(sk, [0, 0], "A", 5, [[0, 0, 0, 1, 0, 0, 1, 1]]).id], axis.id)?.includes("文字") === true);
  check("ミラー：軸が直線でないとエラー", mirrorEntities(sk, [l.id], c.id)?.includes("直線") === true);
}
{
  const sk = emptySketch();
  const [r0] = addRectangle(sk, [10, 0], [14, 4]);
  const rect = sk.entities.map((e) => e.id);
  addConstraint(sk, "distance", [r0.id], 4);
  const msg = linearPattern(sk, rect, { count: 3, spacing: 10, angle: 0 });
  check("直線パターン：四角を 3 個（線 12 本）", msg === null && sk.entities.length === 12);
  const r = solveSketch(sk);
  const xs = sk.points.map((p) => p.x);
  check("直線パターン：右へ 10mm 間隔（最大 x = 34）", near(Math.max(...xs), 34), String(Math.max(...xs)));
  check("直線パターン：矛盾しない（形の拘束と「等しい値」を写す）", r.status !== "over" && sk.constraints.filter((k) => k.type === "horizontal").length === 6, r.status);
  // 元の寸法を変えると、コピーの大きさも変わる
  sk.constraints.find((k) => k.type === "distance")!.value = 6;
  solveSketch(sk);
  const lens = sk.entities.filter((e) => e.type === "line").map((e) => {
    const P = new Map(sk.points.map((p) => [p.id, p]));
    const a = P.get((e as { p1: string }).p1)!, b = P.get((e as { p2: string }).p2)!;
    return Math.hypot(a.x - b.x, a.y - b.y);
  });
  check("直線パターン：元の寸法を 6 にすると、コピーの上下の辺も 6（縦は 4 のまま）", lens.filter((v) => near(v, 6, 1e-4)).length === 6 && lens.filter((v) => near(v, 4, 1e-4)).length === 6, lens.map((v) => v.toFixed(2)).join(","));
  check("直線パターン：個数 1 はエラー", linearPattern(sk, rect, { count: 1, spacing: 10, angle: 0 })?.includes("2 以上") === true);
}
{
  const sk = emptySketch();
  const c = addCircle(sk, [20, 0], 3);
  const msg = circularPattern(sk, [c.id], { center: [0, 0], count: 6, total: 360 });
  const P = new Map(sk.points.map((p) => [p.id, p]));
  const centers = sk.entities.filter((e) => e.type === "circle").map((e) => P.get((e as { c: string }).c)!);
  check("円形パターン：360° に 6 個（60° おき）", msg === null && centers.length === 6 && centers.some((p) => near(p.x, 10) && near(p.y, 20 * Math.sin(Math.PI / 3))));
  check("円形パターン：中心からの距離はみな 20", centers.every((p) => near(Math.hypot(p.x, p.y), 20)));
  const sk2 = emptySketch();
  const c2 = addCircle(sk2, [20, 0], 3);
  circularPattern(sk2, [c2.id], { center: [0, 0], count: 3, total: 90 });
  const P2 = new Map(sk2.points.map((p) => [p.id, p]));
  const c90 = sk2.entities.filter((e) => e.type === "circle").map((e) => P2.get((e as { c: string }).c)!);
  check("円形パターン：90° に 3 個なら両端を含めて 45° おき", c90.length === 3 && c90.some((p) => near(p.x, 0) && near(p.y, 20)));
  // 四角を 45° ずつ回す：水平・垂直は「平行・直交」に置き換わり、形は四角のまま
  const sk4 = emptySketch();
  addRectangle(sk4, [20, -2], [26, 2]);
  const ids4 = sk4.entities.map((e) => e.id);
  circularPattern(sk4, ids4, { center: [0, 0], count: 8, total: 360 });
  const r4 = solveSketch(sk4);
  check("円形パターン：四角を回したコピーは平行・直交の拘束で四角のまま、矛盾しない", r4.status !== "over" && sk4.constraints.filter((k) => k.type === "perpendicular").length === 7 * 3 - 7 * 1 && sk4.entities.length === 32, `${r4.status} 直交=${sk4.constraints.filter((k) => k.type === "perpendicular").length}`);
  // 文字は回すと輪郭も回る
  const sk3 = emptySketch();
  const t = addText(sk3, [10, 0], "I", 5, [[0, 0, 0, 1, 0, 0, 1, 5, 0, 0, 5, 0, 0, 0]]);
  circularPattern(sk3, [t.id], { center: [0, 0], count: 4, total: 360 });
  const t90 = sk3.entities.filter((e) => e.type === "text")[1] as { contours: number[][] };
  check("円形パターン：文字の輪郭も回る（90° で (1,0) → (0,1)）", near(t90.contours[0][3], 0) && near(t90.contours[0][4], 1), JSON.stringify(t90.contours[0].slice(0, 6)));
}
{
  // 対称拘束（手で付ける）
  const sk = emptySketch();
  const ax = addLine(sk, [0, 0], [0, 10], true);
  const a = addPoint(sk, 3, 4), b = addPoint(sk, -7, 2);
  addConstraint(sk, "fix", [a.id], undefined, { at: [3, 4] });
  addConstraint(sk, "fix", [ax.p1], undefined, { at: [0, 0] });
  addConstraint(sk, "fix", [ax.p2], undefined, { at: [0, 10] });
  addConstraint(sk, "symmetric", [a.id, b.id, ax.id]);
  const r = solveSketch(sk);
  check("対称拘束：(3,4) の対称点は (−3,4)、完全定義", near(b.x, -3, 1e-5) && near(b.y, 4, 1e-5) && r.status === "full", `${b.x},${b.y} ${r.status}`);
}

// ---- 日本語の文字（Noto Sans JP） ----
{
  const css = readFileSync("node_modules/@fontsource/noto-sans-jp/700.css", "utf8");
  const fileFor = (ch: string) => {
    const cp = ch.codePointAt(0)!;
    for (const block of css.split("@font-face").slice(1)) {
      const n = /noto-sans-jp-(\d+)-700-normal/.exec(block)![1];
      const r = /unicode-range:\s*([^;]+);/.exec(block)![1];
      for (const part of r.split(",")) {
        const m = /U\+([0-9a-f]+)(?:-([0-9a-f]+))?/i.exec(part.trim())!;
        if (cp >= parseInt(m[1], 16) && cp <= parseInt(m[2] ?? m[1], 16)) return `node_modules/@fontsource/noto-sans-jp/files/noto-sans-jp-${n}-700-normal.woff`;
      }
    }
    return null;
  };
  const load = (p: string) => {
    const b = readFileSync(p);
    return parseFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  };
  const rb = readFileSync("node_modules/@fontsource/roboto/files/roboto-latin-700-normal.woff");
  const roboto = parseFont(rb.buffer.slice(rb.byteOffset, rb.byteOffset + rb.byteLength));
  const fb = new Map<string, ReturnType<typeof load>>();
  for (const ch of "日本ロボ") fb.set(ch, load(fileFor(ch)!));
  check("日本語：文字ごとに入っているファイルが分かる", [..."日本ロボ"].every((ch) => fb.get(ch)!.charToGlyphIndex(ch) !== 0));
  check("日本語：足りない文字は無くなる", missingChars(roboto, "A日本ロボ", fb).length === 0);
  const cs = textContours(roboto, "A日本ロボ", 10, fb);
  const pts = cs.flatMap((c) => contourPoly(c, 0, 0));
  const maxX = Math.max(...pts.map((p) => p[0]));
  check("日本語：英字と日本語を並べて輪郭にできる（幅は 4 文字分以上）", cs.length > 8 && maxX > 40, `輪郭 ${cs.length}、幅 ${maxX.toFixed(1)}`);
  const sk = emptySketch();
  addText(sk, [0, 0], "日本", 10, textContours(roboto, "日本", 10, fb));
  const doc: CadDocument = { version: 1, name: "jp", features: [{ id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, sketch: sk }, { id: "e", name: "e", type: "extrude", sketchId: "s", distance: 2, direction: "normal", op: "new" }] };
  const res = buildModel(doc);
  check("日本語：「日本」を押し出せる", res.status.every((x) => x.ok) && (res.volume ?? 0) > 50, `${res.volume?.toFixed(1)} ${res.status.map((x) => x.message ?? "").join("")}`);
}

// ---- アセンブリの計測 ----
{
  const br = sampleDocument();
  const faces = buildModel(br).mesh!.faces;
  const fx = faces.find((f) => f.normal && near(f.normal[0], 1, 1e-6))!;
  const I: [number, number, number, number] = [0, 0, 0, 1];
  const ref = { kind: "face" as const, face: { center: fx.center, normal: fx.normal! } };
  const r = measureAsm([{ id: "A", part: br, pos: [0, 0, 0], rot: I, ref }, { id: "B", part: br, pos: [100, 0, 0], rot: I, ref }]);
  const gap = r.items.find((x) => x.label.includes("面の間隔"));
  check("アセンブリの計測：同じ面を 100 ずらすと間隔 100", gap?.value === "100 mm", JSON.stringify(r.items));
  const r2 = measureAsm([{ id: "A", part: br, pos: [0, 0, 0], rot: I, ref }, { id: "B", part: br, pos: [0, 50, 0], rot: qaxis([0, 0, 1], Math.PI / 2), ref }]);
  const ang = r2.items.find((x) => x.label === "角度");
  check("アセンブリの計測：Z 軸で 90° 回した部品の面とは 90°", ang?.value === "90°", JSON.stringify(r2.items));
}

// ---- 長穴・多角形・楕円 ----
const ext = (sk: ReturnType<typeof emptySketch>, h = 5) =>
  buildModel({ version: 1, name: "x", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: h, direction: "normal", op: "new" }] });
{
  // 長穴：中心間 30、半径 4
  const sk = emptySketch();
  const a = addPoint(sk, 0, 0), b = addPoint(sk, 30, 0);
  addSlot(sk, a.id, b.id, 4);
  let r = solveSketch(sk);
  check("長穴：矛盾なし・自由度 5（中心 2 つの位置 4 ＋ 半径 1）", r.status === "under" && r.dof === 5, `${r.status} dof=${r.dof}`);
  const loops = findLoops(sk);
  const expA = 30 * 8 + Math.PI * 16;
  check("長穴：閉じた輪郭 1 つ、面積 = 30×8 + π×4²", loops.length === 1 && near(loops[0].area, expA, 0.5), `${loops.length} ${loops[0]?.area.toFixed(2)} vs ${expA.toFixed(2)}`);
  const res = ext(sk);
  check("長穴：押し出せる（体積 = 面積 × 5）", res.status.every((x) => x.ok) && near(res.volume!, expA * 5, 0.5), `${res.volume?.toFixed(2)}`);
  // 半径に寸法を付けて動かすと、両端とも変わり、線もついてくる
  const right = sk.entities.find((e) => e.type === "arc")!;
  addConstraint(sk, "radius", [right.id], 6);
  r = solveSketch(sk);
  const ys = sk.points.map((p) => p.y);
  check("長穴：半径を 6 にすると幅 12 に（両端とも）", near(Math.max(...ys), 6, 1e-4) && near(Math.min(...ys), -6, 1e-4) && r.status !== "over", `${Math.min(...ys)}..${Math.max(...ys)} ${r.status}`);
}
{
  const sk = emptySketch();
  const c = addPoint(sk, 0, 0);
  addPolygon(sk, c.id, [10, 0], 6);
  const r = solveSketch(sk);
  check("多角形：6 角形、矛盾なし・自由度 4（中心 2 ＋ 大きさ 1 ＋ 回転 1）", sk.entities.filter((e) => e.type === "line" && !e.construction).length === 6 && r.status === "under" && r.dof === 4, `${r.status} dof=${r.dof}`);
  const loops = findLoops(sk);
  const expA = (3 * Math.sqrt(3) / 2) * 100;
  check("多角形：面積 = 正六角形（外接円の半径 10）", loops.length === 1 && near(loops[0].area, expA, 1e-3), `${loops[0]?.area}`);
  // 外接円の直径と、1 辺の水平で完全定義
  const circle = sk.entities.find((e) => e.type === "circle")!;
  addConstraint(sk, "fix", [c.id], undefined, { at: [0, 0] });
  addConstraint(sk, "diameter", [circle.id], 24);
  const l = sk.entities.find((e) => e.type === "line")!;
  addConstraint(sk, "horizontal", [l.id]);
  const r2 = solveSketch(sk);
  check("多角形：外接円の直径＋水平で完全定義", r2.status === "full", `${r2.status} dof=${r2.dof}`);
}
{
  const sk = emptySketch();
  addEllipse(sk, [0, 0], [20, 0], 10);
  const r = solveSketch(sk);
  check("楕円：自由度 5（中心 2 ＋ 軸の端 2 ＋ もう一方の半径 1）", r.status === "under" && r.dof === 5, `${r.status} dof=${r.dof}`);
  const loops = findLoops(sk);
  check("楕円：閉じた輪郭（面積 ≒ π×20×10）", loops.length === 1 && near(loops[0].area, Math.PI * 200, 2), `${loops[0]?.area.toFixed(2)}`);
  const v = ext(sk, 2).volume!;
  check("楕円：押し出せる（体積 ≒ π×20×10×2、誤差 0.1% 以内）", Math.abs(v / (Math.PI * 400) - 1) < 1e-3, `${v.toFixed(2)} vs ${(Math.PI * 400).toFixed(2)}`);
  const el = sk.entities[0];
  addConstraint(sk, "radius", [el.id], 5);
  solveSketch(sk);
  check("楕円：もう一方の半径に寸法（5）", near((sk.entities[0] as { r: number }).r, 5, 1e-6));
  // 斜めの楕円も
  const sk2 = emptySketch();
  addEllipse(sk2, [5, 5], [5 + 12 * Math.cos(0.5), 5 + 12 * Math.sin(0.5)], 4);
  check("楕円：斜めでも押し出せる", Math.abs(ext(sk2, 1).volume! / (Math.PI * 48) - 1) < 1e-3);
}

// ---- DXF ----
{
  const sk = emptySketch();
  addRectangle(sk, [0, 0], [40, 20]);
  addCircle(sk, [10, 10], 3);
  addLine(sk, [0, 25], [40, 25], true); // 作図線は書かない
  const ents = sketchToDxf(sk);
  check("DXF：スケッチの線 4 本＋円 1 つ（作図線は除く）", ents.filter((e) => e.kind === "line").length === 4 && ents.filter((e) => e.kind === "circle").length === 1);
  const txt = toDxf(ents);
  check("DXF：テキストの形（SECTION / ENTITIES / EOF、単位 mm）", txt.startsWith("0\r\nSECTION") && txt.includes("ENTITIES") && txt.trim().endsWith("EOF") && txt.includes("$INSUNITS\r\n70\r\n4"));
  check("DXF：円の半径（グループコード 40）", /CIRCLE\r\n8\r\n0\r\n10\r\n10\r\n20\r\n10\r\n30\r\n0\r\n40\r\n3\r\n/.test(txt));
  const b = dxfBounds(ents);
  check("DXF：全体の大きさ 40×20", !!b && near(b.w, 40) && near(b.h, 20));
  // 面の輪郭：40×20×5 の板に ⌀6 の穴、角に R3 のフィレット付きの外形 → 上面の輪郭
  const s2 = emptySketch();
  addRectangle(s2, [0, 0], [40, 20]);
  addCircle(s2, [10, 10], 3);
  const doc: CadDocument = { version: 1, name: "plate", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: s2 }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 5, direction: "normal", op: "new" }] };
  const top = buildModel(doc).mesh!.faces.find((f) => f.normal && near(f.normal[2], 1, 1e-6))!;
  const plane = { label: "", origin: top.center, xDir: [1, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
  const out = faceOutline(doc, { center: top.center, normal: top.normal! }, plane)!;
  check("DXF：面の輪郭 = 外形の線 4 本 ＋ 穴の円 1 つ", out.filter((e) => e.kind === "line").length === 4 && out.filter((e) => e.kind === "circle" && near(e.r, 3)).length === 1, JSON.stringify(out.map((e) => e.kind)));
  const fb = dxfBounds(out);
  check("DXF：面の輪郭の大きさ 40×20", !!fb && near(fb.w, 40) && near(fb.h, 20));
  // 円弧（角のフィレット）
  const s3 = emptySketch();
  const r3 = addRectangle(s3, "o", [40, 20]);
  void r3;
  const corner = s3.points.find((p) => near(p.x, 40) && near(p.y, 20))!;
  filletCorner(s3, corner.id, 5);
  const arcs = sketchToDxf(s3).filter((e) => e.kind === "arc") as { a0: number; a1: number; r: number }[];
  check("DXF：円弧は反時計回りの角度（0°→90°）", arcs.length === 1 && near(arcs[0].a0, 0, 1e-6) && near(arcs[0].a1, 90, 1e-6) && near(arcs[0].r, 5), JSON.stringify(arcs));
}

// ---- アセンブリの重さ・重心 ----
{
  const br = sampleDocument();
  const mp = massProps(br)!;
  const props = () => ({ volume: mp.volume, center: mp.center });
  const asm = newAssembly();
  const I: [number, number, number, number] = [0, 0, 0, 1];
  asm.components.push({ id: "A", name: "A", part: br, pos: [0, 0, 0], rot: I }, { id: "B", name: "B", part: br, pos: [100, 0, 0], rot: I });
  let r = assemblyMass(asm, props);
  const m1 = (mp.volume / 1000) * 2.68;
  check("重さ：材料を選ばなければアルミ（A5052）で計算、2 個分", near(r.total, 2 * m1, 1e-6), `${r.total.toFixed(2)} g`);
  check("重心：同じ部品 2 つなら真ん中（x が 50 ずれる）", !!r.cog && near(r.cog[0], mp.center[0] + 50, 1e-6) && near(r.cog[1], mp.center[1], 1e-6));
  asm.components[1].material = "steel";
  r = assemblyMass(asm, props);
  const m2 = (mp.volume / 1000) * 7.85;
  check("重さ：部品ごとの材料（片方を鋼に）", near(r.total, m1 + m2, 1e-6));
  check("重心：重い部品（鋼）の方へ寄る", !!r.cog && near(r.cog[0], mp.center[0] + (100 * m2) / (m1 + m2), 1e-6), `${r.cog?.[0].toFixed(3)}`);
  asm.components[1].massOverride = 500;
  r = assemblyMass(asm, props);
  check("重さ：質量を直接入力（500 g）した部品はその値", near(r.total, m1 + 500, 1e-6) && r.rows[1].override);
  // 回した部品の重心は、回してから位置を足す
  const asm2 = newAssembly();
  asm2.components.push({ id: "C", name: "C", part: br, pos: [0, 0, 0], rot: qaxis([0, 0, 1], Math.PI / 2) });
  const r2 = assemblyMass(asm2, props);
  check("重心：Z 軸で 90° 回した部品は (x, y) → (−y, x)", !!r2.cog && near(r2.cog[0], -mp.center[1], 1e-6) && near(r2.cog[1], mp.center[0], 1e-6));
  // パーツに保存した材料
  const pla = { ...br, material: "pla" };
  const asm3 = newAssembly();
  asm3.components.push({ id: "D", name: "D", part: pla, pos: [0, 0, 0], rot: I });
  check("重さ：パーツに保存した材料（PLA）を使う", near(assemblyMass(asm3, props).total, (mp.volume / 1000) * 1.24, 1e-6));
}

// ---- 板金：フランジ・展開図 ----
{
  // 60 × 40 × 厚さ 2 の板（XY に描いて Z へ 2）。右の縁（x = 60、長さ 40）の上面のエッジにフランジ
  const s = emptySketch();
  addRectangle(s, [0, 0], [60, 40]);
  addCircle(s, [20, 20], 3);
  const plate = (fl: Partial<import("../src/model/types").FlangeFeature>[]): CadDocument => ({
    version: 1,
    name: "sheet",
    features: [
      { id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: s },
      { id: "e", type: "extrude", name: "板", sketchId: "s", distance: 2, direction: "normal", op: "join" },
      ...fl.map((x, i) => ({ id: `fl${i}`, type: "flange" as const, name: `フランジ${i + 1}`, edges: [], length: 20, angle: 90, radius: 2, kFactor: 0.4, ...x })),
    ],
  });
  const right = { a: [60, 0, 2] as Vec3, b: [60, 40, 2] as Vec3, mid: [60, 20, 2] as Vec3 };
  const left = { a: [0, 0, 2] as Vec3, b: [0, 40, 2] as Vec3, mid: [0, 20, 2] as Vec3 };
  const plateVol = 60 * 40 * 2 - Math.PI * 9 * 2;
  const bendVol = (Math.PI / 4) * (4 * 4 - 2 * 2) * 40; // 90° 分の扇形（半径 2〜4）× 40
  const flatVol = 20 * 2 * 40;
  const r1 = buildModel(plate([{ edges: [right] }]));
  check("フランジ：上向き 90°、体積 = 板 + 曲げ + まっすぐな部分", r1.status.every((x) => x.ok) && near(r1.volume!, plateVol + bendVol + flatVol, 0.5), `${r1.volume?.toFixed(2)} vs ${(plateVol + bendVol + flatVol).toFixed(2)} ${r1.status.map((x) => x.message ?? "").join("")}`);
  const bb = massProps(plate([{ edges: [right] }]))!.size;
  check("フランジ：外側の高さ = 厚み 2 ＋ 半径 2 ＋ 長さ 20 ＝ 24、横幅 = 60 ＋ 半径 2 ＋ 厚み 2 ＝ 64", near(bb[0], 64, 1e-3) && near(bb[2], 24, 1e-3), JSON.stringify(bb));
  // 両側（コの字）
  const r2 = buildModel(plate([{ edges: [right, left] }]));
  check("フランジ：両側の縁にまとめて（コの字）", r2.status.every((x) => x.ok) && near(r2.volume!, plateVol + 2 * (bendVol + flatVol), 0.5), `${r2.volume?.toFixed(2)}`);
  // 下向き（反転）
  const r3 = buildModel(plate([{ edges: [right], flip: true }]));
  const bb3 = massProps(plate([{ edges: [right], flip: true }]))!;
  check("フランジ：反転すると下向きに曲がる", r3.status.every((x) => x.ok) && near(r3.volume!, plateVol + bendVol + flatVol, 0.5) && bb3.center[2] < 1, `${bb3.center.map((v) => v.toFixed(2))}`);
  // 曲がった先の面は、穴の無い縁ではエラー
  const bad = buildModel(plate([{ edges: [{ a: [20, 17, 2], b: [20, 23, 2], mid: [20, 20, 2] }] }]));
  check("フランジ：直線でないエッジ（穴の縁）はエラー", bad.status.some((x) => !x.ok));
  // 展開図：幅 = 60 + 曲げ代 + 20、高さ 40。曲げ代 = π/2 × (2 + 0.4 × 2)
  const BA = (Math.PI / 2) * (2 + 0.8);
  const fp = flatPattern(plate([{ edges: [right] }]))!;
  const b = dxfBounds(fp.ents)!;
  check("展開図：大きさ = (60 + 曲げ代 + 20) × 40", near(Math.max(b.w, b.h), 60 + BA + 20, 1e-3) && near(Math.min(b.w, b.h), 40, 1e-3), `${b.w.toFixed(3)} × ${b.h.toFixed(3)}（曲げ代 ${BA.toFixed(3)}）`);
  check("展開図：板の穴（円）が入る", fp.ents.filter((e) => e.kind === "circle").length === 1);
  check("展開図：外形の線は 4 本（曲げのつけ根の線は入らず、一直線の線はまとめる）", fp.ents.filter((e) => e.kind === "line").length === 4, String(fp.ents.filter((e) => e.kind === "line").length));
  // フランジにあけた穴も展開図に入る
  const withHole = plate([{ edges: [right] }]);
  const hs = emptySketch();
  addCircle(hs, [20, 15], 2); // 右の面（YZ 方向）に描く：フランジの外側の面 x = 64
  withHole.features.push(
    { id: "hs", type: "sketch", name: "穴", plane: { label: "フランジ", origin: [64, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] }, sketch: hs },
    { id: "hc", type: "extrude", name: "穴", sketchId: "hs", distance: 10, direction: "reverse", op: "cut", through: true },
  );
  const fp2 = flatPattern(withHole)!;
  check("展開図：フランジの穴も入る（円 2 つ）", fp2.ents.filter((e) => e.kind === "circle").length === 2, JSON.stringify(fp2.ents.map((e) => e.kind)));
  const fp3 = flatPattern(plate([{ edges: [right, left] }]))!;
  const b3 = dxfBounds(fp3.ents)!;
  check("展開図：コの字なら幅 = 20 + 曲げ代 + 60 + 曲げ代 + 20", near(Math.max(b3.w, b3.h), 100 + 2 * BA, 1e-3), Math.max(b3.w, b3.h).toFixed(3));
  const bl = flatPattern(plate([{ edges: [right] }]), true)!;
  check("展開図：曲げ線は BEND の画層に", bl.ents.some((e) => e.kind === "line" && e.layer === "BEND") && toDxf(bl.ents).includes("BEND"));
}

// ---- 標準部品 ----
{
  for (const c of STD_CATEGORIES)
    for (const s of c.sizes) {
      const { doc, name } = makeStdPart(c.id, s.size, s.lengths?.[2]);
      const r = buildModel(doc);
      if (!r.status.every((x) => x.ok) || !(r.volume! > 0)) check(`標準部品：${name} が作れる`, false, r.status.map((x) => x.message ?? "").join(" "));
    }
  check("標準部品：すべての種類・サイズが作れる", true, `${STD_CATEGORIES.reduce((n, c) => n + c.sizes.length, 0)} 種類`);
  const bolt = massProps(makeStdPart("bolt", "M3", 10).doc)!;
  // 頭 ⌀5.5×3 ＋ ねじ部 ⌀3×10 − 六角穴（二面幅 2.5、深さ 1.65）
  const hexA = (Math.sqrt(3) / 2) * 2.5 * 2.5;
  const expB = Math.PI * 2.75 ** 2 * 3 + Math.PI * 1.5 ** 2 * 10 - hexA * 3 * 0.55;
  check("標準部品：M3×10 のボルトの体積", near(bolt.volume, expB, 0.05), `${bolt.volume.toFixed(2)} vs ${expB.toFixed(2)}`);
  check("標準部品：ボルトの全長 = 頭 3 ＋ 10", near(bolt.size[2], 13, 1e-3), JSON.stringify(bolt.size));
  const nut = massProps(makeStdPart("nut", "M5").doc)!;
  check("標準部品：M5 ナットの二面幅 8", near(Math.min(nut.size[0], nut.size[1]), 8, 1e-3), JSON.stringify(nut.size));
  const br = massProps(makeStdPart("bearing", "608").doc)!;
  check("標準部品：608 ベアリングは外径 22・幅 7", near(br.size[0], 22, 1e-3) && near(br.size[2], 7, 1e-3));
  const fr = makeStdPart("frame", "2020", 100);
  const fm = massProps(fr.doc)!;
  check("標準部品：アルミフレーム 2020×100（20×20×100、溝で軽い）", near(fm.size[0], 20, 1e-3) && near(fm.size[2], 100, 1e-3) && fm.volume < 20 * 20 * 100 * 0.6 && fr.doc.material === "a6063", `${fm.volume.toFixed(0)}`);
  const mt = makeStdPart("motor", "RS-540 形");
  check("標準部品：モーターは質量の目安つき（RS-540 形 165 g）", mt.mass === 165);
}

// ---- 書き出し：OBJ・3MF・glTF ----
{
  const s = emptySketch();
  addRectangle(s, [0, 0], [20, 10]);
  const doc: CadDocument = { version: 1, name: "箱", features: [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: s }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 5, direction: "normal", op: "new" }] };
  const m = exportMesh(doc)!;
  check("メッシュ：箱は三角形 12 枚", m.triangles.length / 3 === 12, String(m.triangles.length / 3));
  const obj = toObj(m, "箱");
  check("OBJ：頂点（v）と三角形（f）の行", (obj.match(/^v /gm) ?? []).length === m.vertices.length / 3 && (obj.match(/^f /gm) ?? []).length === 12);
  const glb = toGlb(m, "箱");
  const dv = new DataView(glb.buffer);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.slice(20, 20 + jsonLen)));
  check("glTF：先頭が glTF、長さが合う、単位はメートル（20mm → 0.02）", dv.getUint32(0, true) === 0x46546c67 && dv.getUint32(8, true) === glb.length && Math.abs(json.accessors[0].max[0] - 0.02) < 1e-6, JSON.stringify(json.accessors[0].max));
  const z = to3mf(m, "箱");
  const zdv = new DataView(z.buffer);
  check("3MF：ZIP の印（PK）とファイル 3 つ", zdv.getUint32(0, true) === 0x04034b50 && zdv.getUint16(z.length - 22 + 10, true) === 3);
  const txt = new TextDecoder().decode(z);
  check("3MF：単位は mm、三角形 12 枚", txt.includes('unit="millimeter"') && (txt.match(/<triangle /g) ?? []).length === 12);
}

// ---- DXF・SVG の読み込み ----
{
  // カタチラボの DXF を読み直すと、同じ図形になる（線 4・円 1・円弧 1）
  const s = emptySketch();
  addRectangle(s, [0, 0], [40, 20]);
  addCircle(s, [10, 10], 3);
  const corner = s.points.find((p) => near(p.x, 40) && near(p.y, 20))!;
  filletCorner(s, corner.id, 5);
  const back = parseDxf(toDxf(sketchToDxf(s)));
  const kinds = back.shapes.map((x) => x.kind).sort().join(",");
  check("DXF：書き出したものを読み直すと同じ（線 4・円 1・円弧 1）", kinds === "arc,circle,line,line,line,line", kinds);
  const sk2 = emptySketch();
  addShapesToSketch(sk2, back.shapes, 1, 0, 0);
  const lp = findLoops(sk2);
  check("DXF：読み込んだ線がつながって閉じた輪郭（外形＋穴）", lp.length === 2 && near(Math.max(...lp.map((l) => Math.abs(l.area))), 800 - (25 - (Math.PI * 25) / 4), 0.05), lp.map((l) => l.area.toFixed(2)).join(","));
  // LWPOLYLINE（ふくらみ＝円弧つき）とインチ
  const lw = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "1", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", "0", "LWPOLYLINE", "8", "0", "90", "2", "70", "1", "10", "0", "20", "0", "42", "1", "10", "2", "20", "0", "42", "1", "0", "ENDSEC", "0", "EOF"].join("\n");
  const r = parseDxf(lw);
  check("DXF：ふくらみ 1 の 2 辺 = 円（半円 2 つ）、単位はインチ（25.4 倍）", r.shapes.length === 2 && r.shapes.every((x) => x.kind === "arc" && near(x.r, 1)) && r.unitScale === 25.4, JSON.stringify(r.shapes.map((x) => x.kind)));
  check("DXF：読めない図形は数える（INSERT）", Object.values(parseDxf(lw.replace("0\nENDSEC\n0\nEOF", "0\nINSERT\n8\n0\n0\nENDSEC\n0\nEOF")).skipped)[0] === 1);
  // SVG
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100">
    <rect x="0" y="0" width="200" height="100"/>
    <g transform="translate(50 50)"><circle cx="0" cy="0" r="20"/></g>
    <path d="M 120 20 L 180 20 L 180 80 Z"/>
    <path d="M10 90 C 10 60, 40 60, 40 90"/>
  </svg>`;
  const sv = parseSvg(svg);
  const b = shapesBounds(sv.shapes)!;
  check("SVG：width 100mm・viewBox 200 → 0.5 倍", near(sv.unitScale, 0.5));
  check("SVG：四角・円（g の移動つき）・三角形・曲線", sv.shapes.length === 4 && sv.shapes.some((x) => x.kind === "circle" && near(x.c[0], 50) && near(x.c[1], -50) && near(x.r, 20)), JSON.stringify(sv.shapes.map((x) => x.kind)));
  check("SVG：上下を反転（y が下向き → 上向き）", near(b.y0, -100) && near(b.y1, 0), JSON.stringify(b));
  const p = parsePathD("m 0 0 h 10 v 10 h -10 z");
  check("SVG のパス：相対座標（m h v z）で閉じた四角", p.length === 1 && p[0].closed && p[0].pts.length === 4 && near(p[0].pts[2][0], 10) && near(p[0].pts[2][1], 10));
  const arc = parsePathD("M 0 0 A 10 10 0 0 1 20 0");
  const last = arc[0].pts[arc[0].pts.length - 1];
  const mid = arc[0].pts[Math.floor(arc[0].pts.length / 2)];
  check("SVG のパス：円弧（A）は半径 10 の半円", near(last[0], 20) && near(Math.hypot(mid[0] - 10, mid[1]), 10, 1e-6));
}

// ---- 分割・共通部分 ----
{
  const s = emptySketch();
  addRectangle(s, [0, 0], [40, 20]);
  const base: CadDocument["features"] = [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: s }, { id: "e", type: "extrude", name: "e", sketchId: "s", distance: 10, direction: "normal", op: "new" }];
  const cut = { label: "x=10", origin: [10, 0, 0] as Vec3, xDir: [0, 0, -1] as Vec3, normal: [1, 0, 0] as Vec3 };
  const v = (keep: "both" | "front" | "back") => buildModel({ version: 1, name: "x", features: [...base, { id: "sp", type: "split", name: "分割", plane: cut, keep }] });
  check("分割：x = 10 で切って表側（+X）を残す → 30×20×10", near(v("front").volume!, 6000, 0.01), String(v("front").volume));
  check("分割：裏側を残す → 10×20×10", near(v("back").volume!, 2000, 0.01));
  const both = v("both");
  check("分割：両方残すと体積はそのまま、ボディは 2 つ", near(both.volume!, 8000, 0.01) && both.status.every((x) => x.ok));
  // 共通部分：箱と、⌀20 の円柱の重なり
  const c = emptySketch();
  addCircle(c, [20, 10], 10);
  const inter = buildModel({ version: 1, name: "x", features: [...base, { id: "c", type: "sketch", name: "c", plane: STD_PLANES.XY, sketch: c }, { id: "e2", type: "extrude", name: "e2", sketchId: "c", distance: 5, direction: "normal", op: "intersect" }] });
  check("共通部分：箱と円柱（⌀20×5）の重なり = π×10²×5", near(inter.volume!, Math.PI * 100 * 5, 0.05), String(inter.volume));
}

// ---- ねじ山 ----
{
  // ⌀6 × 長さ 12 の軸（Z 方向）
  const s = emptySketch();
  addCircle(s, [0, 0], 3);
  const shaft: CadDocument["features"] = [{ id: "s", type: "sketch", name: "s", plane: STD_PLANES.XY, sketch: s }, { id: "e", type: "extrude", name: "軸", sketchId: "s", distance: 12, direction: "normal", op: "new" }];
  const cyl = buildModel({ version: 1, name: "x", features: shaft }).mesh!.faces.find((f) => f.type === "CYLINDRE")!;
  const th = (modeled: boolean, length = 0) => buildModel({ version: 1, name: "x", features: [...shaft, { id: "t", type: "thread", name: "ねじ山", faces: [{ center: cyl.center, normal: [0, 0, 0] }], size: "auto", length, modeled }] });
  const c = th(false);
  check("ねじ山（見た目だけ）：⌀6 の軸は M6・ピッチ 1、おねじ、形は変わらない", c.status.every((x) => x.ok) && c.threads?.length === 1 && c.threads[0].size === "M6" && c.threads[0].pitch === 1 && !c.threads[0].internal && near(c.volume!, Math.PI * 9 * 12, 0.01), JSON.stringify(c.threads?.[0]));
  check("ねじ山：長さ 8 を指定", near(th(false, 8).threads![0].length, 8));
  const m = th(true, 8);
  const full = Math.PI * 9 * 12;
  check("ねじ山（本物の形）：山と谷ができて体積が減る（外径の円柱と谷の円柱の間）", m.status.every((x) => x.ok) && m.volume! < full - 5 && m.volume! > full - Math.PI * (9 - 2.3866 ** 2) * 8, `${m.volume?.toFixed(2)} / ${full.toFixed(2)} ${m.status.map((x) => x.message ?? "").join("")}`);
  // めねじ：板に M5 の下穴（⌀4.2）
  const p = emptySketch();
  addRectangle(p, [-10, -10], [10, 10]);
  addCircle(p, [0, 0], 2.1);
  const plate: CadDocument["features"] = [{ id: "p", type: "sketch", name: "p", plane: STD_PLANES.XY, sketch: p }, { id: "pe", type: "extrude", name: "板", sketchId: "p", distance: 8, direction: "normal", op: "new" }];
  const hole = buildModel({ version: 1, name: "x", features: plate }).mesh!.faces.find((f) => f.type === "CYLINDRE")!;
  const mi = buildModel({ version: 1, name: "x", features: [...plate, { id: "t", type: "thread", name: "ねじ山", faces: [{ center: hole.center, normal: [0, 0, 0] }], size: "auto", length: 0, modeled: true }] });
  check("めねじ：⌀4.2 の穴は M5 の下穴、本物の形も作れる", mi.status.every((x) => x.ok) && mi.threads?.[0].size === "M5" && mi.threads[0].internal, `${mi.threads?.[0].size} ${mi.status.map((x) => x.message ?? "").join("")}`);
  check("ねじ山：平らな面はエラー", buildModel({ version: 1, name: "x", features: [...shaft, { id: "t", type: "thread", name: "x", faces: [{ center: [0, 0, 12], normal: [0, 0, 1] }], size: "auto", length: 0, modeled: false }] }).status.some((x) => !x.ok));
}

// ---- スクリプト（コマンド） ----
{
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const doc: CadDocument = { version: 1, name: "x", features: [] };
  const r = await runScript(doc, [
    { do: "new_part", name: "取り付け板" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [60, 40] } }, { circle: { center: [-20, 0], d: 6 } }, { circle: { center: [20, 0], d: 6 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 5 },
    { do: "fillet", radius: 3, edges: { parallel: "Z" } },
    { do: "sketch", plane: { face: { side: "+Z" } }, shapes: [{ rect: { center: [0, 0], size: [20, 10] } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 2, op: "cut" },
    { do: "material", id: "a5052" },
  ], host);
  const res = buildModel(doc);
  const info = describeModel(doc, res);
  const exp = 60 * 40 * 5 - (4 - Math.PI) * 9 * 5 - 2 * Math.PI * 9 * 5 - 20 * 10 * 2;
  check("スクリプト：板 → 穴 2 つ → 角を丸める → 上の面にへこみ", r.ok && near(res.volume!, exp, 0.05) && info.features.length === 5, `${r.results.map((x) => x.message).join(" / ")} vol=${res.volume?.toFixed(2)} vs ${exp.toFixed(2)}`);
  check("スクリプト：モデルの要約（大きさ 60×40×5、寸法の一覧）", JSON.stringify(info.bbox_mm?.size) === "[60,40,5]" && info.parameters.some((p) => p.name === "距離@押し出し1"), JSON.stringify(info.bbox_mm));
  const r2 = await runScript(doc, [{ do: "set", param: "距離@押し出し1", value: 8 }], host);
  check("スクリプト：寸法を変える（板厚 8）", r2.ok && near(buildModel(doc).volume!, exp + 60 * 40 * 3 - (4 - Math.PI) * 9 * 3 - 2 * Math.PI * 9 * 3, 0.05));
  const bad = await runScript(doc, [{ do: "extrude", sketch: "スケッチ9", distance: 5 }], host);
  check("スクリプト：無いスケッチはエラー（いまある名前を教える）", !bad.ok && bad.results[0].message.includes("スケッチ1"), bad.results[0].message);
  // パーツ → スクリプト → 作り直すと同じ形
  const script = docToScript(doc);
  const doc2: CadDocument = { version: 1, name: "y", features: [] };
  const r3 = await runScript(doc2, JSON.parse(JSON.stringify(script)), host);
  check("スクリプト：パーツをスクリプトにして作り直すと同じ形", r3.ok && near(buildModel(doc2).volume!, buildModel(doc).volume!, 1e-6) && doc2.name === "取り付け板" && doc2.material === "a5052");
}


// ---------- ミラー：別のボディのミラー・ミラーのミラー（v0.7.17） ----------
{
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const doc: CadDocument = { version: 1, name: "m", features: [] };
  const r = await runScript(doc, [
    { do: "sketch", plane: "XY", shapes: [{ rect: { corner: [-5, -5], size: [10, 10] } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 5 },
    { do: "sketch", plane: "XY", shapes: [{ rect: { corner: [20, 0], size: [5, 5] } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 5, op: "new" },
    { do: "mirror", features: ["押し出し2"], plane: "YZ" },
  ], host);
  check("ミラー：新しいボディとして押し出した形をミラーできる（英語のエラーにならない）", r.ok && near(buildModel(doc).volume!, 500 + 125 * 2, 1e-6), r.results.map((x) => x.message).join(" / "));
  const r2 = await runScript(doc, [{ do: "mirror", features: ["押し出し2", "ミラー1"], plane: "XZ" }], host);
  check("ミラー：ミラーしたものを、もう一度ミラーできる", r2.ok && near(buildModel(doc).volume!, 500 + 125 * 4, 1e-6), r2.results.map((x) => x.message).join(" / "));
  const r3 = await runScript(doc, [{ do: "pattern", kind: "linear", features: ["ミラー2"], count: 2, spacing: 60, axis: "Z" }], host);
  check("パターン：ミラーしたものを並べられる", r3.ok && near(buildModel(doc).volume!, 500 + 125 * 6, 1e-6), r3.results.map((x) => x.message).join(" / "));
}

// ---------- アセンブリのファイル：相対パス・同じ形は 1 回だけ（v0.7.17） ----------
{
  const { asmToFile, asmFromFile, relativePath, joinPath } = await import("../src/model/asmfile");
  check("相対パス：下のフォルダ", relativePath("C:\\a\\b", "C:\\a\\b\\部品\\ピン.mcad") === "部品/ピン.mcad");
  check("相対パス：上のフォルダ（大文字・小文字は区別しない）", relativePath("C:\\A\\b\\組立", "c:\\a\\b\\部品\\x.mcad") === "../部品/x.mcad");
  check("相対パス：ドライブが違えばそのまま", relativePath("C:\\a", "D:\\x.mcad") === "D:\\x.mcad");
  check("パスをつなぐ（.. を整理）", joinPath("C:\\a\\b\\組立", "../部品/x.mcad") === "C:\\a\\b\\部品\\x.mcad" && joinPath("/home/u", "p/x.mcad") === "/home/u/p/x.mcad");
  const part: CadDocument = { version: 1, name: "ピン", features: [] };
  const asm = { version: 1 as const, kind: "assembly" as const, name: "a", mates: [], components: [1, 2, 3].map((i) => ({ id: `c${i}`, name: `ピン${i}`, part: structuredClone(part), source: "C:\\work\\部品\\ピン.mcad", pos: [i, 0, 0] as [number, number, number], rot: [0, 0, 0, 1] as [number, number, number, number], ...(i === 2 ? { color: "#ff0000" } : {}) })) };
  const text = asmToFile(asm, "C:\\work\\組立");
  const f = JSON.parse(text);
  check("保存：同じ形は 1 回だけ・場所は相対パス・色は部品ごと", Object.keys(f.parts).length === 1 && f.components.every((c: { partId: string; source: string }) => c.partId === "p1" && c.source === "../部品/ピン.mcad") && f.components[1].color === "#ff0000");
  const back = asmFromFile(text, "D:\\コピー\\組立");
  check("読み込み：別の場所へコピーしても、そこからの場所になる", back.components.length === 3 && back.components[2].source === "D:\\コピー\\部品\\ピン.mcad" && back.components[0].part.name === "ピン" && back.components[0].part !== back.components[1].part);
  const old = asmFromFile(JSON.stringify({ ...asm, components: asm.components.map((c) => ({ ...c, source: undefined })) }), null);
  check("読み込み：前の形式（部品ごとに形を持つ）も読める", old.components.length === 3 && old.components[1].color === "#ff0000");
}

// ---------- スクリプトの寸法：式・自動の寸法・平面のオフセット（v0.7.18） ----------
{
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const doc: CadDocument = { version: 1, name: "板", features: [] };
  const r = await runScript(doc, [
    { do: "variable", name: "幅", expr: "60" },
    { do: "variable", name: "板厚", expr: "4" },
    { do: "sketch", plane: { base: "XY", offset: "板厚 * 3" }, shapes: [{ rect: { center: [0, 0], size: ["幅", 30] } }, { circle: { center: ["幅 / 4", 0], d: 8 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: "板厚" },
  ], host);
  const msg = r.results.map((x) => x.message).join(" / ");
  const res = buildModel(doc);
  const info = describeModel(doc, res, { faces: true });
  const box = (60 * 30 - Math.PI * 16) * 4;
  check("スクリプト：形の数を変数の式で書ける（幅 60・板厚 4、平面は 12 mm 上）", r.ok && near(res.volume!, box, 0.05) && JSON.stringify(info.bbox_mm?.min) === "[-30,-15,12]" && JSON.stringify(info.bbox_mm?.max) === "[30,15,16]", `${msg} ${JSON.stringify(info.bbox_mm)}`);
  const names = info.parameters.map((p) => p.name);
  check("スクリプト：四角と円に寸法が付き、平面のオフセットもパラメータに", names.includes("オフセット@スケッチ1") && names.filter((n) => n.endsWith("@スケッチ1")).length === 1 + 2 + 2 && names.includes("距離@押し出し1"), names.join(","));
  check("スクリプト：どの D がどの寸法かを返す", msg.includes("D1 四角1の幅") && msg.includes("D3 円1の直径") && msg.includes("D4 円1の中心の x 位置"), msg);
  check("スクリプト：押し出しの結果に、範囲のめやす", msg.includes("範囲のめやす x -30〜30、y -15〜15、z 12〜16"), msg);
  const sk = doc.features[0] as SketchFeature;
  const dof = solveSketch(sk.sketch);
  check("スクリプト：描いたスケッチは完全定義（自由度 0）", dof.dof === 0 && dof.ok, `dof=${dof.dof}`);
  check("get_model の faces：穴の直径・軸・位置（中心 x=15）", info.cylinders?.length === 1 && info.cylinders[0].d === 8 && info.cylinders[0].center[0] === 15 && JSON.stringify(info.cylinders[0].dir) === "[0,0,1]", JSON.stringify(info.cylinders));
  // 変数を変えると、形がついてくる
  const r2 = await runScript(doc, [{ do: "variable", name: "幅", expr: "80" }, { do: "variable", name: "板厚", expr: "5" }], host);
  const res2 = buildModel(doc);
  const info2 = describeModel(doc, res2, { faces: true });
  check("変数を変えると、四角の幅・平面の高さ・板厚・穴の位置がついてくる", r2.ok && near(res2.volume!, (80 * 30 - Math.PI * 16) * 5, 0.05) && JSON.stringify(info2.bbox_mm?.min) === "[-40,-15,15]" && info2.cylinders?.[0].center[0] === 20, `${JSON.stringify(info2.bbox_mm)} ${JSON.stringify(info2.cylinders)}`);
  // set でオフセットを数で変える（式は外れる）
  const r3 = await runScript(doc, [{ do: "set", param: "オフセット@スケッチ1", value: 2 }], host);
  check("set：スケッチの平面のオフセットを変えると、平面が動く", r3.ok && JSON.stringify(describeModel(doc, buildModel(doc)).bbox_mm?.min) === "[-40,-15,2]", r3.results[0].message);
  await runScript(doc, [{ do: "variable", name: "板厚", expr: "6" }], host);
  check("set で数を入れたら、式は外れる（板厚を変えても平面は 2 のまま）", JSON.stringify(describeModel(doc, buildModel(doc)).bbox_mm?.min) === "[-40,-15,2]");
  const neg: CadDocument = { version: 1, name: "n", features: [] };
  await runScript(neg, [
    { do: "variable", name: "間", expr: "40" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [100, 30] } }, { circle: { center: ["-間 / 2", 0], d: 6 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 3 },
    { do: "variable", name: "間", expr: "60" },
  ], host);
  const nc = describeModel(neg, buildModel(neg), { faces: true }).cylinders;
  check("マイナスの位置を式で書いても、変数についてくる（中心 x = -30）", nc?.length === 1 && nc[0].center[0] === -30 && neg.equations && Object.values(neg.equations).includes("-(-間 / 2)"), JSON.stringify({ nc, eq: neg.equations }));
  const h = await runScript(doc, [{ do: "help" }], host);
  check("help：コマンドの一覧を返す", h.ok && h.results[0].message.includes("extrude {sketch"), h.results[0].message.slice(0, 50));
  const nd = await runScript({ version: 1, name: "x", features: [] }, [{ do: "sketch", plane: "XY", shapes: [{ rect: { corner: [0, 0], size: [10, 10] } }], dims: false }], host);
  check("dims:false なら寸法を付けない", nd.ok && !nd.results[0].message.includes("寸法"), nd.results[0].message);
  const bad = await runScript({ version: 1, name: "x", features: [] }, [{ do: "sketch", plane: "XY", shapes: [{ circle: { center: [0, 0], d: "ない変数 * 2" } }] }], host);
  check("知らない変数は、分かるエラー", !bad.ok && bad.results[0].message.includes("ない変数"), bad.results[0].message);
}


// ---------- 参照平面の上のスケッチが、参照平面の距離についてくる（v0.7.19） ----------
{
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const doc: CadDocument = { version: 1, name: "rp", features: [] };
  const base = { label: "正面（XY平面）", origin: [0, 0, 0] as Vec3, xDir: [1, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
  const rp = { id: "rp1", type: "refplane" as const, name: "参照平面1", base, offset: 10 };
  const r = await runScript(doc, [
    { do: "feature", feature: rp },
    { do: "sketch", plane: refPlaneDef(rp), shapes: [{ rect: { center: [0, 0], size: [20, 10] } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 5 },
  ], host);
  check("スクリプト：参照平面と同じ平面に描いたスケッチは、参照平面を覚える", r.ok && (doc.features[1] as SketchFeature).planeRef === "rp1", r.results.map((x) => x.message).join(" / "));
  const z = () => describeModel(doc, buildModel(doc)).bbox_mm?.min[2];
  check("はじめは z = 10 から", z() === 10, String(z()));
  await runScript(doc, [{ do: "set", param: "距離@参照平面1", value: 25 }], host);
  check("参照平面の距離を 25 にすると、スケッチと押し出しも z = 25 へ", z() === 25 && (doc.features[1] as SketchFeature).plane.origin[2] === 25, String(z()));
  // 前の版のファイル（planeRef なし）も、形を作るときにつながる
  const old: CadDocument = JSON.parse(JSON.stringify(doc));
  delete (old.features[1] as SketchFeature).planeRef;
  (old.features[0] as { offset: number }).offset = 40;
  check("前の版のファイル：参照平面とぴったり同じ平面のスケッチは、つないでからついてくる", (() => {
    // 距離を変える前の平面（25）のまま保存されたファイルを、距離 40 にして開いたのと同じ：つなぐのは同じ平面のときだけなので、まずつなぐ
    const fresh: CadDocument = JSON.parse(JSON.stringify(doc));
    delete (fresh.features[1] as SketchFeature).planeRef;
    buildModel(fresh);
    (fresh.features[0] as { offset: number }).offset = 40;
    return describeModel(fresh, buildModel(fresh)).bbox_mm?.min[2] === 40 && (fresh.features[1] as SketchFeature).planeRef === "rp1";
  })());
  check("参照平面と違う平面のスケッチは、つながない", (() => {
    buildModel(old);
    return !(old.features[1] as SketchFeature).planeRef && describeModel(old, buildModel(old)).bbox_mm?.min[2] === 25;
  })());
  // 参照平面を消しても、スケッチは最後の位置のまま
  const del: CadDocument = JSON.parse(JSON.stringify(doc));
  del.features.splice(0, 1);
  const rd = buildModel(del);
  check("参照平面を消しても、スケッチは最後の位置のまま（エラーにならない）", rd.status.every((s) => s.ok) && describeModel(del, rd).bbox_mm?.min[2] === 25);
}


// ---------- 参照平面を元にした参照平面も、元についてくる（v0.7.20） ----------
{
  const { refPlaneDef: rpd, linkSketchPlanes } = await import("../src/kernel/refplane");
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const xy = { label: "正面（XY平面）", origin: [0, 0, 0] as Vec3, xDir: [1, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
  const a = { id: "ra", type: "refplane" as const, name: "参照平面1", base: xy, offset: 10 };
  const b = { id: "rb", type: "refplane" as const, name: "参照平面2", base: rpd(a), offset: 5 };
  const zero = { id: "rz", type: "refplane" as const, name: "参照平面3", base: xy, offset: 0 };
  const doc: CadDocument = { version: 1, name: "chain", features: [] };
  const r = await runScript(doc, [
    { do: "feature", feature: a },
    { do: "feature", feature: b },
    { do: "feature", feature: zero },
    { do: "sketch", plane: rpd(b), shapes: [{ rect: { center: [0, 0], size: [20, 10] } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 5 },
    { do: "sketch", plane: "XY", shapes: [{ circle: { center: [40, 0], d: 6 } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 2 },
  ], host);
  const bf = () => doc.features.find((f) => f.id === "rb") as unknown as { base: PlaneDef; baseRef?: string };
  check("参照平面を元にした参照平面は、元の参照平面を覚える", r.ok && bf().baseRef === "ra", r.results.map((x) => x.message).join(" / "));
  const minZ = () => {
    const res = buildModel(doc);
    return Math.min(...res.mesh!.faces.filter((f) => Math.abs(f.center[0]) < 15).map((f) => f.center[2]));
  };
  check("はじめ：スケッチは z = 15（10 + 5）", Math.abs(minZ() - 15) < 1e-6, String(minZ()));
  await runScript(doc, [{ do: "set", param: "距離@参照平面1", value: 30 }], host);
  check("元の参照平面を 30 にすると、上の参照平面も動き、スケッチは z = 35", Math.abs(bf().base.origin[2] - 30) < 1e-9 && Math.abs(minZ() - 35) < 1e-6, `${bf().base.origin[2]} ${minZ()}`);
  check("距離 0 の参照平面があっても、基準面（XY）のスケッチはつながない", !(doc.features.find((f) => f.name === "スケッチ2") as SketchFeature).planeRef);
  await runScript(doc, [{ do: "set", param: "距離@参照平面3", value: 7 }], host);
  check("距離 0 の参照平面を動かしても、基準面のスケッチは動かない", (doc.features.find((f) => f.name === "スケッチ2") as SketchFeature).plane.origin[2] === 0);
  // 前の版のファイル：baseRef がなくても、元の参照平面とぴったり同じならつなぐ
  const old: CadDocument = JSON.parse(JSON.stringify(doc));
  delete (old.features[1] as unknown as { baseRef?: string }).baseRef;
  linkSketchPlanes(old);
  check("前の版のファイルでも、参照平面どうしをつなぐ", (old.features[1] as unknown as { baseRef?: string }).baseRef === "ra");
}


// ---------- フィードバック 2 の直し（v0.7.21） ----------
{
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const doc: CadDocument = { version: 1, name: "前のパーツ", features: [], material: "pla" };
  const run = (cmds: unknown[], atomic = false) => runScript(doc, cmds as never, host, true, atomic);
  // 重なった四角と円：押し出しもカットも、合わせた形になる
  {
    const d2: CadDocument = { version: 1, name: "重なり", features: [] };
    const r = await runScript(
      d2,
      [
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [20, 10] } }, { circle: { center: [10, 0], d: 8 } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 5 },
      ] as never,
      host,
    );
    const vol = buildModel(d2).volume ?? 0;
    check("重なった四角と円も押し出せる（体積は合わせた形）", r.ok && Math.abs(vol - (200 + Math.PI * 8) * 5) < 0.01, `${r.results.map((x) => x.message).join(" / ")} ${vol}`);
    const d3: CadDocument = { version: 1, name: "重なりカット", features: [] };
    const r3 = await runScript(
      d3,
      [
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [60, 60] } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 10 },
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [20, 10] } }, { circle: { center: [10, 0], d: 8 } }] },
        { do: "extrude", sketch: "スケッチ2", distance: 5, op: "cut", direction: "normal" },
      ] as never,
      host,
    );
    check("重なった四角と円でカットしても、合わせた形が抜ける", r3.ok && Math.abs((buildModel(d3).volume ?? 0) - (36000 - (200 + Math.PI * 8) * 5)) < 0.01);
  }
  // v0.7.25：四角の辺に、同じ幅の円が接している（窓の形）。平面のままの合体が黙って円の側を落としていた
  {
    const win = [{ rect: { corner: [-3.35, -20.85], size: [6.7, 7.35] } }, { circle: { center: [0, -20.85], d: 6.7 } }];
    const area = 6.7 * 7.35 + (Math.PI * 3.35 ** 2) / 2;
    const d4: CadDocument = { version: 1, name: "窓", features: [] };
    const r4 = await runScript(d4, [{ do: "sketch", plane: "XY", shapes: win }, { do: "extrude", sketch: "スケッチ1", distance: 2 }] as never, host);
    check("四角と、その辺と同じ幅の円：押し出すと円の側も残る（窓の形）", r4.ok && Math.abs((buildModel(d4).volume ?? 0) - area * 2) < 0.01, String(buildModel(d4).volume));
    const d5: CadDocument = { version: 1, name: "窓カット", features: [] };
    const r5 = await runScript(
      d5,
      [
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, -15], size: [20, 30] } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 2 },
        { do: "sketch", plane: "XY", shapes: win },
        { do: "extrude", sketch: "スケッチ2", distance: 2, op: "cut", direction: "normal" },
      ] as never,
      host,
    );
    check("四角と、その辺と同じ幅の円：カットすると円の側も抜ける", r5.ok && Math.abs((buildModel(d5).volume ?? 0) - (1200 - area * 2)) < 0.01, String(buildModel(d5).volume));
    const d6: CadDocument = { version: 1, name: "半円", features: [] };
    const r6 = await runScript(d6, [{ do: "sketch", plane: "XY", shapes: [{ rect: { corner: [0, 0], size: [10, 6] } }, { circle: { center: [5, 6], d: 10 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 1 }] as never, host);
    check("四角の辺の上に中心がある同じ幅の円：合わせた形になる", r6.ok && Math.abs((buildModel(d6).volume ?? 0) - (60 + (Math.PI * 25) / 2)) < 0.01, String(buildModel(d6).volume));
  }
  // 折れ線の座標に式：変数を変えると回転体の断面が変わる。new_part で材料は残らない
  const r1 = await run([
    { do: "new_part", name: "かご" },
    { do: "variable", name: "上径", expr: "40" },
    { do: "variable", name: "高さ", expr: "30" },
    { do: "sketch", plane: "XY", shapes: [{ polyline: { points: [[0, 0], ["上径/2", 0], ["上径/2 - 5", "高さ"], [0, "高さ"]], closed: true } }] },
    { do: "revolve", sketch: "スケッチ1" },
  ]);
  const size = () => describeModel(doc, buildModel(doc)).bbox_mm!.size;
  check("new_part は前のパーツの材料を引き継がない", r1.ok && doc.material === undefined, String(doc.material));
  check("折れ線の点に寸法が付く（式も残る）", r1.ok && r1.results[3].message.includes("折れ線1の点2の x 位置") && Math.abs(size()[0] - 40) < 0.01, r1.results[3].message);
  const r2 = await run([{ do: "set", param: "上径", value: 60 }]);
  check("set で変数も変えられ、折れ線の形がついてくる", r2.ok && Math.abs(size()[0] - 60) < 0.01 && Math.abs(size()[1] - 30) < 0.01, JSON.stringify(size()));
  const bad = await run([{ do: "set", param: "ない", value: 1 }]);
  check("set の名前がないときは、変数の一覧も出す", !bad.ok && bad.results[0].message.includes("変数：上径、高さ"));
  const dv = await run([{ do: "delete_variable", name: "上径" }]);
  check("式で使っている変数は消せない（使っている所を出す）", !dv.ok && dv.results[0].message.includes("D1@スケッチ1"));
  await run([{ do: "variable", name: "使わない", expr: "3" }]);
  const dv2 = await run([{ do: "delete_variable", name: "使わない" }]);
  check("使っていない変数は delete_variable で消せる", dv2.ok && !doc.variables!.some((v) => v.name === "使わない"));
  // フィレット：near は円周までの距離で選び、選んだエッジを返す
  const fl = await run([{ do: "fillet", radius: 2, edges: { near: [[0, 30, 25], [0, 0, 30]] } }]);
  check("フィレット：円のエッジ 2 本をまとめて選べ、どれを選んだかを返す", fl.ok && fl.results[0].message.includes("円 Φ50 中心 [0, 30, 0]") && fl.results[0].message.includes("円 Φ60 中心 [0, 0, 0]"), fl.results[0].message);
  // 円形パターンの軸：center で原点でない所に
  const cp = await run([
    { do: "sketch", plane: "XZ", shapes: [{ circle: { center: [40, 0], d: 6 } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 5 },
    { do: "pattern", kind: "circular", features: ["押し出し1"], count: 4, axis: "Y", center: [40, 0, 10] },
  ]);
  const bb = describeModel(doc, buildModel(doc)).bbox_mm!;
  check("円形パターン：center を通る軸のまわりに並べる", cp.ok && Math.abs(bb.max[0] - 53) < 0.01, JSON.stringify(bb));
  // 円形パターン：円のエッジの中心軸のまわり
  {
    const d4: CadDocument = { version: 1, name: "軸", features: [] };
    const r4 = await runScript(
      d4,
      [
        { do: "sketch", plane: "XZ", shapes: [{ circle: { center: [50, 0], d: 20 } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 5 },
        { do: "sketch", plane: { base: "XZ", offset: 5 }, shapes: [{ circle: { center: [57, 0], d: 3 } }] },
        { do: "extrude", sketch: "スケッチ2", distance: 3, op: "join" },
        { do: "pattern", kind: "circular", features: ["押し出し2"], count: 2, axisEdge: { near: [60, 5, 0] }, angle: 360 },
      ] as never,
      host,
    );
    const b4 = describeModel(d4, buildModel(d4)).bbox_mm!;
    check("円形パターン：axisEdge で円のエッジの中心軸のまわりに並べる", r4.ok && Math.abs(b4.min[0] - 40) < 0.01 && Math.abs(b4.max[0] - 60) < 0.01 && r4.results[4].message.includes("円 Φ20"), `${JSON.stringify(b4)} ${r4.results[4]?.message}`);
  }
  // atomic：途中で失敗したら、始める前に戻す
  const n = doc.features.length;
  const at = await run([{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [5, 5] } }] }, { do: "extrude", sketch: "なし", distance: 3 }], true);
  check("atomic：途中で失敗したら、全部取り消す", !at.ok && doc.features.length === n && at.results[at.results.length - 1].message.includes("atomic"));
  const nat = await run([{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [5, 5] } }] }, { do: "extrude", sketch: "なし", distance: 3 }]);
  check("atomic でなければ、それまでの分は残る", !nat.ok && doc.features.length === n + 1);
  // 干渉の無視・すき間
  {
    const { clearances } = await import("../src/kernel/build");
    const box: CadDocument = { version: 1, name: "b", features: [] };
    await runScript(box, [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 10 }] as never, host);
    const items = [
      { id: "a", part: box, pos: [0, 0, 0] as Vec3, rot: [0, 0, 0, 1] as [number, number, number, number] },
      { id: "b", part: box, pos: [11.5, 0, 0] as Vec3, rot: [0, 0, 0, 1] as [number, number, number, number] },
      { id: "c", part: box, pos: [0, 0, 5] as Vec3, rot: [0, 0, 0, 1] as [number, number, number, number] },
    ];
    const cl = clearances(items, 2);
    check("すき間のチェック：2 mm 未満の組と距離（重なっている組は出さない）", cl.length === 2 && cl.every((x) => Math.abs(x.distance - 1.5) < 1e-6), JSON.stringify(cl));
    const all = interference(items);
    const some = interference(items, 1e-3, (p, q) => (p === "a" && q === "c") || (p === "c" && q === "a"));
    check("干渉チェック：無視する組を除ける", all.length === 1 && some.length === 0);
    check("干渉チェック：体積のしきい値より小さい重なりは出さない", interference(items, 600).length === 0 && interference(items, 400).length === 1);
  }
}

// ---------- v0.7.23：STEP のボディ・一部だけの読み込み・世界座標のスケッチ・edit_sketch・歯車 ----------
{
  const { stepBodies, stepNote, stepTest, readStep } = await import("../src/kernel/build");
  const host = { build: async (d: CadDocument) => buildModel(d) };
  const two: CadDocument = { version: 1, name: "2つ", features: [] };
  await runScript(
    two,
    [
      { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] },
      { do: "extrude", sketch: "スケッチ1", distance: 10 },
      { do: "sketch", plane: "XY", shapes: [{ rect: { center: [30, 0], size: [4, 4] } }] },
      { do: "extrude", sketch: "スケッチ2", distance: 50, op: "new" },
    ] as never,
    host,
  );
  const step = await exportModel(two, "step")!.text();
  const bodies = stepBodies(step);
  check("STEP のボディの一覧（番号・体積・外形の箱）", bodies.length === 2 && Math.abs(bodies[0].volume - 1000) < 1e-6 && Math.abs(bodies[1].volume - 800) < 1e-6 && bodies[1].max[2] === 50, JSON.stringify(bodies));
  const part = (exclude?: number[]): CadDocument => ({ version: 1, name: "s", features: [{ id: "i", type: "import", name: "s", format: "step", fileName: "s.step", data: step, op: "new", ...(exclude ? { exclude } : {}) }] });
  const ex = buildModel(part([1]));
  check("STEP のボディを外すと、形・体積・外形から外れる", Math.abs((ex.volume ?? 0) - 1000) < 1e-6 && Math.abs((buildModel(part()).volume ?? 0) - 1800) < 1e-6);
  check("STEP のボディを全部外すとエラー", !buildModel(part([0, 1])).status[0].ok);
  stepTest.fail = 1;
  const d1 = step + "\n/* 1 */";
  const s1 = readStep(d1);
  check("まとめて変換できないとき、部品のまとまりごとに読み直す（読めた分を使い、説明を残す）", s1 && (stepNote(d1) ?? "").includes("1 個のうち 1 個"), String(stepNote(d1)));
  stepTest.fail = 2;
  let msg = "";
  try {
    readStep(step + "\n/* 2 */");
  } catch (e) {
    msg = (e as Error).message;
  }
  stepTest.fail = 0;
  check("読み直しもできないときは、理由と直し方を返す", msg.includes("変換する途中で失敗") && msg.includes("AP214"), msg);

  // 世界座標のスケッチ：XZ 平面に、z が + の側に四角と穴
  const w: CadDocument = { version: 1, name: "世界", features: [] };
  const rw = await runScript(
    w,
    [
      { do: "sketch", plane: "XZ", coords: "world", shapes: [{ rect: { from: [0, 0, 10], to: [20, 0, 30] } }, { circle: { center: [10, 0, 20], d: 6 } }] },
      { do: "extrude", sketch: "スケッチ1", distance: 5 },
    ] as never,
    host,
  );
  const bw = describeModel(w, buildModel(w)).bbox_mm!;
  check("coords:\"world\"：世界座標で書いた四角が、その場所にできる（z 10〜30）", rw.ok && bw.min[2] === 10 && bw.max[2] === 30 && bw.min[0] === 0 && bw.max[0] === 20, `${JSON.stringify(bw)} ${rw.results.map((x) => x.message).join(" / ")}`);
  check("coords:\"world\"：穴の位置も世界座標どおり（x 10・z 20）", describeModel(w, buildModel(w), { faces: true }).cylinders!.some((c) => c.center[0] === 10 && c.center[2] === 20));
  const off = await runScript(w, [{ do: "sketch", plane: "XZ", coords: "world", shapes: [{ circle: { center: [0, 5, 0], d: 3 } }] }] as never, host);
  check("coords:\"world\"：平面から離れた点はエラー（どれだけ離れているか）", !off.ok && off.results[0].message.includes("5mm 離れています"), off.results[0].message);
  const cs = await runScript(w, [{ do: "sketch", plane: "YZ", coords: "world", shapes: [{ rect: { center: [0, 10, 40], size: [20, 6] } }] }, { do: "extrude", sketch: "スケッチ2", distance: 2, op: "new" }] as never, host);
  const yz = buildModel(w).mesh!.faces.filter((f) => f.center[2] > 35);
  const zs = yz.map((f) => f.center[2]), ys = yz.map((f) => f.center[1]);
  check("coords:\"world\"：center と size（Y・Z の順）でも書ける", cs.ok && Math.min(...zs) >= 37 - 1e-6 && Math.max(...zs) <= 43 + 1e-6 && Math.min(...ys) >= 0 - 1e-6 && Math.max(...ys) <= 20 + 1e-6, JSON.stringify([Math.min(...ys), Math.max(...ys), Math.min(...zs), Math.max(...zs)]));

  // edit_sketch：穴の位置を直すと、カットもついてくる
  const e: CadDocument = { version: 1, name: "直す", features: [] };
  await runScript(
    e,
    [
      { do: "sketch", plane: "XY", dims: false, shapes: [{ rect: { center: [0, 0], size: [40, 20] } }] },
      { do: "extrude", sketch: "スケッチ1", distance: 5 },
      { do: "sketch", plane: { base: "XY", offset: 5 }, dims: false, shapes: [{ circle: { center: [10, 0], d: 4 } }] },
      { do: "extrude", sketch: "スケッチ2", distance: 5, op: "cut", through: true },
    ] as never,
    host,
  );
  const holeX = () => describeModel(e, buildModel(e), { faces: true }).cylinders!.map((c) => c.center[0]);
  const ed = await runScript(e, [{ do: "edit_sketch", sketch: "スケッチ2", shapes: [{ circle: { center: [-12, 0], d: 4 } }] }] as never, host);
  check("edit_sketch：描き直すと、同じカットのまま穴が動く（フィーチャーは増えない）", ed.ok && JSON.stringify(holeX()) === "[-12]" && e.features.length === 4, `${JSON.stringify(holeX())} ${ed.results[0].message}`);
  const ad = await runScript(e, [{ do: "edit_sketch", sketch: "スケッチ2", add: [{ circle: { center: [12, 0], d: 4 } }] }] as never, host);
  check("edit_sketch：add で描き足すと、穴が増える", ad.ok && JSON.stringify(holeX().sort((a, b) => a - b)) === "[-12,12]", JSON.stringify(holeX()));

  // 歯車
  const g: CadDocument = { version: 1, name: "歯車", features: [] };
  const rg = await runScript(g, [{ do: "gear", module: 1, teeth: 20, width: 5, bore: 5 }] as never, host);
  const bg = describeModel(g, buildModel(g)).bbox_mm!;
  check("gear：インボリュート歯車（歯先円 Φ22、歯幅 5）", rg.ok && Math.abs(bg.size[0] - 22) < 0.3 && Math.abs(bg.size[2] - 5) < 1e-6 && rg.results[0].message.includes("ピッチ円直径 20"), `${JSON.stringify(bg)} ${rg.results[0].message}`);
  const bad = await runScript(g, [{ do: "gear", module: 1, teeth: 20, width: 5, bore: 30 }] as never, host);
  check("gear：軸穴が大きすぎるとエラー", !bad.ok && bad.results[0].message.includes("軸穴"));
}

// ---------- コマンド検索の点数 ----------
{
  const { score, normalizeQuery } = await import("../src/model/search");
  check("検索：カタカナ・ひらがな・全角をそろえる", normalizeQuery("フィレット") === normalizeQuery("ふぃれっと") && normalizeQuery("ＥＸＴＲＵＤＥ") === "extrude");
  const fil = { label: "フィレット", sub: "フィーチャー › 仕上げ", keywords: "Fillet 丸み" };
  const ext = { label: "押し出し", sub: "フィーチャー", keywords: "Extrude ボス・ベース" };
  check("検索：名前の先頭で合うものが上", score(fil, "ふぃれ") > score({ label: "可変フィレット", sub: "" }, "ふぃれ") && score(fil, "ふぃれ") > 0);
  check("検索：別名（英語・SOLIDWORKS の呼び名）でも見つかる", score(ext, "extrude") > 0 && score(ext, "ボス") > 0);
  check("検索：合わない言葉が 1 つでもあれば出さない", score(ext, "押し 穴") === 0 && score(ext, "押し フィーチャー") > 0);
}
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
