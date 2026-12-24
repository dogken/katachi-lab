// 追加チュートリアル（ミラー・計測と図面・トリム・パターン）を実際の操作でたどる E2E テスト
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
const step = () => page.evaluate(() => window.__app.learn.tutStep);
const total = () => page.evaluate(() => window.__app.learn.tutorial?.steps.length ?? -1);
const shot = (n) => page.screenshot({ path: `screenshots/${n}.png` });
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(120);
};
const clickWorld = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.vp.worldToScreen(p), p);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(80);
  await page.mouse.click(x, y);
  await wait(200);
};
const startTut = async (id) => {
  await page.evaluate((id) => window.__app.learn.startTutorial(id), id);
  await wait(300);
};
const newDoc = async () => {
  await page.click('[data-cmd="file"]');
  await page.locator(".menu button", { hasText: "新規パーツ" }).click();
  const b = page.locator(".dialog .btn.filled");
  if (await b.count()) await b.click();
  await wait(800);
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(800);

// ---------- ミラー ----------
await startTut("mirror");
check("ミラー：開始時はモデル待ち", (await step()) === 0);
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
check("ミラー：サンプルで次へ", (await step()) === 1, `step=${await step()}`);
check("ミラー：ミラーボタンを強調", (await page.locator('[data-cmd="mirror"].tut-highlight').count()) === 1);
await page.locator(".tree-item", { hasText: "壁の押し出し" }).click();
await page.click('[data-cmd="mirror"]');
await wait(1500);
await page.click(".prop .btn.filled");
await wait(1800);
check("ミラー：完了", (await step()) === (await total()), `step=${await step()}/${await total()}`);

// ---------- 計測と図面 ----------
await startTut("measure-drawing");
await wait(300);
check("計測：モデルがあるので次へ", (await step()) === 1, `step=${await step()}`);
await page.click('[data-cmd="measure"]');
await wait(500);
check("計測：パネルを開いて次へ", (await step()) === 2, `step=${await step()}`);
await clickWorld([10, 8, 0]);
await wait(1000);
await clickWorld([-32, 30, 0]); // 左の壁の内側の面
await wait(1500);
check("計測：2つ測って次へ", (await step()) === 3, `step=${await step()}`);
await page.keyboard.press("Escape");
await page.click('[data-cmd="drawing"]');
await page.waitForSelector(".drawing-overlay svg", { timeout: 20000 });
await wait(300);
await page.keyboard.press("Escape");
await wait(300);
check("計測と図面：完了", (await step()) === (await total()), `step=${await step()}/${await total()}`);
await shot("40-tut-measure-done");

// ---------- トリム ----------
await newDoc();
await startTut("trim");
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1000);
check("トリム：スケッチ開始で次へ", (await step()) === 1, `step=${await step()}`);
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(30, 20);
await page.keyboard.press("l");
await clickSk(15, -8);
await clickSk(15, 28);
await page.keyboard.press("Escape");
await wait(200);
check("トリム：はみ出し線で次へ", (await step()) === 2, `step=${await step()}`);
await page.keyboard.press("t");
await clickSk(15, -4);
check("トリム：片側だけではまだ進まない", (await step()) === 2, `step=${await step()}`);
await clickSk(15, 24);
await wait(200);
check("トリム：両側を切ると次へ", (await step()) === 3, `step=${await step()}`);
await shot("41-tut-trim");
await page.keyboard.press("Control+Enter");
await wait(800);
check("トリム：完了", (await step()) === (await total()), `step=${await step()}/${await total()}`);

// ---------- パターン ----------
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
await startTut("patterns");
await wait(300);
check("パターン：穴があるので次へ", (await step()) === 1, `step=${await step()}`);
await page.locator(".tree-item", { hasText: "取り付け穴" }).click();
await page.click('[data-cmd="linpattern"]');
await wait(500);
await page.locator(".prop .switch-row", { hasText: "方向1を反転" }).click();
await page.locator('.prop input[aria-label="間隔1"]').fill("15");
await page.locator('.prop input[aria-label="個数1（元を含む）"]').fill("2");
await wait(1500);
await page.click(".prop .btn.filled");
await wait(1800);
check("パターン：直線パターンで次へ", (await step()) === 2, `step=${await step()}`);
// 元の穴の直径を変える
await page.locator(".tree-item", { hasText: "スケッチ3" }).dblclick();
await wait(1200);
await page.locator(".sk-dim", { hasText: "8" }).first().dblclick();
await page.fill(".dim-input input", "6");
await page.keyboard.press("Enter");
await wait(300);
await page.keyboard.press("Control+Enter");
await wait(1800);
check("パターン：元の穴の変更で次へ", (await step()) === 3, `step=${await step()}`);
const holeVolOk = await page.evaluate(() => [...window.__app.lastStatus.values()].every((s) => s.ok));
check("パターン：直径変更後も全フィーチャー成功", holeVolOk);
await page.locator(".tree-item", { hasText: "取り付け穴" }).click();
await page.click('[data-cmd="circpattern"]');
await wait(500);
await page.locator('.prop input[aria-label="個数（元を含む）"]').fill("4");
await wait(1500);
await page.click(".prop .btn.filled");
await wait(1800);
check("パターン：完了", (await step()) === (await total()), `step=${await step()}/${await total()} ${JSON.stringify(await page.evaluate(() => [...window.__app.lastStatus.values()].filter((s) => !s.ok)))}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(600);
await shot("42-tut-patterns");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
