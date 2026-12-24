// v0.3.1：オフセットの自動拘束・スマート寸法でモデルのエッジ／面・右クリックでブラウザのメニューを出さない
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
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps: 2 }); await page.mouse.click(px, py); await wait(150); };
const status = () => page.evaluate(() => ({ s: window.__app.editor.result?.status, dof: window.__app.editor.result?.dof }));
const pts = () => page.evaluate(() => window.__app.editor.sk.points.map((p) => [+p.x.toFixed(4), +p.y.toFixed(4)]));

await page.goto(url);
// v0.7.3 からの画面下のタイムラインを隠す（3D 画面の大きさ＝拡大率に頼ったクリック位置を、前と同じにするため）
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- オフセット：完全定義の四角をオフセット → 完全定義のまま ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(30, 20);
await page.keyboard.press("Escape");
await page.keyboard.press("d");
for (const [a, b, lx, ly, v] of [[15, 0, 15, -8, "30"], [30, 10, 38, 10, "20"]]) {
  await clickSk(a, b);
  const [px, py] = await sk(lx, ly);
  await page.mouse.click(px, py);
  await wait(300);
  await page.keyboard.type(v);
  await page.keyboard.press("Enter");
  await wait(400);
}
await page.keyboard.press("Escape");
check("四角は完全定義", (await status()).s === "full", JSON.stringify(await status()));
await page.keyboard.press("o");
await clickSk(15, 0);
await clickSk(15, -6);
await wait(200);
await page.locator(".dim-input input").fill("3");
await page.locator(".dim-input input").press("Enter");
await wait(500);
let st = await status();
check("オフセット後も完全定義（自由度 0）", st.s === "full" && st.dof === 0, JSON.stringify(st));
const offDims = await page.evaluate(() => window.__app.editor.sk.constraints.filter((c) => c.type === "distance" && c.value === 3).length);
check("オフセット距離 3 の寸法が 4 辺に付く", offDims === 4, String(offDims));
await page.screenshot({ path: "screenshots/v031-01-offset.png" });
// 寸法を 5 に変えると、オフセットも 5 に
await page.evaluate(() => {
  const ed = window.__app.editor;
  const c = ed.sk.constraints.find((k) => k.type === "distance" && k.value === 3);
  return c.id;
}).then(async (cid) => {
  const box = await page.evaluate((cid) => {
    const el = document.querySelectorAll(".sk-dim");
    const ed = window.__app.editor;
    const target = [...el].find((d) => d.textContent === "3");
    const r = target.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  }, cid);
  await page.mouse.dblclick(box[0], box[1]);
});
await wait(300);
await page.locator(".dim-input input").fill("5");
await page.locator(".dim-input input").press("Enter");
await wait(500);
const p5 = await pts();
check("オフセットの寸法（1 辺分）を 5 にすると、その辺だけ 5mm 離れる（ほかの辺は 3 のまま）", p5.filter(([x, y]) => y === -5).length === 2 && p5.some(([x, y]) => x === -3 && y === 23) && p5.some(([x, y]) => x === 33 && y === 23), JSON.stringify(p5));
await page.click('[data-cmd="finish-sketch"]');
await wait(1200);

// ---------- スマート寸法：モデルのエッジに寸法 ----------
// 40×20 の箱（正面に描いて 10 押し出し）を読み込み、正面に新しいスケッチ
await page.evaluate(() => {
  const S = window.__store;
  const XY = { label: "正面（XY平面）", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
  S.load({
    version: 1,
    name: "箱",
    features: [
      { id: "s1", type: "sketch", name: "スケッチ1", plane: XY, sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: 40, y: 0 }, { id: "b", x: 40, y: 20 }, { id: "c", x: 0, y: 20 }], entities: [{ id: "l1", type: "line", p1: "o", p2: "a" }, { id: "l2", type: "line", p1: "a", p2: "b" }, { id: "l3", type: "line", p1: "b", p2: "c" }, { id: "l4", type: "line", p1: "c", p2: "o" }], constraints: [] } },
      { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 10, direction: "normal", op: "new" },
    ],
  });
});
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
// 箱の右に四角（60〜80）
await page.keyboard.press("r");
await clickSk(60, 0);
await clickSk(80, 20);
await page.keyboard.press("Escape");
await page.keyboard.press("d");
await clickSk(60, 10); // 四角の左の辺
// 箱の右のエッジ（x = 40）。手前の面（z = 10）の右の辺の中点
const [ex, ey] = await page.evaluate(() => window.__app.vp.worldToScreen([40, 10, 10]));
await page.mouse.move(ex, ey, { steps: 3 });
await wait(200);
check("寸法ツールでモデルのエッジにマウスを乗せると強調", await page.evaluate(() => window.__app.vp.hovered?.kind === "edge"));
await page.mouse.click(ex, ey);
await wait(300);
check("エッジを選ぶと、参照の線（作図線・固定）がスケッチに入る", await page.evaluate(() => window.__app.editor.sk.entities.some((e) => e.type === "line" && e.construction)));
// v0.7.4 から：2 つ選んだ寸法は、もう一度クリックした所に置く
await clickSk(50, 30);
check("寸法の値の入力欄（いまの距離 20）", (await page.locator(".dim-input input").inputValue()) === "20");
await page.locator(".dim-input input").fill("25");
await page.locator(".dim-input input").press("Enter");
await wait(500);
const leftX = await page.evaluate(() => {
  const s = window.__app.editor.sk;
  const xs = s.points.filter((p) => p.y > -1 && !s.constraints.some((c) => c.type === "fix" && c.refs[0] === p.id) && p.id !== "o").map((p) => p.x);
  return Math.min(...xs);
});
check("モデルのエッジから 25mm の位置に四角が動く（左の辺 x = 65）", Math.abs(leftX - 65) < 1e-3, String(leftX));
await page.screenshot({ path: "screenshots/v031-02-dim-edge.png" });
// やめたときは参照が残らない
const nEnt = await page.evaluate(() => window.__app.editor.sk.entities.length);
const [ex2, ey2] = await page.evaluate(() => window.__app.vp.worldToScreen([20, 20, 10])); // 上の辺
await page.mouse.click(ex2, ey2);
await wait(300);
await page.keyboard.press("Escape");
await wait(200);
check("エッジを選んでから Esc でやめると、写した参照は消える", (await page.evaluate(() => window.__app.editor.sk.entities.length)) === nEnt);
// 面（スケッチ平面に垂直な面）にも寸法：箱の上面（y = 20）と四角の上の辺
await clickSk(70, 20);
const [fx, fy] = await page.evaluate(() => window.__app.vp.worldToScreen([20, 20, 5]));
await page.evaluate(() => window.__app.vp.setView("iso", false));
await wait(400);
const [fx2, fy2] = await page.evaluate(() => window.__app.vp.worldToScreen([20, 20, 5]));
await page.mouse.move(fx2, fy2, { steps: 3 });
await page.mouse.click(fx2, fy2);
await wait(300);
// v0.7.4 から：2 つ選んだ寸法は、もう一度クリックした所に置く
await page.mouse.click(fx2 + 60, fy2 - 80);
await wait(300);
const faceDim = await page.locator(".dim-input input").inputValue().catch(() => "");
check("スケッチ平面に垂直な面（箱の上面）を選んで寸法（四角の上の辺 y = 20 と同じ高さ → 0）", faceDim === "0", faceDim);
await page.keyboard.press("Escape");
void fx; void fy;
await page.click('[data-cmd="finish-sketch"]');
await wait(1200);

// ---------- 右クリック：ブラウザ標準のメニューを出さない ----------
await page.evaluate(() => {
  window.__ctx = [];
  // 最後（ほかの処理の後）に、標準の動作が止められたかを記録
  window.addEventListener("contextmenu", (e) => window.__ctx.push({ prevented: e.defaultPrevented, target: e.target.className?.toString?.() ?? "" }));
});
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
for (const [name, w] of [["面", [20, 10, 10]], ["エッジ", [40, 10, 10]]]) {
  const [x, y] = await page.evaluate((w) => window.__app.vp.worldToScreen(w), w);
  await page.mouse.click(x, y, { button: "right" });
  await wait(600);
  const ctx = await page.evaluate(() => window.__ctx.splice(0));
  check(`${name}の右クリック：自作メニューが出る`, (await page.locator(".menu").count()) === 1);
  check(`${name}の右クリック：ブラウザ標準のメニューは止める`, ctx.length > 0 && ctx.every((c) => c.prevented), JSON.stringify(ctx));
  await page.keyboard.press("Escape");
  await page.mouse.click(700, 840);
  await wait(300);
}
// メニューの上でもう一度右クリックしても、標準のメニューは出ない
{
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([20, 10, 10]));
  await page.mouse.click(x, y, { button: "right" });
  await wait(600);
  const box = await page.locator(".menu").boundingBox();
  await page.evaluate(() => window.__ctx.splice(0));
  await page.mouse.click(box.x + 20, box.y + 10, { button: "right" });
  await wait(300);
  const ctx = await page.evaluate(() => window.__ctx.splice(0));
  check("自作メニューの上の右クリックでも標準のメニューは出ない", ctx.every((c) => c.prevented), JSON.stringify(ctx));
}

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
