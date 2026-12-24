// 歯車のペアだけ撮り直す（カメラを少しずつ回した 8 コマ）。capture-app.mjs の C 節と同じ。
// 実行：プロジェクト直下で  node branding-proposals/promo/video/capture-gears.mjs
import { chromium } from "@playwright/test";
import path from "node:path";

const url = process.env.URL ?? "http://localhost:5173/";
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const out = path.join(here, "cap");
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, locale: "ja-JP" });
const wait = (ms) => page.waitForTimeout(ms);
await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1000);
await page.evaluate(async () => {
  const ops = await import("/src/sketch/ops.ts");
  const g = (id, name, teeth, hand, center, rotation) => ({ id, type: "gear", name, module: 2, teeth, pressureAngle: 20, width: 12, helix: 20, hand, bore: 6, plane: ops.STD_PLANES.XY, center, rotation, op: "new" });
  window.__store.load({ version: 1, name: "歯車のペア", features: [g("g1", "歯車1", 20, "right", [0, 0], 0), g("g2", "歯車2", 12, "left", [32, 0], 15)] });
});
await wait(6000);
console.log("gear status:", await page.evaluate(() => JSON.stringify([...window.__app.lastStatus.values()])));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: path.join(out, "c00-gears-iso.png") });
const N = 8;
for (let i = 0; i < N; i++) {
  const az = ((20 + (i * 50) / (N - 1)) * Math.PI) / 180; // 方位角 20°→70°
  const el = ((38 - i * 1.5) * Math.PI) / 180;
  await page.evaluate(([az, el]) => {
    // setView は 350ms のアニメーション。fit() は呼ばない（呼ぶと今の向きに戻ってしまう）
    window.__app.vp.setView({ dir: [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)], up: [0, 1, 0] });
  }, [az, el]);
  await wait(700);
  await page.screenshot({ path: path.join(out, `c01-gears-${String(i).padStart(2, "0")}.png`) });
  console.log("shot gears", i);
}
await browser.close();
