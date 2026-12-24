// v0.7.4：2 つ選ぶ寸法は、もう一度クリックした所に置く／寸法の値は小数第 2 位まで／スライサーに送る（ブラウザ版）
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP", acceptDownloads: true });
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
const moveSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps: 4 }); await wait(200); };
const preview = () => page.evaluate(() => { const d = document.querySelector(".sk-dim.preview"); return d ? d.textContent : null; });

// 保存先を選ぶ画面の代わりに、ブラウザの中の小さな保存場所（OPFS）に保存する
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => {
    sessionStorage.setItem("lastSave", o.suggestedName);
    return fileFor(o.suggestedName);
  };
  window.__opfsHead = async (name) => new TextDecoder().decode((await (await (await fileFor(name)).getFile()).arrayBuffer()).slice(0, 5));
});
await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 平行な 2 本の線（間隔 20.004）と、斜めの線
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const sketch = {
  points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "c", x: 0, y: 20.004 }, { id: "d", x: 40, y: 20.004 }, { id: "e", x: 60, y: 0 }, { id: "f", x: 90.123, y: 13.3333 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "c", p2: "d" }, { id: "l3", type: "line", p1: "e", p2: "f" }],
  constraints: [],
};
await page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "寸法", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch }] }), [sketch, plane]);
await wait(800);
await page.evaluate(() => window.__app.enterSketch("s1"));
await wait(1000);
await page.evaluate(() => window.__app.editor.setTool("dimension"));

// ---------- 2 つ選ぶ寸法：2 つ目ではまだ置かない ----------
await clickSk(20, 0);
await clickSk(20, 20.004);
await wait(200);
check("2 つ目をクリックしても、値の入力欄はまだ出ない", (await page.locator(".dim-input input").count()) === 0);
await moveSk(55, 10);
check("2 つ目のあとも、プレビュー（間隔 20）がマウスに付いてくる", (await preview()) === "20", String(await preview()));
const pv1 = await page.evaluate(() => { const d = document.querySelector(".sk-dim.preview"); const r = d.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
const [ex, ey] = await sk(55, 10);
check("プレビューの数字はマウスの位置にある", Math.hypot(pv1[0] - ex, pv1[1] - ey) < 12, JSON.stringify([pv1, [ex, ey]]));
check("段階の表示：「数字の位置」がいまここ", await page.evaluate(() => document.querySelector('[data-tool-field="place"]')?.dataset.state === "active"));
await page.screenshot({ path: "screenshots/v074-01-dim-follow.png" });
// もう一度クリック → その位置に置く
await clickSk(55, 10);
await wait(200);
check("もう一度クリックすると、値の入力欄が出る", (await page.locator(".dim-input input").count()) === 1);
await page.locator(".dim-input input").press("Enter");
await wait(400);
const c = await page.evaluate(() => window.__app.editor.sk.constraints.find((k) => k.type === "distance"));
check("寸法は、2 回目にクリックした位置（x = 55）に置かれる", !!c && Math.abs(c.labelPos[0] - 55) < 1 && Math.abs(c.labelPos[1] - 10) < 1, JSON.stringify(c?.labelPos));
// ---------- 小数第 2 位まで ----------
const lab = await page.evaluate(() => [...document.querySelectorAll(".sk-dim:not(.preview)")].map((d) => d.textContent));
check("寸法の値は小数第 2 位まで（20.004 → 20）", lab.includes("20"), JSON.stringify(lab));
await page.evaluate(() => window.__app.editor.setTool("dimension"));
await clickSk(75, 6.67);
await moveSk(70, 20);
check("斜めの線の長さのプレビューは小数第 2 位まで（32.9418… → 32.94）", (await preview()) === "32.94", String(await preview()));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.click('[data-tool="line"]');
const [lx, ly] = await sk(0, -20);
await page.mouse.click(lx, ly);
await moveSk(12.3456, -20);
const live = await page.evaluate(() => [...document.querySelectorAll(".sk-live")].map((d) => d.textContent).join("|"));
check("線を描いている間の長さも小数第 2 位まで", /^12\.35$/.test(live) || live.includes("12.35"), live);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.click('[data-cmd="finish-sketch"]');
await wait(600);

// ---------- スライサーに送る（ブラウザ版） ----------
const rect = { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 30, y: 0 }, { id: "c", x: 30, y: 20 }, { id: "d", x: 0, y: 20 }], entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }], constraints: [] };
await page.evaluate(([rect, plane]) => window.__store.load({ version: 1, name: "プリント部品", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch: rect }, { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 5, direction: "normal", op: "new" }] }), [rect, plane]);
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.click('[data-cmd="slicer"]');
await wait(400);
check("「スライサーに送る」のダイアログ", (await page.locator(".dialog .slicer").count()) === 1);
check("ブラウザ版では、直接開けないことと保存のしかたを説明", (await page.locator(".slicer-web").count()) === 1);
const fmts = await page.$$eval("[data-slicer-fmt]", (els) => els.map((e) => e.dataset.slicerFmt));
check("形式：3MF・STL・OBJ・STEP（3MF が最初に選ばれている）", JSON.stringify(fmts) === '["3mf","stl","obj","step"]' && (await page.locator('[data-slicer-fmt="3mf"].on').count()) === 1, JSON.stringify(fmts));
await page.screenshot({ path: "screenshots/v074-02-slicer-web.png" });
await page.click('[data-slicer-fmt="stl"]');
await page.locator(".dialog .btn.filled", { hasText: "ファイルを保存" }).click();
await page.waitForFunction(() => !!sessionStorage.getItem("lastSave"), null, { timeout: 20000 }).catch(() => {});
await wait(500);
const name = await page.evaluate(() => sessionStorage.getItem("lastSave"));
const head = name ? await page.evaluate((n) => window.__opfsHead(n), name) : "";
check("「ファイルを保存」で STL を保存（中身は STL）", /\.stl$/.test(name ?? "") && /^(solid|\S)/.test(head), `${name} ${JSON.stringify(head)}`);
check("選んだ形式を覚える", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-slicer")).fmt === "stl"));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
