// スケッチツール（スケッチフィレット・オフセット・スプライン・エンティティ変換）を実際の操作で使う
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
const sk = () => page.evaluate(() => window.__app.editor.sk);
const skToScreen = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await skToScreen(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(150);
};
const moveSk = async (x, y) => {
  const [px, py] = await skToScreen(x, y);
  await page.mouse.move(px, py, { steps: 4 });
  await wait(150);
};
const typeValue = async (v) => {
  await page.waitForSelector(".dim-input input", { timeout: 3000 });
  await page.locator(".dim-input input").fill(String(v));
  await page.locator(".dim-input input").press("Enter");
  await wait(300);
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

// ---------- 正面にスケッチ：矩形 → スケッチフィレット → オフセット ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1200);
await page.evaluate(() => window.__app.vp.normalTo(window.__app.editor.feature.plane, [[90, -10, 0], [150, 70, 0]]));
await wait(600);
await page.keyboard.press("r");
await clickSk(100, 0);
await clickSk(140, 20);
await page.keyboard.press("Escape");
check("ツールボタン（スプライン・フィレット・オフセット・変換）がある", (await page.locator('[data-tool="spline"], [data-tool="skfillet"], [data-tool="offset"], [data-tool="convert"]').count()) === 4);

await page.click('[data-tool="skfillet"]');
await wait(200);
await clickSk(140, 20);
await typeValue(5);
let s = await sk();
const arc = s.entities.find((e) => e.type === "arc");
const rad = s.constraints.find((c) => c.type === "radius");
check("スケッチフィレット：角が R5 の円弧に", !!arc && rad?.value === 5 && s.constraints.filter((c) => c.type === "tangent").length === 2, `${s.entities.length} entities`);

await page.keyboard.press("o");
await wait(150);
await clickSk(120, 0); // 下の辺
s = await sk();
const selN = await page.evaluate(() => window.__app.editor.selection.size);
check("オフセット：つながった輪郭（線4＋円弧1）をまとめて選択", selN === 5, `selected=${selN}`);
await moveSk(120, -2);
const preview = await page.evaluate(() => window.__app.editor.offPreview?.length ?? 0);
check("オフセット：マウスの側にプレビュー", preview === 5, `preview=${preview}`);
await clickSk(120, -2);
await typeValue(2);
s = await sk();
check("オフセット：外側に 2mm のコピー", s.entities.length === 10 && s.entities.filter((e) => e.type === "arc").length === 2, `${s.entities.length}`);
await page.screenshot({ path: "screenshots/66-sketch-offset.png" });

// ---------- スプライン ----------
await page.click('[data-tool="spline"]');
await wait(150);
await clickSk(100, 40);
await clickSk(110, 56);
await clickSk(130, 56);
await clickSk(140, 40);
await page.keyboard.press("Escape");
await wait(200);
s = await sk();
const sp = s.entities.find((e) => e.type === "spline");
check("スプライン：4 点を通る曲線", !!sp && sp.pts.length === 4, JSON.stringify(sp?.pts.length));
await page.keyboard.press("l");
await clickSk(140, 40);
await clickSk(100, 40);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.screenshot({ path: "screenshots/67-sketch-spline.png" });
await page.keyboard.press("Control+Enter");
await wait(1200);

await page.keyboard.press("e");
await wait(600);
await page.click(".prop .btn.filled");
await wait(2000);
const ring = 1045.4845 - 794.635; // 外側（44×24、角 R7）− 内側（40×20、角 R5）
const dv = (await vol()) - v0;
check("押し出し：フィレット・オフセットの輪（と、スプラインの山）", (await okAll()) && dv > ring * 10 + 4500 && dv < ring * 10 + 9000, `${dv.toFixed(1)} (輪だけなら ${(ring * 10).toFixed(1)})`);

// ---------- エンティティ変換 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1500);
await page.click('[data-tool="convert"]');
await wait(200);
// 押し出した輪の外側の下の辺（y = -2）
const [ex, ey] = await page.evaluate(() => window.__app.vp.worldToScreen([120, -2, 0]));
await page.mouse.move(ex, ey, { steps: 3 });
await wait(200);
const hov = await page.evaluate(() => window.__app.vp.hovered?.kind);
check("エンティティ変換：エッジにカーソルを合わせると強調", hov === "edge", String(hov));
await page.mouse.click(ex, ey);
await wait(400);
s = await sk();
const conv = s.entities.find((e) => e.type === "line");
const pa = conv && s.points.find((p) => p.id === conv.p1), pb = conv && s.points.find((p) => p.id === conv.p2);
check(
  "エンティティ変換：エッジが固定された線になる",
  !!conv && Math.abs(pa.y + 2) < 1e-3 && Math.abs(pb.y + 2) < 1e-3 && Math.abs(Math.abs(pa.x - pb.x) - 44) < 1e-3 && s.constraints.filter((c) => c.type === "fix").length === 2,
  JSON.stringify([pa, pb]),
);
check("エンティティ変換：完全定義（黒）", (await page.evaluate(() => window.__app.editor.result?.status)) === "full");
await page.keyboard.press("Control+Enter");
await wait(800);

// ---------- 文字 ----------
const v1 = await vol();
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1500);
await page.evaluate(() => window.__app.vp.normalTo(window.__app.editor.feature.plane, [[90, 60, 0], [170, 100, 0]]));
await wait(600);
await page.click('[data-tool="text"]');
await wait(150);
await clickSk(100, 80);
await page.waitForSelector(".text-input input.tx");
await page.locator(".text-input input.tx").fill("😀");
await page.locator(".text-input input.tx").press("Enter");
await wait(1500);
check("文字：フォントに無い文字（絵文字）は使えないと案内", (await page.locator(".text-input").count()) === 1 && (await page.locator(".text-input input.tx.error").count()) === 1);
await page.locator(".text-input input.tx").fill("MANABI");
await page.locator(".text-input input.sz").fill("8");
await page.locator(".text-input input.tx").press("Enter");
await wait(800);
s = await sk();
let tx = s.entities.find((e) => e.type === "text");
check("文字：MANABI を高さ 8 で配置", tx?.text === "MANABI" && tx.size === 8 && tx.contours.length === 10, `${tx?.text} ${tx?.contours.length}`);
// ダブルクリックで変更
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await moveSk(110, 84);
const [qx, qy] = await skToScreen(110, 84);
await page.mouse.dblclick(qx, qy);
await page.waitForSelector(".text-input input.tx", { timeout: 3000 });
await page.locator(".text-input input.tx").fill("CAD");
await page.locator(".text-input input.tx").press("Enter");
await wait(800);
s = await sk();
tx = s.entities.find((e) => e.type === "text");
check("文字：ダブルクリックで「CAD」に変更", tx?.text === "CAD" && tx.contours.length === 5, `${tx?.text} ${tx?.contours.length}`);
await page.screenshot({ path: "screenshots/70-sketch-text.png" });
await page.keyboard.press("Control+Enter");
await wait(1200);
await page.keyboard.press("e");
await wait(600);
await page.locator('.prop input[aria-label="距離"]').fill("2");
await page.locator('.prop input[aria-label="距離"]').press("Tab");
await wait(600);
await page.click(".prop .btn.filled");
await wait(2000);
const dt = (await vol()) - v1;
check("文字：押し出して浮き彫りの文字", (await okAll()) && dt > 100 && dt < 400, dt.toFixed(1));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/71-text-3d.png" });

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
