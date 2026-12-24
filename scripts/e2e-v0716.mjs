// v0.7.16：起動したとき、ホームより先に設計の画面が映らない
import { chromium } from "@playwright/test";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/WebSocket/.test(m.text()) && errors.push(`[console] ${m.text()}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);

// 1 コマ（描くたび）ごとに、設計の画面が見えているか・ホームが出ているかを記録する
await page.addInitScript(() => {
  const log = (window.__frames = []);
  const t0 = performance.now();
  const tick = () => {
    const app = document.querySelector(".app");
    const home = document.querySelector(".home");
    log.push({
      t: Math.round(performance.now() - t0),
      app: !!app && getComputedStyle(app).visibility !== "hidden",
      home: !!home && !home.hidden,
      kernel: !!window.__app?.kernel?.ready,
    });
    if (log.length < 3000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

// 設定は、アプリが動く前に入れる（読み直す前に、前のページが自動保存を書いてしまうので）
await page.addInitScript(() => {
  const p = sessionStorage.getItem("__preset");
  if (!p) return;
  sessionStorage.removeItem("__preset");
  localStorage.clear();
  for (const [k, v] of Object.entries(JSON.parse(p))) localStorage.setItem(k, v);
});
const start = async (homeSetting, extra = {}) => {
  await page.goto(url);
  await page.evaluate((p) => sessionStorage.setItem("__preset", JSON.stringify(p)), { welcomed: "1", ...(homeSetting ? { "katachi-home": homeSetting } : {}), ...extra });
  await page.reload();
  await page.waitForSelector(".app", { timeout: 60000 });
  await page.waitForFunction(() => window.__app.home.ready && window.__app.vp, null, { timeout: 60000 });
  await page.evaluate(() => window.__app.home.ready);
  await wait(500);
  return page.evaluate(() => window.__frames);
};

// ---------- ホームを出す設定 ----------
const f1 = await start("on");
const shown = f1.filter((f) => f.app);
check("設計の画面が見えるのは、ホームが出てから（ホームより先に映らない）", shown.length > 0 && shown.every((f) => f.home), JSON.stringify(shown.find((f) => !f.home)));
const firstApp = f1.findIndex((f) => f.app);
check("最初に映るコマで、もうホームが出ている", firstApp >= 0 && f1[firstApp].home, JSON.stringify(f1[firstApp]));
check("起動が終わってもホームが出ている", await page.evaluate(() => window.__app.home.isOpen));

// 前回の作業があるときは、ホームに「作業に戻る」が出る（復元のあとで描き直す）
const doc = { version: 1, name: "前回の部品", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: { points: [{ id: "o", x: 0, y: 0 }], entities: [{ id: "c", type: "circle", c: "o", r: 10 }], constraints: [] } }] };
await start("on", { autosave: JSON.stringify(doc) });
const back = page.locator('[data-home="back"]');
check("前回の作業があれば、ホームに「作業に戻る」", (await back.count()) === 1 && (await back.innerText()).includes("前回の部品"), (await back.count()) ? await back.innerText() : "なし");

// 準備が終わる前に押したボタンは、準備が終わってから実行する
await page.evaluate(() => {
  window.__release = null;
  window.__app.home.ready = new Promise((r) => (window.__release = r));
});
await page.click('[data-home="new-part"]');
await wait(300);
check("準備中に押すと、ホームは開いたまま待つ（待っている印）", (await page.evaluate(() => window.__app.home.isOpen)) && (await page.locator(".home.home-wait").count()) === 1);
check("準備中は、まだ実行しない（前回の部品のまま）", (await page.evaluate(() => window.__store.doc.name)) === "前回の部品");
await page.evaluate(() => window.__release());
await wait(800);
check("準備が終わると実行する（ホームを閉じて新しいパーツ）", !(await page.evaluate(() => window.__app.home.isOpen)) && (await page.evaluate(() => window.__store.doc.features.length)) === 0 && (await page.locator(".home.home-wait").count()) === 0);

// ---------- ホームを出さない設定 ----------
const f2 = await start("off");
check("ホームを出さない設定なら、ホームは出ず、設計の画面が見える", f2.every((f) => !f.home) && (await page.evaluate(() => getComputedStyle(document.querySelector(".app")).visibility)) === "visible");

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
