// v0.7.5：スケッチの最初の寸法で、スケッチ全体を拡大・縮小する（見た目の大きさはそのまま）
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
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py); await wait(60); await page.mouse.click(px, py); await wait(200); };
const pts = () => page.evaluate(() => window.__app.editor.sk.points.filter((p) => p.id !== "o").map((p) => [p.x, p.y]));
/** 点の画面の位置 */
const screenOf = (x, y) => sk(x, y);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
// 原点から 40 × 20 くらいの四角
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(40, 20);
await page.keyboard.press("Escape");
await wait(200);
const before = await pts();
const corner = before.find(([x, y]) => x > 30 && y > 15);
const scr0 = await screenOf(corner[0], corner[1]);
await page.screenshot({ path: "screenshots/v075-01-before.png" });

// 下の辺に 1000 mm の寸法（最初の寸法）
await page.keyboard.press("d");
await clickSk(20, 0);
await clickSk(20, -8);
await page.locator(".dim-input input").fill("1000");
await page.locator(".dim-input input").press("Enter");
await wait(600);
const after = await pts();
const k = 1000 / 40;
const corner2 = after.find(([x, y]) => x > 900 && y > 400);
check("最初の寸法 1000：スケッチ全体が 25 倍（上の角が (1000, 500)）", !!corner2 && Math.abs(corner2[0] - corner[0] * k) < 1e-3 && Math.abs(corner2[1] - corner[1] * k) < 1e-3, JSON.stringify(corner2));
check("形は同じ（縦横の比が同じ）", Math.abs(corner2[1] / corner2[0] - corner[1] / corner[0]) < 1e-6);
const scr1 = await screenOf(corner2[0], corner2[1]);
check("見た目の大きさ・位置はほとんど変わらない（角の画面の位置が 3px 以内）", Math.hypot(scr1[0] - scr0[0], scr1[1] - scr0[1]) < 3, JSON.stringify([scr0, scr1]));
check("お知らせで、拡大したことを伝える", (await page.locator(".snackbar").innerText()).includes("25 倍"));
const lab = await page.evaluate(() => [...document.querySelectorAll(".sk-dim")].map((d) => d.textContent));
check("寸法は 1000", lab.includes("1000"), JSON.stringify(lab));
await page.screenshot({ path: "screenshots/v075-02-after.png" });

// 2 つ目の寸法では拡大しない（その辺だけ変わる）
await page.keyboard.press("d");
await clickSk(1000, 250);
await clickSk(1100, 250);
await page.locator(".dim-input input").fill("300");
await page.locator(".dim-input input").press("Enter");
await wait(600);
const after2 = await pts();
const c3 = after2.find(([x, y]) => x > 900 && y > 200);
check("2 つ目の寸法（縦 300）では全体は拡大せず、高さだけ 300 に", !!c3 && Math.abs(c3[1] - 300) < 1e-3 && Math.abs(c3[0] - 1000) < 1e-3, JSON.stringify(c3));
// Undo で、最初の寸法の前（拡大する前）に戻る
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("Control+z");
await wait(400);
await page.keyboard.press("Control+z");
await wait(400);
const undone = await pts();
check("Undo 2 回で、拡大する前の大きさに戻る", JSON.stringify(undone.map((p) => p.map((v) => +v.toFixed(3)))) === JSON.stringify(before.map((p) => p.map((v) => +v.toFixed(3)))), JSON.stringify(undone));
await page.keyboard.press("Control+y");
await page.keyboard.press("Control+y");
await wait(400);
await page.click('[data-cmd="finish-sketch"]');
await wait(800);
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(500);
await page.locator('.prop [data-field="distance"] input').fill("100");
await page.locator('.prop [data-field="distance"] input').press("Enter");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 }).catch(() => {});
await wait(500);
check("押し出し：1000 × 300 × 100", Math.abs((await page.evaluate(() => window.__app.volume)) - 1000 * 300 * 100) < 10, String(await page.evaluate(() => window.__app.volume)));

// モデルの面にスケッチして、モデルの縁を使った寸法なら拡大しない
await page.evaluate(() => {
  const m = window.__app.vp.faceMeshes.find((m) => m.userData.face.normal?.[2] > 0.9);
  window.__app.vp.selection = [{ kind: "face", face: m.userData.face, point: m.userData.face.center }];
});
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.keyboard.press("c");
await clickSk(0, 0);
await clickSk(40, 0);
await page.keyboard.press("Escape");
await page.keyboard.press("d");
await clickSk(40, 0);
await clickSk(80, 80);
await page.locator(".dim-input input").fill("60");
await page.locator(".dim-input input").press("Enter");
await wait(500);
const cc = await page.evaluate(() => window.__app.editor.sk.entities.find((e) => e.type === "circle"));
check("新しいスケッチの最初の寸法（円の直径 80 → 60）：円だけの スケッチは全体が 0.75 倍＝直径 60", Math.abs(cc.r - 30) < 1e-6, JSON.stringify(cc));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
