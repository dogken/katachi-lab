// v0.7.10：①押し出しの「面まで」 ②エンティティ変換で面の縁をまとめて ③スケッチの移動・回転（数字で）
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
const faceAt = (pred) =>
  ev((src) => {
    const vp = window.__app.vp;
    const ok = new Function("f", `return (${src})(f)`);
    const f = vp.faceMeshes.map((m) => m.userData.face).filter((f) => f && ok(f)).sort((a, b) => b.area - a.area)[0];
    const s = vp.faceSamples().find((x) => x.faceId === f.id);
    return { at: vp.worldToScreen(s.p), face: f };
  }, pred.toString());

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
const vol0 = await ev(() => window.__app.volume);

// ---------- ① 面まで ----------
// 板の上面（Y = 8）に円（⌀6）を描いて、壁の上面（Y = 48）まで押し出す
const top = await faceAt((f) => f.normal && f.normal[1] > 0.99 && Math.abs(f.center[1] - 8) < 0.01);
await page.mouse.click(top.at[0], top.at[1]);
await wait(300);
await page.click('[data-cmd="sketch"]');
await wait(1500);
await ev(() => {
  // 円をスケッチの座標で直接描く（中心は板の上で、穴から離れた所）
  const ed = window.__app.editor;
  const pl = ed.feature.plane;
  const loc = (w) => {
    const y = [pl.normal[1] * pl.xDir[2] - pl.normal[2] * pl.xDir[1], pl.normal[2] * pl.xDir[0] - pl.normal[0] * pl.xDir[2], pl.normal[0] * pl.xDir[1] - pl.normal[1] * pl.xDir[0]];
    const d = [w[0] - pl.origin[0], w[1] - pl.origin[1], w[2] - pl.origin[2]];
    return [d[0] * pl.xDir[0] + d[1] * pl.xDir[1] + d[2] * pl.xDir[2], d[0] * y[0] + d[1] * y[1] + d[2] * y[2]];
  };
  const [cx, cy] = loc([0, 8, 0]);
  const sk = structuredClone(ed.sk);
  const c = { id: "pc1", x: cx, y: cy };
  sk.points.push(c);
  sk.entities.push({ id: "ec1", type: "circle", c: "pc1", r: 3 });
  window.__store.commit("円", (d) => (d.features.find((f) => f.id === ed.feature.id).sketch = sk));
});
await idle();
await page.click('[data-cmd="finish-sketch"]');
await idle();
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.locator(".prop .segmented button", { hasText: "面まで" }).click();
await wait(300);
check("「面まで」を選ぶと、止める面を選ぶ欄が出る", await page.locator('[data-sel="upto"].active').isVisible());
const wallTop = await faceAt((f) => f.normal && f.normal[1] > 0.99 && Math.abs(f.center[1] - 48) < 0.01);
await page.mouse.click(wallTop.at[0], wallTop.at[1]);
await idle();
check("面をクリックすると、止める面が入る", await ev(() => !!window.__app.cmd?.draft.upTo?.face));
await shot("v0710b-upto");
await page.click(".prop-actions .btn.filled");
await idle();
const vol1 = await ev(() => window.__app.volume);
const cyl = Math.PI * 9 * 40;
check("壁の上面（Y = 48）まで伸びる：円柱 ⌀6 × 40 mm ぶん体積が増える", Math.abs(vol1 - vol0 - cyl) < 2, `${(vol1 - vol0).toFixed(1)} ≈ ${cyl.toFixed(1)}`);
// 壁を 50 mm に高くすると、柱も付いていく
await ev(() => {
  window.__store.commit("壁の高さ", (d) => {
    const s2 = d.features.find((f) => f.name === "スケッチ2");
    const k = s2.sketch.constraints.find((c) => c.type === "distance" && c.value === 48);
    k.value = 50;
    // 寸法を変えたときと同じように、形も合わせる（上の 2 つの点を Y = 50 に）
    for (const p of s2.sketch.points) if (Math.abs(p.y - 48) < 1e-6) p.y = 50;
  });
});
await idle();
const vol2 = await ev(() => window.__app.volume);
const wallAdd = 8 * 50 * 2; // 壁（8 × 50）が 2 mm 高くなるぶん
check("壁を 2 mm 高くすると、柱も 2 mm 伸びる（面に付いていく）", Math.abs(vol2 - vol1 - wallAdd - Math.PI * 9 * 2) < 2, `${(vol2 - vol1).toFixed(1)} ≈ ${(wallAdd + Math.PI * 9 * 2).toFixed(1)}`);
await page.keyboard.press("Control+z");
await idle();
// 斜めの面まで（カーネルで直接）：円柱は、真ん中の高さ × 断面積
const slanted = await ev(async () => {
  const doc = structuredClone(window.__store.doc);
  const ex = doc.features.at(-1);
  const n = [0, Math.SQRT1_2, Math.SQRT1_2];
  ex.upTo = { plane: { label: "", origin: [0, 30, 0], xDir: [1, 0, 0], normal: n } };
  const base = await window.__app.kernel.build({ ...doc, features: doc.features.slice(0, -1) });
  const r = await window.__app.kernel.build(doc);
  return { d: r.volume - base.volume, ok: r.status.at(-1).ok, msg: r.status.at(-1).message };
});
check("斜めの面まで：面に沿って切り落とす（体積 ≈ 断面積 × 真ん中の高さ 22 mm）", slanted.ok && Math.abs(slanted.d - Math.PI * 9 * 22) < 3, JSON.stringify(slanted));
const perp = await ev(async () => {
  const doc = structuredClone(window.__store.doc);
  doc.features.at(-1).upTo = { plane: { label: "", origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] } };
  const r = await window.__app.kernel.build(doc);
  return r.status.at(-1);
});
check("直角の面までは押し出せない（分かるエラー）", !perp.ok && /直角/.test(perp.message ?? ""), perp.message);

// ---------- ② エンティティ変換で面 ----------
await page.locator(".tree-item.ref", { hasText: "平面（上）" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1500);
await page.click('[data-tool="convert"], [data-cmd="tool-convert"]').catch(async () => {
  await ev(() => window.__app.editor.setTool("convert"));
});
await ev(() => window.__app.editor.setTool("convert"));
await wait(200);
// 板の上面の、穴から離れた所をクリック
const p0 = await ev(() => window.__app.vp.worldToScreen([-10, 8, 15]));
await page.mouse.move(p0[0], p0[1], { steps: 3 });
await wait(200);
check("面の上で、面が強調される", await ev(() => window.__app.vp.hovered?.kind === "face"));
await page.mouse.click(p0[0], p0[1]);
await idle();
const cv = await ev(() => {
  const s = window.__app.editor.sk;
  return { n: s.entities.length, circles: s.entities.filter((e) => e.type === "circle").length, arcs: s.entities.filter((e) => e.type === "arc").length, lines: s.entities.filter((e) => e.type === "line").length };
});
// 円は 3 つ：穴 2 つ（⌀8）と、①で立てた柱の根元（⌀6）
check("面をクリック：縁を一周（線 4・角の丸み 2）と、穴と柱の縁（円 3）をまとめて写す", cv.lines === 4 && cv.arcs === 2 && cv.circles === 3, JSON.stringify(cv));
await shot("v0710b-convert-face");

// ---------- ③ 移動・回転 ----------
await page.keyboard.press("Escape");
await ev(() => {
  const ed = window.__app.editor;
  ed.setTool("select");
  ed.selection = new Set(ed.sk.entities.filter((e) => e.type === "circle" && e.r === 4).map((e) => e.id));
  ed.redraw();
  ed.onChange();
});
await wait(300);
const before = await ev(() => window.__app.editor.sk.entities.filter((e) => e.type === "circle" && e.r === 4).map((e) => window.__app.editor.sk.points.find((p) => p.id === e.c)).map((p) => [p.x, p.y]));
await page.click('[data-cmd="sk-move"]');
await wait(300);
await page.fill('[data-field="move-dx"] input', "5");
await page.fill('[data-field="move-dy"] input', "-2");
await page.locator(".dialog .btn.filled", { hasText: "動かす" }).click();
await idle();
const after = await ev(() => {
  const ed = window.__app.editor;
  const cs = ed.sk.entities.filter((e) => e.type === "circle" && e.r === 4);
  return { pts: cs.map((e) => ed.sk.points.find((p) => p.id === e.c)).map((p) => [p.x, p.y]), fix: ed.sk.constraints.filter((k) => k.type === "fix" && cs.some((e) => e.id === k.refs[0] || e.c === k.refs[0])).length, sel: ed.selection.size };
});
check("移動：円 2 つが X に 5、Y に −2 動く", after.pts.every((p, i) => Math.abs(p[0] - before[i][0] - 5) < 1e-6 && Math.abs(p[1] - before[i][1] + 2) < 1e-6), JSON.stringify({ before, after: after.pts }));
check("動かした円の「固定」は外れる（動かせるように）", after.fix === 0 && after.sel === 2, JSON.stringify(after));
// コピーして 90° 回す（選んだ形の中心のまわり）
await page.click('[data-cmd="sk-move"]');
await wait(300);
await page.fill('[data-field="move-angle"] input', "90");
await page.locator(".dialog .switch-row", { hasText: "元を残す" }).click();
await page.locator(".dialog .btn.filled", { hasText: "動かす" }).click();
await idle();
const rot = await ev(() => {
  const ed = window.__app.editor;
  const cs = ed.sk.entities.filter((e) => e.type === "circle" && e.r === 4).map((e) => ed.sk.points.find((p) => p.id === e.c));
  return { n: cs.length, pts: cs.map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]) };
});
// 2 つの円は縦に並んでいる（X が同じ）→ 90° 回すと、横に並ぶ（Y が同じ）
check("元を残して 90° 回す：円が 4 つになり、新しい 2 つは横に並ぶ", rot.n === 4 && Math.abs(rot.pts[2][1] - rot.pts[3][1]) < 1e-6 && Math.abs(rot.pts[0][0] - rot.pts[1][0]) < 1e-6, JSON.stringify(rot));
await shot("v0710b-move");
await page.keyboard.press("Control+z");
await idle();
check("Ctrl+Z で戻せる", (await ev(() => window.__app.editor.sk.entities.filter((e) => e.type === "circle" && e.r === 4).length)) === 2);

check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
