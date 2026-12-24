// v0.7.15：AI 連携（MCP）でアセンブリを作ると、アプリのアセンブリのタブに表示される
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const PORT = "47397"; // ほかで動いている MCP サーバー（既定のポート）とぶつからないように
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
const dir = mkdtempSync(join(tmpdir(), "katachi-asm-"));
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
  const c = r.result?.content?.[0];
  return { error: !!r.result?.isError, text: c?.text ?? "", content: c };
};
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });

// アプリにつなぐ前に（ひとりで動くモードで）、板とピンのパーツを作って保存しておく
await call("run_commands", {
  commands: [
    { do: "new_part", name: "板" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [50, 30] } }, { circle: { center: [0, 0], d: 10 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 4 },
  ],
});
const plate = join(dir, "板.mcad");
await call("save_part", { path: plate });
await call("run_commands", {
  commands: [
    { do: "new_part", name: "ピン" },
    { do: "sketch", plane: "XY", shapes: [{ circle: { center: [0, 0], d: 16 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 3 },
    { do: "sketch", plane: { base: "XY", offset: 3 }, shapes: [{ circle: { center: [0, 0], d: 9.6 } }] },
    { do: "extrude", sketch: "スケッチ2", distance: 20 },
  ],
});
const pin = join(dir, "ピン.mcad");
await call("save_part", { path: pin });

// ---------- アプリ ----------
await page.goto(url);
await page.evaluate((port) => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-ai-port", port);
}, PORT);
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await page.click('[data-cmd="ai-link"]');
await wait(500);
await page.keyboard.press("Escape");
await page.waitForFunction(() => window.__app.ai.connected, null, { timeout: 20000 }).catch(() => {});
check("katachi-ai-port のポートで、MCP サーバーとつながる", await page.evaluate(() => window.__app.ai.connected));

const comps = () => page.evaluate(() => window.__app.asm?.asm.components.map((c) => ({ id: c.id, name: c.name, pos: c.pos.map((v) => Math.round(v * 100) / 100) })) ?? []);
await call("new_assembly", { name: "AI の組立" });
await call("add_component", { file: plate });
await call("add_component", { file: pin, pos: [40, 20, 0], color: "#3c9a5f" });
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 2, null, { timeout: 30000 }).catch(() => {});
check("AI がアセンブリを作ると、アプリがアセンブリのタブになる", (await page.evaluate(() => window.__app.mode)) === "assembly");
const c1 = await comps();
check("部品が 2 つ表示される（名前と位置も同じ）", c1.length === 2 && c1[0].name === "板" && c1[1].name === "ピン" && JSON.stringify(c1[1].pos) === "[40,20,0]", JSON.stringify(c1));
check("アセンブリの名前", (await page.evaluate(() => window.__app.asm.asm.name)) === "AI の組立");
check("部品の形が 3D 画面に出ている", await page.evaluate(() => window.__app.vp.hasModelFaces));

await call("add_mate", { type: "coincident", a: { comp: "c2", point: [0, 6, 3], local: true }, b: { comp: "c1", point: [20, 0, 4] } });
await call("add_mate", { type: "concentric", a: { comp: "c2", point: [4.8, 0, 10], local: true }, b: { comp: "c1", point: [5, 0, 2] } });
await page.waitForFunction(() => window.__app.asm.asm.mates.length === 2, null, { timeout: 30000 }).catch(() => {});
const c2 = await comps();
check("合致を付けると、アプリでもピンが穴に入る", JSON.stringify(c2[1].pos.map((v) => Math.abs(Math.round(v * 10) / 10))) === "[0,0,7]", JSON.stringify(c2[1].pos));
check("合致の一覧もアプリに出る", (await page.locator(".asm-mate, [data-mate]").count()) >= 2 || (await page.evaluate(() => window.__app.asm.asm.mates.map((m) => m.type).join())) === "coincident,concentric");

await call("add_component", { file: plate, pos: [0, 0, 2], name: "板2" });
const it = JSON.parse((await call("check_interference")).text);
await page.waitForFunction(() => (window.__app.asm.interf?.length ?? 0) > 0, null, { timeout: 30000 }).catch(() => {});
check("check_interference：アプリでも重なりを表示する", it.interference.length === 2 && (await page.evaluate(() => window.__app.asm.interf?.length)) === 2, JSON.stringify(it.interference.map((x) => [x.a, x.b])));

const shot = await call("screenshot", { view: "iso" });
check("screenshot：アセンブリを写す", shot.content?.type === "image" && shot.content.data.length > 1000);
await page.screenshot({ path: "screenshots/v0715-asm-ai.png" });

// アプリの「元に戻す」で、AI の変更を戻せる
await page.evaluate(() => window.__app.asm.undo());
await wait(800);
check("アプリの元に戻すで、AI が足した部品を戻せる", (await comps()).length === 2);

// パーツの道具を使うと、パーツの画面に戻る
await call("run_commands", { commands: [{ do: "new_part", name: "次のパーツ" }] });
await page.waitForFunction(() => window.__store.doc.name === "次のパーツ", null, { timeout: 30000 }).catch(() => {});
check("パーツのコマンドが来ると、パーツの画面に戻る", (await page.evaluate(() => window.__app.mode)) === "model" && (await page.evaluate(() => window.__store.doc.name)) === "次のパーツ");

// アプリで戻した分は、AI の側にも伝わる（AI が上書きしない）
const ga = JSON.parse((await call("get_assembly")).text);
check("アプリで元に戻した分が、AI の get_assembly にも出る（部品 2 つ）", ga.components.length === 2, JSON.stringify(ga.components.map((c) => c.name)));
// アプリで手で動かした分も
await page.evaluate(() => {
  const a = window.__app.asm.asm;
  a.mates = [];
  a.components[1].pos = [60, 0, 0];
});
const ga2 = JSON.parse((await call("get_assembly")).text);
check("アプリで手で変えた分（合致を消してピンを動かした）も、AI に伝わる", ga2.mates.length === 0 && JSON.stringify(ga2.components[1].pos) === "[60,0,0]", JSON.stringify(ga2.components[1].pos));
await call("move_component", { id: "c2", by: [0, 0, 10] });
await page.waitForFunction(() => window.__app.mode === "assembly", null, { timeout: 30000 }).catch(() => {});
check("アセンブリの道具で、またアセンブリのタブに（手で変えた続きから）", (await page.evaluate(() => window.__app.mode)) === "assembly" && JSON.stringify((await comps())[1].pos) === "[60,0,10]", JSON.stringify(await comps()));

mcp.kill();
await wait(300);
check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
