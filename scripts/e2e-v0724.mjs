// v0.7.24：開いているファイルがほかのアプリ（AI など）で書き換えられたら読み直す・ファイルから読み直す・再構築（Ctrl+B）を、アプリで確かめる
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

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "off");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 箱を作り、「ファイル」をにせのファイル（中身を書き換えられる）につなぐ
await page.evaluate(async () => {
  const { runScript } = await import("/src/model/script.ts");
  const store = window.__store;
  const work = structuredClone(store.doc);
  await runScript(work, [{ do: "new_part", name: "箱" }, { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [20, 10] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }], { build: (d) => window.__app.kernel.build(d) });
  store.load(work);
  // にせのファイル（ブラウザのファイルハンドルと同じ形）
  window.__fileText = JSON.stringify(work, null, 2);
  const fh = { kind: "file", name: "箱.mcad.json", getFile: async () => new File([window.__fileText], "箱.mcad.json"), queryPermission: async () => "granted" };
  window.__app.setFile(fh, null);
  window.__app.markSaved();
});
await wait(1500);
const vol0 = await page.evaluate(() => window.__app.volume);
check("箱ができる（20×10×5）", Math.abs(vol0 - 1000) < 1e-6, String(vol0));

// 1 回目の見張り：中身が同じなら何もしない
await page.evaluate(() => window.__app.checkFileChanged());
check("ファイルと同じなら、何もしない", (await page.evaluate(() => window.__store.canUndo())) === false);

// ほかのアプリ（AI）がファイルを書き換える：押し出しを 5 → 12
const writeOther = (dist) =>
  page.evaluate((dist) => {
    const d = JSON.parse(window.__fileText);
    d.features.find((f) => f.type === "extrude").distance = dist;
    window.__fileText = JSON.stringify(d, null, 2);
  }, dist);
await writeOther(12);
// 見張りは 1.5 秒ごと（ここでは待つだけで、自動で読み直されるのを確かめる）
await page.waitForFunction(() => window.__store.doc.features.find((f) => f.type === "extrude").distance === 12, null, { timeout: 8000 }).catch(() => {});
await wait(1200);
const st1 = await page.evaluate(() => ({ dist: window.__store.doc.features.find((f) => f.type === "extrude").distance, dirty: window.__store.dirty, vol: window.__app.volume, snack: document.querySelector(".snackbar")?.textContent ?? "" }));
check("保存していない変更がなければ、書き換えられたファイルを自動で読み直す（3D も変わる）", st1.dist === 12 && !st1.dirty && Math.abs(st1.vol - 2400) < 1e-6, JSON.stringify(st1));
check("読み直したことを知らせる", st1.snack.includes("読み直しました"), st1.snack);
await page.screenshot({ path: "screenshots/v0724-reloaded.png" });
await page.evaluate(() => window.__app.undo());
await wait(800);
check("元に戻すで、読み直す前に戻る", (await page.evaluate(() => window.__store.doc.features.find((f) => f.type === "extrude").distance)) === 5);

// 保存していない変更があるとき：自動では読み直さず、知らせる
await page.evaluate(() => window.__store.commit("名前", (d) => (d.name = "箱（手で変えた）")));
await writeOther(20);
await page.waitForFunction(() => document.querySelector(".snackbar")?.textContent?.includes("書き換えられました"), null, { timeout: 8000 }).catch(() => {});
const st2 = await page.evaluate(() => ({ dist: window.__store.doc.features.find((f) => f.type === "extrude").distance, snack: document.querySelector(".snackbar")?.textContent ?? "" }));
check("保存していない変更があれば、自動では読み直さず、読み直すかを聞く", st2.dist === 5 && st2.snack.includes("ファイルを読み直す"), JSON.stringify(st2));
await page.locator(".snackbar button", { hasText: "ファイルを読み直す" }).click();
await wait(1200);
const st3 = await page.evaluate(() => ({ dist: window.__store.doc.features.find((f) => f.type === "extrude").distance, name: window.__store.doc.name, dirty: window.__store.dirty }));
check("「ファイルを読み直す」でファイルの中身になる", st3.dist === 20 && st3.name === "箱" && !st3.dirty, JSON.stringify(st3));

// 自分で保存した分は、書き換えとみなさない
await page.evaluate(async () => {
  window.__store.commit("距離", (d) => (d.features.find((f) => f.type === "extrude").distance = 7));
  window.__app.fileHandle.createWritable = async () => ({ write: async (t) => (window.__fileText = typeof t === "string" ? t : await t.text()), close: async () => {} });
  await window.__app.saveFile();
});
await wait(2500);
const st4 = await page.evaluate(() => ({ dist: window.__store.doc.features.find((f) => f.type === "extrude").distance, dirty: window.__store.dirty, label: window.__store.undoLabel() }));
check("自分で保存したファイルは、読み直さない", st4.dist === 7 && !st4.dirty && st4.label === "距離", JSON.stringify(st4));

// ファイルメニュー：ファイルから読み直す・再構築
await writeOther(9);
await page.evaluate(() => window.__store.commit("名前", (d) => (d.name = "箱2")));
await page.click('[data-cmd="file"], button[aria-label="ファイル"]').catch(() => {});
await wait(300);
const items = await page.locator(".menu-item, [role=menuitem]").allInnerTexts();
check("ファイルメニューに「ファイルから読み直す」「再構築」がある", items.some((t) => t.includes("ファイルから読み直す")) && items.some((t) => t.includes("再構築")));
await page.keyboard.press("Escape");
await page.evaluate(() => void window.__app.reloadFile());
await wait(400);
await page.locator(".dialog .btn.filled", { hasText: "読み直す" }).click().catch(() => {});
await wait(1200);
check("ファイルから読み直す（保存していない変更があれば確かめてから）", (await page.evaluate(() => window.__store.doc.features.find((f) => f.type === "extrude").distance)) === 9);

const before = await page.evaluate(() => window.__app.meshGen);
await page.locator(".viewport canvas").first().click({ position: { x: 50, y: 50 } });
await page.keyboard.press("Control+b");
await page.waitForFunction(() => document.querySelector(".snackbar")?.textContent?.includes("再構築しました"), null, { timeout: 8000 }).catch(() => {});
const after = await page.evaluate(() => ({ gen: window.__app.meshGen, snack: document.querySelector(".snackbar")?.textContent ?? "" }));
check("Ctrl+B で再構築（形を計算し直して描き直す）", after.gen > before && after.snack.includes("再構築しました"), JSON.stringify({ before, ...after }));

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
