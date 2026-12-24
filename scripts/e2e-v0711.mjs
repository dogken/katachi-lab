// v0.7.11：アセンブリのタブ（パーツのタブと行き来しても、アセンブリが消えない）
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
const ev = (fn, arg) => page.evaluate(fn, arg);
const idle = async () => {
  await wait(300);
  await page.waitForFunction(() => !document.querySelector(".busy.on"), null, { timeout: 30000 }).catch(() => {});
  await wait(300);
};
const state = () =>
  ev(() => ({
    mode: window.__app.mode,
    active: window.__app.activeTab,
    comps: window.__app.asm?.asm.components.length ?? 0,
    asmTab: !!document.querySelector('[data-tab="assembly"]'),
    asmTabActive: !!document.querySelector('.doc-tab.active[data-tab="assembly"]'),
    partActive: !!document.querySelector('.doc-tab.active:not([data-tab="assembly"])'),
    tabs: [...document.querySelectorAll(".doc-tab")].map((e) => e.getAttribute("data-tab")),
  }));

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-prefs", JSON.stringify({ hints: false, display: { timeline: false } }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1000);
await ev(() => window.__app.loadSample(false));
await idle();
const tab1 = (await state()).active;
// 2 つ目のタブ（新規パーツ）
await page.click('[data-cmd="new-tab"]');
await idle();
const tab2 = (await state()).active;
check("タブが 2 つ", tab1 !== tab2 && (await state()).tabs.length === 2);

// アセンブリをファイルから開く（部品 1 つ）
await ev(async () => {
  const part = JSON.parse(JSON.stringify(window.__app.tabs[0].snap.doc));
  const asm = { version: 1, kind: "assembly", name: "テスト組立", components: [{ id: "c1", name: "部品", part, pos: [0, 0, 0], rot: [0, 0, 0, 1], grounded: true }], mates: [] };
  await window.__app.enterAssembly();
  await window.__app.asm.openAssembly({ file: new File([JSON.stringify(asm)], "テスト組立.masm"), handle: null });
});
await idle();
let s = await state();
check("アセンブリのタブが出て、それが選ばれている", s.mode === "assembly" && s.asmTabActive && !s.partActive && s.comps === 1, JSON.stringify(s));
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/v0711-asmtab.png`, clip: { x: 0, y: 0, width: 900, height: 60 } });
check("アセンブリのタブに名前", (await page.locator('[data-tab="assembly"] .t').textContent()) === "テスト組立");
check("3D 画面の上にもアセンブリの名前", (await page.locator(".vp-chip").first().textContent())?.includes("テスト組立"));

// ほかのパーツのタブへ → アセンブリは残る
await page.click(`[data-tab="${tab1}"]`);
await idle();
s = await state();
check("パーツのタブを押すとパーツへ。アセンブリのタブは残る", s.mode === "model" && s.active === tab1 && s.asmTab && !s.asmTabActive && s.partActive && s.comps === 1, JSON.stringify(s));

// アセンブリのタブで戻る
await page.click('[data-tab="assembly"]');
await idle();
s = await state();
check("アセンブリのタブで、アセンブリに戻る（部品はそのまま）", s.mode === "assembly" && s.asmTabActive && s.comps === 1, JSON.stringify(s));

// アセンブリ画面で、いまのパーツのタブを押す → そのパーツに戻る
await page.click(`[data-tab="${tab1}"]`);
await idle();
s = await state();
check("いまのパーツのタブでも、アセンブリから抜ける", s.mode === "model" && s.active === tab1 && s.asmTab, JSON.stringify(s));

// もう一度往復して、別のパーツのタブ → アセンブリ
await page.click(`[data-tab="${tab2}"]`);
await idle();
await page.click('[data-tab="assembly"]');
await idle();
s = await state();
check("別のタブを経由しても、アセンブリは消えない", s.mode === "assembly" && s.comps === 1, JSON.stringify(s));

// アセンブリのタブを閉じる
await page.locator('[data-tab="assembly"] .tab-close').click();
await idle();
s = await state();
check("アセンブリのタブを閉じると、タブが消えてパーツに戻る", s.mode === "model" && !s.asmTab && s.comps === 0, JSON.stringify(s));

// 変更があるときは確認
await ev(async () => {
  await window.__app.enterAssembly();
  await window.__app.asm.insert(JSON.parse(JSON.stringify(window.__app.tabs[0].snap?.doc ?? window.__store.doc)));
});
await idle();
await page.locator('[data-tab="assembly"] .tab-close').click();
await wait(400);
check("保存していないアセンブリを閉じるときは確認が出る", (await page.locator(".dialog").count()) > 0);
await page.locator(".dialog .btn", { hasText: "キャンセル" }).click().catch(() => {});
await idle();
s = await state();
check("キャンセルすると、アセンブリは残る", s.mode === "assembly" && s.comps === 1, JSON.stringify(s));

check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
