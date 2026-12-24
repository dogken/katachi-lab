// v0.7.14：最初のスケッチでは、基準面を隠していても、平面を選ぶあいだだけ出す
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
const planes = () => page.evaluate(() => window.__app.vp.planesVisible);
const meshVis = (k) => page.evaluate((k) => window.__app.vp.planeMeshes.get(k).visible, k);
const mode = () => page.evaluate(() => window.__app.mode);
const pickPlane = (k) =>
  page.evaluate((k) => {
    const m = window.__app.vp.planeMeshes.get(k);
    window.__app.pickHandler({ kind: "plane", plane: k, def: m.userData.def, point: [0, 0, 0] });
  }, k);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-prefs", JSON.stringify({ display: { planes: false, timeline: false } }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- 基準面オフ・何もない状態でスケッチ ----------
check("はじめは基準面が隠れている（表示の設定がオフ）", (await planes()) === false);
await page.keyboard.press("s");
await wait(300);
check("最初のスケッチで平面を選ぶあいだは、基準面を出す", (await planes()) === true);
await pickPlane("XY");
await wait(800);
check("平面を選ぶとスケッチに入る", (await mode()) === "sketch");
check("スケッチ中は基準面を隠す", (await planes()) === false);
await page.evaluate(() => window.__app.exitSketch(false));
await wait(800);
check("スケッチを終えると、表示の設定どおり（オフ）に戻る", (await mode()) === "model" && (await planes()) === false);

// ---------- Esc でやめたとき ----------
await page.keyboard.press("s");
await wait(300);
check("もう一度スケッチ：基準面を出す", (await planes()) === true);
await page.keyboard.press("Escape");
await wait(300);
check("Esc でやめると、基準面はまた隠れる", (await planes()) === false);
check("表示の設定はオフのまま", (await page.evaluate(() => window.__app.prefs.display.planes)) === false);

// ---------- ツリーで 1 枚だけ隠した基準面 ----------
await page.evaluate(() => window.__store.commit("隠す", (d) => (d.hidden = ["XY"])));
await wait(300);
check("ツリーで隠した正面は隠れている", (await meshVis("XY")) === false);
await page.keyboard.press("s");
await wait(300);
check("最初のスケッチでは、ツリーで隠した基準面も出す", (await planes()) === true && (await meshVis("XY")) === true);
await page.keyboard.press("Escape");
await wait(300);
check("やめると、ツリーで隠した基準面はまた隠れる", (await meshVis("XY")) === false && (await meshVis("XZ")) === true);
check("隠したものの記録は変わらない", JSON.stringify(await page.evaluate(() => window.__store.doc.hidden)) === JSON.stringify(["XY"]));

// ---------- ボディがあるときは、ふだんどおり（面をクリックできる） ----------
await page.evaluate(() => {
  const XZ = { label: "平面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] };
  window.__store.load({
    version: 1,
    name: "円板",
    features: [
      { id: "s1", type: "sketch", name: "スケッチ1", plane: XZ, sketch: { points: [{ id: "o", x: 0, y: 0 }], entities: [{ id: "c1", type: "circle", c: "o", r: 40 }], constraints: [] } },
      { id: "e1", type: "extrude", name: "円板", sketchId: "s1", distance: 4, direction: "normal", op: "new" },
    ],
  });
});
await page.waitForFunction(() => window.__app.vp.hasModelFaces, null, { timeout: 30000 });
await page.keyboard.press("s");
await wait(300);
check("ボディがあれば、基準面は隠したまま（面をクリックしてスケッチ）", (await planes()) === false);
await page.keyboard.press("Escape");
await wait(300);

// ---------- 基準面オンのときは、そのまま ----------
await page.evaluate(() => window.__app.setDisplay({ planes: true }));
await page.evaluate(() => window.__store.load({ version: 1, name: "新規", features: [] }));
await wait(500);
await page.keyboard.press("s");
await wait(300);
check("基準面オン：選ぶあいだも出ている", (await planes()) === true);
await page.keyboard.press("Escape");
await wait(300);
check("基準面オン：やめても出たまま", (await planes()) === true);

check("エラーなし", errors.length === 0, errors.join(" / "));
await browser.close();
console.log(fails ? `✗ ${fails} 件失敗` : "すべて成功");
process.exit(fails ? 1 : 0);
