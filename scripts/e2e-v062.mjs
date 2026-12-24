// v0.6.2：左の列をタブで切り替える（押し出しなどのパネルを開いても、フィーチャーツリーを使える）
//         「ボディへの操作」の 4 つのボタンがパネルからはみ出さない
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
const visible = (sel) => page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }, sel);
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
const sketch = (w, x0) => ({
  points: [{ id: "a", x: x0, y: 0 }, { id: "b", x: x0 + w, y: 0 }, { id: "c", x: x0 + w, y: 20 }, { id: "d", x: x0, y: 20 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }],
  constraints: [],
});
await page.evaluate(([s1, s2, plane]) => window.__store.load({ version: 1, name: "タブ", features: [
  { id: "s1", type: "sketch", name: "スケッチ1", plane, sketch: s1 },
  { id: "e1", type: "extrude", name: "押し出し1", sketch: "s1", distance: 10, direction: "normal", op: "new" },
  { id: "s2", type: "sketch", name: "スケッチ2", plane, sketch: s2 },
] }), [sketch(20, 0), sketch(20, 40), plane]);
await wait(1500);

const ntabs = () => page.$$eval(".left-tab", (bs) => bs.length);
// v0.6.3 からは、ふだんも「ツリー」「コンフィグ」の 2 つ
check("ふだんはツリーとコンフィグの 2 つで、ツリーが前", (await ntabs()) === 2 && (await visible(".tree-item")));

// 押し出しを開く → タブが出て、押し出しのパネルが前に出る
await page.locator(".tree-item", { hasText: "スケッチ2" }).click();
await page.evaluate(() => window.__app.revealCmd?.("extrude"));
await page.click('[data-cmd="extrude"]');
await wait(600);
check("押し出しを開くとタブが増える", (await ntabs()) === 3);
const tabs = await page.$$eval(".left-tab", (bs) => bs.map((b) => b.textContent));
check("タブは「ツリー」「コンフィグ」「押し出し」", tabs.length === 3 && tabs[0].includes("ツリー") && tabs[2].includes("押し出し"), JSON.stringify(tabs));
check("押し出しのパネルが前に出ている", (await visible(".prop .btn.filled")) && !(await visible(".tree-item")));
check("押し出しのパネルは列の高さいっぱいに使う", await page.evaluate(() => {
  const p = document.querySelector(".left-col > .pane.prop").getBoundingClientRect();
  const c = document.querySelector(".left-col").getBoundingClientRect();
  return p.bottom > c.bottom - 4;
}));

// 「ボディへの操作」の 4 つのボタンが、パネルの中に収まっている
const seg = await page.evaluate(() => {
  const g = [...document.querySelectorAll(".prop .segmented")].find((s) => s.textContent.includes("共通部分"));
  if (!g) return null;
  const pane = g.closest(".pane").getBoundingClientRect();
  return [...g.querySelectorAll("button")].map((b) => {
    const r = b.getBoundingClientRect();
    return { t: b.textContent, inside: r.left >= pane.left - 0.5 && r.right <= pane.right + 0.5, full: b.scrollWidth <= b.clientWidth + 1 };
  });
});
check("ボディへの操作：4 つのボタンがパネルの中に収まり、文字が切れない", !!seg && seg.length === 4 && seg.every((b) => b.inside && b.full), JSON.stringify(seg));
await page.locator(".prop .segmented button", { hasText: "共通部分" }).click();
await page.screenshot({ path: "screenshots/v062-01-extrude-tab.png" });
await page.locator(".prop .segmented button", { hasText: "新規ボディ" }).click();

// ツリーのタブ → ツリーが見えて、押し出しは続いたまま
await page.click('[data-left-tab="main"]');
await wait(300);
check("ツリーのタブでツリーが見える", (await visible(".tree-item")) && !(await visible(".prop .btn.filled")));
check("ツリーを見ている間も、押し出しは続いている", await page.evaluate(() => !!window.__app.cmd));
await page.screenshot({ path: "screenshots/v062-02-tree-tab.png" });
// ツリーの項目を右クリック → メニューが使える
await page.locator(".tree-item", { hasText: "押し出し1" }).click({ button: "right" });
await wait(300);
check("押し出しの途中でも、ツリーの右クリックメニューが使える", await visible(".menu, .context-menu, [role=menu]"));
await page.keyboard.press("Escape");
await wait(200);
// 押し出しのタブに戻って確定
await page.click('[data-left-tab="押し出し"]');
await wait(300);
check("押し出しのタブに戻れる", await visible(".prop .btn.filled"));
await page.click(".prop .btn.filled");
await wait(1500);
check("確定すると押し出しのタブが消えて、ツリーに戻る", (await ntabs()) === 2 && (await visible(".tree-item")));
check("押し出しは確定されている", await page.evaluate(() => window.__store.doc.features.filter((f) => f.type === "extrude").length === 2));

// 計測パネルも同じ
await page.evaluate(() => window.__app.revealCmd?.("measure"));
await page.click('[data-cmd="measure"]');
await wait(400);
const tabs2 = await page.$$eval(".left-tab", (bs) => bs.map((b) => b.textContent));
check("計測を開くとタブ「計測」が出る", tabs2.some((t) => t.includes("計測")), JSON.stringify(tabs2));
await page.keyboard.press("Escape");
await page.evaluate(() => window.__app.closeMeasure?.());
await wait(300);
check("計測を閉じると計測のタブが消える", (await ntabs()) === 2);

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
