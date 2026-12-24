// チュートリアル「はじめての3Dモデル」を実際のマウス操作でたどる E2E テスト
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
autoReveal(page);
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`[console] ${m.text()}`));
await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.waitForTimeout(800);
let fails = 0;
const check = (name, cond, info = "") => { console.log(`${cond ? "✓" : "✗"} ${name} ${info}`); if (!cond) fails++; };
const step = async () => page.evaluate(() => { const a = window.__app; return { step: a.learn.tutStep, mode: a.mode, tool: a.editor?.tool }; });
const shot = (n) => page.screenshot({ path: `screenshots/${n}.png` });
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps: 4 }); await page.mouse.click(px, py); await page.waitForTimeout(150); };

// 開発サーバーが依存関係の再最適化でページを再読み込みすることがあるため、ようこそ画面が無ければ一度だけ読み直す
if (!(await page.locator(".welcome-card").first().isVisible().catch(() => false))) {
  await page.waitForTimeout(2000);
  if (!(await page.locator(".welcome-card").first().isVisible().catch(() => false))) {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector(".welcome-card", { timeout: 60000 });
  }
}
await page.locator(".welcome-card", { hasText: "チュートリアル" }).click();
await page.waitForTimeout(300);
check("チュートリアル開始", (await step()).step === 0);
check("スケッチボタンが強調表示", await page.locator('[data-cmd="sketch"].tut-highlight').count() === 1);
await shot("10-tut-start");

await page.click('[data-cmd="sketch"]');
await page.waitForTimeout(300);
await page.locator(".tree-item.ref", { hasText: "正面" }).click(); // ツリーからは選択のみ
await page.waitForTimeout(200);
// 平面選択待ちの状態 → ビューポートで正面をクリックする代わりにツリーをダブルクリック
let s = await step();
if (s.mode !== "sketch") { await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick(); await page.waitForTimeout(800); }
s = await step();
check("スケッチモードに入った", s.mode === "sketch", JSON.stringify(s));
check("チュートリアルが「矩形を描く」へ進んだ", s.step === 2, `step=${s.step}`);

await page.keyboard.press("r");
await page.waitForTimeout(800); // 垂直表示アニメーション
await clickSk(0, 0);
await clickSk(45, 30);
const sketchInfo = await page.evaluate(() => { const e = window.__app.editor; return { n: e.sk.entities.length, status: e.result?.status, dof: e.result?.dof, cons: e.sk.constraints.map(c => c.type) }; });
check("矩形（4本の線）", sketchInfo.n === 4, JSON.stringify(sketchInfo));
check("原点一致で自由度2", sketchInfo.dof === 2, `dof=${sketchInfo.dof}`);
await shot("11-rect");

// 寸法：下辺 → 下に配置 → 60
await page.keyboard.press("d");
await clickSk(22, 0);
await clickSk(22, -10);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "60");
await page.keyboard.press("Enter");
await page.waitForTimeout(300);
// 右辺 → 右に配置 → 40
await clickSk(60, 15);
await clickSk(66, 15);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "40");
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
const after = await page.evaluate(() => { const e = window.__app.editor; return { status: e.result?.status, pts: e.sk.points.map(p => [+p.x.toFixed(2), +p.y.toFixed(2)]) }; });
check("完全定義になった", after.status === "full", JSON.stringify(after));
check("ステータスバーに完全定義", (await page.locator('.status-chip[data-status="full"]').count()) === 1);
await shot("12-dims");
s = await step();
check("チュートリアルが「スケッチ終了」へ", s.step === 5, `step=${s.step}`);

await page.click('[data-cmd="finish-sketch"]');
await page.waitForTimeout(800);
await page.click('[data-cmd="extrude"]');
await page.waitForTimeout(300);
const dist = page.locator('.prop input[aria-label="距離"]');
await dist.fill("20");
await page.waitForTimeout(1200);
await shot("13-extrude-preview");
await page.click('.prop [data-cmd="ok"]');
await page.waitForTimeout(1500);
const vol = await page.evaluate(() => window.__app.volume);
check("押し出し体積 60×40×20", Math.abs(vol - 48000) < 1, `vol=${vol}`);
s = await step();
check("チュートリアル完了", s.step === 7, `step=${s.step}`);
await shot("14-done");

// Undo / Redo
await page.keyboard.press("Control+z");
await page.waitForTimeout(1200);
const nf = await page.evaluate(() => window.__app.constructor && document.querySelectorAll(".tree-item:not(.ref)").length);
check("Undo で押し出しが消える", nf === 1, `features=${nf}`);
await page.keyboard.press("Control+y");
await page.waitForTimeout(1200);
check("Redo で戻る", Math.abs((await page.evaluate(() => window.__app.volume)) - 48000) < 1);

// 寸法の編集 → 再構築
await page.locator(".tree-item", { hasText: "スケッチ1" }).dblclick();
await page.waitForTimeout(1200);
const dim = page.locator(".sk-dim", { hasText: "60" });
await dim.dblclick();
await page.waitForTimeout(200);
await page.fill(".dim-input input", "80");
await page.keyboard.press("Enter");
await page.waitForTimeout(300);
await page.keyboard.press("Control+Enter");
await page.waitForTimeout(1500);
const vol2 = await page.evaluate(() => window.__app.volume);
check("寸法変更 60→80 でモデル更新（パラメトリック）", Math.abs(vol2 - 64000) < 1, `vol=${vol2}`);
await shot("15-param");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
