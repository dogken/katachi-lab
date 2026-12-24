// 図面：詳細寸法・断面図・詳細図
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: "ja-JP" });
autoReveal(page);
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`[console] ${m.text()}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const texts = () => page.locator(".sheet-holder svg text").allTextContents();

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
await page.evaluate(() => window.__app.openDrawing());
await page.waitForSelector(".drawing-overlay svg");
await wait(500);

// ---------- 詳細寸法 ----------
let t = await texts();
check("詳細寸法：穴の径「2×⌀8」", (await page.locator('[data-callout="2×⌀8"]').count()) === 1);
check("詳細寸法：穴の位置（左端から 60、手前から 13・37）", ["60", "13", "37"].every((x) => t.includes(x)), t.filter((x) => /^\d/.test(x)).join(" "));
check("詳細寸法：ベースの厚み・壁の厚み（8）", t.filter((x) => x === "8").length >= 2);
check("中心線：穴の十字と、横から見た中心線", (await page.locator(".sheet-holder svg [data-axis]").count()) >= 1);
await page.locator('[data-opt="detailDims"]').click();
await wait(200);
check("詳細寸法をオフにすると消える（外形寸法は残る）", (await page.locator('[data-callout]').count()) === 0 && (await texts()).includes("80"));
await page.locator('[data-opt="detailDims"]').click();
await wait(200);

// ---------- 断面図 ----------
await page.selectOption('select[aria-label="断面図"]', "正面図");
await page.waitForSelector('.sheet-holder [data-cutline="A"]', { timeout: 30000, state: "attached" });
await wait(300);
t = await texts();
check("断面 A-A：正面図が断面に（名前・ハッチング・切断線）", t.includes("断面 A-A") && (await page.locator('.sheet-holder svg path[fill^="url(#hatch"]').count()) === 1 && (await page.locator('.sheet-holder [data-cutline="A"]').count()) === 1);
// 穴の位置で切る
await page.locator('input[aria-label="切る位置"]').fill("26");
await page.locator('input[aria-label="切る位置"]').dispatchEvent("change");
await wait(3000);
const hatchD = await page.locator('.sheet-holder svg path[fill^="url(#hatch"]').getAttribute("d");
check("断面 A-A：穴の位置で切ると、切り口が 2 つに分かれる", (hatchD.match(/M /g) ?? []).length === 2, hatchD.slice(0, 60));
await page.screenshot({ path: "screenshots/82-drawing-section.png" });
await page.selectOption('select[aria-label="断面図"]', "右側面図");
await page.waitForSelector('.sheet-holder [data-cutline="B"]', { timeout: 30000, state: "attached" });
check("断面 B-B：右側面図が断面に、切断線は正面図", (await texts()).includes("断面 B-B"));
await page.selectOption('select[aria-label="断面図"]', "");
await wait(2500);
check("断面なしに戻す", (await page.locator(".sheet-holder [data-cutline]").count()) === 0 && (await texts()).includes("正面図"));

// ---------- 詳細図 ----------
await page.locator('[data-opt="detail"]').click();
await wait(200);
check("詳細図：クリック待ち（十字カーソル）", (await page.locator(".sheet-holder.placing").count()) === 1);
// 平面図の右上の丸い角あたりをクリック
const pt = await page.evaluate(() => {
  const svg = document.querySelector(".sheet-holder svg");
  const hit = svg.querySelector('[data-view="平面図"]');
  const r = hit.getBoundingClientRect();
  return [r.right - r.width * 0.08, r.top + r.height * 0.12];
});
await page.mouse.click(pt[0], pt[1]);
await wait(500);
check("詳細図：丸い囲みと「詳細 C」の拡大図", (await page.locator(".sheet-holder [data-detail-circle]").count()) === 1 && (await page.locator(".sheet-holder [data-detail-label]").count()) === 1, (await page.locator(".sheet-holder [data-detail-label]").textContent()) ?? "");
const label = await page.locator(".sheet-holder [data-detail-label]").textContent();
check("詳細図：尺度は元より大きい（2:1 以上）", /（(\d+(\.\d+)?):1）/.test(label) && Number(label.match(/（(\d+(\.\d+)?):1）/)[1]) >= 2, label);
await page.screenshot({ path: "screenshots/83-drawing-detail.png" });
await page.locator('[data-opt="detail"]').click();
await wait(200);
check("詳細図を消す", (await page.locator(".sheet-holder [data-detail-circle]").count()) === 0);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
