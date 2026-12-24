// v0.7.10：①モデルのエッジ（面の縁）から直接オフセット ②スケッチのコピー・貼り付け（Ctrl+C / Ctrl+V、別の面へ） ③スケッチを別の面へコピー・投影
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
autoReveal(page);
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/WebSocket/.test(m.text()) && errors.push(`[console] ${m.text()}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const ev = (fn, arg) => page.evaluate(fn, arg);
const idle = async () => {
  await wait(300);
  await page.waitForFunction(() => !document.querySelector(".busy.on"), null, { timeout: 30000 }).catch(() => {});
  await wait(300);
};
const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-prefs", JSON.stringify({ hints: false, display: { timeline: false } }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1000);
await ev(() => window.__app.loadSample(false));
await idle();
await ev(() => window.__app.vp.fit());
await idle();

// ベースプレートの上面（Y = 8）を選んで、スケッチを始める
const top = await ev(() => {
  const vp = window.__app.vp;
  const f = vp.faceMeshes.map((m) => m.userData.face).filter((f) => f?.normal && f.normal[1] > 0.99 && Math.abs(f.center[1] - 8) < 0.01).sort((a, b) => b.area - a.area)[0];
  const s = vp.faceSamples().find((x) => x.faceId === f.id);
  return { at: vp.worldToScreen(s.p), face: f };
});
await page.mouse.click(top.at[0], top.at[1]);
await wait(300);
await page.click('[data-cmd="sketch"]');
await wait(1500);
check("上面でスケッチを始める", await ev(() => window.__app.mode === "sketch" && Math.abs(window.__app.editor.feature.plane.normal[1] - 1) < 1e-6));

// ---------- ① 面の縁から直接オフセット ----------
await page.keyboard.press("o");
await wait(200);
const edge = await ev(() => {
  const vp = window.__app.vp;
  const e = vp.modelEdges().find((e) => e.type === "LINE" && Math.abs(e.a[1] - 8) < 1e-6 && Math.abs(e.b[1] - 8) < 1e-6 && Math.abs(e.a[2] - 25) < 1e-6 && Math.abs(e.b[2] - 25) < 1e-6);
  return { at: vp.worldToScreen(e.mid), mid: e.mid };
});
await page.mouse.move(edge.at[0], edge.at[1] - 2, { steps: 4 });
await wait(200);
check("オフセットの道具で、モデルのエッジが強調される", await ev(() => window.__app.vp.hovered?.kind === "edge"));
await page.mouse.click(edge.at[0], edge.at[1] - 2);
await wait(300);
const c1 = await ev(() => {
  const s = window.__app.editor.sk;
  return { cons: s.entities.filter((e) => e.construction).length, sel: window.__app.editor.selection.size };
});
check("クリックした縁から、面の縁一周が作図線になって選ばれる（線 4 本＋角の丸み 2 つ）", c1.cons === 6 && c1.sel === 6, JSON.stringify(c1));
// 内側（面の中心）へ動かしてクリック → 距離を入れる
const inner = await ev(() => window.__app.vp.worldToScreen([4, 8, 0]));
await page.mouse.move(inner[0], inner[1], { steps: 6 });
await wait(200);
await page.mouse.click(inner[0], inner[1]);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "3");
await page.keyboard.press("Enter");
await idle();
const r1 = await ev(() => {
  const ed = window.__app.editor;
  const s = ed.sk;
  const solid = s.entities.filter((e) => !e.construction);
  const P = (id) => s.points.find((p) => p.id === id);
  const xs = solid.flatMap((e) => (e.type === "line" ? [P(e.p1).x, P(e.p2).x] : []));
  const ys = solid.flatMap((e) => (e.type === "line" ? [P(e.p1).y, P(e.p2).y] : []));
  return { solid: solid.length, cons: s.entities.filter((e) => e.construction).length, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), status: ed.solve?.status ?? ed.lastSolve?.status, dof: ed.solveResult?.dof };
});
check("縁から 3 mm 内側に、実線の輪郭ができる（作図線は残る）", r1.solid === 6 && r1.cons === 6, JSON.stringify(r1));
// 板の上面は X −32〜40（72）× Z ±25（50）→ 3 mm 内側で 66 × 44
check("大きさが 3 mm ずつ小さい（66 × 44）", Math.abs(r1.w - 66) < 0.01 && Math.abs(r1.h - 44) < 0.01, `${r1.w} × ${r1.h}`);
check("縁に固定されるので、完全定義（自由度 0）", await ev(() => window.__app.editor.result.status === "full" && window.__app.editor.result.dof === 0));
await shot("v0710-offset-edge");
// 同じ縁をもう一度クリックすると、前に写した作図線をそのまま使う（重ねて写さない）。寸法の数字を避けて、縁の 1/4 の所
await page.keyboard.press("o");
const q = await ev(() => window.__app.vp.worldToScreen([25, 8, 25]));
await page.mouse.move(q[0], q[1] - 1, { steps: 3 });
await page.mouse.click(q[0], q[1] - 1);
await wait(300);
{
  const v = await ev(() => [window.__app.editor.sk.entities.filter((e) => e.construction).length, window.__app.editor.selection.size, window.__app.editor.tool, window.__app.editor.step].join());
  check("同じ縁をもう一度：前の作図線を使う（増えない）", v.startsWith("6,6"), v);
}
await page.keyboard.press("Escape");
await wait(200);
// やめたら作図線も消える：穴の縁（円）をクリックして Esc
const hole = await ev(() => {
  const vp = window.__app.vp;
  const e = vp.modelEdges().find((e) => e.type === "CIRCLE" && e.circle?.r === 4 && Math.abs(e.mid[1] - 8) < 1e-6 && e.mid[2] > 0);
  return vp.worldToScreen(e.mid);
});
await page.keyboard.press("o");
await page.mouse.move(hole[0], hole[1], { steps: 3 });
await page.mouse.click(hole[0], hole[1]);
await wait(300);
{
  const v = await ev(() => [window.__app.editor.sk.entities.filter((e) => e.construction).length, window.__app.editor.selection.size, window.__app.editor.tool, window.__app.editor.step, document.querySelector(".snackbar")?.textContent].join());
  check("穴の縁をクリック：円が作図線になる", v.startsWith("7,1"), v);
}
await page.keyboard.press("Escape");
await wait(300);
check("Esc でやめると、写した作図線も消える", (await ev(() => window.__app.editor.sk.entities.filter((e) => e.construction).length)) === 6);

// ---------- ② Ctrl+C / Ctrl+V ----------
await page.keyboard.press("Escape");
await ev(() => {
  const ed = window.__app.editor;
  ed.setTool("select");
  ed.selection = new Set(ed.sk.entities.filter((e) => !e.construction).map((e) => e.id));
  ed.redraw();
});
await page.keyboard.press("Control+c");
await wait(300);
const srcWorld = await ev(() => {
  const ed = window.__app.editor;
  const pl = ed.feature.plane;
  const y = [pl.normal[1] * pl.xDir[2] - pl.normal[2] * pl.xDir[1], pl.normal[2] * pl.xDir[0] - pl.normal[0] * pl.xDir[2], pl.normal[0] * pl.xDir[1] - pl.normal[1] * pl.xDir[0]];
  const pts = ed.sk.entities.filter((e) => e.type === "line" && !e.construction).flatMap((e) => [e.p1, e.p2]).map((id) => ed.sk.points.find((p) => p.id === id));
  const w = pts.map((p) => [pl.origin[0] + p.x * pl.xDir[0] + p.y * y[0], pl.origin[2] + p.x * pl.xDir[2] + p.y * y[2]]);
  return { minX: Math.min(...w.map((q) => q[0])), maxX: Math.max(...w.map((q) => q[0])), minZ: Math.min(...w.map((q) => q[1])), maxZ: Math.max(...w.map((q) => q[1])) };
});
const srcId = await ev(() => window.__app.editor.feature.id);
await page.click('[data-cmd="finish-sketch"]');
await idle();
// 平面（上）＝ XZ（Y = 0、上面と平行）にスケッチして貼り付け
await page.locator(".tree-item.ref", { hasText: "平面（上）" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1500);
await page.keyboard.press("Control+v");
await idle();
const pasted = await ev(() => {
  const ed = window.__app.editor;
  const pl = ed.feature.plane;
  const y = [pl.normal[1] * pl.xDir[2] - pl.normal[2] * pl.xDir[1], pl.normal[2] * pl.xDir[0] - pl.normal[0] * pl.xDir[2], pl.normal[0] * pl.xDir[1] - pl.normal[1] * pl.xDir[0]];
  const pts = ed.sk.entities.filter((e) => e.type === "line").flatMap((e) => [e.p1, e.p2]).map((id) => ed.sk.points.find((p) => p.id === id));
  const w = pts.map((p) => [pl.origin[0] + p.x * pl.xDir[0] + p.y * y[0], pl.origin[2] + p.x * pl.xDir[2] + p.y * y[2]]);
  return { n: ed.sk.entities.length, sel: ed.selection.size, minX: Math.min(...w.map((q) => q[0])), maxX: Math.max(...w.map((q) => q[0])), minZ: Math.min(...w.map((q) => q[1])), maxZ: Math.max(...w.map((q) => q[1])) };
});
check("Ctrl+V で、別のスケッチ（平行な面）に 6 個貼り付けて選ぶ", pasted.n === 6 && pasted.sel === 6, JSON.stringify(pasted));
check("真上から投影：3D で同じ位置（X・Z が元と同じ）", ["minX", "maxX", "minZ", "maxZ"].every((k) => Math.abs(pasted[k] - srcWorld[k]) < 1e-3), JSON.stringify({ srcWorld, pasted }));
await shot("v0710-paste");
await page.keyboard.press("Control+z");
await idle();
check("Ctrl+Z で貼り付けを戻せる", (await ev(() => window.__app.editor.sk.entities.length)) === 0);
await page.click('[data-cmd="finish-sketch"]');
await idle();

// ---------- ③ スケッチを別の面へコピー・投影（ツリーのメニュー） ----------
// 穴のスケッチ（スケッチ3、XZ 平面の ⌀8 × 2）を、上面へ投影する
const before = await ev(() => window.__store.doc.features.length);
await ev((face) => {
  const app = window.__app;
  const s3 = window.__store.doc.features.find((f) => f.name === "スケッチ3");
  app.sketchTransferDialog(s3, { label: "モデルの面", origin: face.center, xDir: [1, 0, 0], normal: face.normal });
}, top.face);
await wait(300);
check("写し方を選ぶ画面が出る", await page.locator(".dialog", { hasText: "スケッチを別の面へ" }).isVisible());
await page.locator(".dialog .btn.filled", { hasText: "作る" }).click();
await idle();
const t1 = await ev(() => {
  const d = window.__store.doc;
  const nf = d.features.at(-1);
  const P = (id) => nf.sketch.points.find((p) => p.id === id);
  const toW = (p) => [nf.plane.origin[0] + p.x * nf.plane.xDir[0], nf.plane.origin[1], nf.plane.origin[2] + p.y * (nf.plane.normal[0] * nf.plane.xDir[1] - nf.plane.normal[1] * nf.plane.xDir[0]) * -1];
  const circles = nf.sketch.entities.filter((e) => e.type === "circle");
  return { n: d.features.length, type: nf.type, y: nf.plane.origin[1], circles: circles.map((c) => ({ r: c.r, x: P(c.c).x })), dims: nf.sketch.constraints.filter((c) => c.type === "diameter").length };
});
check("新しいスケッチができる（Y = 8 の面に、⌀8 の円 2 つ、直径の寸法も）", t1.n === before + 1 && t1.type === "sketch" && Math.abs(t1.y - 8) < 1e-6 && t1.circles.length === 2 && t1.circles.every((c) => c.r === 4 && Math.abs(c.x - 20) < 1e-6) && t1.dims === 1, JSON.stringify(t1));
// 直角の面（正面 XY）には投影できない
const msg = await ev(() => {
  const s3 = window.__store.doc.features.find((f) => f.name === "スケッチ3");
  const n = window.__store.doc.features.length;
  window.__app.transferSketchTo(s3, { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, "project");
  return window.__store.doc.features.length === n;
});
await wait(300);
check("直角の面には投影しない（知らせる）", msg && (await page.locator(".snackbar.warn", { hasText: "直角" }).isVisible()));
// 同じ形で貼り付けなら、直角の面にも写せる
const same = await ev(() => {
  const s3 = window.__store.doc.features.find((f) => f.name === "スケッチ3");
  const nf = window.__app.transferSketchTo(s3, { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, "same");
  return nf ? { n: nf.sketch.entities.length, cons: nf.sketch.constraints.length, src: s3.sketch.constraints.length } : null;
});
check("「同じ形で貼り付け」なら、直角の面にも形と拘束のまま写せる", same && same.n === 2 && same.cons === same.src, JSON.stringify(same));
await idle();
await shot("v0710-transfer");

check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
