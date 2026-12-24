// v0.7.8：SolidCraft と比べて足した機能 ①方眼とマウスの座標 ②スケッチの表示の切り替え ③ツリーの目のアイコン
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
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(200);
};
const ed = (fn) => page.evaluate(fn);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- ① 方眼とマウスの座標 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
const grid = () => ed(() => { const g = window.__app.editor.gridGroup; return { n: g.children.length, step: window.__app.editor.grid.step }; });
const g0 = await grid();
check("スケッチを始めると方眼が出る（細い線と太い線）", g0.n === 2 && g0.step > 0, JSON.stringify(g0));
{
  const [x, y] = await sk(12.3, 4.5);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(150);
}
const coord = await page.locator(".sk-coord.on").innerText().catch(() => "");
check("マウスのそばに座標が出る", /^12\.\d\d, 4\.\d\d mm$/.test(coord), coord);
await page.screenshot({ path: "screenshots/v078b-01-grid.png" });
// 拡大すると目が細かくなる
await page.evaluate(() => window.__app.vp.scaleViewAbout([0, 0, 0], 0.2));
await wait(400);
const g1 = await grid();
check("拡大すると、方眼の目が細かくなる", g1.step < g0.step, `${g0.step} → ${g1.step}`);
await page.evaluate(() => window.__app.vp.scaleViewAbout([0, 0, 0], 5));
await wait(400);
// 方眼に吸い付く
await page.click('[data-cmd="grid-snap"]');
await wait(200);
const step = (await grid()).step;
await page.keyboard.press("l");
await clickSk(step * 3 + step * 0.3, step * 2 - step * 0.2);
await clickSk(step * 8 + step * 0.2, step * 5 + step * 0.3);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await wait(200);
const pts = await ed(() => window.__app.editor.sk.points.filter((p) => p.id !== "o").map((p) => [p.x, p.y]));
const onGrid = pts.every(([x, y]) => Math.abs(x / step - Math.round(x / step)) < 1e-6 && Math.abs(y / step - Math.round(y / step)) < 1e-6);
check("方眼に吸い付く：線の端が方眼の交点に乗る", pts.length === 2 && onGrid, JSON.stringify(pts) + ` step=${step}`);
await page.click('[data-cmd="grid-snap"]');
// 方眼を消す
await page.click('[data-cmd="sketch-grid"]');
await wait(300);
check("方眼ボタンで方眼が消える", (await grid()).n === 0);
await page.click('[data-cmd="sketch-grid"]');
await wait(300);
check("もう一度押すと出る", (await grid()).n === 2);

// ---------- ② 寸法・点の表示の切り替え ----------
await page.keyboard.press("d");
{
  const [[ax, ay], [bx, by]] = pts;
  await clickSk((ax + bx) / 2, (ay + by) / 2);
  await clickSk((ax + bx) / 2 - 5, (ay + by) / 2 + 8);
}
await page.waitForSelector(".dim-input input");
await page.keyboard.press("Enter");
await wait(400);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
// ラベルは次の描画で画面に入るので、少し待つ
await page.waitForFunction(() => document.querySelectorAll(".sk-dim").length > 0, null, { timeout: 3000 }).catch(() => {});
check("寸法が 1 つ出ている", (await page.locator(".sk-dim").count()) === 1);
await page.click('[data-cmd="show-dims"]');
await wait(300);
check("寸法表示を切ると、寸法の数字が消える", (await page.locator(".sk-dim").count()) === 0);
check("寸法そのものは残っている（効いている）", (await ed(() => window.__app.editor.sk.constraints.filter((c) => c.type === "distance").length)) === 1);
await page.click('[data-cmd="show-dims"]');
await wait(300);
check("もう一度押すと出る", (await page.locator(".sk-dim").count()) === 1);
const nPts = () => ed(() => { let n = 0; window.__app.editor.group.traverse((o) => { if (o.isPoints) n = o.geometry.getAttribute("position").count; }); return n; });
const p0 = await nPts();
await page.click('[data-cmd="show-points"]');
await wait(300);
const p1 = await nPts();
check("点表示を切ると、点は原点だけになる", p0 >= 3 && p1 === 1, `${p0} → ${p1}`);
await page.click('[data-cmd="show-points"]');
await page.keyboard.press("Control+Enter");
await wait(800);
check("スケッチを終えると、座標の表示も消える", (await page.locator(".sk-coord.on").count()) === 0);

// ---------- ③ ツリーの目のアイコン ----------
const rect = (id, x0, y0, x1, y1) => ({
  points: [{ id: `${id}a`, x: x0, y: y0 }, { id: `${id}b`, x: x1, y: y0 }, { id: `${id}c`, x: x1, y: y1 }, { id: `${id}d`, x: x0, y: y1 }],
  entities: [{ id: `${id}1`, type: "line", p1: `${id}a`, p2: `${id}b` }, { id: `${id}2`, type: "line", p1: `${id}b`, p2: `${id}c` }, { id: `${id}3`, type: "line", p1: `${id}c`, p2: `${id}d` }, { id: `${id}4`, type: "line", p1: `${id}d`, p2: `${id}a` }],
  constraints: [],
});
await page.evaluate((r) => window.__store.load({ version: 1, name: "目", features: [
  { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: r },
  { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 20, direction: "normal", op: "new" },
  { id: "p1", type: "refplane", name: "参照平面1", base: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, offset: 40 },
] }), rect("r", 0, 0, 60, 40));
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(500);
const vis = () => ed(() => { const v = window.__app.vp; return { body: v.modelGroup.visible, XY: v.planeMeshes.get("XY").visible, ref: v.planeMeshes.has("p1"), sk: v.sketchList.length }; });
check("はじめ：ボディ・基準面・参照平面が見える", JSON.stringify(await vis()) === JSON.stringify({ body: true, XY: true, ref: true, sk: 0 }), JSON.stringify(await vis()));
await page.locator('.tree-item[data-tree="bodies"] .eye').click();
await wait(600);
check("ボディの目 → ボディが消える", !(await vis()).body);
await page.locator(".tree-item.ref", { hasText: "正面" }).locator(".eye").click();
await wait(600);
check("正面の目 → 正面の基準面だけ消える", !(await vis()).XY);
await page.locator(".tree-item", { hasText: "参照平面1" }).locator(".eye").click();
await wait(600);
check("参照平面の目 → 参照平面が消える", !(await vis()).ref);
await page.locator(".tree-item", { hasText: "スケッチ1" }).locator(".eye").click();
await wait(600);
check("スケッチの目 → 使い終わったスケッチも表示できる", (await vis()).sk === 1);
await page.screenshot({ path: "screenshots/v078b-02-eyes.png" });
check("隠したものは、ファイルに残る", JSON.stringify(await ed(() => window.__store.doc.hidden?.slice().sort())) === JSON.stringify(["XY", "bodies", "p1"]));
await page.keyboard.press("Control+z");
await wait(600);
await page.keyboard.press("Control+z");
await wait(600);
await page.keyboard.press("Control+z");
await wait(600);
await page.keyboard.press("Control+z");
await wait(600);
check("元に戻す（4 回）で、隠す前に戻る", (await vis()).body && (await vis()).XY && (await vis()).ref);

// ---------- ④ 画面下の視点ボタン ----------
const cam = () => ed(() => window.__app.vp.cameraState());
check("3D 画面の下に視点のボタンがある", (await page.locator(".vp-navbar [data-nav]").count()) >= 9);
const z0 = (await cam()).zoom;
await page.click('.vp-navbar [data-nav="zoom-in"]');
await wait(200);
check("拡大ボタンで大きくなる", (await cam()).zoom > z0 * 1.2, `${z0} → ${(await cam()).zoom}`);
// 回転ボタン → 左ドラッグで回る（選択はされない）
await page.click('.vp-navbar [data-nav="rotate"]');
check("回転ボタンが押された状態になる", await page.locator('.vp-navbar [data-nav="rotate"].on').count() === 1);
const c0 = await cam();
{
  const box = await page.locator(".viewport canvas").first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 40, { steps: 10 });
  await page.mouse.up();
  await wait(300);
}
const c1 = await cam();
check("左ドラッグで回転する", Math.hypot(c1.pos[0] - c0.pos[0], c1.pos[1] - c0.pos[1], c1.pos[2] - c0.pos[2]) > 5);
check("回転中のドラッグでは、何も選ばれない", (await ed(() => window.__app.vp.selection.length)) === 0);
await page.keyboard.press("Escape");
await wait(100);
check("Esc で回転ボタンが戻る", (await ed(() => window.__app.vp.leftNav)) === null && (await page.locator('.vp-navbar [data-nav="rotate"].on').count()) === 0);
await page.click('.vp-navbar [data-nav="iso"]');
await wait(600);
await page.screenshot({ path: "screenshots/v078b-03-navbar.png" });

// ---------- ⑤ 名前付きビュー ----------
await page.click('.vp-navbar [data-nav="views"]');
await page.locator(".menu button", { hasText: "いまの向きを保存" }).click();
await page.waitForSelector(".dialog input");
await page.fill(".dialog input", "斜め上");
await page.locator(".dialog .btn.filled").click();
await wait(300);
const saved = await cam();
check("名前付きビューがパーツに保存される", (await ed(() => window.__store.doc.views?.map((v) => v.name).join(","))) === "斜め上");
await page.click('.vp-navbar [data-nav="normal"]');
await wait(600);
check("垂直表示（何も選んでいなければ正面）で向きが変わる", Math.abs((await cam()).pos[2] - saved.pos[2]) > 1 || Math.abs((await cam()).pos[0] - saved.pos[0]) > 1);
await page.click('.vp-navbar [data-nav="views"]');
await page.screenshot({ path: "screenshots/v078b-04-views-menu.png" });
await page.locator(".menu button", { hasText: "斜め上" }).click();
await wait(700);
const back = await cam();
check("名前付きビューを選ぶと、保存した向きに戻る", Math.hypot(back.pos[0] - saved.pos[0], back.pos[1] - saved.pos[1], back.pos[2] - saved.pos[2]) < 0.01 && Math.abs(back.zoom - saved.zoom) < 1e-6);

// ---------- ⑥ タブ ----------
const tabs = () => page.locator(".doc-tabs .doc-tab").count();
check("はじめはタブ 1 つ", (await tabs()) === 1);
const vol0 = await ed(() => window.__app.volume);
await page.click('[data-cmd="new-tab"]');
await wait(800);
check("＋ で新しいタブ（いまのパーツは閉じない）", (await tabs()) === 2 && (await ed(() => window.__store.doc.features.length)) === 0);
await page.evaluate(() => window.__app.loadSample(true));
await page.waitForFunction(() => (window.__app.volume ?? 0) > 40000, null, { timeout: 30000 });
check("空のタブにはそのままサンプルを読み込む（タブは増えない）", (await tabs()) === 2);
await page.screenshot({ path: "screenshots/v078b-05-tabs.png" });
await page.locator(".doc-tabs button.doc-tab", { hasText: "目" }).click();
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) < 1, vol0, { timeout: 30000 }).catch(() => {});
await wait(500);
check("タブを切り替えると、前のパーツに戻る（形・名前）", (await ed(() => window.__store.doc.name)) === "目" && Math.abs((await ed(() => window.__app.volume)) - vol0) < 1);
check("元に戻すの履歴も戻る", await ed(() => window.__store.canUndo()));
check("名前付きビューも、そのパーツのもの", (await ed(() => window.__store.doc.views?.length)) === 1);
await page.locator(".doc-tabs button.doc-tab").first().locator(".tab-close").click();
await wait(800);
check("ほかのタブを閉じる（未保存の変更がなければ確認なし）", (await tabs()) === 1 && (await ed(() => window.__store.doc.name)) === "目");

// ---------- ⑦ 不具合・要望の報告 ----------
await page.click('[data-cmd="report"]');
await page.waitForSelector(".dialog textarea");
await page.fill(".dialog textarea", "テストの報告です");
await page.screenshot({ path: "screenshots/v078b-06-report.png" });
const downloads = [];
page.on("download", (d) => downloads.push(d));
await page.locator(".dialog .btn.filled").click();
await wait(1500);
const names = downloads.map((d) => d.suggestedFilename());
check("報告：PNG と JSON の 2 つを保存する", names.some((n) => /^katachi-report-.*\.png$/.test(n)) && names.some((n) => /^katachi-report-.*\.json$/.test(n)), names.join(", "));
const jd = downloads.find((d) => d.suggestedFilename().endsWith(".json"));
if (jd) {
  const fs = await import("node:fs");
  const info = JSON.parse(fs.readFileSync(await jd.path(), "utf8"));
  check("報告の中身：コメント・版・モデル", info.comment === "テストの報告です" && /^\d+\.\d+\.\d+$/.test(info.version) && info.doc?.features?.length === 3, JSON.stringify({ c: info.comment, v: info.version, n: info.doc?.features?.length }));
}

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
