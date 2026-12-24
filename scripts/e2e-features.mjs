// 各フィーチャーをマウス操作で使う E2E テスト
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
const shot = (n) => page.screenshot({ path: `screenshots/${n}.png` });
const wait = (ms) => page.waitForTimeout(ms);
const vol = () => page.evaluate(() => window.__app.volume ?? 0);
const statusOk = () => page.evaluate(() => [...window.__app.lastStatus.values()].every((s) => s.ok));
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
  await wait(150);
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("theme", JSON.stringify({ seed: "#2f7d74", mode: "dark" }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(800);

// ---- サンプル（ダークテーマ） ----
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
const v0 = await vol();
check("サンプル読み込み", Math.abs(v0 - 47072.1) < 1, `vol=${v0.toFixed(1)}`);
await shot("20-dark-sample");

// ---- 面にスケッチ → 穴 → 全貫通カット ----
await clickWorld([-36, 48, 0]); // 壁の上面
const sel = await page.evaluate(() => window.__app.vp.selection.map((s) => s.kind + (s.face?.normal ? ":" + s.face.normal.map((v) => v.toFixed(0)) : "")));
check("壁の上面を選択", sel.length === 1 && sel[0].startsWith("face:0,1,0"), JSON.stringify(sel));
await page.click('[data-cmd="sketch"]');
await wait(1000);
check("面上のスケッチ開始", (await page.evaluate(() => window.__app.mode)) === "sketch");
await page.keyboard.press("c");
await clickSk(0, 0);
// 半径 3。面の縁（y = 0）や角の近くをクリックすると、v0.7.2 からモデルの縁に吸い付く（4 だと穴が壁の両面にぴったり接し、フィレットが作れない形になる）
await clickSk(0, 3);
check("円を作成", await page.evaluate(() => window.__app.editor.sk.entities.some((e) => e.type === "circle")));
await page.keyboard.press("Control+Enter");
await wait(800);
await page.click('[data-cmd="extrude-cut"]');
await wait(300);
await page.locator(".prop .segmented button", { hasText: "全貫通" }).click();
await wait(1500);
await page.click(".prop .btn.filled");
await wait(1500);
const v1 = await vol();
check("壁に縦穴（全貫通カット）", v1 < v0 - 100 && (await statusOk()), `vol=${v1.toFixed(1)}`);

// ---- フィレット：壁の上端エッジをクリック ----
await page.click('[data-cmd="fillet"]');
await wait(400);
await clickWorld([-32, 48, 18]);
const nEdges = await page.evaluate(() => window.__app.cmd?.draft.edges.length);
check("エッジを選択", nEdges === 1, `edges=${nEdges}`);
check("選択したエッジだけが強調表示", (await page.evaluate(() => window.__app.vp.edgeHi.children.length)) === 1);
await shot("21-fillet-pick");
await page.locator('.prop input[aria-label="半径"]').fill("3");
await wait(1500);
await page.keyboard.press("Enter");
await wait(1500);
check("フィレット追加", (await statusOk()) && (await vol()) < v1, `vol=${(await vol()).toFixed(1)} ${JSON.stringify(await page.evaluate(() => [...window.__app.lastStatus.values()].filter((s) => !s.ok)))}`);

// ---- 履歴の編集：ベース押し出し 8→12 ----
await page.locator(".tree-item", { hasText: "ベース押し出し" }).dblclick();
await wait(400);
await page.locator('.prop input[aria-label="距離"]').fill("12");
await wait(1500);
await page.keyboard.press("Enter");
await wait(2000);
check("履歴の編集で後のフィーチャーも再計算", await statusOk(), JSON.stringify(await page.evaluate(() => [...window.__app.lastStatus.values()].filter((s) => !s.ok))));
await shot("22-edited");

// ---- 抑制 ----
const vBefore = await vol();
await page.locator(".tree-item", { hasText: "取り付け穴" }).click({ button: "right" });
await page.locator(".menu button", { hasText: "抑制" }).click();
await wait(1500);
check("抑制で穴が消える（体積が増える）", (await vol()) > vBefore && (await page.locator(".tree-item.suppressed").count()) === 1, `vol=${(await vol()).toFixed(1)}`);
await page.keyboard.press("Control+z");
await wait(1500);
check("Undo で抑制解除", Math.abs((await vol()) - vBefore) < 0.01);

// ---- 新規 → 回転 ----
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "新規パーツ" }).click(); // v0.7.8 から確認なしで新しいタブ
await wait(800);
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1000);
await page.click('[data-tool="centerline"]');
await clickSk(0, 0);
await clickSk(0, 30);
await page.keyboard.press("r");
await clickSk(10, 0);
await clickSk(20, 20);
await page.keyboard.press("a");
await clickSk(-20, 0);
await clickSk(-30, 0);
await clickSk(-25, 5);
const kinds = await page.evaluate(() => window.__app.editor.sk.entities.map((e) => e.type + (e.construction ? "*" : "")));
check("中心線・矩形・円弧", kinds.includes("line*") && kinds.filter((k) => k === "line").length === 4 && kinds.includes("arc"), JSON.stringify(kinds));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await clickSk(-25, 5);
await page.keyboard.press("Delete");
await wait(200);
check("円弧を削除", !(await page.evaluate(() => window.__app.editor.sk.entities.some((e) => e.type === "arc"))));
await shot("23-revolve-sketch");
await page.keyboard.press("Control+Enter");
await wait(800);
await page.click('[data-cmd="revolve"]');
await wait(1500);
const axis = await page.evaluate(() => window.__app.cmd?.draft.axis);
check("回転軸に中心線を自動選択", !!axis && axis !== "Y", `axis=${axis}`);
await page.locator(".prop .btn.filled").click();
await wait(1500);
const vr = await vol();
const expect = Math.PI * (20 * 20 - 10 * 10) * 20;
check("回転で中空円筒", Math.abs(vr - expect) < 1, `vol=${vr.toFixed(1)} expect=${expect.toFixed(1)}`);

// ---- シェル：上面を取り除く ----
await page.click('[data-cmd="shell"]');
await wait(300);
await clickWorld([15, 20, 0]);
check("面を選択", (await page.evaluate(() => window.__app.cmd?.draft.faces.length)) === 1);
await page.locator('.prop input[aria-label="厚み"]').fill("2");
await wait(1500);
await page.keyboard.press("Enter");
await wait(1500);
check("シェル", (await statusOk()) && (await vol()) < vr * 0.6, `vol=${(await vol()).toFixed(1)}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(600);
await shot("24-shell");

// ---- 用語辞典 ----
await page.locator(".learn .tab", { hasText: "用語辞典" }).click();
await page.fill(".learn .search input", "フィレット");
await wait(200);
const hits = await page.locator(".term-row").count();
check("用語検索", hits >= 1, `hits=${hits}`);
await page.locator(".term-row").first().click();
await wait(200);
check("用語詳細に SOLIDWORKS/Fusion 名", (await page.locator(".aka").innerText()).includes("SOLIDWORKS"));
await shot("25-glossary");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
