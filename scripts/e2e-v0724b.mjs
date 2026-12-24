// v0.7.24：デスクトップ版で、MCP（AI）が保存・開いたファイルにアプリがつながり、ディスクのファイルが書き換えられたら 3D も変わるかを確かめる。
// Tauri の入り口（__TAURI_INTERNALS__）を差し替えて、ファイルの読み書きは本当のディスクで行う。
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const PORT = "47398";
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
const dir = mkdtempSync(join(tmpdir(), "katachi-0724b-"));

// ディスクの読み書き（ページの中の、にせの Tauri から呼ぶ）
await page.exposeFunction("__disk", (cmd, path, text) => {
  if (cmd === "read") return readFileSync(path, "utf8");
  if (cmd === "write") return void writeFileSync(path, text);
  if (cmd === "exists") return existsSync(path);
  return null;
});
await page.addInitScript(() => {
  let cb = 0;
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++cb,
    unregisterCallback: () => {},
    convertFileSrc: (p) => p,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    invoke: async (cmd, args, opts) => {
      if (cmd === "read_file") return new TextEncoder().encode(await window.__disk("read", args.path)).buffer;
      if (cmd === "write_file") return window.__disk("write", decodeURIComponent(opts.headers["x-path"]), new TextDecoder().decode(args));
      if (cmd === "file_exists") return window.__disk("exists", args.path);
      if (cmd === "startup_files") return [];
      return null;
    },
  };
});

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
check("デスクトップ版として動く（にせの Tauri）", await page.evaluate(async () => (await import("/src/ui/desktop.ts")).isDesktop));
await page.click('[data-cmd="ai-link"]');
await wait(500);
await page.keyboard.press("Escape");
await page.waitForFunction(() => window.__app.ai.connected, null, { timeout: 20000 }).catch(() => {});
check("MCP サーバーとつながる", await page.evaluate(() => window.__app.ai.connected));

// AI が作って保存する → アプリはそのファイルにつながり、保存済みになる
await call("run_commands", { commands: [{ do: "new_part", name: "ふた" }, { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [20, 10] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }] });
const f = join(dir, "ふた.mcad");
await call("save_part", { path: f });
await wait(500);
const s1 = await page.evaluate(() => ({ path: window.__app.fileHandle?.path, dirty: window.__store.dirty, title: document.title }));
check("AI が save_part したファイルに、アプリがつながる（保存済みになる）", s1.path === f && !s1.dirty && !s1.title.startsWith("●"), JSON.stringify(s1));

// ほかのアプリ（エディターや、別の MCP サーバー）がディスクのファイルを書き換える → 3D が変わる
const d = JSON.parse(readFileSync(f, "utf8"));
d.features.find((x) => x.type === "extrude").distance = 15;
writeFileSync(f, JSON.stringify(d, null, 2));
await page.waitForFunction(() => window.__store.doc.features.find((x) => x.type === "extrude")?.distance === 15, null, { timeout: 8000 }).catch(() => {});
await wait(1500);
const s2 = await page.evaluate(() => ({ dist: window.__store.doc.features.find((x) => x.type === "extrude").distance, vol: window.__app.volume, dirty: window.__store.dirty }));
check("ディスクのファイルが書き換えられたら、自動で読み直し、3D も変わる", s2.dist === 15 && Math.abs(s2.vol - 3000) < 1e-6 && !s2.dirty, JSON.stringify(s2));
await page.screenshot({ path: "screenshots/v0724b-disk-reload.png" });

// AI が open_part したファイルにも、アプリがつながる
const g = join(dir, "べつ.mcad");
d.name = "べつ";
writeFileSync(g, JSON.stringify(d, null, 2));
await call("open_part", { path: g });
await wait(800);
const s3 = await page.evaluate(() => ({ path: window.__app.fileHandle?.path, name: window.__store.doc.name }));
check("AI が open_part したファイルに、アプリがつながる（Ctrl+S もそのファイルに）", s3.path === g && s3.name === "べつ", JSON.stringify(s3));
await page.evaluate(() => window.__store.commit("名前", (x) => (x.name = "べつ2")));
await page.evaluate(() => window.__app.saveFile());
await wait(500);
check("アプリの上書き保存が、そのファイルに入る", JSON.parse(readFileSync(g, "utf8")).name === "べつ2");

mcp.kill();
await wait(300);
check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
