// スケッチの表示（スケッチ終了後も見える）・ツリーで選んだフィーチャーの強調・右クリックメニュー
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
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.click(px, py); await wait(150); };
const shownSketches = () => page.evaluate(() => window.__app.vp.sketchList.map((s) => ({ id: s.id, hl: s.highlight, n: s.solid.length })));
const featFaces = () => page.evaluate(() => [...window.__app.vp.featureFaces]);
const menuText = () => page.locator(".menu").innerText().catch(() => "");

await page.goto(url);
// v0.7.3 からの画面下のタイムラインを隠す（3D 画面の大きさ＝拡大率に頼ったクリック位置を、前と同じにするため）
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- スケッチ → スマート寸法 → 終了 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(40, 25);
await page.keyboard.press("Escape");
await page.keyboard.press("d");
await clickSk(20, 0);
const [dx, dy] = await sk(20, -8);
await page.mouse.click(dx, dy);
await wait(300);
await page.keyboard.type("60");
await page.keyboard.press("Enter");
await wait(500);
check("スケッチ編集中は、編集中のスケッチを 3D 側では描かない（エディタが描く）", (await shownSketches()).length === 0);
await page.locator('button:has-text("スケッチ終了")').first().click();
await wait(1500);
let s = await shownSketches();
check("スケッチ終了後もスケッチが見える", s.length === 1 && s[0].n > 0, JSON.stringify(s));
check("終了直後はツリーで選択中 → 強調表示", s[0]?.hl === true);
await page.screenshot({ path: "screenshots/90-sketch-visible.png" });
// 何もない所をクリック → 選択解除（強調が消えても表示は残る）
await page.mouse.click(330, 820);
await wait(300);
s = await shownSketches();
check("選択解除しても表示は残る（強調なし）", s.length === 1 && !s[0].hl);

// ---------- 押し出すと隠れる（SOLIDWORKS と同じ） ----------
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => window.__app.volume > 0, null, { timeout: 30000 });
await wait(500);
s = await shownSketches();
check("押し出しに使ったスケッチは隠れる", s.length === 0, JSON.stringify(s));
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await wait(300);
s = await shownSketches();
check("ツリーで選ぶと、使用済みのスケッチも強調して見える", s.length === 1 && s[0].hl);

// ---------- ツリーで選んだフィーチャーの面を強調 ----------
await page.evaluate(() => window.__app.loadSample(false));
await wait(3000);
const nFaces = await page.evaluate(() => window.__app.vp.faceSamples().length);
await page.locator(".tree-item", { hasText: "取り付け穴" }).click();
await page.waitForFunction(() => window.__app.vp.featureFaces.size > 0, null, { timeout: 20000 }).catch(() => {});
let ff = await featFaces();
const holeTypes = await page.evaluate((ids) => window.__app.vp.faceMeshes.filter((m) => ids.includes(m.userData.face.id)).map((m) => m.userData.face.type), ff);
check("「取り付け穴」を選ぶと、穴の面（円筒 2 つ）が強調される", ff.length === 2 && holeTypes.every((t) => t === "CYLINDRE"), JSON.stringify(holeTypes));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/91-feature-highlight.png" });
await page.locator(".tree-item", { hasText: "フィレット1" }).click();
await page.waitForFunction(() => window.__app.vp.featureFaces.size > 0, null, { timeout: 20000 }).catch(() => {});
ff = await featFaces();
const filTypes = await page.evaluate((ids) => window.__app.vp.faceMeshes.filter((m) => ids.includes(m.userData.face.id)).map((m) => m.userData.face.type), ff);
check("「フィレット1」→ 丸めた面だけが強調される", ff.length >= 1 && filTypes.every((t) => t !== "PLANE"), JSON.stringify(filTypes));
await page.locator(".tree-item", { hasText: "ベース押し出し" }).click();
await page.waitForFunction(() => window.__app.vp.featureFaces.size > 0, null, { timeout: 20000 }).catch(() => {});
ff = await featFaces();
check("「ベース押し出し」→ ベースの面が強調される（全部ではない）", ff.length >= 3 && ff.length < nFaces, `${ff.length}/${nFaces}`);
await page.mouse.click(330, 820);
await wait(300);
check("何もない所をクリック → 強調が消える", (await featFaces()).length === 0);

// ---------- 右クリックメニュー ----------
// ツリー
await page.locator(".tree-item", { hasText: "取り付け穴" }).click({ button: "right" });
await wait(300);
let mt = await menuText();
check("ツリーで右クリック → フィーチャーのメニュー（編集・削除）", mt.includes("取り付け穴") && mt.includes("フィーチャーを編集") && mt.includes("削除"), mt.replace(/\s+/g, " ").slice(0, 120));
await page.keyboard.press("Escape");
await wait(200);
// ビュー：穴の面の上で右クリック → 持ち主のフィーチャー
const holePt = await page.evaluate(() => {
  const a = window.__app;
  const m = a.vp.faceMeshes.filter((m) => m.userData.face.type === "PLANE" && Math.abs(m.userData.face.normal?.[1] - 1) < 1e-6).sort((x, y) => y.userData.face.area - x.userData.face.area)[0];
  const f = m.userData.face;
  return a.vp.worldToScreen([f.center[0] - 15, f.center[1], f.center[2]]);
});
await page.mouse.click(holePt[0], holePt[1], { button: "right" });
await wait(1500);
mt = await menuText();
check("ビューの面で右クリック → その面を作ったフィーチャーのメニュー＋「この面にスケッチ」", mt.includes("この面にスケッチ") && mt.includes("フィーチャーを編集") && mt.includes("削除"), mt.replace(/\s+/g, " ").slice(0, 120));
await page.screenshot({ path: "screenshots/92-context-menu.png" });
await page.keyboard.press("Escape");
await wait(200);
// 何もない所で右クリック → 表示メニュー
await page.mouse.click(400, 250, { button: "right" });
await wait(400);
mt = await menuText();
check("何もない所で右クリック → 表示のメニュー", mt.includes("全体表示") && mt.includes("等角"), mt.replace(/\s+/g, " ").slice(0, 80));
await page.keyboard.press("Escape");
// 右ドラッグは今までどおり画面の移動（メニューは出ない）
const cam0 = await page.evaluate(() => window.__app.vp.camera.position.toArray());
await page.mouse.move(700, 450);
await page.mouse.down({ button: "right" });
await page.mouse.move(760, 480, { steps: 6 });
await page.mouse.up({ button: "right" });
await wait(300);
const cam1 = await page.evaluate(() => window.__app.vp.camera.position.toArray());
check("右ドラッグは画面の移動のまま（メニューは出ない）", (await page.locator(".menu").count()) === 0 && cam0.some((v, i) => Math.abs(v - cam1[i]) > 1e-6));
// メニューから削除
const n0 = await page.evaluate(() => window.__store.doc.features.length);
await page.locator(".tree-item", { hasText: "フィレット1" }).click({ button: "right" });
await wait(300);
await page.locator(".menu button", { hasText: "削除" }).click();
await wait(1500);
check("右クリックメニューから削除できる", (await page.evaluate(() => window.__store.doc.features.length)) === n0 - 1 && !(await page.evaluate(() => window.__store.doc.features.some((f) => f.name === "フィレット1"))));

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
