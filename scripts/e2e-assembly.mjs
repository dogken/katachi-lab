// アセンブリ（チュートリアル「組み立てよう」）を実際の操作でたどる E2E テスト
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
const shot = (n) => page.screenshot({ path: `screenshots/${n}.png` });
const clickWorld = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.vp.worldToScreen(p), p);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(80);
  await page.mouse.click(x, y);
  await wait(300);
};
const insertSample = async (label) => {
  await page.click('[data-cmd="insert-sample"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).click();
  await wait(2500);
};
const pin = () => page.evaluate(() => window.__app.asm.asm.components.find((c) => c.part.name === "段付きピン"));

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(800);

await page.evaluate(() => window.__app.learn.startTutorial("assembly"));
await wait(300);
await page.click('[data-cmd="assembly"]');
await wait(800);
check("アセンブリ画面へ", (await page.evaluate(() => window.__app.mode)) === "assembly" && (await step()) === 1, `step=${await step()}`);
await insertSample("取り付けブラケット");
check("ブラケット挿入（固定）", (await page.evaluate(() => window.__app.asm.asm.components[0]?.grounded)) === true && (await step()) === 2);
await insertSample("段付きピン");
const p0 = await pin();
check("ピン挿入（横に配置）", !!p0 && p0.pos[0] > 50 && (await step()) === 3, JSON.stringify(p0?.pos));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(700);
await shot("50-asm-inserted");

// 一致：ベース上面 → （下から見て）ピンの頭の裏
await page.click('[data-cmd="mate-coincident"]');
await wait(200);
await clickWorld([0, 8, 0]);
await page.evaluate(() => window.__app.vp.setView("bottom"));
await wait(700);
const px = p0.pos[0];
await clickWorld([px + 5.5, 0, 0]);
await wait(1500);
const p1 = await pin();
check("一致合致：頭の裏がベース上面の高さ（y=8）", !!p1 && Math.abs(p1.pos[1] - 8) < 1e-6 && (await step()) === 4, `pos=${p1?.pos.map((v) => v.toFixed(3))} step=${await step()}`);

// 同心：穴の内面 → ピンの軸の外周
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(700);
await page.click('[data-cmd="mate-concentric"]');
await wait(200);
await clickWorld([20 - 2.83, 7, 12 - 2.83]);
const first = await page.evaluate(() => window.__app.asm.mateTool?.first?.geom);
check("同心：1つ目に穴の軸を選択", first?.kind === "axis", JSON.stringify(first));
await clickWorld([p1.pos[0] + 2.83, -10, p1.pos[2] + 2.83]);
await wait(1500);
const p2 = await pin();
check("同心合致：ピンが穴の軸 (20, *, 12) に入る", !!p2 && Math.abs(p2.pos[0] - 20) < 1e-6 && Math.abs(p2.pos[2] - 12) < 1e-6 && Math.abs(p2.pos[1] - 8) < 1e-6, `pos=${p2?.pos.map((v) => v.toFixed(3))}`);
check("チュートリアル完了", (await step()) === 5, `step=${await step()}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(700);
await shot("51-asm-mated");

// 合致の削除と Undo
await page.locator("[data-mate] button").last().click();
await wait(800);
check("合致を削除", (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 1);
await page.keyboard.press("Control+z");
await wait(800);
check("Undo で合致が戻る", (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 2);

// 移動（合致があるので、自由な方向＝軸まわり以外は戻される）
await page.locator(`[data-comp="${p2.id}"]`).click();
await page.locator(".asm-grid .btn", { hasText: "X＋" }).click();
await wait(1200);
const p3 = await pin();
check("合致で拘束された方向には動かない", Math.abs(p3.pos[0] - 20) < 1e-6, `pos=${p3.pos.map((v) => v.toFixed(3))}`);

// パーツに戻る
await page.click('[data-cmd="exit-assembly"]');
await wait(1500);
check("パーツ編集に戻る", (await page.evaluate(() => window.__app.mode)) === "model" && (await page.locator(".tree-item.ref").count()) === 4);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
