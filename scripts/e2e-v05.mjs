// v0.5：3MF/OBJ/glTF の書き出し・分割・ねじ山・DXF/SVG の読み込み・スクリプト・操作の記録・AI 連携（MCP）
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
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
const vol = () => page.evaluate(() => window.__app.volume ?? 0);
const feats = () => page.evaluate(() => window.__store.doc.features.map((f) => f.name));
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => {
    sessionStorage.setItem("lastSave", o.suggestedName);
    return fileFor(o.suggestedName);
  };
  window.showOpenFilePicker = async () => [await fileFor(sessionStorage.getItem("nextOpen"))];
  window.__readOpfsBytes = async (name) => Array.from(new Uint8Array(await (await (await fileFor(name)).getFile()).arrayBuffer()).slice(0, 8));
  window.__opfsSize = async (name) => (await (await fileFor(name)).getFile()).size;
  window.__writeOpfs = async (name, text) => {
    const w = await (await fileFor(name)).createWritable();
    await w.write(text);
    await w.close();
  };
});
const loadDoc = (features, name = "テスト") => page.evaluate(([features, name]) => window.__store.load({ version: 1, name, features }), [features, name]);
const box = (w, h, t) => [
  { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: w, y: 0 }, { id: "b", x: w, y: h }, { id: "c", x: 0, y: h }], entities: [{ id: "l1", type: "line", p1: "o", p2: "a" }, { id: "l2", type: "line", p1: "a", p2: "b" }, { id: "l3", type: "line", p1: "b", p2: "c" }, { id: "l4", type: "line", p1: "c", p2: "o" }], constraints: [] } },
  { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: t, direction: "normal", op: "new" },
];
const saved = async () => {
  await page.waitForFunction(() => !!sessionStorage.getItem("lastSave"), null, { timeout: 15000 }).catch(() => {});
  const n = await page.evaluate(() => sessionStorage.getItem("lastSave"));
  await page.evaluate(() => sessionStorage.removeItem("lastSave"));
  await wait(400);
  return n;
};

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- 書き出し（3MF・OBJ・glTF） ----------
await loadDoc(box(40, 20, 10), "箱");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
for (const [label, ext, magic] of [["3MF", ".3mf", [0x50, 0x4b]], ["OBJ", ".obj", [0x23, 0x20]], ["glTF", ".glb", [0x67, 0x6c]]]) {
  await page.click('[data-cmd="file"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).first().click();
  const n = await saved();
  const head = n ? await page.evaluate((n) => window.__readOpfsBytes(n), n) : [];
  check(`${label} を書き出せる（${ext}、先頭が正しい）`, !!n && n.endsWith(ext) && head[0] === magic[0] && head[1] === magic[1], `${n} ${head.slice(0, 4)}`);
}

// ---------- 分割（両方 → 表側） ----------
await page.click('[data-cmd="split"]');
await wait(800);
// 切る平面：右側面（x = 0）では切れないので、YZ を x = 20 に動かすため「選ぶ」の代わりにドラフトを直接変える
await page.evaluate(() => {
  const d = window.__app.cmd.draft;
  d.plane = { label: "x=10", origin: [10, 0, 0], xDir: [0, 0, -1], normal: [1, 0, 0] };
  window.__app.cmd.changed?.();
});
await page.locator(".prop .segmented button", { hasText: "表側" }).click();
await wait(300);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => Math.abs((window.__app.volume ?? 0) - 6000) < 1, null, { timeout: 30000 }).catch(() => {});
check("分割：x = 10 で切って表側だけ残す（40×20×10 → 30×20×10）", Math.abs((await vol()) - 6000) < 1, String(await vol()));
await page.keyboard.press("Control+z");
await wait(800);

// ---------- 共通部分 ----------
await page.evaluate(() => {
  const S = window.__store;
  const d = structuredClone(S.doc);
  d.features.push(
    { id: "s2", type: "sketch", name: "スケッチ2", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "c", x: 20, y: 10 }], entities: [{ id: "ci", type: "circle", c: "c", r: 8 }], constraints: [] } },
    { id: "e2", type: "extrude", name: "押し出し2", sketchId: "s2", distance: 10, direction: "normal", op: "intersect" },
  );
  S.load(d);
});
await page.waitForFunction(() => Math.abs((window.__app.volume ?? 0) - Math.PI * 64 * 10) < 1, null, { timeout: 30000 }).catch(() => {});
check("共通部分：箱と円柱の重なり（π×8²×10）", Math.abs((await vol()) - Math.PI * 640) < 1, String(await vol()));

// ---------- ねじ山（見た目だけ） ----------
await loadDoc([
  { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: { points: [{ id: "o", x: 0, y: 0 }], entities: [{ id: "c", type: "circle", c: "o", r: 4 }], constraints: [] } },
  { id: "e1", type: "extrude", name: "軸", sketchId: "s1", distance: 20, direction: "normal", op: "new" },
], "ボルト");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
await page.click('[data-cmd="thread"]');
await wait(600);
{
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([2.83, 2.83, 10]));
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y);
  await wait(400);
}
check("ねじ山：円筒の面を選べる", (await page.evaluate(() => window.__app.cmd?.draft.faces.length)) === 1);
await page.click(".prop .btn.filled");
await wait(1500);
const th = await page.evaluate(() => ({ lines: window.__app.vp.threadGroup.children.length, f: window.__store.doc.features.at(-1).type }));
check("ねじ山：⌀8 の軸に M8 の見た目だけのねじ（らせんの線を表示）", th.f === "thread" && th.lines === 1, JSON.stringify(th));
await page.screenshot({ path: "screenshots/v05-01-thread.png" });

// ---------- DXF・SVG をスケッチに読み込む ----------
await page.evaluate(() =>
  window.__writeOpfs(
    "logo.svg",
    `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20"><rect x="0" y="0" width="40" height="20"/><circle cx="10" cy="10" r="4"/><path d="M 25 5 L 35 5 L 30 15 Z"/></svg>`,
  ),
);
await page.evaluate(() => sessionStorage.setItem("nextOpen", "logo.svg"));
await page.locator(".tree-item.ref", { hasText: "平面（上）" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.click('[data-cmd="import-2d"]');
await page.waitForSelector('[data-imp="info"]', { timeout: 15000 });
check("読み込みの確認：図形 3 個、40 × 20 mm", (await page.locator('[data-imp="info"]').innerText()).includes("図形 3 個") && (await page.locator('[data-imp="info"]').innerText()).includes("40 × 20"));
await page.locator(".dialog .btn.filled", { hasText: "読み込む" }).click();
await wait(800);
const imp = await page.evaluate(() => window.__app.editor.sk.entities.map((e) => e.type).sort().join(","));
check("SVG を読み込む：線 7 本（四角 4・三角 3）と円 1 つ", imp === "circle,line,line,line,line,line,line,line", imp);
const loops = await page.evaluate(async () => (await import("/src/sketch/profiles.ts")).findLoops(window.__app.editor.sk).length);
check("読み込んだ線がつながって、閉じた輪郭になる（外形・円・三角）", loops === 3, String(loops));
await page.screenshot({ path: "screenshots/v05-02-import-svg.png" });
await page.click('[data-cmd="finish-sketch"]');
await wait(800);

// ---------- スクリプト ----------
await page.click('[data-cmd="script"]');
await page.waitForSelector('[data-script="text"]');
check("スクリプトの画面に、いまのパーツのスクリプトが入っている", (await page.locator('[data-script="text"]').inputValue()).includes('"new_part"'));
await page.locator('[data-script="text"]').fill(
  JSON.stringify([
    { do: "new_part", name: "スクリプトの板" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [50, 30] } }, { circle: { center: [0, 0], d: 8 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 6 },
  ]),
);
await page.click('[data-script="run"]');
await page.waitForSelector('[data-script="ok"]', { timeout: 30000 });
await page.waitForFunction(() => Math.abs((window.__app.volume ?? 0) - (50 * 30 * 6 - Math.PI * 16 * 6)) < 1, null, { timeout: 30000 }).catch(() => {});
check("スクリプトを実行：50×30×6 の板に ⌀8 の穴", Math.abs((await vol()) - (50 * 30 * 6 - Math.PI * 16 * 6)) < 1 && (await page.evaluate(() => window.__store.doc.name)) === "スクリプトの板", String(await vol()));
await page.screenshot({ path: "screenshots/v05-03-script.png" });
await page.keyboard.press("Escape");
await wait(300);
await page.keyboard.press("Control+z");
await wait(800);
check("スクリプトの実行は Ctrl+Z 1 回で取り消せる", (await page.evaluate(() => window.__store.doc.name)) === "ボルト");
await page.keyboard.press("Control+y");
await wait(800);

// ---------- 操作の記録 ----------
await page.click('[data-cmd="record"]');
await wait(300);
check("記録中はボタンが「記録を止める」", (await page.locator('[data-cmd="record"]').innerText()).includes("記録を止める"));
await page.evaluate(() => {
  const S = window.__store;
  S.commit("押し出しの距離", (d) => (d.features.find((f) => f.type === "extrude").distance = 9));
});
await wait(500);
await page.click('[data-cmd="record"]');
await page.waitForSelector('[data-script="text"]');
const rec = JSON.parse(await page.locator('[data-script="text"]').inputValue());
check("止めると、記録した操作がスクリプトになる（変えた押し出し 1 個）", rec.length === 1 && rec[0].do === "feature" && rec[0].replace === true && rec[0].feature.distance === 9, JSON.stringify(rec).slice(0, 120));
await page.keyboard.press("Escape");
await wait(300);

// ---------- AI 連携（MCP サーバーとアプリがつながる） ----------
// ほかで動いている MCP サーバー（既定のポート 47321）とぶつからないよう、テスト用のポートでつなぐ
await page.evaluate(() => localStorage.setItem("katachi-ai-port", "47398"));
const mcp = spawn(process.execPath, ["--import", "tsx", "scripts/mcp/katachi-mcp.ts"], { env: { ...process.env, KATACHI_PORT: "47398" }, stdio: ["pipe", "pipe", "pipe"] });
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
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
await page.click('[data-cmd="ai-link"]');
await wait(500);
await page.keyboard.press("Escape");
await page.waitForFunction(() => window.__app.ai.connected, null, { timeout: 20000 }).catch(() => {});
check("「AI 連携」をオンにすると、MCP サーバーとつながる（上に「AI 連携中」）", (await page.evaluate(() => window.__app.ai.connected)) && (await page.locator('[data-ai="chip"]').innerText()) === "AI 連携中");
const run = await rpc("tools/call", {
  name: "run_commands",
  arguments: { commands: [{ do: "new_part", name: "AI の箱" }, { do: "sketch", plane: "XY", shapes: [{ rect: { corner: [0, 0], size: [30, 20] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 10 }, { do: "fillet", radius: 2, edges: { parallel: "Z" } }] },
});
const rr = JSON.parse(run.result.content[0].text);
await page.waitForFunction(() => window.__store.doc.name === "AI の箱", null, { timeout: 30000 }).catch(() => {});
check("AI のコマンドが、アプリの画面のパーツに実行される", rr.ok && (await page.evaluate(() => window.__store.doc.name)) === "AI の箱" && (await feats()).length === 3, JSON.stringify(await feats()));
const gm = JSON.parse((await rpc("tools/call", { name: "get_model", arguments: {} })).result.content[0].text);
check("get_model はアプリのモデルを返す", gm.mode.includes("アプリ") && JSON.stringify(gm.bbox_mm.size) === "[30,20,10]", JSON.stringify(gm.bbox_mm));
const shot = await rpc("tools/call", { name: "screenshot", arguments: { view: "iso" } });
check("screenshot：3D 画面の画像（PNG）を返す", shot.result.content[0].type === "image" && shot.result.content[0].data.length > 1000);
await page.screenshot({ path: "screenshots/v05-04-ai-link.png" });
const und = await rpc("tools/call", { name: "undo", arguments: {} });
await wait(800);
check("AI の undo で、アプリでも元に戻る", JSON.parse(JSON.stringify(und.result.content[0].text)).includes("取り消しました") && (await page.evaluate(() => window.__store.doc.name)) !== "AI の箱");
mcp.kill();
await wait(500);

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
