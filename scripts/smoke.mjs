// ブラウザでの動作確認（スクリーンショットとコンソールエラー収集）
import { chromium } from "@playwright/test";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
const errors = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && errors.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForSelector(".app", { timeout: 60000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: "screenshots/01-welcome.png" });
// サンプルを開く
await page.locator(".welcome-card", { hasText: "サンプル" }).click();
await page.waitForTimeout(3000);
await page.screenshot({ path: "screenshots/02-sample.png" });
console.log("tree:", await page.locator(".tree-item:not(.ref) .name").allTextContents());
console.log("status:", await page.locator(".statusbar").innerText());
console.log(errors.length ? errors.join("\n") : "no console errors");
await browser.close();
