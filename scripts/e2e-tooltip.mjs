// ツールチップの文字が背景と同じ色にならない（ダーク・ライトの両方、題名だけ／説明つき）
import { chromium } from "@playwright/test";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
// 文字の色と背景の色の明るさの比（WCAG のコントラスト比）
const contrast = () =>
  page.evaluate(() => {
    const tt = document.querySelector(".tooltip.show");
    if (!tt) return null;
    const lum = (c) => {
      const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const bg = lum(getComputedStyle(tt).backgroundColor);
    const fg = lum(getComputedStyle(tt.querySelector(".tt-title")).color);
    const [a, b] = [Math.max(bg, fg), Math.min(bg, fg)];
    return { ratio: +((a + 0.05) / (b + 0.05)).toFixed(2), plain: tt.classList.contains("plain"), text: tt.textContent.slice(0, 30) };
  });
const hover = async (sel) => {
  await page.mouse.move(5, 5);
  await wait(300);
  await page.hover(sel);
  await page.waitForSelector(".tooltip.show", { timeout: 3000 }).catch(() => {});
  await wait(250);
};

for (const mode of ["dark", "light"]) {
  for (const tone of mode === "dark" ? ["navy", "black"] : ["navy"]) {
    await page.goto(url);
    await page.evaluate(([mode, tone]) => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("theme", JSON.stringify({ seed: "#00a88f", mode, tone })); }, [mode, tone]);
    await page.reload();
    await page.waitForSelector(".app", { timeout: 60000 });
    await wait(1000);
    const label = mode === "dark" ? `ダーク（${tone === "navy" ? "ネイビー" : "ブラック"}）` : "ライト";
    await hover('[data-cmd="file"]');
    let c = await contrast();
    check(`${label}：ファイルのボタン（題名だけ）の文字が読める`, !!c && c.plain && c.ratio >= 4.5, JSON.stringify(c));
    if (mode === "dark" && tone === "navy") await page.screenshot({ path: "screenshots/tooltip-01-file-dark.png", clip: { x: 0, y: 0, width: 700, height: 200 } });
    await hover('[data-cmd="sketch"]');
    c = await contrast();
    check(`${label}：説明つきのツールチップ（スケッチ）も読める`, !!c && !c.plain && c.ratio >= 4.5, JSON.stringify(c));
  }
}
check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
