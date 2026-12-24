// v0.7.8：角度寸法は鋭角の側を測り、交点を中心にした円弧＋両端の矢印で表示する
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
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(200);
};
/** 2 本の線のあいだの鋭角（度） */
const acute = () =>
  page.evaluate(() => {
    const e = window.__app.editor, P = (id) => e.sk.points.find((p) => p.id === id);
    const L = (id) => { const l = e.sk.entities.find((x) => x.id === id); const a = P(l.p1), b = P(l.p2); const n = Math.hypot(b.x - a.x, b.y - a.y); return [(b.x - a.x) / n, (b.y - a.y) / n]; };
    const [u, v] = [L("l1"), L("l2")];
    return (Math.acos(Math.min(1, Math.abs(u[0] * v[0] + u[1] * v[1])))* 180) / Math.PI;
  });

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 写真と同じ形：下の水平な線（左→右）と、右の角から左上へのぼる線（右→左上）。描いた向きのままだと 150°
const s = 30 / Math.tan(Math.PI / 6); // 30° になる横の長さ
const sketch = {
  points: [{ id: "pa", x: -20, y: 0 }, { id: "pb", x: 60, y: 0 }, { id: "pc", x: 60 - s, y: 30 }],
  entities: [{ id: "l1", type: "line", p1: "pa", p2: "pb" }, { id: "l2", type: "line", p1: "pb", p2: "pc" }],
  constraints: [],
};
await page.evaluate((sketch) => window.__store.load({ version: 1, name: "角度", features: [
  { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch },
] }), sketch);
await wait(800);
await page.locator(".tree-item", { hasText: "スケッチ1" }).dblclick();
await wait(1500);
check("はじめ：2 本の線は 30°", Math.abs((await acute()) - 30) < 0.01);

await page.keyboard.press("d");
await clickSk(10, 0); // 下の線
await clickSk(60 - s / 2, 15); // 斜めの線
await wait(200);
// 角の内側（右の角の近く）に置く
await clickSk(40, 4);
await page.waitForSelector(".dim-input input");
const shown = await page.locator(".dim-input input").inputValue();
check("入力欄の値は鋭角の 30（150 ではない）", Math.abs(parseFloat(shown) - 30) < 0.01, shown);
await page.screenshot({ path: "screenshots/v078-01-angle-preview.png" });
await page.keyboard.press("Enter");
await wait(500);
const c = await page.evaluate(() => window.__app.editor.sk.constraints.find((x) => x.type === "angle"));
check("角度寸法ができ、値は 30", !!c && Math.abs(c.value - 30) < 0.01, JSON.stringify(c));
check("数字の表示も 30°", (await page.locator(".sk-dim", { hasText: "°" }).first().innerText()).startsWith("30"));
check("形は変わらない（30° のまま）", Math.abs((await acute()) - 30) < 0.01);
// 円弧で描かれている：寸法の線（点線ではない）に、たくさんの短い線（円弧）が入っている
const nseg = await page.evaluate(() => {
  const g = window.__app.editor.group;
  let best = 0;
  g.traverse((o) => { const n = o.geometry?.attributes?.instanceStart?.count ?? 0; if (o.material?.dashed === false && n > best) best = n; });
  return best;
});
check("円弧と矢印で描く（短い線が 10 本以上）", nseg >= 10, String(nseg));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await wait(200);
await page.mouse.click(5, 450); // 何もない所（パネル外）で選択を外す
await page.screenshot({ path: "screenshots/v078-02-angle.png" });

// 値を 45 に変える → 鋭角が 45°（鈍角側に開かない）
await page.locator(".sk-dim", { hasText: "°" }).first().dblclick();
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "45");
await page.keyboard.press("Enter");
await wait(600);
check("45 に変えると、2 本の線は 45°", Math.abs((await acute()) - 45) < 0.05, String(await acute()));
await page.screenshot({ path: "screenshots/v078-03-angle45.png" });
// 120 にすると鈍角も作れる
await page.locator(".sk-dim", { hasText: "°" }).first().dblclick();
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "120");
await page.keyboard.press("Enter");
await wait(600);
check("120 に変えると、鋭角は 60°（鈍角 120° に開く）", Math.abs((await acute()) - 60) < 0.05, String(await acute()));
await page.screenshot({ path: "screenshots/v078-04-angle120.png" });

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
