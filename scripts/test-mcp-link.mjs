// v0.7.24：MCP サーバーとアプリのつながりを確かめる（にせのアプリで）
//  ・ポートをほかのプログラムが使っているときは、そう言う。空いたら自動でポートを使い始める
//  ・つながったとき、MCP の中のパーツとアプリのパーツがちがえば知らせる（保存していなければ残す）。アプリが空なら、アプリで開く
//  ・アプリとつながっているときの open_part・save_part は、ファイルの場所をアプリに伝える
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${cond ? "" : info}`);
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), "katachi-link-"));

function startMcp(port) {
  const p = spawn(process.execPath, ["--import", "tsx", "scripts/mcp/katachi-mcp.ts"], { env: { ...process.env, KATACHI_PORT: String(port) }, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  const waiting = new Map();
  p.stdout.on("data", (d) => {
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
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
    });
  const call = async (name, args = {}) => {
    const r = await rpc("tools/call", { name, arguments: args });
    const content = r.result?.content ?? [];
    return { error: !!r.result?.isError, texts: content.filter((c) => c.type === "text").map((c) => c.text), content };
  };
  return { p, rpc, call };
}

/** にせのアプリ：頼みごとを覚えて、決めた答えを返す */
function fakeApp(port, appDoc) {
  return new Promise((ok, ng) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const got = [];
    ws.on("open", () => ok({ ws, got }));
    ws.on("error", ng);
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      got.push(m);
      let result = "ok";
      if (m.type === "get_doc") result = appDoc;
      if (m.type === "get_model") result = { mode: "アプリとつながっています", name: appDoc.name };
      if (m.type === "open_doc") {
        appDoc = m.doc;
        result = `開きました：${m.doc.name}`;
      }
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
}
const box = [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }];

// ---- 1. ポートがふさがっている → 空いたら使い始める → つながったら、ちがうパーツを知らせる ----
{
  const PORT = 47395;
  const blocker = createServer();
  await new Promise((r) => blocker.listen(PORT, "127.0.0.1", r));
  const m = startMcp(PORT);
  await m.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  await m.call("run_commands", { commands: [{ do: "new_part", name: "MCPの箱" }, ...box] });
  const sh = await m.call("screenshot", {});
  check("ポートがふさがっていると、screenshot はその理由を返す", sh.error && sh.texts[0].includes("ほかのプログラム") && sh.texts[0].includes(String(PORT)), sh.texts[0]);
  const gm = JSON.parse((await m.call("get_model")).texts[0]);
  check("get_model の mode にも、つながれない理由が出る", gm.mode.includes("ほかのプログラム"), gm.mode);
  await new Promise((r) => blocker.close(r));
  // 5 秒ごとに開き直すので、少し待てばつながる
  let app = null;
  for (let i = 0; i < 20 && !app; i++) {
    await sleep(500);
    app = await fakeApp(PORT, { version: 1, name: "アプリの部品", features: [{ id: "a", type: "sketch", name: "スケッチ1" }] }).catch(() => null);
  }
  check("ポートが空いたら、自動でポートを使い始め、アプリとつながる", !!app);
  await sleep(800);
  const r = await m.call("get_model");
  const note = r.texts[1] ?? "";
  check("つながったとき、MCP のパーツとアプリのパーツがちがえば、次の結果の最後で知らせる（1 つ目の結果はそのまま）", JSON.parse(r.texts[0]).name === "アプリの部品" && note.startsWith("注意：アプリとつながった") && note.includes("アプリの部品") && note.includes("MCPの箱"), note);
  const backup = /open_part \{"path": "(.+?)"\}/.exec(note)?.[1]?.replace(/\\\\/g, "\\");
  check("保存していなかった MCP のパーツは、ファイルに残して、その場所を伝える", !!backup && existsSync(backup) && JSON.parse(readFileSync(backup, "utf8")).name === "MCPの箱", String(backup));
  const r2 = await m.call("get_model");
  check("知らせは 1 回だけ", r2.texts.length === 1);
  // アプリとつながっているときの open_part・save_part は、ファイルの場所をアプリに伝える
  const f = join(dir, "ひらく.mcad");
  await m.call("save_part", { path: f });
  const saved = app.got.find((x) => x.type === "saved");
  check("save_part（アプリとつながっているとき）：保存した場所と中身をアプリに伝える", saved && saved.path === f && JSON.parse(saved.text).name === "アプリの部品", JSON.stringify(saved));
  await m.call("open_part", { path: f });
  const op = app.got.find((x) => x.type === "open_doc");
  check("open_part（アプリとつながっているとき）：ファイルの場所もアプリに伝える", op && op.path === f, JSON.stringify(op?.path));
  app.ws.close();
  m.p.kill();
}

// ---- 2. アプリが空なら、MCP のパーツをアプリで開く（保存した場所も） ----
{
  const PORT = 47396;
  const m = startMcp(PORT);
  await m.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  await m.call("run_commands", { commands: [{ do: "new_part", name: "保存した箱" }, ...box] });
  const f = join(dir, "保存した箱.mcad");
  await m.call("save_part", { path: f });
  await sleep(300);
  const app = await fakeApp(PORT, { version: 1, name: "無題のパーツ", features: [] });
  await sleep(800);
  const op = app.got.find((x) => x.type === "open_doc");
  check("アプリが空なら、MCP のパーツをアプリで開く（保存したファイルの場所も）", op && op.doc.name === "保存した箱" && op.path === f, JSON.stringify(op && { name: op.doc.name, path: op.path }));
  const r = await m.call("get_model");
  check("アプリで開いたことを知らせる", (r.texts[1] ?? "").includes("アプリで開きました"), r.texts.join(" / "));
  app.ws.close();
  m.p.kill();
}

// ---- 3. 同じパーツなら、何も知らせない ----
{
  const PORT = 47397;
  const m = startMcp(PORT);
  await m.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  await m.call("run_commands", { commands: [{ do: "new_part", name: "同じ" }, ...box] });
  const f = join(dir, "同じ.mcad");
  await m.call("save_part", { path: f });
  const same = JSON.parse(readFileSync(f, "utf8"));
  const app = await fakeApp(PORT, same);
  await sleep(800);
  const r = await m.call("get_model");
  check("同じパーツなら、何も知らせない（アプリのパーツもそのまま）", r.texts.length === 1 && !app.got.some((x) => x.type === "open_doc"), r.texts[0].slice(0, 80));
  app.ws.close();
  m.p.kill();
}

console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
