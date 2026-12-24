// 学習：演習問題（自動採点）と SOLIDWORKS / Fusion 対応表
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
const gradeNow = async () => {
  await page.click('[data-ex="grade"]');
  await page.waitForSelector("[data-ex-result]", { timeout: 30000 });
  await wait(200);
  return page.locator("[data-ex-result]").getAttribute("data-ex-result");
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(800);

// ---------- 演習 ----------
await page.locator(".learn .tab", { hasText: "チュートリアル" }).click();
await wait(300);
check("演習問題の一覧（5 問）", (await page.locator("[data-ex-card]").count()) === 5);
await page.click('[data-ex-card="ex-plate"]');
await wait(300);
check("演習を開く（課題文・ヒント・採点ボタン）", (await page.locator('[data-ex-run="ex-plate"]').count()) === 1 && (await page.locator(".ex-hints").count()) === 1);
// お手本の図面
await page.click('[data-ex="drawing"]');
await page.waitForSelector(".drawing-overlay svg", { timeout: 30000 });
await wait(300);
check("お手本の図面（4×⌀6 の穴・外形 60）", (await page.locator('[data-callout="4×⌀6"]').count()) === 1 && (await page.locator(".sheet-holder svg text").allTextContents()).includes("60"));
await page.screenshot({ path: "screenshots/84-exercise-drawing.png" });
await page.keyboard.press("Escape");
await wait(300);
// まだ何も作っていない
check("採点：ボディがないと「もう少し」", (await gradeNow()) === "fail" && (await page.locator("[data-ex-result]", { hasText: "まだボディがありません" }).count()) === 1);
// 穴を 1 つ忘れたモデル（ユーザーが作った想定）
await page.evaluate(async () => {
  const { EXERCISES } = await import("/src/learn/exercises.ts");
  const d = EXERCISES[0].doc();
  d.features[0].sketch.entities.pop();
  window.__store.load(d);
});
await wait(2000);
check("採点：穴が足りないと不合格（体積の助言）", (await gradeNow()) === "fail" && (await page.locator("[data-ex-result]", { hasText: "多く" }).count()) === 1);
await page.screenshot({ path: "screenshots/85-exercise-fail.png" });
// 正しい形を、別の向き（正面に描いて押し出し）で作ったモデル
await page.evaluate(async () => {
  const ops = await import("/src/sketch/ops.ts");
  const sk = ops.emptySketch();
  ops.addRectangle(sk, [0, 0], [60, 40]);
  for (const [x, y] of [[8, 8], [52, 8], [8, 32], [52, 32]]) ops.addCircle(sk, [x, y], 3);
  window.__store.load({ version: 1, name: "わたしのプレート", features: [{ id: "s", type: "sketch", name: "スケッチ1", plane: ops.STD_PLANES.XY, sketch: sk }, { id: "e", type: "extrude", name: "押し出し1", sketchId: "s", distance: 5, direction: "reverse", op: "new" }] });
});
await wait(2000);
check("採点：向き・位置が違っても、同じ形なら合格", (await gradeNow()) === "pass");
await page.screenshot({ path: "screenshots/86-exercise-pass.png" });
await page.locator(".ex-run .icon-btn").first().click();
await wait(300);
check("合格した演習に ✓", (await page.locator('[data-ex-card="ex-plate"].done').count()) === 1);
// 「新しいパーツで始める」
await page.click('[data-ex-card="ex-step"]');
await wait(200);
await page.click('[data-ex="new"]');
await wait(800);
if (await page.locator(".dialog .btn.filled").count()) await page.locator(".dialog .btn.filled").click();
await wait(800);
check("新しいパーツで始める（空のパーツ・演習の名前）", (await page.evaluate(() => window.__store.doc.features.length)) === 0 && (await page.evaluate(() => window.__store.doc.name)) === "段付きブロック", await page.evaluate(() => window.__store.doc.name));

// ---------- 対応表 ----------
await page.locator(".learn .tab", { hasText: "用語辞典" }).click();
await wait(200);
await page.click('[data-gview="map"]');
await wait(200);
const rows = await page.locator(".map-table tr.row").count();
check("対応表：コマンドの一覧（50 行以上）", rows >= 50, String(rows));
await page.locator('input[aria-label="対応表の検索"]').fill("ジョイント");
await wait(200);
const hit = await page.locator(".map-table tr.row").allTextContents();
check("対応表：Fusion の名前（ジョイント）で検索 → 合致", hit.length >= 1 && hit.some((r) => r.includes("合致")), hit.join(" | "));
await page.screenshot({ path: "screenshots/87-term-map.png" });
await page.locator('.map-table tr.row[data-map="mate"]').click();
await wait(300);
check("対応表の行をクリック → 用語の説明", (await page.locator(".learn", { hasText: "アセンブリ内で部品同士の位置関係" }).count()) >= 1);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
