// v0.7.3：ネイビーのダークモード／画面下のタイムライン／表示スタイル（ワイヤーフレーム）／表示プリセット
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
const css = (v) => page.evaluate((v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim(), v);
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("theme", JSON.stringify({ seed: "#00a88f", mode: "dark" })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- ネイビーのダークモード ----------
let [r, g, b] = hex2rgb(await css("--md-sys-color-surface"));
check("ダークモードの背景はネイビー（青みがあり、真っ黒ではない）", b > r + 10 && b > g && b > 30, `rgb(${r},${g},${b})`);
await page.evaluate(() => window.__app.loadSample(false));
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(800);
await page.screenshot({ path: "screenshots/v073-01-navy.png" });
// 設定でブラックにも戻せる
await page.click('[data-cmd="settings"]');
await wait(300);
await page.locator(".settings .segmented button", { hasText: "ブラック" }).click();
await wait(200);
[r, g, b] = hex2rgb(await css("--md-sys-color-surface"));
check("設定で「ブラック」にすると、黒に近い背景", r < 30 && g < 30 && b < 35, `rgb(${r},${g},${b})`);
await page.locator(".settings .segmented button", { hasText: "ネイビー" }).click();
await wait(200);
check("ネイビーの設定は覚えておく", await page.evaluate(() => JSON.parse(localStorage.getItem("theme")).tone === "navy"));

// ---------- 表示プリセット ----------
const presets = await page.$$eval("[data-disp-preset]", (els) => els.map((e) => e.dataset.dispPreset));
check("設定に表示プリセット（標準・すっきり・線で見る・見せる）", ["standard", "clean", "wire", "show"].every((k) => presets.includes(k)), JSON.stringify(presets));
check("いまは「標準」が選ばれている", (await page.locator('[data-disp-preset="standard"].on').count()) === 1);
await page.locator('[data-disp-preset="clean"] .disp-preset-main').click();
await wait(400);
const st1 = await page.evaluate(() => ({ planes: window.__app.vp.planesVisible, axes: window.__app.vp.axesVisible, tl: !document.querySelector(".timeline").hidden }));
check("「すっきり」：基準面・座標軸・タイムラインが消える", !st1.planes && !st1.axes && !st1.tl, JSON.stringify(st1));
await page.screenshot({ path: "screenshots/v073-02-clean.png" });
// 自分のプリセットを保存：ワイヤーフレーム＋透視
await page.locator(".settings .segmented button", { hasText: "ワイヤーフレーム" }).click();
await page.locator(".settings .segmented button", { hasText: "透視投影" }).click();
await wait(200);
await page.locator('[data-disp="name"]').fill("レビュー用");
await page.click('[data-disp="save"]');
await wait(200);
check("いまの表示を「レビュー用」として保存", (await page.locator('[data-disp-preset="user:0"]').innerText()).includes("レビュー用") && (await page.locator('[data-disp-preset="user:0"].on').count()) === 1);
await page.screenshot({ path: "screenshots/v073-03-settings.png" });
await page.locator('[data-disp-preset="standard"] .disp-preset-main').click();
await wait(300);
check("「標準」に戻すと、基準面・タイムラインが戻り、平行投影・面＋エッジ", await page.evaluate(() => window.__app.vp.planesVisible && !document.querySelector(".timeline").hidden && window.__app.vp.projection === "ortho" && window.__app.vp.displayStyle === "shaded-edges"));
await page.locator('[data-disp-preset="user:0"] .disp-preset-main').click();
await wait(300);
check("保存したプリセットを選ぶと、ワイヤーフレーム＋透視投影", await page.evaluate(() => window.__app.vp.displayStyle === "wireframe" && window.__app.vp.projection === "persp"));
await page.keyboard.press("Escape");
await wait(300);
check("ワイヤーフレーム：面は描かず、エッジだけ", await page.evaluate(() => window.__app.vp.faceMeshes.every((m) => !m.visible) && window.__app.vp.edgeLines.some((l) => l.visible)));
await page.screenshot({ path: "screenshots/v073-04-wire.png" });
// 起動し直しても同じ表示
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(800);
check("起動し直しても、最後の表示（ワイヤーフレーム＋透視）のまま", await page.evaluate(() => window.__app.vp.displayStyle === "wireframe" && window.__app.vp.projection === "persp"));
// リボンの表示スタイル → シェーディング
await page.click('[data-cmd="display-style"]');
await wait(200);
await page.locator(".menu button", { hasText: "シェーディング" }).first().click();
await wait(300);
check("リボンの「表示スタイル」で「シェーディング＋エッジ」に戻せる", await page.evaluate(() => window.__app.vp.displayStyle === "shaded-edges" && window.__app.vp.faceMeshes.every((m) => m.visible)));
await page.click('[data-cmd="display-style"]');
await page.locator(".menu button", { hasText: /^.?シェーディング$/ }).click().catch(async () => page.locator(".menu button").nth(1).click());
await wait(300);
check("「シェーディング」：エッジの線を描かない", await page.evaluate(() => window.__app.vp.displayStyle === "shaded" && window.__app.vp.edgeLines.every((l) => !l.visible)));
await page.evaluate(() => window.__app.setDisplay({ style: "shaded-edges", projection: "ortho", timeline: true, planes: true, axes: true }));
await wait(500);

// ---------- タイムライン ----------
const items = await page.$$eval("[data-tl-feature]", (els) => els.map((e) => e.getAttribute("aria-label")));
const n = await page.evaluate(() => window.__store.doc.features.length);
check("タイムラインに、フィーチャーが作った順に全部並ぶ", items.length === n && items[0] === (await page.evaluate(() => window.__store.doc.features[0].name)), JSON.stringify(items));
check("つまみは最後（ロールバックなし）", await page.evaluate(() => { const m = document.querySelector(".tl-marker"); return !!m && !m.nextElementSibling; }));
await page.screenshot({ path: "screenshots/v073-05-timeline.png" });
const v0 = await page.evaluate(() => window.__app.volume);
await page.click('[data-tl="prev"]');
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v0, { timeout: 20000 }).catch(() => {});
await wait(300);
check("「1 つ戻す」で、最後のフィーチャーの前までロールバック", await page.evaluate((n) => window.__store.rollback === window.__store.doc.features[n - 2].id, n) && (await page.evaluate(() => document.querySelectorAll(".tl-item.rolled").length)) === 1);
check("ツリーのロールバックバーも同じ位置", (await page.locator(".rollback-bar").count()) === 1);
// つまみをドラッグして先頭の近くへ
const mk = await page.locator(".tl-marker").boundingBox();
const first = await page.locator(".tl-item").nth(1).boundingBox();
await page.mouse.move(mk.x + mk.width / 2, mk.y + mk.height / 2);
await page.mouse.down();
await page.mouse.move(first.x + first.width + 4, mk.y + mk.height / 2, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(800);
check("つまみをドラッグすると、その位置までロールバック（2 つ目まで）", await page.evaluate(() => window.__store.rollback === window.__store.doc.features[1].id), await page.evaluate(() => window.__store.rollback));
await page.screenshot({ path: "screenshots/v073-06-timeline-rolled.png" });
await page.click('[data-tl="end"]');
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) < 1, v0, { timeout: 20000 }).catch(() => {});
check("「最後まで進める」で元に戻る", await page.evaluate(() => window.__store.rollback === null));
// クリックで選択 → ツリーでも選択
await page.locator(".tl-item").nth(2).click();
await wait(200);
check("タイムラインのアイコンをクリックすると、ツリーでも選ばれる", await page.evaluate(() => document.querySelector(".tree-item.selected")?.dataset.feature === window.__store.doc.features[2].id));
// 右クリックでメニュー
await page.locator(".tl-item").nth(2).click({ button: "right" });
await wait(200);
check("右クリックでメニュー（ツリーと同じ）", (await page.locator(".menu").count()) === 1);
await page.keyboard.press("Escape");
// ダブルクリックで編集
await page.locator(".tl-item").nth(1).dblclick();
await wait(600);
check("ダブルクリックで編集を開く", await page.evaluate(() => !!window.__app.cmd || window.__app.mode === "sketch"));
await page.keyboard.press("Escape");
await wait(300);
// タイムラインをリボンで隠す
await page.click('[data-cmd="timeline"]');
await wait(200);
check("「表示」タブの「タイムライン」で隠せる", await page.evaluate(() => document.querySelector(".timeline").hidden));
await page.click('[data-cmd="timeline"]');

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
