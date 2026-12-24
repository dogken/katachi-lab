// v0.7.21：AI 連携（アプリとつながったとき）の直し
//   ・run_commands の atomic：途中で失敗したら、アプリのパーツに何も残さない
//   ・screenshot：窓が裏にあって動きのアニメーションが進まなくても、頼んだ向きで写す。path で PNG も保存する
//   ・重なった四角と円も押し出せる
//   ・check_interference の ignore：アプリの干渉チェックでも、その組は出さない
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const PORT = "47396";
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
const dir = mkdtempSync(join(tmpdir(), "katachi-0721-"));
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

// 部品（ひとりで動くモードで作って保存）：円盤 φ20×5
await call("run_commands", { commands: [{ do: "new_part", name: "円盤" }, { do: "sketch", plane: "XY", shapes: [{ circle: { center: [0, 0], d: 20 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }] });
const disk = join(dir, "円盤.mcad");
await call("save_part", { path: disk });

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

// 重なった四角と円を押し出す
const r1 = JSON.parse(
  (
    await call("run_commands", {
      commands: [
        { do: "new_part", name: "重なり" },
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [20, 10] } }, { circle: { center: [10, 0], d: 8 } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 5 },
      ],
    })
  ).text,
);
// （つながったとき、アプリが空なので MCP の円盤が開かれている。重なりの形ができるまで待つ）
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1 && Math.abs(window.__app.volume - Math.PI * 500) > 1, null, { timeout: 30000 }).catch(() => {});
const vol = await page.evaluate(() => window.__app.volume);
check("アプリでも、重なった四角と円を押し出せる", r1.ok && Math.abs(vol - (200 + Math.PI * 8) * 5) < 0.01, `${r1.results.join(" / ")} ${vol}`);
const undoDepth = await page.evaluate(() => window.__store.undoStack?.length ?? window.__store.history?.length ?? -1);

// atomic：失敗したら、アプリのパーツに何も足さない（元に戻すの履歴も増えない）
const at = JSON.parse((await call("run_commands", { atomic: true, commands: [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 20], size: [4, 4] } }] }, { do: "extrude", sketch: "ない", distance: 2 }] })).text);
await wait(500);
const feats = await page.evaluate(() => window.__store.doc.features.map((f) => f.name));
check("atomic：途中で失敗したら、アプリのパーツには何も残らない", !at.ok && JSON.stringify(feats) === '["スケッチ1","押し出し1"]' && at.model.features.length === 2, JSON.stringify(feats));
check("atomic：元に戻すの履歴も増えない", (await page.evaluate(() => window.__store.undoStack?.length ?? window.__store.history?.length ?? -1)) === undoDepth);
const nat = JSON.parse((await call("run_commands", { commands: [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 20], size: [4, 4] } }] }, { do: "extrude", sketch: "ない", distance: 2 }] })).text);
await wait(500);
check("atomic でなければ、できた所までは残る", !nat.ok && (await page.evaluate(() => window.__store.doc.features.length)) === 3);

// screenshot：アニメーションが進まなくても（裏にある窓のように）、頼んだ向きで写す
await page.evaluate(() => {
  window.__raf = window.requestAnimationFrame;
  window.requestAnimationFrame = () => 0;
});
const dirOf = () =>
  page.evaluate(() => {
    const vp = window.__app.vp;
    const d = vp.camera.position.clone().sub(vp.controls.target).normalize();
    return [d.x, d.y, d.z].map((v) => Math.round(v * 1000) / 1000 + 0);
  });
const views = { front: [0, 0, 1], top: [0, 1, 0], right: [1, 0, 0], iso: [0.577, 0.577, 0.577] };
const png = join(dir, "写真", "正面.png");
for (const [v, want] of Object.entries(views)) {
  const s = await call("screenshot", v === "front" ? { view: v, path: png } : { view: v });
  const got = await dirOf();
  check(`screenshot（${v}）：アニメーションが止まっていても、その向きで写す`, s.content[0]?.type === "image" && JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
}
await page.evaluate(() => (window.requestAnimationFrame = window.__raf));
check("screenshot の path：PNG を保存する（フォルダも作る）", existsSync(png) && readFileSync(png).subarray(1, 4).toString() === "PNG");

// 干渉の無視：アプリの干渉チェックでも出さない
await call("new_assembly", { name: "重ね" });
await call("add_component", { file: disk, id: "a" });
await call("add_component", { file: disk, id: "b", pos: [5, 0, 0] });
const i1 = JSON.parse((await call("check_interference")).text);
await page.waitForFunction(() => (window.__app.asm?.interf?.length ?? 0) > 0, null, { timeout: 30000 }).catch(() => {});
check("無視する前は、アプリでも重なりを表示する", i1.interference.length === 1 && (await page.evaluate(() => window.__app.asm.interf.length)) === 1);
const i2 = JSON.parse((await call("check_interference", { ignore: [["a", "b"]] })).text);
await page.waitForFunction(() => (window.__app.asm?.asm.interferenceIgnore?.length ?? 0) === 1, null, { timeout: 30000 }).catch(() => {});
await page.evaluate(() => window.__app.asm.checkInterference());
await wait(800);
check("ignore した組は、アプリの干渉チェックでも出さない", i2.interference.length === 0 && (await page.evaluate(() => window.__app.asm.interf.length)) === 0, JSON.stringify(await page.evaluate(() => window.__app.asm.asm.interferenceIgnore)));
await page.screenshot({ path: "screenshots/v0721-ignore.png" });

mcp.kill();
await wait(300);
check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
