// v0.7.6：押し出し（カット）で、スケッチの「領域」を自分で選ぶ（四角とオフセットの四角 → 内側だけをくりぬく）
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
const vol = () => page.evaluate(() => window.__app.volume ?? 0);
/** スケッチ平面（上の面 z = 20）の点の画面の位置 */
const scr = (x, y) => page.evaluate(([x, y]) => window.__app.vp.worldToScreen([x, y, 20]), [x, y]);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
const rect = (id, x0, y0, x1, y1) => ({
  points: [{ id: `${id}a`, x: x0, y: y0 }, { id: `${id}b`, x: x1, y: y0 }, { id: `${id}c`, x: x1, y: y1 }, { id: `${id}d`, x: x0, y: y1 }],
  entities: [{ id: `${id}1`, type: "line", p1: `${id}a`, p2: `${id}b` }, { id: `${id}2`, type: "line", p1: `${id}b`, p2: `${id}c` }, { id: `${id}3`, type: "line", p1: `${id}c`, p2: `${id}d` }, { id: `${id}4`, type: "line", p1: `${id}d`, p2: `${id}a` }],
});
const base = rect("r", 0, 0, 60, 40);
// 上の面（z = 20）に、面の縁と同じ四角と、5 mm 内側の四角（フィードバックと同じ）
const outer = rect("o", 0, 0, 60, 40), inner = rect("i", 5, 5, 55, 35);
const top = { points: [...outer.points, ...inner.points], entities: [...outer.entities, ...inner.entities], constraints: [] };
const top0 = { label: "上の面", origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] };
await page.evaluate(([base, top, top0]) => window.__store.load({ version: 1, name: "くりぬき", features: [
  { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: { ...base, constraints: [] } },
  { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 20, direction: "normal", op: "new" },
  { id: "s2", type: "sketch", name: "スケッチ2", plane: top0, sketch: top },
] }), [base, top, top0]);
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(500);
const v0 = await vol();
check("はじめ：60 × 40 × 20 の箱", Math.abs(v0 - 48000) < 1);

// 押し出しカット（スケッチ2）
await page.locator(".tree-item", { hasText: "スケッチ2" }).click();
await page.click('[data-cmd="extrude-cut"]');
await wait(1500);
check("「領域」の欄：自動で 1 個（全部で 2 個）", (await page.locator('[data-field="regions"]').innerText()).includes("自動：1 / 2 個"), await page.locator('[data-field="regions"]').innerText());
await page.waitForFunction(() => window.__app.previewVolume !== undefined || true);
await page.screenshot({ path: "screenshots/v076-01-auto.png" });
// 枠（自動）をクリックで外し、内側をクリックで選ぶ
let [x, y] = await scr(2.5, 20);
await page.mouse.move(x, y);
await page.mouse.click(x, y);
await wait(400);
check("枠をクリック → 外れて 0 個", (await page.locator('[data-field="regions"]').innerText()).includes("選択：0 / 2 個"), await page.locator('[data-field="regions"]').innerText());
[x, y] = await scr(30, 20);
await page.mouse.move(x, y);
await page.mouse.click(x, y);
await wait(800);
check("内側をクリック → 1 個の領域を選択", (await page.locator('[data-field="regions"]').innerText()).includes("選択：1 / 2 個"));
await page.screenshot({ path: "screenshots/v076-02-inner.png" });
await page.locator('.prop [data-field="distance"] input').fill("15");
await page.locator('.prop [data-field="distance"] input').press("Enter");
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v0, { timeout: 30000 }).catch(() => {});
await wait(600);
const v1 = await vol();
check("内側（50 × 30）だけを 15 mm くりぬく：48000 − 22500 = 25500", Math.abs(v1 - 25500) < 1, String(v1));
const f = await page.evaluate(() => window.__store.doc.features.find((x) => x.type === "extrude" && x.op === "cut"));
check("押し出しカットに、選んだ領域が記録される", Array.isArray(f.regions) && f.regions.length === 1, JSON.stringify(f.regions));
await page.screenshot({ path: "screenshots/v076-03-result.png" });

// 編集して「自動に戻す」→ 枠を削る
await page.locator(".tree-item", { hasText: "押し出しカット1" }).dblclick();
await wait(1000);
await page.click('[data-region="auto"]');
await wait(300);
await page.click(".prop .btn.filled");
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v1, { timeout: 30000 }).catch(() => {});
await wait(500);
const v2 = await vol();
check("「自動に戻す」：枠（60×40−50×30 = 900）を 15 mm 削る", Math.abs(v2 - (48000 - 900 * 15)) < 1, String(v2));

// 領域が 1 つだけのスケッチでは、欄を出さない
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(600);
check("領域が 1 つだけのスケッチでは「領域」の欄を出さない", (await page.locator('[data-field="regions"]').count()) === 0);
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
