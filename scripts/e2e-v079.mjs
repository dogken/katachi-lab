// v0.7.9：3D 画面の床の方眼（常に表示。表示タブ・設定・プリセットで切り替え）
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
const floor = () => page.evaluate(() => { const v = window.__app.vp; return { shown: v.floorGridShown, n: v.floorGroup.children.length, step: v.floor.step }; });

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

const f0 = await floor();
check("起動しただけで、床の方眼が出ている", f0.shown && f0.n >= 2 && f0.step > 0, JSON.stringify(f0));
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

// 拡大すると目が細かくなる
await page.evaluate(() => { window.__app.vp.zoomBy(4); });
await wait(800);
const f1 = await floor();
check("拡大すると、目が細かくなる", f1.step > 0 && f1.step < f0.step, `${f0.step} → ${f1.step}`);
await page.evaluate(() => window.__app.vp.fit());
await wait(800);

// 表示タブで消す・出す
await page.click('[data-cmd="floor-grid"]');
await wait(300);
check("表示タブの「方眼」で消える", !(await floor()).shown);
check("設定に覚える", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-prefs")).display.grid === false));
await page.click('[data-cmd="floor-grid"]');
await wait(300);
check("もう一度押すと出る", (await floor()).shown);

// スケッチ中は床の方眼を隠し、スケッチの方眼を出す
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
const s = await page.evaluate(() => ({ floor: window.__app.vp.floorGridShown, sketch: window.__app.editor.gridGroup.children.length }));
check("スケッチ中は床の方眼を隠す（スケッチの方眼だけ）", !s.floor && s.sketch > 0, JSON.stringify(s));
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
check("スケッチを終えると、床の方眼が戻る", (await floor()).shown);

// プリセット「すっきり」で消える
await page.evaluate(() => window.__app.setDisplay({ planes: false, axes: false, grid: false, timeline: false }));
await wait(300);
check("setDisplay({grid:false}) で消える", !(await floor()).shown);
await page.evaluate(() => window.__app.setDisplay({ grid: true }));
await wait(300);
check("setDisplay({grid:true}) で出る", (await floor()).shown);

check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
