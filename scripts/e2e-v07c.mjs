// v0.7：ホーム画面／アセンブリの部品ライブラリ
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
import { readFileSync } from "node:fs";
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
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
const homeOpen = () => page.evaluate(() => !document.querySelector(".home").hidden);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "on");
  localStorage.setItem("tutorials-done", JSON.stringify(["first-block"]));
  localStorage.setItem("terms-seen", JSON.stringify(["sketch", "extrude", "fillet"]));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- 起動時にホーム ----------
check("起動するとホームが出る", await homeOpen());
check("版の番号が出る", (await page.locator(".home-title span").innerText()).startsWith(`v${version}`), await page.locator(".home-title span").innerText());
check("新規作成のボタン（パーツ・アセンブリ・開く）", (await page.locator('[data-home="new-part"]').count()) === 1 && (await page.locator('[data-home="new-asm"]').count()) === 1 && (await page.locator('[data-home="open"]').count()) === 1);
check("最近のファイルがないときの説明", (await page.locator(".home-recent .home-empty").count()) === 1);
const prog = await page.$$eval("[data-home-progress]", (els) => els.map((e) => [e.dataset.homeProgress, e.querySelector(".n").textContent]));
check("学習の進み具合：チュートリアル 1・用語 3", prog.find((p) => p[0] === "tutorials")?.[1].startsWith("1 /") && prog.find((p) => p[0] === "terms")?.[1].startsWith("3 /"), JSON.stringify(prog));
check("次のおすすめ：まだのチュートリアル", (await page.locator('[data-home="next"]').count()) === 1 && !(await page.locator('[data-home="next"]').innerText()).includes("はじめての3Dモデル"));
check("チュートリアルの一覧で、終わったものに印", (await page.locator('[data-home-tut="first-block"].done').count()) === 1);
check("お知らせ：新しい版に NEW の印", (await page.locator(".home-news-item").first().locator(".new").count()) === 1);
await page.screenshot({ path: "screenshots/v07-07-home.png" });
// Esc で閉じる
await page.keyboard.press("Escape");
await wait(300);
check("Esc でホームを閉じる", !(await homeOpen()));
// ボタンでまた開く → お知らせの NEW は消える
await page.click('[data-cmd="home"]');
await wait(400);
check("上のバーのホームボタンで開ける", await homeOpen());
check("一度見たお知らせには NEW を出さない", (await page.locator(".home-news-item .new").count()) === 0);
// サンプルを開く → ホームが閉じてパーツが開く
await page.click('[data-home="sample"]');
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
check("サンプルを開くと、ホームが閉じてサンプルが開く", !(await homeOpen()) && (await page.evaluate(() => window.__store.doc.features.length)) > 3);
// 作業中にホーム → 「作業に戻る」
await page.click('[data-cmd="home-brand"]');
await wait(400);
check("ロゴを押してもホームが開き、「作業に戻る」が出る", (await homeOpen()) && (await page.locator('[data-home="back"]').innerText()).includes("取り付けブラケット"));
await page.click('[data-home="back"]');
await wait(300);
check("「作業に戻る」で、そのまま戻る", !(await homeOpen()) && (await page.evaluate(() => window.__store.doc.features.length)) > 3);
// 起動時に出さない設定
await page.click('[data-cmd="home"]');
await wait(300);
await page.locator(".home-foot .switch-row").click();
check("「起動したときにホームを表示する」をオフにできる", await page.evaluate(() => localStorage.getItem("katachi-home") === "off"));
await page.locator(".home-foot .switch-row").click();
check("オンに戻せる", await page.evaluate(() => localStorage.getItem("katachi-home") === "on"));
await page.keyboard.press("Escape");
// 用語を開くと「読んだ用語」が増える
await page.evaluate(() => window.__app.learn.openTerm("chamfer"));
await page.click('[data-cmd="home"]');
await wait(300);
check("用語を読むと、読んだ用語が 4 になる", (await page.locator('[data-home-progress="terms"] .n').innerText()).startsWith("4 /"));

// ---------- 新しいアセンブリ → 部品ライブラリ ----------
await page.click('[data-home="new-asm"]');
await page.waitForFunction(() => window.__app.mode === "assembly", null, { timeout: 20000 });
await wait(800);
check("新しいアセンブリ：部品ライブラリのタブが開く", await page.evaluate(() => { const l = document.querySelector(".lib-pane"); return !!l && l.getClientRects().length > 0; }));
const libKeys = await page.$$eval(".lib-item", (els) => els.map((e) => e.dataset.lib));
check("いまのパーツ・標準部品・サンプルが並ぶ", libKeys.includes("current") && libKeys.includes("std:bolt") && libKeys.includes("sample:pin"), JSON.stringify(libKeys));
await page.screenshot({ path: "screenshots/v07-08-library.png" });
// 絞り込み
await page.locator("[data-lib-filter]").fill("ボルト");
await wait(150);
const vis = await page.$$eval(".lib-item", (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.lib));
check("「ボルト」で絞り込み", JSON.stringify(vis) === '["std:bolt"]', JSON.stringify(vis));
await page.locator("[data-lib-filter]").fill("");
// クリックで挿入
await page.locator('[data-lib="current"]').click();
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 1, null, { timeout: 20000 }).catch(() => {});
check("クリックで、いまのパーツが入る", await page.evaluate(() => window.__app.asm.asm.components.length === 1));
// ドラッグで挿入（3D 画面へ落とす）
await page.locator('[data-lib="sample:pin"]').dragTo(page.locator(".viewport"), { targetPosition: { x: 400, y: 300 } });
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 2, null, { timeout: 20000 }).catch(() => {});
check("3D 画面へドラッグして、段付きピンが入る", await page.evaluate(() => window.__app.asm.asm.components.length === 2 && window.__app.asm.asm.components[1].name.startsWith("段付きピン")));
// 標準部品 → ダイアログはそのカテゴリで開く
await page.locator('[data-lib="std:bearing"]').click();
await wait(300);
check("標準部品を押すと、そのカテゴリで選ぶ画面", (await page.locator('.std-cat.on[data-std="bearing"]').count()) === 1);
await page.locator(".dialog .btn", { hasText: "キャンセル" }).click();
await wait(200);
// アセンブリのタブ：アセンブリ と 部品
const tabs = await page.$$eval(".left-tab", (bs) => bs.map((b) => b.getAttribute("data-left-tab")));
check("アセンブリの左の列は「アセンブリ」と「部品」のタブ", tabs.length === 2 && tabs[0] === "main", JSON.stringify(tabs));
await page.screenshot({ path: "screenshots/v07-09-asm.png" });
// ホームから「新しいパーツ」でパーツに戻る
await page.click('[data-cmd="home"]');
await wait(300);
check("アセンブリでも「作業に戻る」はアセンブリ", (await page.locator('[data-home="back"]').innerText()).includes("アセンブリ"));
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
