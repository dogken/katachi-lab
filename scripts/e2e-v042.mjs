// v0.4.2：板金（フランジで曲げる・展開図を DXF で保存）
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
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => {
    sessionStorage.setItem("lastSave", o.suggestedName);
    return fileFor(o.suggestedName);
  };
  window.__readOpfs = async (name) => (await (await fileFor(name)).getFile()).text();
});

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 60 × 40 × 厚さ 2 の板（穴 ⌀6）
await page.evaluate(() => {
  const XY = { label: "正面（XY平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
  const pts = [{ id: "o", x: 0, y: 0 }, { id: "a", x: 60, y: 0 }, { id: "b", x: 60, y: 40 }, { id: "c", x: 0, y: 40 }, { id: "h", x: 20, y: 20 }];
  const ents = [{ id: "l1", type: "line", p1: "o", p2: "a" }, { id: "l2", type: "line", p1: "a", p2: "b" }, { id: "l3", type: "line", p1: "b", p2: "c" }, { id: "l4", type: "line", p1: "c", p2: "o" }, { id: "ci", type: "circle", c: "h", r: 3 }];
  window.__store.load({ version: 1, name: "ブラケット", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane: XY, sketch: { points: pts, entities: ents, constraints: [] } }, { id: "e1", type: "extrude", name: "板", sketchId: "s1", distance: 2, direction: "normal", op: "new" }] });
});
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(600);
check("「フィーチャー」タブに「板金」（フランジ・展開図）", (await page.locator('[data-cmd="flange"]').isVisible()) && (await page.locator('[data-cmd="flatpattern"]').isVisible()));
check("フランジが無いうちは「展開図」は押せない", await page.locator('[data-cmd="flatpattern"]').isDisabled());

// ---------- フランジ：右と左の縁をクリック ----------
const v0 = await page.evaluate(() => window.__app.volume);
await page.click('[data-cmd="flange"]');
await wait(600);
for (const w of [[60, 20, 2], [0, 20, 2]]) {
  const [x, y] = await page.evaluate((w) => window.__app.vp.worldToScreen(w), w);
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y);
  await wait(400);
}
check("縁のエッジを 2 本選べる", (await page.evaluate(() => window.__app.cmd?.draft.edges.length)) === 2);
await page.screenshot({ path: "screenshots/v042-01-flange-preview.png" });
// 選んでいる間にプレビューで形が変わっている（OK で確定）
await page.click(".prop .btn.filled");
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v0, { timeout: 30000 });
await wait(500);
const ok = await page.evaluate(() => [...window.__app.lastStatus.values()].every((s) => s.ok));
const plate = 60 * 40 * 2 - Math.PI * 9 * 2;
const one = (Math.PI / 4) * (16 - 4) * 40 + 20 * 2 * 40;
const vol = await page.evaluate(() => window.__app.volume);
check("コの字に曲がる（体積 = 板 + 曲げ 2 か所 + フランジ 2 枚）", ok && Math.abs(vol - (plate + 2 * one)) < 1, `${vol.toFixed(2)} vs ${(plate + 2 * one).toFixed(2)}`);
check("ツリーに「フランジ1」", (await page.locator(".tree-item", { hasText: "フランジ1" }).count()) === 1);
await page.screenshot({ path: "screenshots/v042-02-flange.png" });

// ---------- 展開図 ----------
await page.click('[data-cmd="flatpattern"]');
await page.waitForSelector('[data-flat="svg"] svg', { timeout: 30000 });
await wait(300);
const info = await page.locator(".dialog .hint-text").first().innerText();
const BA = (Math.PI / 2) * (2 + 0.4 * 2);
const W = 100 + 2 * BA;
check("展開図の大きさ（20 + 曲げ代 + 60 + 曲げ代 + 20）× 40", info.includes((Math.round(W * 100) / 100).toLocaleString("ja-JP")) && info.includes("40"), info);
check("展開図の SVG に線と円（穴）", (await page.locator('[data-flat="svg"] line').count()) === 4 && (await page.locator('[data-flat="svg"] circle').count()) === 1);
await page.locator(".dialog .switch-row input").check();
await wait(1500);
check("「曲げ線を入れる」で曲げ線（点線）が 2 本増える", (await page.locator('[data-flat="svg"] line[stroke-dasharray]').count()) === 2);
await page.screenshot({ path: "screenshots/v042-03-flat.png" });
await page.locator(".dialog .btn.filled", { hasText: "DXF で保存" }).click();
await page.waitForFunction(() => !!sessionStorage.getItem("lastSave"), null, { timeout: 15000 }).catch(() => {});
const name = await page.evaluate(() => sessionStorage.getItem("lastSave"));
// 書き込みが終わる（最後に EOF がある）まで待つ
let dxf = "";
for (let i = 0; i < 30 && name && !dxf.includes("EOF"); i++) {
  dxf = await page.evaluate((n) => window.__readOpfs(n), name);
  if (!dxf.includes("EOF")) await wait(200);
}
check("展開図を DXF で保存（名前に「展開図」、曲げ線は BEND 画層）", !!name && name.includes("展開図") && dxf.includes("CIRCLE") && dxf.includes("\r\nBEND\r\n"), String(name));
await page.keyboard.press("Escape");
await wait(300);

// ---------- 編集：長さを変える ----------
await page.locator(".tree-item", { hasText: "フランジ1" }).dblclick();
await wait(800);
const lenInput = page.locator(".prop input").nth(0);
await lenInput.fill("30");
await lenInput.press("Enter");
await wait(500);
await page.click(".prop .btn.filled").catch(() => {});
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, vol, { timeout: 30000 }).catch(() => {});
const vol2 = await page.evaluate(() => window.__app.volume);
check("フランジの長さを 30 に変えると、体積が 2 × 10 × 2 × 40 増える", Math.abs(vol2 - vol - 2 * 10 * 2 * 40) < 1, `${vol.toFixed(1)} → ${vol2.toFixed(1)}`);

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
