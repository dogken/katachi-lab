// v0.7.23：スクリーンショットの見せ方（focus・hide・ghost・zoom）と、STEP のボディを外すダイアログを、アプリで確かめる
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const PORT = "47394";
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

const dir = mkdtempSync(join(tmpdir(), "katachi-0723-"));
const mcp = spawn(process.execPath, ["--import", "tsx", "scripts/mcp/katachi-mcp.ts"], { env: { ...process.env, KATACHI_PORT: PORT }, stdio: ["pipe", "pipe", "pipe"] });
let buf = "";
const waiting = new Map();
mcp.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    try {
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
    } catch {
      /* 何もしない */
    }
  }
});
let rid = 0;
const rpc = (method, params) =>
  new Promise((ok) => {
    const n = ++rid;
    waiting.set(n, ok);
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
  });
const call = async (name, args = {}) => {
  const r = await rpc("tools/call", { name, arguments: args });
  return { error: !!r.result?.isError, text: r.result?.content?.[0]?.text ?? "", content: r.result?.content ?? [] };
};
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
// 2 つのボディの STEP（10×10×10 の箱と、離れた 4×4×50 の棒）
await call("run_commands", {
  commands: [
    { do: "new_part", name: "2つ" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 10 },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [30, 0], size: [4, 4] } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 50, op: "new" },
  ],
});
const stp = join(dir, "二つ.step");
await call("export_model", { format: "step", path: stp });
await call("save_part", { path: join(dir, "二つ.mcad") });

await page.goto(url);
await page.evaluate((port) => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "off");
  localStorage.setItem("katachi-ai-port", port);
}, PORT);
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.click('[data-cmd="ai-link"]');
await wait(500);
await page.keyboard.press("Escape");
await page.waitForFunction(() => window.__app.ai.connected, null, { timeout: 20000 }).catch(() => {});
check("MCP サーバーとつながる", await page.evaluate(() => window.__app.ai.connected));

await call("new_assembly", { name: "写真" });
await call("add_component", { std: { kind: "frame", size: "2020", length: 300 }, id: "big" });
await call("add_component", { std: { kind: "bolt", size: "M3", length: 10 }, id: "small", pos: [200, 0, 0] });
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 2, null, { timeout: 30000 }).catch(() => {});
await wait(800);
check("標準部品（AI から入れた）がアプリに出る", (await page.evaluate(() => window.__app.asm.asm.components.map((c) => c.name).join())).includes("アルミフレーム 2020×300"));

// focus：小さいボルトに合わせて写す（そのときの視点の中心と大きさを、アプリの中で確かめる）
const lookTest = await page.evaluate(() => {
  const vp = window.__app.vp;
  vp.setComponentLook({ focus: ["small"] });
  vp.setView("front", true, undefined, true);
  const t = vp.controls.target.toArray();
  const r = vp.modelRadius;
  vp.setComponentLook({ hide: ["big"], ghost: ["small"] });
  const hidden = vp.modelGroup.children.find((g) => g.userData.comp === "big").visible === false;
  let ghost = false;
  vp.modelGroup.children.find((g) => g.userData.comp === "small").traverse((o) => o.material?.transparent && o.material.opacity < 0.5 && (ghost = true));
  vp.setComponentLook(null);
  const back = vp.modelGroup.children.every((g) => g.visible);
  let restored = true;
  vp.modelGroup.traverse((o) => o.userData.lookMat && (restored = false));
  return { t, r, hidden, ghost, back, restored };
});
check("focus：その部品だけに合わせる（中心がボルトの所・大きさもボルトくらい）", Math.abs(lookTest.t[0] - 200) < 3 && lookTest.r < 30, JSON.stringify(lookTest));
check("hide・ghost：部品を隠す・半透明にする", lookTest.hidden && lookTest.ghost);
check("null で元の見た目に戻る", lookTest.back && lookTest.restored);

const s1 = await call("screenshot", { view: "front", focus: ["small"], ghost: ["アルミフレーム 2020×300"], zoom: 1.5 });
const after = await page.evaluate(() => {
  const vp = window.__app.vp;
  let restored = true;
  vp.modelGroup.traverse((o) => o.userData.lookMat && (restored = false));
  return restored && vp.modelGroup.children.every((g) => g.visible);
});
check("screenshot の focus・ghost（名前でも）・zoom：画像を返し、写したあとは元の表示に戻る", s1.content[0]?.type === "image" && after, s1.text);
const s2 = await call("screenshot", { hide: ["ない"] });
check("screenshot：ない部品を書くと、いまの部品を返す", s2.error && s2.text.includes("big"), s2.text);

// STEP のボディを外すダイアログ
await call("add_component", { file: stp, id: "st", pos: [0, 100, 0] });
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 3, null, { timeout: 30000 }).catch(() => {});
await wait(500);
await page.locator(`.tree-item:has-text("二つ") button[aria-label="メニュー"]`).first().click();
await wait(300);
await page.locator(".menu-item, [role=menuitem]", { hasText: "STEP のボディ" }).first().click();
await page.waitForSelector("[data-step-body]", { timeout: 20000 }).catch(() => {});
check("部品のメニューの「STEP のボディ…」で、ボディの一覧が出る", (await page.locator("[data-step-body]").count()) === 2 && (await page.locator('[data-step-body="1"]').innerText()).includes("4 × 4 × 50"), await page.locator(".dialog").innerText().catch(() => ""));
await page.screenshot({ path: "screenshots/v0723-step-bodies.png" });
await page.locator('[data-step-body="1"] input').uncheck();
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1500);
const ex = await page.evaluate(() => window.__app.asm.asm.components.find((c) => c.id === "st").part.features[0].exclude);
check("チェックを外したボディは、部品の exclude に入る", JSON.stringify(ex) === "[1]", JSON.stringify(ex));
const gc = JSON.parse((await call("get_component", { id: "st" })).text);
check("AI からも、外したボディは外形から外れて見える", JSON.stringify(gc.box.max) === "[5,105,10]", JSON.stringify(gc.box));
await page.evaluate(() => window.__app.asm.undo());
await wait(800);
check("元に戻すで、ボディが戻る", !(await page.evaluate(() => window.__app.asm.asm.components.find((c) => c.id === "st").part.features[0].exclude)));

mcp.kill();
await wait(300);
check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
