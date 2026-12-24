// v0.7.1：スケッチのプロパティ（左の列）／作図線で描く／中心矩形の対角線 2 本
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
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.click(px, py); await wait(150); };
const ents = () => page.evaluate(() => window.__app.editor.sk.entities);
const propsShown = () => page.evaluate(() => { const p = document.querySelector('[data-panel="sk-props"]'); return !!p && p.getClientRects().length > 0; });

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);

// ---------- 中心矩形：対角線 2 本 ----------
await page.click('[data-tool="crect"]');
await wait(200);
check("描くツールを選ぶと、プロパティに「描く線の種類」", (await propsShown()) && (await page.locator('[data-prop="draw-kind"]').count()) === 1);
await clickSk(0, 0);
const [mx, my] = await sk(20, 10);
await page.mouse.move(mx, my, { steps: 4 });
await wait(150);
await page.screenshot({ path: "screenshots/v071-01-crect-preview.png" });
await clickSk(20, 10);
await wait(300);
let e = await ents();
const diag = e.filter((x) => x.type === "line" && x.construction);
check("中心矩形：線 4 本＋対角線 2 本（作図線）", e.filter((x) => x.type === "line" && !x.construction).length === 4 && diag.length === 2, JSON.stringify(e.map((x) => `${x.type}${x.construction ? "*" : ""}`)));
check("中心矩形は過剰定義にならない", (await page.evaluate(() => window.__app.editor.result.status)) !== "over");
await page.screenshot({ path: "screenshots/v071-02-crect.png" });

// ---------- 作図線で描く ----------
await page.click('[data-tool="line"]');
await page.locator('[data-prop="draw-kind"] button', { hasText: "作図線" }).click();
await wait(150);
check("プロパティで「作図線」を選ぶと、リボンの「作図線で描く」もオン", await page.evaluate(() => window.__app.editor.constructionMode && document.querySelector('[data-cmd="construction-mode"]').classList.contains("active")));
await clickSk(-30, 20);
await clickSk(30, 20);
await page.keyboard.press("Escape");
await wait(200);
e = await ents();
const newest = e[e.length - 1];
check("作図線モードで描いた線は作図線", newest.type === "line" && newest.construction === true);
// Q で普通の線に戻す
await page.click('[data-tool="line"]');
await page.keyboard.press("q");
await wait(100);
check("Q で作図線モードを切り替え", !(await page.evaluate(() => window.__app.editor.constructionMode)));
await clickSk(-30, -20);
await clickSk(30, -20);
await page.keyboard.press("Escape");
await wait(200);
e = await ents();
check("普通の線に戻すと、普通の線", e[e.length - 1].construction !== true);
await page.keyboard.press("Escape");
await wait(200);
check("選択もツールもないときは、プロパティを出さない", !(await propsShown()));

// ---------- 線をクリック → プロパティ ----------
const lineId = e[e.length - 1].id;
await clickSk(0, -20);
await wait(300);
check("線をクリックすると、左にプロパティが出る", await propsShown());
const title = await page.locator(".skp-title").first().innerText();
check("プロパティ：種類・長さ 60・角度 0", title.includes("線") && (await page.locator(".skp-num.ro", { hasText: "長さ" }).innerText()).includes("60") && (await page.locator(".skp-num.ro", { hasText: "角度" }).innerText()).includes("0°"));
await page.screenshot({ path: "screenshots/v071-03-line-props.png" });
// 始点の X を変える
const p1 = (await ents()).find((x) => x.id === lineId).p1;
await page.locator(`[data-prop="${p1}.x"]`).fill("-40");
await page.locator(`[data-prop="${p1}.x"]`).press("Enter");
await wait(300);
check("始点の X を -40 にすると、線が伸びる（長さ 70）", (await page.locator(".skp-num.ro", { hasText: "長さ" }).innerText()).includes("70"));
// 作図線に切り替え
await page.locator('[data-prop="kind"] button', { hasText: "作図線" }).click();
await wait(200);
check("プロパティで、選んだ線を作図線にできる", await page.evaluate((id) => window.__app.editor.sk.entities.find((x) => x.id === id).construction === true, lineId));
check("見出しも「作図線」になる", (await page.locator(".skp-title").first().innerText()).includes("作図線"));
// 拘束の一覧（描いたときの水平拘束）→ 削除
const nCons = await page.locator(".skp-cons li").count();
check("拘束の一覧に、水平拘束がある", nCons >= 1 && (await page.locator(".skp-cons").innerText()).includes("水平"));
await page.locator(".skp-cons li", { hasText: "水平" }).locator("button").click();
await wait(200);
check("一覧から拘束を消せる", (await page.locator(".skp-cons li", { hasText: "水平" }).count()) === 0);

// ---------- 円 → 半径を変える ----------
await page.keyboard.press("Escape");
await page.click('[data-tool="circle"]');
await clickSk(60, 0);
await clickSk(68, 0);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await wait(200);
await clickSk(68, 0);
await wait(300);
check("円をクリック：半径 8", (await page.locator(".skp-title").first().innerText()).includes("円") && (await page.locator('.sk-props input[data-prop$=".r"]').inputValue()) === "8");
await page.locator('.sk-props input[data-prop$=".r"]').fill("5*2");
await page.locator('.sk-props input[data-prop$=".r"]').press("Enter");
await wait(300);
check("半径に式（5*2）を入れると 10 になる", await page.evaluate(() => window.__app.editor.sk.entities.find((x) => x.type === "circle").r === 10));
await page.screenshot({ path: "screenshots/v071-04-circle-props.png" });
// 複数選択 → 付けられる拘束のボタン
await page.keyboard.press("Escape");
await wait(100);
const [ax, ay] = await sk(-10, 20);
await page.mouse.click(ax, ay);
const [bx, by] = await sk(0, -20);
await page.keyboard.down("Shift");
await page.mouse.click(bx, by);
await page.keyboard.up("Shift");
await wait(300);
check("2 本選ぶと「2 個を選択中」と、付けられる拘束（平行など）", (await page.locator(".skp-title").first().innerText()).includes("2 個") && (await page.locator('[data-prop-con="parallel"]').count()) === 1);
await page.screenshot({ path: "screenshots/v071-05-multi.png" });
await page.keyboard.press("Escape");
await wait(200);
check("Esc で選択を外すと、プロパティが消えてツリーに戻る", !(await propsShown()) && (await page.evaluate(() => document.querySelector(".tree-item").getClientRects().length > 0)));

// ---------- 押し出し：作図線は形にならない ----------
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(500);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 }).catch(() => {});
const vol = await page.evaluate(() => window.__app.volume);
check("押し出し：40×20 の四角（＋円）だけで、対角線・作図線は形にならない", Math.abs(vol - (40 * 20 * 10 + Math.PI * 100 * 10)) < 1, String(vol));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
