// 参照平面・リブ・抜き勾配を実際の操作で使う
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
const vol = () => page.evaluate(() => window.__app.volume);
const okAll = () => page.evaluate(() => [...window.__app.lastStatus.values()].every((s) => s.ok));
const badMsg = () => page.evaluate(() => JSON.stringify([...window.__app.lastStatus.values()].filter((s) => !s.ok)));
const clickWorld = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.vp.worldToScreen(p), p);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(80);
  await page.mouse.click(x, y);
  await wait(400);
};
const clickSk = async (x, y) => {
  const [px, py] = await page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(150);
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
const v0 = await vol();

// ---------- 参照平面 ----------
await page.click('[data-cmd="refplane"]');
await wait(500);
await page.locator('.prop input[aria-label="距離（オフセット）"]').fill("60");
await page.locator('.prop input[aria-label="距離（オフセット）"]').press("Tab");
await wait(600);
await page.click(".prop .btn.filled");
await wait(1200);
const rp = await page.evaluate(() => window.__store.doc.features.find((f) => f.type === "refplane"));
check("参照平面を作成（平面から 60）", !!rp && rp.offset === 60, JSON.stringify(rp?.base?.normal));
check("ビューに参照平面が表示", await page.evaluate((id) => window.__app.vp.planeMeshes.has(id), rp.id));
check("体積は変わらない", Math.abs((await vol()) - v0) < 1e-6);
// ツリーで選んで S → その平面にスケッチ
await page.locator(".tree-item", { hasText: rp.name }).click();
await wait(200);
await page.keyboard.press("s");
await wait(1200);
const skPlane = await page.evaluate(() => window.__app.mode === "sketch" && window.__app.editor.feature.plane);
check("参照平面にスケッチ開始", !!skPlane && Math.abs(skPlane.origin[1] - 60) < 1e-6, JSON.stringify(skPlane?.origin));
await page.keyboard.press("r");
await clickSk(-5, -5);
await clickSk(5, 5);
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Enter");
await wait(1200);
await page.keyboard.press("e");
await wait(600);
await page.click(".prop .btn.filled");
await wait(1800);
check("参照平面のスケッチから押し出し", (await okAll()) && Math.abs((await vol()) - v0 - 1000) < 0.01, `${((await vol()) - v0).toFixed(2)} ${await badMsg()}`);
await page.keyboard.press("Control+z");
await page.keyboard.press("Control+z");
await wait(1800);
// スケッチ編集のあとで Undo しても、ロールバック中にならない（以前の不具合）
check("Undo してもロールバック中にならない", (await page.evaluate(() => window.__store.rollback)) === null && (await page.locator(".rollback-bar").count()) === 0);

// ---------- リブ ----------
const v1 = await vol();
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1200);
await page.keyboard.press("l");
await clickSk(-32, 30);
await clickSk(0, 8);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Enter");
await wait(1200);
await page.click('[data-cmd="rib"]');
await wait(500);
await page.locator('.prop input[aria-label="厚み"]').fill("4");
await page.locator('.prop input[aria-label="厚み"]').press("Tab");
await wait(1500);
await page.click(".prop .btn.filled");
await wait(1800);
const ribExp = 0.5 * 32 * 22 * 4;
check("リブ：壁と底板の角に三角の補強", (await okAll()) && Math.abs((await vol()) - v1 - ribExp) < 1, `${((await vol()) - v1).toFixed(2)} vs ${ribExp} ${await badMsg()}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/64-rib.png" });

// ---------- 抜き勾配 ----------
const v2 = await vol();
await page.evaluate(() => window.__app.vp.setView("left"));
await wait(900);
await page.click('[data-cmd="draft"]');
await wait(600);
await clickWorld([-40, 30, 10]); // 壁の外側の面
await wait(1500);
const df = await page.evaluate(() => window.__app.cmd?.draft);
check("抜き勾配：面を選択", df?.faces.length === 1 && Math.abs(df.faces[0].normal[0] + 1) < 1e-6, JSON.stringify(df?.faces));
await page.click(".prop .btn.filled");
await wait(1800);
const dExp = 0.5 * 48 * 48 * Math.tan((3 * Math.PI) / 180) * 50;
check("抜き勾配：3° で体積が変わる", (await okAll()) && Math.abs(Math.abs((await vol()) - v2) - dExp) < 1, `${((await vol()) - v2).toFixed(2)} vs ±${dExp.toFixed(2)} ${await badMsg()}`);
await page.evaluate(() => window.__app.vp.setView("front"));
await wait(900);
await page.screenshot({ path: "screenshots/65-draft.png" });

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
