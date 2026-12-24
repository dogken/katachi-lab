// 30 秒版で足した場面（図面・用語対応表）だけを撮る → cap/h*.png, cap/g1*.png
// 実行：プロジェクト直下で  node branding-proposals/promo/video/capture-extra.mjs   （事前に npm run dev）
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const url = process.env.URL ?? "http://localhost:5173/";
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const out = path.join(here, "cap");
fs.mkdirSync(out, { recursive: true });
const W = 1920, H = 1080;

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: "ja-JP", deviceScaleFactor: 1 });
await ctx.addInitScript(() => {
  addEventListener("DOMContentLoaded", () => {
    const c = document.createElement("div");
    c.id = "__cursor";
    c.style.cssText = "position:fixed;z-index:99999;width:26px;height:26px;pointer-events:none;left:-100px;top:-100px;transform:translate(-3px,-2px)";
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M4 2 L4 20 L8.6 15.6 L12 23 L15.2 21.6 L11.8 14.4 L18 14 Z" fill="#fff" stroke="#00382F" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.body.appendChild(c);
    addEventListener("mousemove", (e) => { c.style.left = e.clientX + "px"; c.style.top = e.clientY + "px"; });
  });
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
const wait = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: path.join(out, `${name}.png`) }); console.log("shot", name); };
const hideCursor = () => page.evaluate(() => { const c = document.getElementById("__cursor"); if (c) c.style.left = "-100px"; });

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(3000);

// ---------- H. 3D → 図面 → 断面 A-A → 詳細図 ----------
await hideCursor();
await shot("h00-model");
await page.evaluate(() => window.__app.openDrawing());
await page.waitForSelector(".drawing-overlay svg");
await wait(1500);
await shot("h01-drawing");
await page.selectOption('select[aria-label="断面図"]', "正面図");
await page.waitForSelector('.sheet-holder [data-cutline="A"]', { timeout: 30000, state: "attached" });
await page.locator('input[aria-label="切る位置"]').fill("26");
await page.locator('input[aria-label="切る位置"]').dispatchEvent("change");
await wait(3000);
await shot("h02-section");
await page.locator('[data-opt="detail"]').click();
await wait(200);
const pt = await page.evaluate(() => {
  const r = document.querySelector('.sheet-holder svg [data-view="平面図"]').getBoundingClientRect();
  return [r.right - r.width * 0.08, r.top + r.height * 0.12];
});
await page.mouse.move(pt[0] - 120, pt[1] + 80);
await page.mouse.move(pt[0], pt[1], { steps: 8 });
await wait(150);
await shot("h03-detail-aim");
await page.mouse.click(pt[0], pt[1]);
await wait(800);
await hideCursor();
await shot("h04-detail");
await page.keyboard.press("Escape");
await wait(300);
if (await page.locator(".drawing-overlay").count()) await page.locator(".drawing-overlay button").first().click();
await wait(800);

// ---------- G. 用語対応表（全体 → 検索） ----------
if (!(await page.locator(".learn").isVisible().catch(() => false))) await page.locator("button", { hasText: "学習パネル" }).first().click();
await wait(400);
await page.locator(".learn .tab", { hasText: "用語辞典" }).click();
await wait(200);
await page.click('[data-gview="map"]');
await wait(500);
await hideCursor();
await shot("g10-map-all");
const box = await page.locator('input[aria-label="対応表の検索"]').boundingBox();
await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 6 });
await page.mouse.click(box.x + 60, box.y + box.height / 2);
const word = "押し出し";
for (let i = 1; i <= word.length; i++) { await page.locator('input[aria-label="対応表の検索"]').fill(word.slice(0, i)); await wait(300); if (i === 1) await hideCursor(); await shot(`g11-map-search-${i}`); }

console.log(errors.length ? errors.join("\n") : "no page errors");
await browser.close();
