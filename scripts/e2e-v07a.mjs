// v0.7：スマート寸法のプレビュー／基準面を原点で角を共有する形に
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

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-home", "off"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- 基準面 ----------
const planes = await page.evaluate(() => {
  const out = {};
  window.__app.vp.planeGroup.children.forEach((m) => {
    m.geometry.computeBoundingBox();
    m.updateMatrixWorld();
    const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
    out[m.userData.plane] = [b.min.toArray().map((v) => Math.round(v)), b.max.toArray().map((v) => Math.round(v))];
  });
  return out;
}).catch((e) => String(e));
const okCorner = (bb) => bb && bb[0].every((v) => v === 0) && bb[1].filter((v) => v === 40).length === 2;
check("3 つの基準面は、原点を角として共有する 40×40 の四角", okCorner(planes.XY) && okCorner(planes.XZ) && okCorner(planes.YZ), JSON.stringify(planes));
await page.screenshot({ path: "screenshots/v07-01-planes.png" });

// ---------- スマート寸法のプレビュー ----------
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const sketch = {
  points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "c", x: 40, y: 20 }, { id: "d", x: 0, y: 20 }, { id: "q", x: 70, y: 10 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }, { id: "ci", type: "circle", c: "q", r: 6 }],
  constraints: [],
};
await page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "寸法", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch }] }), [sketch, plane]);
await wait(800);
await page.evaluate(() => window.__app.enterSketch("s1"));
await wait(1200);
await page.evaluate(() => window.__app.editor.setTool("dimension"));
await wait(200);
const preview = () => page.evaluate(() => { const d = document.querySelector(".sk-dim.preview"); return d ? { t: d.textContent, type: d.dataset.dimPreview } : null; });
check("1 つ目を選ぶ前は、プレビューなし", !(await preview()));
// 下の辺をクリック
let [x, y] = await sk(20, 0);
await page.mouse.move(x, y);
await page.mouse.click(x, y);
await wait(200);
[x, y] = await sk(20, -12);
await page.mouse.move(x, y, { steps: 3 });
await wait(200);
let pv = await preview();
check("線を選ぶと、マウスに付いて線の長さ 40 のプレビュー", pv?.t === "40" && pv.type === "distance", JSON.stringify(pv));
await page.screenshot({ path: "screenshots/v07-02-dim-preview.png" });
// 上の辺の上に乗せる → 2 本の線の距離 20 のプレビュー
[x, y] = await sk(25, 20);
await page.mouse.move(x, y, { steps: 3 });
await wait(200);
pv = await preview();
check("2 つ目の候補に乗せると、2 本の線の間の距離 20 のプレビュー", pv?.t === "20", JSON.stringify(pv));
await page.screenshot({ path: "screenshots/v07-03-dim-preview2.png" });
// 何もない所をクリック → 値の入力。入力中もプレビューが残る
[x, y] = await sk(20, -12);
await page.mouse.move(x, y, { steps: 3 });
await page.mouse.click(x, y);
await wait(300);
check("値を入力している間も、置く寸法が見える", (await preview())?.t === "40" && (await page.locator(".dim-input input").count()) === 1);
await page.locator(".dim-input input").fill("50");
await page.locator(".dim-input input").press("Enter");
await wait(500);
check("確定したらプレビューは消えて、寸法が付く", !(await preview()) && (await page.evaluate(() => window.__app.editor.sk.constraints.some((c) => c.type === "distance" && c.value === 50))));
// 円 → 直径のプレビュー、Esc で消える
// v0.7.5 から：最初の寸法（40 → 50）でスケッチ全体が 1.25 倍になるので、円の位置・大きさはいまの値から求める
const ci = await page.evaluate(() => { const s = window.__app.editor.sk; const e = s.entities.find((x) => x.type === "circle"); const c = s.points.find((p) => p.id === e.c); return { x: c.x, y: c.y, r: e.r }; });
check("最初の寸法で、スケッチ全体が 1.25 倍（円の半径 6 → 7.5）", Math.abs(ci.r - 7.5) < 1e-6, JSON.stringify(ci));
[x, y] = await sk(ci.x + ci.r, ci.y);
await page.mouse.move(x, y);
await page.mouse.click(x, y);
[x, y] = await sk(ci.x + ci.r + 14, ci.y + 15);
await page.mouse.move(x, y, { steps: 3 });
await wait(200);
pv = await preview();
check("円を選ぶと、直径のプレビュー（⌀15）", pv?.t === "⌀15", JSON.stringify(pv));
await page.keyboard.press("Escape");
await wait(300);
check("Esc でプレビューも消える", !(await preview()));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
