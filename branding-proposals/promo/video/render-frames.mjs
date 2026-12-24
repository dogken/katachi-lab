// compose.html を Playwright で開き、renderAt(t) を 1 コマずつ呼んで frames/ に PNG 連番を書き出す。
// 実行：プロジェクト直下で  node branding-proposals/promo/video/render-frames.mjs
//   プレビューだけ： node .../render-frames.mjs --preview 1.0 5.6 8.9   （preview/ に t 秒の静止画を出す）
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { FPS, TOTAL_FRAMES, W, H } from "./timeline.mjs";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const args = process.argv.slice(2);
const preview = args[0] === "--preview" ? args.slice(1).map(Number) : null;
const outDir = path.join(here, preview ? "preview" : "frames");
fs.mkdirSync(outDir, { recursive: true });
if (!preview) for (const f of fs.readdirSync(outDir)) fs.unlinkSync(path.join(outDir, f));

const browser = await chromium.launch({ args: ["--allow-file-access-from-files", "--font-render-hinting=none"] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => { console.error("[pageerror]", e.message); process.exitCode = 1; });
page.on("console", (m) => m.type() === "error" && console.error("[console]", m.text()));
const fileUrl = "file:///" + path.join(here, "compose.html").replace(/\\/g, "/") + "?noplay=1";
await page.goto(fileUrl);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });

const saveFrame = async (t, file) => {
  const dataUrl = await page.evaluate((t) => { window.renderAt(t); return document.getElementById("c").toDataURL("image/png"); }, t);
  fs.writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
};

const t0 = Date.now();
if (preview) {
  for (const t of preview) { await saveFrame(t, path.join(outDir, `t${t.toFixed(2)}.png`)); console.log("preview", t); }
} else {
  for (let i = 0; i < TOTAL_FRAMES; i++) {
    await saveFrame(i / FPS, path.join(outDir, `f${String(i).padStart(5, "0")}.png`));
    if (i % 60 === 0) console.log(`frame ${i}/${TOTAL_FRAMES}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  console.log(`done ${TOTAL_FRAMES} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
await browser.close();
