// 実アプリ（http://localhost:5173/）を Playwright で操作して、動画用の画面を cap/ に撮る。
// 実行：プロジェクト直下で  node branding-proposals/promo/video/capture-app.mjs   （事前に npm run dev）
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
// 偽カーソル（Playwright の画面には本物のカーソルが写らない）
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
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const moveSk = async (x, y, steps = 12) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps }); };
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps: 6 }); await page.mouse.click(px, py); await wait(150); };
const fresh = async (welcomed) => {
  await page.goto(url);
  await page.evaluate((w) => { localStorage.clear(); if (w) localStorage.setItem("welcomed", "1"); }, welcomed);
  await page.reload();
  await page.waitForSelector(".app", { timeout: 60000 });
  await wait(1000);
};
const hideCursor = () => page.evaluate(() => { const c = document.getElementById("__cursor"); if (c) c.style.left = "-100px"; });

// ---------- A. スケッチ → 寸法 → 完全定義（チュートリアルの流れで、学習パネルが右に出る） ----------
await fresh(false);
if (!(await page.locator(".welcome-card").first().isVisible().catch(() => false))) {
  await wait(2000);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector(".welcome-card", { timeout: 60000 });
}
await shot("a00-welcome");
await page.locator(".welcome-card", { hasText: "チュートリアル" }).hover();
await wait(200);
await page.locator(".welcome-card", { hasText: "チュートリアル" }).click();
await wait(400);
await page.click('[data-cmd="sketch"]');
await wait(300);
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await wait(200);
if ((await page.evaluate(() => window.__app.mode)) !== "sketch") { await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick(); await wait(900); }
await page.keyboard.press("r");
await wait(900);
await moveSk(0, 0, 10);
await shot("a01-sketch-empty");
await clickSk(0, 0);
// 矩形のラバーバンドを 10 コマ
for (let i = 1; i <= 10; i++) {
  await moveSk((45 * i) / 10, (30 * i) / 10, 3);
  await wait(60);
  await shot(`a02-rect-${String(i).padStart(2, "0")}`);
}
await clickSk(45, 30);
await wait(200);
await shot("a03-rect-done");
// 寸法 60
await page.keyboard.press("d");
await wait(200);
await clickSk(22, 0);
await moveSk(22, -10, 8);
await wait(100);
await shot("a04-dim1-place");
await clickSk(22, -10);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "60");
await shot("a05-dim1-typed");
await page.keyboard.press("Enter");
await wait(400);
await shot("a06-dim1-done");
// 寸法 40
await clickSk(60, 15);
await moveSk(66, 15, 8);
await wait(100);
await clickSk(66, 15);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "40");
await shot("a07-dim2-typed");
await page.keyboard.press("Enter");
await wait(500);
await page.mouse.move(900, 760, { steps: 8 });
await wait(200);
await shot("a08-full");
console.log("status:", await page.evaluate(() => window.__app.editor?.result?.status));

// ---------- B. 押し出し（0 → 20 mm がせり上がる） ----------
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
await hideCursor();
await shot("b00-after-sketch");
await page.click('[data-cmd="extrude"]');
await wait(400);
const dist = page.locator('.prop input[aria-label="距離"]');
const steps = [0.3, 1, 2, 3.2, 4.6, 6.2, 8, 9.8, 11.6, 13.4, 15, 16.5, 17.8, 18.8, 19.5, 20];
for (let i = 0; i < steps.length; i++) {
  await dist.fill(String(steps[i]));
  await wait(500);
  await shot(`b01-extrude-${String(i).padStart(2, "0")}`);
}
await page.click('.prop [data-cmd="ok"]');
await wait(1500);
await shot("b02-extrude-done");
console.log("volume:", await page.evaluate(() => window.__app.volume));

// ---------- C. 歯車（はすば歯車のペア） ----------
await fresh(true);
await page.evaluate(async () => {
  const ops = await import("/src/sketch/ops.ts");
  const g = (id, name, teeth, hand, center, rotation) => ({ id, type: "gear", name, module: 2, teeth, pressureAngle: 20, width: 12, helix: 20, hand, bore: 6, plane: ops.STD_PLANES.XY, center, rotation, op: "new" });
  window.__store.load({ version: 1, name: "歯車のペア", features: [g("g1", "歯車1", 20, "right", [0, 0], 0), g("g2", "歯車2", 12, "left", [32, 0], 15)] });
});
await wait(6000);
console.log("gear status:", await page.evaluate(() => JSON.stringify([...window.__app.lastStatus.values()])));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.evaluate(() => window.__app.vp.fit());
await wait(800);
await shot("c00-gears-iso");
// 少し回したカメラでも撮る（動画で回転させる）
for (let i = 0; i < 8; i++) {
  const az = ((20 + (i * 50) / 7) * Math.PI) / 180; // 方位角 20°→70°
  const el = ((38 - i * 1.5) * Math.PI) / 180;
  await page.evaluate(([az, el]) => {
    // setView は 350ms のアニメーション。直後に fit() を呼ぶと今の向きに戻ってしまうので呼ばない
    window.__app.vp.setView({ dir: [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)], up: [0, 1, 0] });
  }, [az, el]);
  await wait(700);
  await shot(`c01-gears-${String(i).padStart(2, "0")}`);
}

// ---------- D. アセンブリ：干渉チェック（赤） → E. 分解図 ----------
await fresh(true);
await page.click('[data-cmd="assembly"]');
await wait(800);
const insertSample = async (label) => {
  await page.click('[data-cmd="insert-sample"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).click();
  await wait(2500);
};
const pickFace = (idx, test) =>
  page.evaluate(([idx, test]) => {
    const ws = window.__app.asm;
    const c = ws.asm.components[idx];
    const faces = ws.meshCache.get(JSON.stringify(c.part)).faces;
    const f = faces.filter((f) => (test.normal ? f.normal && test.normal.every((v, i) => Math.abs(f.normal[i] - v) < 1e-6) && (test.y === undefined || Math.abs(f.center[1] - test.y) < 1e-6) : f.axis && Math.abs(f.axis.r - test.r) < 1e-3))[0];
    if (!f) return false;
    ws.onMatePick({ kind: "face", face: f, comp: c.id, point: f.center });
    return true;
  }, [idx, test]);
await insertSample("取り付けブラケット");
await insertSample("段付きピン");
const pinHeadUnder = await page.evaluate(() => {
  const ws = window.__app.asm;
  const faces = ws.meshCache.get(JSON.stringify(ws.asm.components[1].part)).faces;
  return faces.filter((f) => f.normal && f.normal[1] < -0.99).sort((a, b) => b.center[1] - a.center[1])[0].center[1];
});
await page.click('[data-cmd="mate-coincident"]');
await pickFace(0, { normal: [0, 1, 0], y: 8 });
await pickFace(1, { normal: [0, -1, 0], y: pinHeadUnder });
await wait(1200);
await page.click('[data-cmd="mate-concentric"]');
await pickFace(0, { r: 4 });
await pickFace(1, { r: 4 });
await wait(1500);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await hideCursor();
await shot("d00-asm-mated");
await insertSample("取り付けブラケット");
await page.evaluate(() => { const ws = window.__app.asm; ws.asm.components[2].pos = [10, 0, 0]; ws.refresh(); });
await wait(1500);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await shot("d01-asm-overlap");
await page.click('[data-cmd="asm-interference"]');
await page.waitForSelector("[data-interf]", { timeout: 30000 });
await wait(600);
await shot("d02-interference");
// 分解図
await page.evaluate(() => { window.__app.asm.asm.components[2].pos = [0, 0, 120]; window.__app.asm.interf = null; window.__app.asm.refresh(); });
await wait(1200);
await page.click('[data-cmd="asm-explode"]');
await wait(1000);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
await page.locator(".explode-range").fill("100");
await wait(800);
await page.evaluate(() => window.__app.vp.fit());
await wait(800);
const ex = [0, 10, 25, 40, 55, 70, 85, 100];
for (let i = 0; i < ex.length; i++) {
  await page.locator(".explode-range").fill(String(ex[i]));
  await wait(700);
  await shot(`e01-explode-${String(i).padStart(2, "0")}`);
}

// ---------- F. 演習：もう少し → 合格！ ----------
await fresh(true);
await page.locator(".learn .tab", { hasText: "チュートリアル" }).click();
await wait(300);
await page.click('[data-ex-card="ex-plate"]');
await wait(400);
await page.click('[data-ex="drawing"]');
await page.waitForSelector(".drawing-overlay svg", { timeout: 30000 });
await wait(500);
await shot("f00-exercise-drawing");
await page.keyboard.press("Escape");
await wait(300);
await page.evaluate(async () => {
  const { EXERCISES } = await import("/src/learn/exercises.ts");
  const d = EXERCISES[0].doc();
  d.features[0].sketch.entities.pop();
  window.__store.load(d);
});
await wait(2500);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
const gradeBtn = page.locator('[data-ex="grade"]');
await gradeBtn.hover();
await wait(200);
await shot("f01-three-holes");
await gradeBtn.click();
await page.waitForSelector("[data-ex-result]", { timeout: 30000 });
await wait(500);
await hideCursor();
await shot("f02-fail");
await page.evaluate(async () => {
  const ops = await import("/src/sketch/ops.ts");
  const sk = ops.emptySketch();
  ops.addRectangle(sk, [0, 0], [60, 40]);
  for (const [x, y] of [[8, 8], [52, 8], [8, 32], [52, 32]]) ops.addCircle(sk, [x, y], 3);
  window.__store.load({ version: 1, name: "わたしのプレート", features: [{ id: "s", type: "sketch", name: "スケッチ1", plane: ops.STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "押し出し1", sketchId: "s", distance: 5, direction: "reverse", op: "new" }] });
});
await wait(2500);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await gradeBtn.hover();
await wait(200);
await shot("f03-four-holes");
await gradeBtn.click();
await page.waitForSelector('[data-ex-result="pass"]', { timeout: 30000 });
await wait(500);
await hideCursor();
await shot("f04-pass");

// ---------- G. 用語対応表（フル版用に撮っておく） ----------
await page.locator(".learn .tab", { hasText: "用語辞典" }).click();
await wait(200);
await page.click('[data-gview="map"]');
await wait(300);
await page.locator('input[aria-label="対応表の検索"]').fill("ジョイント");
await wait(400);
await shot("g00-term-map");

console.log(errors.length ? errors.join("\n") : "no page errors");
await browser.close();
