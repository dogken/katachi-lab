// トラックパッド操作（2本指スクロール＝回転、Shift＝移動、ピンチ＝ズーム）とマウスホイール（ズーム）の区別
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
autoReveal(page);
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  // v0.7.3 からの画面下のタイムラインを隠す（3D 画面の大きさ＝拡大率に頼ったクリック位置を、前と同じにするため）
  localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } }));
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
const cam = () =>
  page.evaluate(() => {
    const v = window.__app.vp;
    const d = v.camera.position.clone().sub(v.controls.target).normalize();
    return { dir: d.toArray(), zoom: v.camera.zoom, target: v.controls.target.toArray() };
  });
const angle = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
const box = await page.locator("canvas").first().boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
// 間隔をあけて、別のジェスチャーとして扱わせる
const gesture = async (fn) => {
  await wait(400);
  await fn();
  await wait(300);
};

let a = await cam();
await gesture(() => page.mouse.wheel(0, 100));
let b = await cam();
check("マウスホイール：ズームする", Math.abs(b.zoom - a.zoom) > 1e-3 && angle(a.dir, b.dir) < 1e-6, `zoom ${a.zoom.toFixed(3)}→${b.zoom.toFixed(3)}`);

a = b;
await gesture(async () => {
  for (let i = 0; i < 10; i++) await page.mouse.wheel(-8, 3);
});
b = await cam();
check("2本指スクロール：回転する（ズームしない）", angle(a.dir, b.dir) > 0.05 && Math.abs(b.zoom - a.zoom) < 1e-9, `angle=${angle(a.dir, b.dir).toFixed(3)}`);

a = b;
await gesture(async () => {
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 12); // 縦だけでも細かい量ならパッド
});
b = await cam();
check("2本指の縦スクロール：回転する", angle(a.dir, b.dir) > 0.02 && Math.abs(b.zoom - a.zoom) < 1e-9, `angle=${angle(a.dir, b.dir).toFixed(3)}`);

a = b;
await gesture(async () => {
  await page.keyboard.down("Shift");
  for (let i = 0; i < 6; i++) await page.mouse.wheel(-10, 6);
  await page.keyboard.up("Shift");
});
b = await cam();
const moved = Math.hypot(...b.target.map((v, i) => v - a.target[i]));
check("Shift+2本指：移動（向きは変わらない）", moved > 0.5 && angle(a.dir, b.dir) < 1e-6, `moved=${moved.toFixed(2)}`);

a = b;
await gesture(async () => {
  await page.keyboard.down("Control");
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -4);
  await page.keyboard.up("Control");
});
b = await cam();
check("ピンチ（Ctrl+ホイール）：ズームイン", b.zoom > a.zoom && angle(a.dir, b.dir) < 1e-6, `zoom ${a.zoom.toFixed(3)}→${b.zoom.toFixed(3)}`);

// ジェスチャー中に大きな量が来ても、判定はパッドのまま（勢いのあるスクロール）
a = b;
await gesture(async () => {
  await page.mouse.wheel(-5, 2);
  await page.mouse.wheel(0, 120);
});
b = await cam();
check("パッドのジェスチャー中の大きな量もズームにならない", Math.abs(b.zoom - a.zoom) < 1e-9, `zoom ${a.zoom.toFixed(3)}→${b.zoom.toFixed(3)}`);

// スペース＋カーソル移動：縦横どちらにも自由に回せる（最初に真横へ動かしても、そのあと縦に回せる）
await page.mouse.move(cx, cy);
a = await cam();
await page.keyboard.down("Space");
await wait(100);
for (let i = 1; i <= 8; i++) await page.mouse.move(cx + i * 10, cy); // まず真横
const mid = await cam();
for (let i = 1; i <= 8; i++) await page.mouse.move(cx + 80, cy + i * 10); // 続けて縦
await page.keyboard.up("Space");
b = await cam();
check("スペース+カーソル：横に回る（上下の傾きは変わらない）", angle(a.dir, mid.dir) > 0.15 && Math.abs(mid.dir[1] - a.dir[1]) < 1e-6, `angle=${angle(a.dir, mid.dir).toFixed(3)}`);
check("スペース+カーソル：続けて縦にも回る（上下の傾きが変わる）", Math.abs(b.dir[1] - mid.dir[1]) > 0.2, `y ${mid.dir[1].toFixed(3)}→${b.dir[1].toFixed(3)}`);
a = b;
await page.mouse.move(cx, cy);
await wait(100);
b = await cam();
check("スペースを離すと、カーソルを動かしても回らない", angle(a.dir, b.dir) < 1e-9);
await page.keyboard.down("Space");
await page.keyboard.down("Shift");
for (let i = 1; i <= 5; i++) await page.mouse.move(cx + i * 10, cy + i * 5);
await page.keyboard.up("Shift");
await page.keyboard.up("Space");
const c2 = await cam();
check("スペース+Shift+カーソル：移動", Math.hypot(...c2.target.map((v, i) => v - b.target[i])) > 0.5 && angle(b.dir, c2.dir) < 1e-6);
// 入力欄ではスペースが普通に入力できる
await page.evaluate(() => {
  const i = document.createElement("input");
  i.id = "t-space";
  document.body.appendChild(i);
  i.focus();
});
await page.keyboard.type("a b");
check("入力欄ではスペースを入力できる", (await page.inputValue("#t-space")) === "a b");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
