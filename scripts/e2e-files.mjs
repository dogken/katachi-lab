// ファイル操作（保存・上書き保存・名前を付けて保存・開く・最近使ったファイル・未保存の確認）
// 保存先を選ぶダイアログは自動テストで操作できないので、ブラウザ内の仮想ファイル（OPFS）を返すように差し替える。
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

await page.addInitScript(() => {
  const count = (k) => sessionStorage.setItem(k, String(Number(sessionStorage.getItem(k) ?? 0) + 1));
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => {
    count("savePicks");
    return fileFor(sessionStorage.getItem("nextSaveName") ?? o.suggestedName);
  };
  window.showOpenFilePicker = async () => {
    count("openPicks");
    return [await fileFor(sessionStorage.getItem("nextOpenName"))];
  };
  window.__readOpfs = async (name) => (await (await fileFor(name)).getFile()).text();
});
const picks = (k) => page.evaluate((k) => Number(sessionStorage.getItem(k) ?? 0), k);
const readFile = (name) => page.evaluate((n) => window.__readOpfs(n), name);
const chip = () => page.locator(".dirty-chip").isVisible();
const rename = async (name) => {
  await page.fill(".doc-name", name);
  await page.press(".doc-name", "Enter");
  await wait(300);
};

await page.goto(url);
await page.evaluate(async () => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  indexedDB.deleteDatabase("mcad-files");
  const d = await navigator.storage.getDirectory();
  for await (const k of d.keys()) await d.removeEntry(k);
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);

check("サンプル直後は未保存マークなし", !(await chip()));
await rename("ブラケットA");
check("変更すると「未保存」が出る", (await chip()) && (await page.title()).startsWith("●"), await page.title());

await page.keyboard.press("Control+s");
await wait(800);
check("初回の Ctrl+S は保存先を選ぶ", (await picks("savePicks")) === 1);
const saved1 = JSON.parse(await readFile("ブラケットA.mcad.json"));
check("ファイルに書き込まれる", saved1.name === "ブラケットA" && saved1.features.length === 7, `features=${saved1.features.length}`);
check("保存後は未保存マークが消える", !(await chip()) && !(await page.title()).startsWith("●"));

await rename("ブラケットB");
await page.keyboard.press("Control+s");
await wait(800);
check("2回目の Ctrl+S は同じファイルに上書き（保存先を聞かない）", (await picks("savePicks")) === 1);
check("上書きされた内容", JSON.parse(await readFile("ブラケットA.mcad.json")).name === "ブラケットB");

// Undo でも未保存になる
await page.keyboard.press("Control+z");
await wait(300);
check("Undo すると未保存になる", await chip());

// 名前を付けて保存 → 新しいファイルが上書き先になる
await page.evaluate(() => sessionStorage.setItem("nextSaveName", "コピー.mcad.json"));
await page.keyboard.press("Control+Shift+s");
await wait(800);
check("名前を付けて保存は保存先を選ぶ", (await picks("savePicks")) === 2 && JSON.parse(await readFile("コピー.mcad.json")).name === "ブラケットA");
await rename("コピー版");
await page.keyboard.press("Control+s");
await wait(800);
check("以後の上書き先は新しいファイル", JSON.parse(await readFile("コピー.mcad.json")).name === "コピー版" && JSON.parse(await readFile("ブラケットA.mcad.json")).name === "ブラケットB");

// 未保存の変更があっても、新規作成は新しいタブで（v0.7.8。いまのパーツは閉じないので確認しない）
await rename("未保存の変更");
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "新規パーツ" }).click();
await wait(800);
check("新規作成は確認なしで新しいタブ", (await page.locator(".dialog").count()) === 0 && (await page.locator(".doc-tabs .doc-tab").count()) === 2);
check("新しいタブは空のパーツ", (await page.evaluate(() => window.__store.doc.features.length)) === 0);
// 未保存のタブを閉じるときは確認する
await page.locator(".doc-tabs button.doc-tab").first().locator(".tab-close").click();
await wait(300);
check("未保存のタブを閉じる前に確認", (await page.locator(".dialog").count()) === 1);
await page.locator(".dialog .btn.filled").click();
await wait(800);
check("確認して閉じる → タブ 1 つ", (await page.locator(".doc-tabs .doc-tab").count()) === 1);

// 最近使ったファイル
await page.click('[data-cmd="file"]');
await wait(300);
const recent = await page.locator(".menu button", { hasText: ".mcad.json" }).allTextContents();
check("最近使ったファイルに2つ並ぶ（新しい順）", recent.length === 2 && recent[0].includes("コピー") && recent[1].includes("ブラケットA"), JSON.stringify(recent));
await page.locator(".menu button", { hasText: "ブラケットA.mcad.json" }).click();
await wait(2500);
check("最近使ったファイルから開ける", (await page.evaluate(() => window.__store.doc.name)) === "ブラケットB" && !(await chip()));

// 開く（Ctrl+O）
await page.evaluate(() => sessionStorage.setItem("nextOpenName", "コピー.mcad.json"));
await page.keyboard.press("Control+o");
await wait(2500);
check("Ctrl+O で開ける", (await picks("openPicks")) === 1 && (await page.evaluate(() => window.__store.doc.name)) === "コピー版");

// 再読み込みしても上書き先を覚えている
await rename("再読み込み後");
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(2500);
check("再読み込み後も未保存マークが残る", await chip());
const before = await picks("savePicks");
await page.keyboard.press("Control+s");
await wait(800);
check("再読み込み後の Ctrl+S も同じファイルに上書き", (await picks("savePicks")) === before && JSON.parse(await readFile("コピー.mcad.json")).name === "再読み込み後");

// STEP のエクスポートも保存先を選ぶ
await page.evaluate(() => sessionStorage.setItem("nextSaveName", "out.step"));
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "STEP（他の CAD 用）" }).click();
await wait(3000);
const stepFile = await page.evaluate(() => sessionStorage.getItem("nextSaveName"));
const step = await readFile(stepFile);
check("STEP のエクスポート", (await picks("savePicks")) === before + 1 && step.includes("ISO-10303-21"), `size=${step.length}`);

// STEP の読み込み：書き出した STEP を新しいパーツに読み込む
const sampleVol = await page.evaluate(() => window.__app.volume);
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "新規パーツ" }).click();
await wait(300);
if (await page.locator(".dialog .btn.filled").count()) await page.locator(".dialog .btn.filled").click();
await wait(800);
await page.evaluate(() => sessionStorage.setItem("nextOpenName", "out.step"));
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "STEP / STL を読み込む" }).click();
await wait(3500);
const imp = await page.evaluate(() => ({ f: window.__store.doc.features, vol: window.__app.volume, st: [...window.__app.lastStatus.values()], name: window.__store.doc.name }));
check("STEP 読み込み：インポートフィーチャーが入る", imp.f.length === 1 && imp.f[0].type === "import" && imp.f[0].fileName === "out.step" && imp.st.every((x) => x.ok), JSON.stringify(imp.st));
check("STEP 読み込み：体積が元のモデルと同じ", Math.abs(imp.vol - sampleVol) < sampleVol * 1e-4, `${imp.vol} vs ${sampleVol}`);
check("STEP 読み込み：パーツ名がファイル名になる", imp.name === "out", imp.name);
check("STEP 読み込み：ツリーに表示", (await page.locator(".tree-item", { hasText: "out" }).count()) >= 1);
await page.locator(".tree-item", { hasText: "out" }).last().dblclick();
await wait(800);
check("STEP 読み込み：編集パネルにファイル名", (await page.locator(".prop", { hasText: "out.step" }).count()) === 1);
await page.keyboard.press("Escape");
await page.screenshot({ path: "screenshots/60-step-import.png" });

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
