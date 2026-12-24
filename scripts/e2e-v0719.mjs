// v0.7.19：参照平面の上のスケッチが、参照平面の距離を変えるとついてくる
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
const sketchZ = () => page.evaluate(() => window.__store.doc.features.find((f) => f.id === "s1").plane.origin[2]);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "off");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 前の版で保存したファイル：参照平面（XY から 10 mm）の上にスケッチがあり、planeRef はない
const base = { label: "正面（XY平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const plane = { label: "参照平面1", origin: [0, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] };
const sketch = {
  points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: -10, y: -5 }, { id: "b", x: 10, y: -5 }, { id: "c", x: 10, y: 5 }, { id: "d", x: -10, y: 5 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }],
  constraints: [],
};
await page.evaluate(
  ([base, plane, sketch]) =>
    window.__store.load({
      version: 1,
      name: "参照平面の上",
      features: [
        { id: "rp1", type: "refplane", name: "参照平面1", base, offset: 10 },
        { id: "s1", type: "sketch", name: "スケッチ1", plane, sketch },
        { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
      ],
    }),
  [base, plane, sketch],
);
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
check("前の版のファイルを開くと、スケッチが参照平面につながる", await page.evaluate(() => window.__store.doc.features[1].planeRef === "rp1"));

// パラメータの表で、参照平面の距離を 10 → 30 に
await page.click('[data-cmd="equations"]');
await wait(400);
await page.locator('[data-pexpr="rp1.offset"]').fill("30");
await page.locator('[data-pexpr="rp1.offset"]').dispatchEvent("change");
await wait(150);
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1500);
check("参照平面の距離を 30 にすると、スケッチの平面も z = 30 へ", (await sketchZ()) === 30, String(await sketchZ()));
const faceZ = await page.evaluate(async () => {
  const r = await window.__app.kernel.build(window.__store.doc);
  return Math.min(...r.mesh.faces.map((f) => f.center[2]));
});
check("押し出した形も、z = 30 から", Math.abs(faceZ - 30) < 1e-6, String(faceZ));
await page.screenshot({ path: "screenshots/v0719-moved.png" });
await page.keyboard.press("Control+z");
await wait(1200);
check("元に戻すと、スケッチも z = 10 に戻る", (await sketchZ()) === 10, String(await sketchZ()));

// 参照平面の上に新しくスケッチを始めると、その参照平面を覚える
await page.evaluate(async () => {
  const { refPlaneDef } = await import("/src/kernel/refplane.ts");
  const rp = window.__store.doc.features[0];
  window.__app.startSketch(refPlaneDef(rp));
});
await wait(800);
const made = await page.evaluate(() => window.__store.doc.features.filter((f) => f.type === "sketch").map((f) => ({ name: f.name, ref: f.planeRef ?? null })));
check("参照平面の上に始めたスケッチは、その参照平面を覚える", made.length === 2 && made[1].ref === "rp1", JSON.stringify(made));
// 正面に始めたスケッチは、参照平面につながない
await page.evaluate(() => window.__app.exitSketch(true));
await wait(800);
await page.evaluate(async () => {
  const { STD_PLANES } = await import("/src/sketch/ops.ts");
  window.__app.startSketch(STD_PLANES.XY);
});
await wait(800);
const made2 = await page.evaluate(() => window.__store.doc.features.filter((f) => f.type === "sketch").map((f) => f.planeRef ?? null));
check("基準面に始めたスケッチは、参照平面につながない", made2[made2.length - 1] === null, JSON.stringify(made2));
await page.evaluate(() => window.__app.exitSketch(true));
await wait(500);

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
