// v0.4.3：標準部品（ボルト・ベアリング・アルミフレーム・モーターなど）を挿入する・パーツとして開く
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
const comps = () => page.evaluate(() => window.__app.asm.asm.components.map((c) => ({ name: c.name, mass: c.massOverride ?? null, mat: c.part.material })));

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.click('[data-cmd="assembly"]');
await wait(1500);

// ---------- アルミフレーム 2020×300 を 2 本 ----------
await page.click('[data-cmd="insert-std"]');
await wait(400);
check("標準部品の画面に 7 種類", (await page.locator(".std-cat").count()) === 7);
await page.locator('[data-std="frame"]').click();
await wait(200);
await page.locator('[data-std="size"]').selectOption("2020");
await page.locator('[data-std="length"]').fill("300");
await page.locator('[data-std="length"]').dispatchEvent("change");
await page.locator('[data-std="count"]').fill("2");
await page.locator('[data-std="count"]').dispatchEvent("change");
await wait(200);
check("名前のプレビュー（アルミフレーム 2020×300）", (await page.locator('[data-std="name"]').innerText()).includes("アルミフレーム 2020×300"));
await page.screenshot({ path: "screenshots/v043-01-std-dialog.png" });
await page.locator(".dialog .btn.filled", { hasText: "挿入" }).click();
await page.waitForFunction(() => window.__app.asm.asm.components.length === 2, null, { timeout: 30000 });
await wait(800);
let c = await comps();
check("個数 2 → フレームが 2 本入る（材料はアルミ A6063）", c.length === 2 && c.every((x) => x.name.startsWith("アルミフレーム 2020×300") && x.mat === "a6063"), JSON.stringify(c));

// ---------- ベアリング 608 ----------
await page.click('[data-cmd="insert-std"]');
await wait(300);
await page.locator('[data-std="bearing"]').click();
await page.locator('[data-std="size"]').selectOption("608");
await wait(200);
await page.locator(".dialog .btn.filled", { hasText: "挿入" }).click();
await page.waitForFunction(() => window.__app.asm.asm.components.length === 3, null, { timeout: 30000 });

// ---------- モーター（質量の目安が入る） ----------
await page.click('[data-cmd="insert-std"]');
await wait(300);
await page.locator('[data-std="motor"]').click();
await page.locator('[data-std="size"]').selectOption("RS-540 形");
await wait(200);
await page.locator(".dialog .btn.filled", { hasText: "挿入" }).click();
await page.waitForFunction(() => window.__app.asm.asm.components.length === 4, null, { timeout: 30000 });
await wait(800);
c = await comps();
check("ベアリングとモーターが入り、モーターには質量 165 g が入る", c[2].name.startsWith("ベアリング 608") && c[3].name.startsWith("DC モーター RS-540 形") && c[3].mass === 165, JSON.stringify(c.slice(2)));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(600);
await page.screenshot({ path: "screenshots/v043-02-std-asm.png" });

// ---------- 部品表 ----------
await page.click('[data-cmd="asm-bom"]');
await wait(2500);
const bom = await page.locator(".bom-table").innerText();
check("部品表：フレームは 2 本でまとまり、モーターは 165 g", /アルミフレーム 2020×300[^\n]*\n?[^\n]*2/.test(bom) && bom.includes("165"), bom.replace(/\s+/g, " ").slice(0, 300));
await page.keyboard.press("Escape");
await wait(300);

// ---------- パーツとして開く ----------
await page.click('[data-cmd="exit-assembly"]');
await wait(1000);
await page.click('[data-cmd="file"]');
await wait(300);
await page.locator(".menu button", { hasText: "標準部品を開く" }).click();
await wait(400);
await page.locator('[data-std="bolt"]').click();
await page.locator('[data-std="size"]').selectOption("M4");
await page.locator('[data-std="length"]').fill("20");
await page.locator('[data-std="length"]').dispatchEvent("change");
await wait(200);
await page.locator(".dialog .btn.filled", { hasText: "パーツとして開く" }).click();
await wait(600);
const dlg = page.locator(".dialog .btn.filled", { hasText: "開く" });
if (await dlg.count()) await dlg.click();
await page.waitForFunction(() => window.__store.doc.name.startsWith("六角穴付きボルト M4×20") && (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
const feats = await page.evaluate(() => window.__store.doc.features.map((f) => f.name));
check("ボルト M4×20 をパーツとして開ける（頭・ねじ部・六角穴のフィーチャー）", feats.includes("頭") && feats.includes("頭のスケッチ") && feats.includes("ねじ部") && feats.includes("六角穴"), feats.join(","));
await page.screenshot({ path: "screenshots/v043-03-bolt.png" });

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
