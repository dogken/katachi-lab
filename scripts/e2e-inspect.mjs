// アセンブリの干渉チェック・分解図・部品表（BOM）
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP", acceptDownloads: true });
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
const insertSample = async (label) => {
  await page.click('[data-cmd="insert-sample"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).click();
  await wait(2500);
};
const pickFace = (idx, test) =>
  page.evaluate(
    ([idx, test]) => {
      const ws = window.__app.asm;
      const c = ws.asm.components[idx];
      const faces = ws.meshCache.get(JSON.stringify(c.part)).faces;
      const f = faces
        .filter((f) => (test.normal ? f.normal && test.normal.every((v, i) => Math.abs(f.normal[i] - v) < 1e-6) && (test.y === undefined || Math.abs(f.center[1] - test.y) < 1e-6) : f.axis && Math.abs(f.axis.r - test.r) < 1e-3))
        .sort((a, b) => (test.minY ? a.center[1] - b.center[1] : 0))[0];
      if (!f) return false;
      ws.onMatePick({ kind: "face", face: f, comp: c.id, point: f.center });
      return true;
    },
    [idx, test],
  );
/** ビューに表示されている部品の位置（分解図ではずれる） */
const viewPos = (id) => page.evaluate((id) => window.__app.vp.modelGroup.children.find((g) => g.userData.comp === id)?.position.toArray(), id);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.click('[data-cmd="assembly"]');
await wait(800);
await insertSample("取り付けブラケット");
await insertSample("段付きピン");
// ピンを穴に：一致（ベース上面 ↔ ピンの頭の裏）＋同心（穴 ↔ 軸）
const pinHeadUnder = await page.evaluate(() => {
  const ws = window.__app.asm;
  const faces = ws.meshCache.get(JSON.stringify(ws.asm.components[1].part)).faces;
  return faces.filter((f) => f.normal && f.normal[1] < -0.99).sort((a, b) => b.center[1] - a.center[1])[0].center[1];
});
await page.click('[data-cmd="mate-coincident"]');
await pickFace(0, { normal: [0, 1, 0], y: 8 });
await pickFace(1, { normal: [0, -1, 0], y: pinHeadUnder });
await wait(1200);
await page.click('[data-cmd="mate-concentric"]');
await pickFace(0, { r: 4 });
await pickFace(1, { r: 4 });
await wait(1500);
check("ピンを穴に組み付け（合致 2）", (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 2);

// ---------- 干渉チェック ----------
await page.click('[data-cmd="asm-interference"]');
await page.waitForSelector("[data-interf]", { timeout: 30000 });
check("干渉チェック：穴に入ったピンは干渉なし", (await page.locator('[data-interf="0"]').count()) === 1);
// 2つ目のブラケットを、1つ目と重なる位置に置く
await insertSample("取り付けブラケット");
await page.evaluate(() => {
  const ws = window.__app.asm;
  ws.asm.components[2].pos = [10, 0, 0];
  ws.refresh();
});
await wait(1500);
check("配置が変わると、前の結果は消える", (await page.locator("[data-interf]").count()) === 0);
await page.click('[data-cmd="asm-interference"]');
await page.waitForSelector("[data-interf]", { timeout: 30000 });
const nI = Number(await page.locator("ul[data-interf]").getAttribute("data-interf"));
const ovN = await page.evaluate(() => window.__app.vp.asmOv.children.length);
check("干渉チェック：重なったブラケットを検出し、赤く表示", nI >= 1 && ovN >= 1, `件数=${nI} 表示=${ovN}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/78-interference.png" });
// 2つ目のブラケットを離して、もう一度
await page.evaluate(() => {
  window.__app.asm.asm.components[2].pos = [0, 0, 120];
  window.__app.asm.interf = null;
  window.__app.asm.refresh();
});
await wait(1200);

// ---------- 分解図 ----------
const pinId = await page.evaluate(() => window.__app.asm.asm.components[1].id);
const real = await page.evaluate(() => window.__app.asm.asm.components[1].pos);
await page.click('[data-cmd="asm-explode"]');
await wait(1200);
const ex1 = await viewPos(pinId);
check("分解図：ピンが穴の軸に沿って上へ抜ける", ex1[1] > real[1] + 5 && Math.abs(ex1[0] - real[0]) < 1e-6 && Math.abs(ex1[2] - real[2]) < 1e-6, `${real.map((v) => v.toFixed(1))} → ${ex1.map((v) => v.toFixed(1))}`);
check("分解図：部品の本当の位置は変わらない", JSON.stringify(await page.evaluate(() => window.__app.asm.asm.components[1].pos)) === JSON.stringify(real));
await page.locator(".explode-range").fill("100");
await wait(800);
const ex2 = await viewPos(pinId);
check("分解図：スライダーで離す量が変わる", ex2[1] > ex1[1] + 1, `${ex1[1].toFixed(1)} → ${ex2[1].toFixed(1)}`);
await page.evaluate(() => window.__app.vp.fit());
await wait(800);
await page.screenshot({ path: "screenshots/79-exploded.png" });
await page.click('[data-cmd="asm-explode"]');
await wait(800);
check("分解図を閉じると元の位置", JSON.stringify((await viewPos(pinId)).map((v) => +v.toFixed(6))) === JSON.stringify(real.map((v) => +v.toFixed(6))));

// ---------- 部品表 ----------
await page.click('[data-cmd="asm-bom"]');
await page.waitForSelector(".bom-table [data-bom-row]", { timeout: 30000 });
const rows = await page.locator(".bom-table [data-bom-row]").allTextContents();
check("部品表：同じ部品をまとめて 2 行（ブラケット ×2・ピン ×1）", rows.length === 2 && rows.some((r) => r.includes("取り付けブラケット") && r.includes("2")) && rows.some((r) => r.includes("段付きピン")), rows.join(" | "));
const t1 = await page.locator("[data-bom-total]").textContent();
// 材料は部品ごと（選んでいなければアルミ A5052）。部品表には材料の列がある
const bomText = await page.locator(".bom-table").innerText();
check("部品表：部品ごとの材料（未設定はアルミ A5052）と質量の合計", bomText.includes("A5052") && Number(t1.replace(/,/g, "")) > 0, `${t1}`);
await page.screenshot({ path: "screenshots/80-bom.png" });
const [dl] = await Promise.all([page.waitForEvent("download"), page.locator(".dialog .btn", { hasText: "CSV で保存" }).click()]);
const path = await dl.path();
const fs = await import("node:fs");
const csv = fs.readFileSync(path, "utf8");
check("部品表：CSV で保存（Excel 用 BOM 付き）", dl.suggestedFilename().endsWith("_部品表.csv") && csv.charCodeAt(0) === 0xfeff && csv.includes("段付きピン"), dl.suggestedFilename());
await page.keyboard.press("Escape");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
