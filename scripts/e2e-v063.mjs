// v0.6.3：コンフィギュレーションを左の列のタブに分ける／操作のヒント（電球の吹き出し）を動かす・閉じる
import { chromium } from "@playwright/test";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
// 低い画面（ノート PC で、タスクバーの分だけ狭いとき）
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: "ja-JP" });
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/WebSocket/.test(m.text()) && errors.push(`[console] ${m.text()}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }, sel);
const inWindow = (sel) => page.evaluate((s) => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom <= innerHeight + 0.5 && r.top >= 0; }, sel);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);

// ---------- コンフィギュレーションのタブ ----------
const tabs = await page.$$eval(".left-tab", (bs) => bs.map((b) => b.getAttribute("data-left-tab")));
check("左の列に「ツリー」と「コンフィグ」のタブ", JSON.stringify(tabs) === '["main","cfg"]', JSON.stringify(tabs));
check("ふだんはツリーが見えていて、コンフィギュレーションは隠れている", (await visible(".tree-item")) && !(await visible('[data-cfg="add"]')));
check("ステータスバーが画面の中に見える（720px の高さでも）", await inWindow(".statusbar"));
await page.click('[data-left-tab="cfg"]');
await wait(300);
check("コンフィグのタブで、コンフィギュレーションが見える", (await visible('[data-cfg="add"]')) && !(await visible(".tree-item")));
check("コンフィギュレーションの欄は、列の高さいっぱい", await page.evaluate(() => {
  const p = document.querySelector(".cfg-pane").getBoundingClientRect(), c = document.querySelector(".left-col").getBoundingClientRect();
  return p.bottom > c.bottom - 4 && p.height > 300;
}));
await page.click('[data-cfg="add"]');
await page.locator(".dialog input").fill("長い版");
await page.locator(".dialog input").press("Enter");
await wait(1500);
check("追加した「長い版」が見える", (await page.locator(".cfg-item.active", { hasText: "長い版" }).count()) === 1);
await page.screenshot({ path: "screenshots/v063-01-cfg-tab.png" });
await page.click('[data-left-tab="main"]');
await wait(300);
check("ツリーの見出しに、いまのコンフィギュレーション「長い版」が出る", (await visible('[data-cfg="chip"]')) && (await page.locator('[data-cfg="chip"]').textContent()).includes("長い版"));
await page.click('[data-cfg="chip"]');
await wait(300);
check("見出しの名前を押すと、コンフィギュレーションのタブへ", await visible('[data-cfg="add"]'));
await page.click('[data-left-tab="main"]');

// コマンドを開くとタブは 3 つ（選んでいないタブはアイコンだけ）
await page.evaluate(() => window.__app.revealCmd?.("fillet"));
await page.click('[data-cmd="fillet"]');
await wait(600);
const t3 = await page.$$eval(".left-tab", (bs) => bs.map((b) => ({ on: b.classList.contains("on"), w: Math.round(b.getBoundingClientRect().width), label: getComputedStyle(b.lastElementChild).display !== "none" })));
check("コマンドを開くとタブは 3 つ、選んだタブだけ名前つき", t3.length === 3 && t3[2].on && t3[2].label && !t3[0].label && !t3[1].label, JSON.stringify(t3));
await page.screenshot({ path: "screenshots/v063-02-three-tabs.png" });
await page.keyboard.press("Escape");
await wait(400);

// ---------- ヒントの吹き出し ----------
await page.evaluate(() => window.__app.revealCmd?.("extrude"));
await page.locator(".tree-item", { hasText: "スケッチ" }).first().click();
await page.click('[data-cmd="extrude"]');
await wait(800);
check("押し出し中はヒントが出て、× がある", (await visible(".vp-hint .hint-close")));
const b0 = await page.locator(".vp-hint").boundingBox();
await page.mouse.move(b0.x + 30, b0.y + b0.height / 2);
await page.mouse.down();
for (let i = 1; i <= 8; i++) await page.mouse.move(b0.x + 30 - i * 10, b0.y + b0.height / 2 + i * 40);
await page.mouse.up();
await wait(200);
const b1 = await page.locator(".vp-hint").boundingBox();
check("ドラッグでヒントが動く", Math.abs(b1.y - b0.y - 320) < 2 && Math.abs(b1.x + b1.width / 2 - (b0.x + b0.width / 2) + 80) < 2, `${Math.round(b1.x + b1.width / 2 - b0.x - b0.width / 2)}, ${Math.round(b1.y - b0.y)}`);
check("動かした位置を覚える", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-prefs")).hintPos[1] === 320));
await page.screenshot({ path: "screenshots/v063-03-hint-moved.png" });
// 3D 画面の外へは出ない
await page.mouse.move(b1.x + 30, b1.y + b1.height / 2);
await page.mouse.down();
await page.mouse.move(b1.x + 30, b1.y + 3000, { steps: 4 });
await page.mouse.up();
await wait(200);
check("3D 画面の外には出ない", await page.evaluate(() => {
  const r = document.querySelector(".vp-hint").getBoundingClientRect(), v = document.querySelector(".viewport").getBoundingClientRect();
  return r.bottom <= v.bottom + 0.5 && r.bottom > v.bottom - 2;
}));
// ダブルクリックで元の位置
await page.locator(".vp-hint span").first().dblclick();
await wait(200);
const b2 = await page.locator(".vp-hint").boundingBox();
check("ダブルクリックで元の位置に戻る", Math.abs(b2.y - b0.y) < 1 && Math.abs(b2.x - b0.x) < 1);
// × で閉じる → 同じ操作のあいだは出ない
await page.click('[data-hint="close"]');
await wait(300);
check("× でヒントが消える", !(await page.evaluate(() => document.querySelector(".vp-hint").childNodes.length)));
check("押し出しは続いている", await page.evaluate(() => !!window.__app.cmd));
await page.locator(".prop .segmented button", { hasText: "対称" }).click();
await wait(500);
check("同じ操作のあいだは、閉じたまま", !(await page.evaluate(() => document.querySelector(".vp-hint").childNodes.length)));
await page.keyboard.press("Escape");
await wait(400);
await page.evaluate(() => window.__app.revealCmd?.("fillet"));
await page.click('[data-cmd="fillet"]');
await wait(600);
check("次の操作では、また出る", await visible(".vp-hint .hint-close"));
// 「ずっと隠す」
await page.click('[data-hint="close"]');
await page.locator(".snackbar button", { hasText: "ずっと隠す" }).click();
await wait(300);
check("「ずっと隠す」で設定がオフになる", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-prefs")).hints === false));
await page.keyboard.press("Escape");
await wait(300);
await page.evaluate(() => window.__app.revealCmd?.("extrude"));
await page.locator(".tree-item", { hasText: "スケッチ" }).first().click();
await page.click('[data-cmd="extrude"]');
await wait(600);
check("オフのあいだは、ほかの操作でも出ない", !(await page.evaluate(() => document.querySelector(".vp-hint").childNodes.length)));
await page.keyboard.press("Escape");
await wait(300);
// 設定でまた出す
await page.click('[data-cmd="settings"]');
await wait(300);
const sw = page.locator(".settings .switch-row, .settings label", { hasText: "操作のヒントを表示する" }).first();
await sw.click();
await wait(300);
await page.screenshot({ path: "screenshots/v063-04-settings.png" });
check("設定でヒントをまた出せる", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-prefs")).hints === true));
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
