// v0.3.2：何も描かなかったスケッチは残さない・右クリックの「スケッチを編集」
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
const features = () => page.evaluate(() => window.__store.doc.features.map((f) => f.name));
const menuItems = () => page.locator(".menu button").allTextContents();
const closeMenu = async () => { await page.keyboard.press("Escape"); await page.mouse.click(700, 840); await wait(200); };

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- 何も描かずにスケッチを終える → 残らない ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1000);
check("スケッチを始めるとツリーに「スケッチ1」", (await features()).join() === "スケッチ1");
await page.click('[data-cmd="finish-sketch"]');
await wait(800);
check("何も描かずに終えると、スケッチは消える", (await features()).length === 0, JSON.stringify(await features()));
check("消したことは Undo の履歴にも残らない（元に戻すボタンが押せない）", await page.evaluate(() => !window.__store.canUndo()));
check("お知らせを表示", (await page.locator(".snackbar").last().innerText().catch(() => "")).includes("作りませんでした"));
// もう一度：次のスケッチの名前は「スケッチ1」のまま
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1000);
check("次に作るスケッチも「スケッチ1」（番号が飛ばない）", (await features()).join() === "スケッチ1");
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(30, 20);
await page.keyboard.press("Escape");
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
check("描いたスケッチは残る", (await features()).join() === "スケッチ1");

// ---------- 既存のスケッチの図形を全部消して終える ----------
await page.locator(".tree-item", { hasText: "スケッチ1" }).dblclick();
await wait(1000);
await page.keyboard.press("Control+a").catch(() => {});
await page.evaluate(() => {
  const ed = window.__app.editor;
  ed.selection = new Set(ed.sk.entities.map((e) => e.id));
  ed.deleteSelection();
});
await wait(300);
await page.click('[data-cmd="finish-sketch"]');
await wait(800);
check("どこにも使われていないスケッチを空にして終えると、消える（Undo で戻せる）", (await features()).length === 0 && (await page.evaluate(() => window.__store.canUndo())));
await page.keyboard.press("Control+z");
await wait(500);
await page.keyboard.press("Control+z");
await wait(800);
check("Undo で四角のスケッチが戻る", (await features()).join() === "スケッチ1" && (await page.evaluate(() => window.__store.sketches()[0].sketch.entities.length)) === 4, JSON.stringify(await features()));

// ---------- 右クリック：スケッチを編集 ----------
// ツリーの「正面」
await page.locator(".tree-item.ref", { hasText: "正面" }).click({ button: "right" });
await wait(300);
let items = await menuItems();
check("ツリーの「正面」の右クリックに「スケッチを編集：スケッチ1」", items.some((t) => t.includes("スケッチを編集：スケッチ1")), items.join(" / "));
check("「この平面にスケッチ」もある", items.some((t) => t.includes("この平面にスケッチ")));
await page.locator(".menu button", { hasText: "スケッチを編集：スケッチ1" }).click();
await wait(1000);
check("選ぶと、そのスケッチの編集になる（新しいスケッチは作らない）", (await page.evaluate(() => window.__app.mode === "sketch" && window.__app.editor.feature.name === "スケッチ1")) && (await features()).length === 1);
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
// ほかの平面には出ない
await page.locator(".tree-item.ref", { hasText: "右側面" }).click({ button: "right" });
await wait(300);
items = await menuItems();
check("スケッチの無い平面（右側面）には出ない", !items.some((t) => t.includes("スケッチを編集")), items.join(" / "));
await closeMenu();

// 押し出して、立体の面を右クリック
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
{
  // 上面（y = 20）
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([15, 20, 5]));
  await page.mouse.click(x, y, { button: "right" });
  await wait(800);
  items = await menuItems();
  check("押し出しの面の右クリックに「スケッチを編集：スケッチ1」（元のスケッチ）", items.some((t) => t.includes("スケッチを編集：スケッチ1")) && items.some((t) => t.includes("フィーチャーを編集")), items.join(" / "));
  await closeMenu();
}
{
  // スケッチと同じ平面にある面（正面 z = 0 の面は裏側なので、手前の z = 10 の面ではなく、背面から）
  await page.evaluate(() => window.__app.vp.setView("back"));
  await wait(500);
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([15, 10, 0]));
  await page.mouse.click(x, y, { button: "right" });
  await wait(800);
  items = await menuItems();
  const n = items.filter((t) => t.includes("スケッチを編集：スケッチ1")).length;
  check("スケッチと同じ平面の面でも「スケッチを編集」は 1 つだけ（重複しない）", n === 1, items.join(" / "));
  await page.screenshot({ path: "screenshots/v032-01-face-menu.png" });
  await closeMenu();
}

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
