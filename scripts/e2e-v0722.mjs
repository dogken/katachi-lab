// v0.7.22：アセンブリの動き（スライダー合致・動く範囲・合致を動かすモーション・範囲の干渉チェック・姿勢）を、アプリの画面で確かめる
// 部品と合致は AI 連携（MCP）で用意し、動く範囲・往復・干渉チェック・姿勢はアプリのボタンで操作する
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const PORT = "47395";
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

// ---------- MCP サーバー ----------
const dir = mkdtempSync(join(tmpdir(), "katachi-0722-"));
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
  return { error: !!r.result?.isError, text: r.result?.content?.[0]?.text ?? "" };
};
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
const part = async (name, cmds) => {
  await call("run_commands", { force: true, commands: [{ do: "new_part", name }, ...cmds] });
  const f = join(dir, `${name}.mcad`);
  await call("save_part", { path: f });
  return f;
};
const rail = await part("レール", [{ do: "sketch", plane: "XZ", shapes: [{ circle: { center: [0, 0], d: 10 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 100 }]);
const car = await part("キャリッジ", [{ do: "sketch", plane: "XZ", shapes: [{ rect: { center: [0, 0], size: [30, 30] } }, { circle: { center: [0, 0], d: 10.4 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 20 }]);
const stop = await part("止め板", [{ do: "sketch", plane: "XZ", shapes: [{ rect: { center: [0, 0], size: [40, 40] } }, { circle: { center: [0, 0], d: 12 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }]);

// ---------- アプリ ----------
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

await call("new_assembly", { name: "昇降" });
await call("add_component", { file: rail, id: "r" });
await call("add_component", { file: car, id: "k", pos: [0, 10, 0] });
await call("add_component", { file: stop, id: "s", pos: [0, 90, 0], grounded: true });
await call("add_mate", { type: "slider", id: "sl", a: { comp: "r", point: [5, 50, 0] }, b: { comp: "k", point: [5.2, 10, 0], local: true } });
await page.waitForFunction(() => window.__app.asm?.asm.mates.length === 1, null, { timeout: 30000 }).catch(() => {});
const ky = () => page.evaluate(() => window.__app.asm.asm.components.find((c) => c.id === "k").pos[1]);
check("スライダー合致がアプリの合致の一覧に出る", (await page.locator('[data-mate="sl"]').innerText()).includes("スライダー"));
check("リボンの合致に「スライダー」がある", (await page.locator('[data-cmd="mate-slider"]').count()) === 1);
const y0 = await ky();

// 動く範囲を画面で決める（いまの位置から +70）
const pos0 = await page.evaluate(() => {
  const a = window.__app.asm.asm;
  return a.mates[0];
});
await page.click('[data-mate-range="sl"]');
await wait(300);
const now = Number(await page.locator(".dialog input").inputValue());
await page.locator(".dialog input").fill(String(now));
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(300);
await page.locator(".dialog input").fill(String(now + 70));
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(500);
const m1 = await page.evaluate(() => window.__app.asm.asm.mates[0]);
check("「動く範囲」で最小・最大を決める（いまの位置〜+70）", m1.min === now && m1.max === now + 70 && !pos0.min, JSON.stringify([m1.min, m1.max]));
check("合致の一覧に範囲と「動かす」ボタンが出る", (await page.locator('[data-mate="sl"]').innerText()).includes("範囲") && (await page.locator('[data-mate-play="sl"]').count()) === 1);

// 動かす（往復）：表示の位置が変わっていく
await page.click('[data-mate-play="sl"]');
await wait(1500);
const moving = await ky();
check("合致を動かすモーション：キャリッジがレールに沿って動く（x・z は 0 のまま）", Math.abs(moving - y0) > 1 && (await page.evaluate(() => window.__app.asm.asm.components.find((c) => c.id === "k").pos.filter((v, i) => i !== 1).every((v) => Math.abs(v) < 1e-3))), `${y0} → ${moving}`);
await page.screenshot({ path: "screenshots/v0722-slide.png" });

// 範囲の干渉チェック
await page.click("[data-sweep]");
await page.waitForSelector("[data-sweep-result]", { timeout: 60000 }).catch(() => {});
const bad = await page.locator("[data-sweep-result]").getAttribute("data-sweep-result");
const rows = await page.locator("[data-sweep-result] li").count();
check("範囲の干渉チェック：11 か所のうち、止め板にぶつかる位置が出る", rows === 11 && Number(bad) >= 1 && (await page.locator("[data-sweep-result]").innerText()).includes("止め板"), `${rows} ${bad}`);
await page.screenshot({ path: "screenshots/v0722-sweep.png" });

// 終了すると元に戻る
await page.click("[data-slide-stop]");
await wait(500);
check("終了すると、部品の位置と合致の値が元に戻る", Math.abs((await ky()) - y0) < 1e-6 && (await page.evaluate(() => window.__app.asm.asm.mates[0].offset)) === undefined && !(await page.evaluate(() => window.__app.asm.slide)));

// 姿勢：下げた状態を保存 → 位置を変える → 上げた状態を保存 → 下げた状態にする
await page.click("[data-pose-save]");
await wait(300);
await page.locator(".dialog input").fill("下げた状態");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(400);
await page.locator('[data-mate="sl"] [aria-label="値を変更"]').click();
await wait(300);
await page.locator(".dialog input").fill(String(now + 60));
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(800);
const yUp = await ky();
check("スライダーの位置を画面で決めると、上へ 60 動く", Math.abs(yUp - y0 - 60) < 1e-3, `${y0} → ${yUp}`);
await page.click("[data-pose-save]");
await wait(300);
await page.locator(".dialog input").fill("上げた状態");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(400);
check("姿勢の一覧に 2 つ出る", (await page.locator("[data-poses]").getAttribute("data-poses")) === "2");
await page.click('[data-pose-apply="下げた状態"]');
await wait(800);
check("「下げた状態」にすると、キャリッジが下がる", Math.abs((await ky()) - y0) < 1e-3, String(await ky()));
await page.click('[data-pose-apply="上げた状態"]');
await wait(800);
check("「上げた状態」にすると、また上がる", Math.abs((await ky()) - yUp) < 1e-3);
await page.evaluate(() => window.__app.asm.undo());
await wait(600);
check("元に戻すで、姿勢を切り替える前に戻る", Math.abs((await ky()) - y0) < 1e-3);
const ga = JSON.parse((await call("get_assembly")).text);
check("アプリで保存した姿勢は、AI からも見える", JSON.stringify(ga.poses) === '["下げた状態","上げた状態"]', JSON.stringify(ga.poses));
await page.screenshot({ path: "screenshots/v0722-poses.png" });

mcp.kill();
await wait(300);
check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
