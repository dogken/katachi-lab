// 穴ウィザード：面をクリックして穴を置く／種類・サイズの切り替え／スケッチの点を使う
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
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
const clickWorld = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.vp.worldToScreen(p), p);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(80);
  await page.mouse.click(x, y);
  await wait(400);
};
const vol = () => page.evaluate(() => window.__app.volume);
const draft = () => page.evaluate(() => window.__app.cmd?.draft);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
await page.evaluate(() => window.__app.vp.setView("top"));
await wait(800);
const v0 = await vol();

await page.keyboard.press("h");
await wait(600);
check("H キーで穴ウィザード", (await page.evaluate(() => window.__app.cmd?.kind)) === "hole");
// ベース上面（y=8）の2か所をクリック
await clickWorld([0, 8, 0]);
await clickWorld([10, 8, -15]);
await wait(1500);
let d = await draft();
check("面のクリックで穴が2つ", d.points.length === 2 && Math.abs(d.plane.origin[1] - 8) < 1e-6, JSON.stringify(d.points));
const v1 = await vol();
const exp1 = 2 * Math.PI * 3.3 ** 2 * 8; // M6 通し穴 ⌀6.6 貫通
check("プレビュー：M6 通し穴×2の体積だけ減る", Math.abs(v0 - v1 - exp1) < 1, `${(v0 - v1).toFixed(2)} vs ${exp1.toFixed(2)}`);

// 種類をザグリに、サイズを M4 に
await page.locator(".prop .segmented button", { hasText: "ザグリ" }).click();
await wait(300);
await page.locator(".prop select").first().selectOption("M4");
await wait(1500);
d = await draft();
check("M4 ザグリ：寸法が規格値に", d.kind === "counterbore" && d.diameter === 4.5 && d.cbDiameter === 8 && d.cbDepth === 4.4, JSON.stringify([d.diameter, d.cbDiameter, d.cbDepth]));
check("注記の表示", (await page.locator("[data-callout]").textContent()).includes("M4 ザグリ"), await page.locator("[data-callout]").textContent());
// 置いた穴の中（ザグリの底）をクリックで取り消し
await clickWorld([13, 8 - 4.4, -15]);
await wait(1200);
d = await draft();
check("穴の中をクリックで取り消し", d.points.length === 1);
// 座標を数値で直す
await page.locator('.hole-pt input[aria-label="X"]').fill("-12");
await page.locator('.hole-pt input[aria-label="X"]').press("Tab");
await wait(1200);
d = await draft();
check("X 座標を数値で入力", d.points[0][0] === -12, JSON.stringify(d.points));
await page.click(".prop .btn.filled");
await wait(1800);
const st = await page.evaluate(() => [...window.__app.lastStatus.values()]);
const hole = await page.evaluate(() => window.__store.doc.features.find((f) => f.type === "hole"));
check("確定するとツリーに入り、エラーなし", !!hole && st.every((s) => s.ok));
const v2 = await vol();
const exp2 = Math.PI * 2.25 ** 2 * (8 - 4.4) + Math.PI * 4 ** 2 * 4.4;
check("確定後の体積（M4 ザグリ×1）", Math.abs(v0 - v2 - exp2) < 1, `${(v0 - v2).toFixed(2)} vs ${exp2.toFixed(2)}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/62-hole.png" });

// 編集：タップ穴・止まり穴へ
await page.locator(".tree-item", { hasText: "穴ウィザード" }).dblclick();
await wait(800);
await page.locator(".prop .segmented button", { hasText: "タップ" }).click();
await wait(300);
await page.locator(".prop .switch-row", { hasText: "貫通" }).click();
await wait(300);
await page.locator('.prop input[aria-label="ねじ深さ"]').fill("5");
await page.locator('.prop input[aria-label="ねじ深さ"]').press("Enter");
await wait(1800);
d = await page.evaluate(() => window.__store.doc.features.find((f) => f.type === "hole"));
check("編集：M4 タップ・深さ5に変更", d.kind === "tapped" && d.diameter === 3.3 && !d.through && d.depth === 5, JSON.stringify([d.kind, d.diameter, d.through, d.depth]));

// スケッチの点を使う：上面にスケッチ → 円を2つ → 穴ウィザードで「スケッチの点」
await page.evaluate(() => window.__app.vp.setView("top"));
await wait(800);
await clickWorld([0, 8, 5]);
await page.keyboard.press("s");
await wait(1200);
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(150);
};
await page.keyboard.press("c");
await clickSk(-10, -8);
await clickSk(-8, -8);
await clickSk(5, -8);
await clickSk(7, -8);
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Enter");
await wait(1500);
const vBefore = await vol();
await page.keyboard.press("h");
await wait(600);
await page.locator(".prop .segmented button", { hasText: "スケッチの点" }).click();
await wait(1800);
d = await draft();
check("スケッチの点モード", !!d.sketchId && !d.points?.length || !!d.sketchId);
await page.click(".prop .btn.filled");
await wait(1800);
const st2 = await page.evaluate(() => [...window.__app.lastStatus.values()]);
const v3 = await vol();
const exp3 = 2 * Math.PI * 3.3 ** 2 * 8;
check("スケッチの円の中心に M6 通し穴×2", st2.every((s) => s.ok) && Math.abs(vBefore - v3 - exp3) < 1, `${(vBefore - v3).toFixed(2)} vs ${exp3.toFixed(2)} ${JSON.stringify(st2.filter((s) => !s.ok))}`);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
