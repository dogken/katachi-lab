// v0.6.1：スケッチの長さの寸法を、ふつうの CAD と同じ形（寸法補助線 2 本＋矢印つきの寸法線）で表示する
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
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
// 40×20 の四角（下の辺の長さ・右の辺の縦の距離）、斜めの線の長さ、点と線の距離
const sketch = {
  points: [
    { id: "o", x: 0, y: 0 }, { id: "a", x: 40, y: 0 }, { id: "b", x: 40, y: 20 }, { id: "c", x: 0, y: 20 },
    { id: "d", x: 60, y: 0 }, { id: "e", x: 80, y: 15 }, { id: "f", x: 20, y: 35 },
  ],
  entities: [
    { id: "l1", type: "line", p1: "o", p2: "a" }, { id: "l2", type: "line", p1: "a", p2: "b" }, { id: "l3", type: "line", p1: "b", p2: "c" }, { id: "l4", type: "line", p1: "c", p2: "o" },
    { id: "l5", type: "line", p1: "d", p2: "e", construction: true },
  ],
  constraints: [
    { id: "k1", type: "distance", refs: ["l1"], value: 40, labelPos: [20, -8] },
    { id: "k2", type: "vdistance", refs: ["a", "b"], value: 20, labelPos: [50, 10] },
    { id: "k3", type: "distance", refs: ["l5"], value: 25 },
    { id: "k4", type: "distance", refs: ["f", "l3"], value: 15, labelPos: [10, 27] },
  ],
};
await page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "寸法", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch }] }), [sketch, plane]);
await wait(800);
const featBefore = await page.evaluate(() => JSON.stringify(window.__store.doc.features[0].sketch.entities));
await page.evaluate(() => window.__app.enterSketch("s1"));
await wait(1200);

const g = await page.evaluate(() => {
  const ed = window.__app.editor;
  return ["k1", "k2", "k3", "k4"].map((id) => ed.linearDimGeom(ed.sk.constraints.find((c) => c.id === id)));
});
check("線の長さ：両端から測る（向きは線に沿う）", JSON.stringify(g[0]) === JSON.stringify({ p1: [0, 0], p2: [40, 0], u: [1, 0] }), JSON.stringify(g[0]));
check("縦の距離：向きは上下", JSON.stringify(g[1].u) === "[0,1]");
check("斜めの線：向きは線に沿う", Math.abs(g[2].u[0] - 0.8) < 1e-9 && Math.abs(g[2].u[1] - 0.6) < 1e-9, JSON.stringify(g[2].u));
check("点と線の距離：点から線へ下ろした垂線の足まで", JSON.stringify(g[3].p2) === "[20,20]", JSON.stringify(g[3]));
check("寸法の線は、スケッチのエンティティを増やさない", (await page.evaluate(() => JSON.stringify(window.__app.editor.sk.entities))) === featBefore);
await page.screenshot({ path: "screenshots/v061-01-dims.png" });
// 数字をドラッグ → 寸法線が平行に動く
{
  const lab = page.locator(".sk-dim", { hasText: /^40$/ });
  const b = await lab.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + i * 10);
  await page.mouse.up();
  await wait(500);
  const lp = await page.evaluate(() => window.__app.editor.sk.constraints.find((c) => c.id === "k1").labelPos);
  check("数字を下へドラッグすると、寸法の位置が下へ動く", lp[1] < -8 && Math.abs(lp[0] - 20) < 0.5, JSON.stringify(lp));
  await page.screenshot({ path: "screenshots/v061-02-dragged.png" });
}
// プロファイル（閉じた輪郭）は四角の 1 つだけ（寸法の線は入らない）
await page.click('[data-cmd="finish-sketch"]');
await wait(800);
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(500);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 20000 }).catch(() => {});
check("押し出しは 40×20 の四角だけ（寸法の線は形に関係しない）", Math.abs((await page.evaluate(() => window.__app.volume)) - 40 * 20 * 10) < 1, String(await page.evaluate(() => window.__app.volume)));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
