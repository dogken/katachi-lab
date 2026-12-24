// v0.7.18：スクリプトで描いた形に寸法が付き、平面のオフセットもパラメータの表に出る。変数を変えると形がついてくる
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
const vol = () => page.evaluate(() => window.__app.volume);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "off");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// スクリプトの画面で、変数を使って板を作る
await page.click('[data-cmd="script"]');
await wait(400);
const script = [
  { do: "new_part", name: "変数の板" },
  { do: "variable", name: "幅", expr: "60" },
  { do: "variable", name: "板厚", expr: "4" },
  { do: "sketch", plane: { base: "XY", offset: "板厚 * 3" }, shapes: [{ rect: { center: [0, 0], size: ["幅", 30] } }, { circle: { center: ["幅 / 4", 0], d: 8 } }] },
  { do: "extrude", sketch: "スケッチ1", distance: "板厚" },
];
await page.locator('[data-script="text"]').fill(JSON.stringify(script));
await page.click('[data-script="run"]');
await page.waitForSelector('[data-script="ok"], [data-script="ng"]', { timeout: 30000 });
const res = await page.locator(".script-results li").allTextContents();
check("スクリプト：式で書いた形を作れる", (await page.locator('[data-script="ok"]').count()) === 1, res.join(" / "));
check("どの D がどの寸法かと、押し出しの範囲のめやすを出す", res[3].includes("D1 四角1の幅") && res[4].includes("範囲のめやす x -30〜30、y -15〜15、z 12〜16"), `${res[3]} / ${res[4]}`);
await page.keyboard.press("Escape");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
const v1 = (60 * 30 - Math.PI * 16) * 4;
check("体積（60×30×4 から穴 ⌀8）", Math.abs((await vol()) - v1) < 0.5, String(await vol()));

// パラメータの表：寸法とオフセットが並び、式も入っている
await page.click('[data-cmd="equations"]');
await wait(400);
const rows = await page.$$eval("tr[data-param]", (trs) => trs.map((t) => t.querySelector("th, td")?.textContent ?? t.getAttribute("data-param")));
const keys = await page.$$eval("tr[data-param]", (trs) => trs.map((t) => t.getAttribute("data-param")));
check("パラメータの表に、スケッチの寸法 4 つと平面のオフセットが並ぶ", keys.filter((k) => k.includes("/")).length === 4 && keys.some((k) => k.endsWith(".planeOffset")), JSON.stringify(rows));
const offKey = keys.find((k) => k.endsWith(".planeOffset"));
check("オフセットには、スクリプトで書いた式が入っている", (await page.locator(`[data-pexpr="${offKey}"]`).inputValue()) === "板厚 * 3");
await page.screenshot({ path: "screenshots/v0718-params.png" });
// 変数を変える
const setIn = async (sel, v) => {
  await page.locator(sel).fill(v);
  await page.locator(sel).dispatchEvent("change");
  await wait(150);
};
const names = await page.$$eval("[data-var]", (els) => els.map((e) => e.value));
await setIn(`[data-var-expr="${names.indexOf("幅")}"]`, "80");
await setIn(`[data-var-expr="${names.indexOf("板厚")}"]`, "5");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1500);
const v2 = (80 * 30 - Math.PI * 16) * 5;
check("変数（幅 80・板厚 5）を変えると、形がついてくる", Math.abs((await vol()) - v2) < 0.5, String(await vol()));
const z = await page.evaluate(() => window.__store.doc.features[0].plane.origin[2]);
check("平面も板厚 × 3 ＝ 15 mm の高さへ動く", Math.abs(z - 15) < 1e-9, String(z));
await page.screenshot({ path: "screenshots/v0718-after.png" });

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
