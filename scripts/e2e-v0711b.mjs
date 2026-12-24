// v0.7.11：メイキング映像（パーツ・アセンブリ）を MP4 にする
import { chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const out = process.env.SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), "making-"));
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP", acceptDownloads: true });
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
/** MP4 の中身を調べる：先頭の箱（ftyp）・映像の箱（moov）・長さの目安 */
const inspect = (buf) => {
  const s = buf.toString("latin1");
  return { ftyp: s.slice(4, 8) === "ftyp", moov: s.includes("moov"), mdat: s.includes("mdat"), avc: s.includes("avc1") || s.includes("vp09"), bytes: buf.length };
};
const make = async (label) => {
  await page.click('[data-cmd="making-video"]');
  await wait(400);
  check(`${label}：設定のダイアログ`, (await page.locator(".dialog h2", { hasText: "メイキング映像" }).count()) === 1);
  const dl = page.waitForEvent("download", { timeout: 300000 });
  await page.locator(".dialog .btn.filled", { hasText: "作る" }).click();
  await page.waitForSelector('[data-making="progress"]', { timeout: 10000 });
  check(`${label}：進み具合を表示`, true);
  const d = await dl;
  const file = path.join(out, `${label}.mp4`);
  await d.saveAs(file);
  return { name: d.suggestedFilename(), file, info: inspect(fs.readFileSync(file)) };
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-prefs", JSON.stringify({ hints: false, display: { timeline: false } }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1000);
check("WebCodecs（動画を作る機能）が使える", await ev(() => typeof VideoEncoder === "function"));
await ev(() => window.__app.loadSample(false));
await idle();
const before = await ev(() => ({ cam: window.__app.vp.cameraState(), n: window.__store.doc.features.length, dirty: window.__store.dirty, w: window.__app.vp.renderer.domElement.width }));

// ---- パーツ ----
await page.locator('[role="tab"]', { hasText: "表示" }).first().click().catch(() => {});
const part = await make("part");
check("パーツ：MP4 をダウンロード", /_メイキング\.mp4$/.test(part.name), part.name);
check("パーツ：MP4 の中身（ftyp・moov・mdat・映像）", part.info.ftyp && part.info.moov && part.info.mdat && part.info.avc, JSON.stringify(part.info));
await idle();
const after = await ev(() => ({ n: window.__store.doc.features.length, dirty: window.__store.dirty, w: window.__app.vp.renderer.domElement.width, mesh: window.__app.vp.faceMeshes.length }));
check("パーツの中身は変わらない", after.n === before.n && after.dirty === before.dirty, JSON.stringify(after));
check("録画のあと、3D 画面の大きさが元に戻る", after.w === before.w && after.mesh > 0, `${before.w}→${after.w}`);
check("ダイアログが閉じる", (await page.locator(".scrim").count()) === 0);

// ---- やめる ----
await page.click('[data-cmd="making-video"]');
await wait(300);
await page.locator(".dialog .btn.filled", { hasText: "作る" }).click();
await page.waitForSelector('[data-making="progress"]');
await wait(1500);
await page.locator(".dialog .btn", { hasText: "やめる" }).click();
await page.waitForFunction(() => !document.querySelector('[data-making="progress"]'), null, { timeout: 30000 });
await idle();
check("やめると、途中で止まって元の表示に戻る", (await ev(() => window.__app.vp.faceMeshes.length)) > 0 && !(await ev(() => window.__app.vp.capturing)));

// ---- アセンブリ ----
await ev(async () => {
  const part = JSON.parse(JSON.stringify(window.__store.doc));
  const asm = {
    version: 1,
    kind: "assembly",
    name: "テスト組立",
    components: [
      { id: "c1", name: "下の部品", part, pos: [0, 0, 0], rot: [0, 0, 0, 1], grounded: true },
      { id: "c2", name: "上の部品", part, pos: [0, 40, 0], rot: [0, 0, 0, 1] },
    ],
    mates: [],
  };
  await window.__app.enterAssembly();
  await window.__app.asm.openAssembly({ file: new File([JSON.stringify(asm)], "テスト組立.masm"), handle: null });
});
await idle();
await page.locator('[role="tab"]', { hasText: "ファイル" }).first().click();
await wait(300);
const asm = await make("assembly");
check("アセンブリ：MP4 をダウンロード", asm.name === "テスト組立_メイキング.mp4", asm.name);
check("アセンブリ：MP4 の中身", asm.info.ftyp && asm.info.moov && asm.info.avc, JSON.stringify(asm.info));
await idle();
const poses = await ev(() => ["c1", "c2"].map((id) => window.__app.vp.componentPose(id)?.pos));
check("録画のあと、部品は元の位置に戻る", JSON.stringify(poses) === JSON.stringify([[0, 0, 0], [0, 40, 0]]), JSON.stringify(poses));

console.log(`動画：${part.file} / ${asm.file}`);
check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
