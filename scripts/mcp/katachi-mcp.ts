// カタチラボの MCP サーバー：Claude などの AI から、カタチラボでモデリングできるようにする。
//
// 使い方（Claude Code）：
//   claude mcp add katachi -- npx tsx <このフォルダ>/scripts/mcp/katachi-mcp.ts
//   （どのフォルダのセッションでも使うなら --scope user を付け、npx tsx の代わりに node <このフォルダ>/node_modules/tsx/dist/cli.mjs）
//
// 2 つの動き方がある：
//   ・ひとりで動く：このプログラムの中にパーツを持ち、OpenCascade で形を計算する（アプリは要らない）
//   ・アプリとつながる：カタチラボの「自動化」タブで「AI 連携」をオンにすると、アプリの画面のパーツを AI が直接作る（作るところが見える）
//
// MCP（Model Context Protocol）は、JSON-RPC 2.0 のメッセージを、標準入出力で 1 行ずつやり取りするだけの決まりごと。
import opencascade from "replicad-opencascadejs";
import { setOC } from "replicad";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { buildModel, exportMesh, exportModel } from "../../src/kernel/build";
import type { CadDocument } from "../../src/model/types";
import { describeModel, docToScript, runScript, SCRIPT_HELP, type ScriptCommand } from "../../src/model/script";
import { to3mf, toGlb, toObj } from "../../src/model/meshexport";
import { ASM_TOOLS, AsmSession } from "./asm-tools";
import type { AsmDocument } from "../../src/model/assembly";

const VERSION = "0.7.27";
const PORT = Number(process.env.KATACHI_PORT ?? 47321);
const log = (...a: unknown[]) => process.stderr.write(`[katachi-mcp] ${a.map(String).join(" ")}\n`);

// ---------------- 形状カーネル（ひとりで動くとき） ----------------
let ready: Promise<void> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// OpenCascade は計算の途中経過を標準出力に書くことがある。標準出力は MCP のメッセージ専用なので、標準エラーへ回す
const kernel = () => (ready ??= (opencascade as any)({ print: (s: string) => log(s), printErr: (s: string) => log(s) }).then((oc: any) => setOC(oc)));

let doc: CadDocument = { version: 1, name: "無題のパーツ", features: [] };
const history: string[] = [];
/** 最後に保存した・開いたときのパーツ（ひとりで動くとき、保存していない変更があるかを見る） */
let savedJson = JSON.stringify(doc.features);
const unsaved = () => doc.features.length > 0 && JSON.stringify(doc.features) !== savedJson;
/** 保存先のフォルダがなければ作ってから書く */
function writeOut(file: string, data: string | Uint8Array) {
  const abs = path.resolve(file);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, data, typeof data === "string" ? "utf8" : undefined);
  return abs;
}
/** ひとりで動くときのパーツのファイル（開いた・保存した所。new_part で無くなる） */
let docPath: string | null = null;
/** 次の道具の結果に添える知らせ（アプリとつながったときの、パーツの取り違えの注意など） */
let notice: string | null = null;
/** アプリとつなぐポートを、ほかのプログラムが使っている */
let portBusy = false;
const PORT_BUSY = () =>
  `アプリとつなぐポート ${PORT} を、ほかのプログラム（別の Claude Code で動いている katachi の MCP サーバーなど）が使っているので、アプリとつながれません。そちらを閉じると、5 秒ほどでこのサーバーがポートを使えるようになり、アプリの「AI 連携」がオンなら自動でつながります。`;
const UNSAVED = (what: string) =>
  `いまのパーツ「${doc.name}」（フィーチャー ${doc.features.length} 個）は保存していません。${what}と、このパーツは消えます。先に save_part で保存するか、消してよければ force:true を付けてください。`;

// ---------------- アプリとのつながり（WebSocket） ----------------
let app: WebSocket | null = null;
let seq = 0;
const waiting = new Map<number, { ok: (v: unknown) => void; ng: (e: Error) => void }>();
/** アプリを待つ口を開く。ポートがふさがっていたら、5 秒ごとに開き直す（ほかのサーバーが終わったら使えるように） */
function listen() {
  let wss: WebSocketServer;
  try {
    wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });
  } catch (e) {
    log(`WebSocket を始められません：${(e as Error).message}`);
    return;
  }
  wss.on("listening", () => {
    if (portBusy) log(`ポート ${PORT} を使えるようになりました`);
    portBusy = false;
  });
  wss.on("connection", (ws) => {
    app = ws;
    log("アプリとつながりました");
    void onConnect();
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      if (m.error) w.ng(new Error(m.error));
      else w.ok(m.result);
    });
    ws.on("close", () => {
      if (app === ws) app = null;
      log("アプリとのつながりが切れました");
    });
  });
  wss.on("error", (e) => {
    const busy = (e as NodeJS.ErrnoException).code === "EADDRINUSE";
    if (!portBusy) log(`ポート ${PORT} を使えません（アプリとはつながりません。5 秒ごとに試します）：${(e as Error).message}`);
    portBusy = busy;
    wss.close();
    setTimeout(listen, 5000);
  });
}
listen();

/**
 * アプリとつながったら、これからはアプリのパーツを使う。つながる前に MCP の中で扱っていたパーツとちがえば、
 * 黙って取り違えないように知らせる（アプリが空なら、MCP のパーツをアプリで開く）
 */
async function onConnect() {
  if (!doc.features.length) return;
  try {
    const a = await askApp<CadDocument>("get_doc");
    if (JSON.stringify(a.features) === JSON.stringify(doc.features)) return;
    if (!a.features.length) {
      await askApp("open_doc", { doc, ...(docPath ? { path: docPath } : {}) });
      notice = `アプリとつながりました。アプリには何もなかったので、MCP の中で扱っていたパーツ「${doc.name}」（フィーチャー ${doc.features.length} 個）をアプリで開きました。`;
      return;
    }
    let where = docPath ? `open_part {"path": ${JSON.stringify(docPath)}}` : "";
    if (unsaved() || !docPath) {
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
      const file = writeOut(path.join(os.tmpdir(), "katachi-mcp", `${doc.name.replace(/[\\/:*?"<>|]/g, "_")}-${stamp}.mcad`), JSON.stringify(doc, null, 2));
      where = `open_part {"path": ${JSON.stringify(file)}}（保存していない変更があったので、ここに残しました）`;
    }
    notice =
      `注意：アプリとつながったので、これからはアプリで開いているパーツ「${a.name}」（フィーチャー ${a.features.length} 個）を使います。` +
      `つながる前に MCP の中で扱っていたパーツ「${doc.name}」（フィーチャー ${doc.features.length} 個）とはちがいます。そちらを続けるなら ${where} で開いてください。`;
  } catch (e) {
    log(`つながったときの確かめができませんでした：${(e as Error).message}`);
  }
}
/** アプリに頼んで、答えを待つ */
function askApp<T>(type: string, data: Record<string, unknown> = {}): Promise<T> {
  return new Promise((ok, ng) => {
    if (!app) return ng(new Error("アプリとつながっていません"));
    const id = ++seq;
    waiting.set(id, { ok: ok as (v: unknown) => void, ng });
    app.send(JSON.stringify({ id, type, ...data }));
    setTimeout(() => waiting.has(id) && (waiting.delete(id), ng(new Error("アプリから答えがありません（60 秒）"))), 60000);
  });
}

// ---------------- アセンブリ ----------------
const asm = new AsmSession({
  kernel,
  // アプリとつながっていれば、アセンブリのタブに表示する（表示できなくても、アセンブリの操作は続ける）
  show: async (a) => void (app && (await askApp("show_assembly", { asm: a }).catch((e) => log(`アプリに表示できません：${(e as Error).message}`)))),
  showInterference: async () => void (app && (await askApp("show_interference").catch(() => undefined))),
  pull: async () => (app ? await askApp<AsmDocument | null>("get_assembly_doc").catch(() => null) : null),
});

// ---------------- 道具（ツール） ----------------
type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (v: unknown): Content[] => [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }];

const TOOLS = [
  {
    name: "get_model",
    description: "いまのパーツの状態（フィーチャーの一覧とエラー、体積、外形の大きさ、寸法、変数）を返す。モデリングの前と後に必ず確かめること。faces:true で、円筒面（穴・軸）の一覧（直径・軸の向き・軸の上の真ん中の点）も返す（穴の位置を確かめるとき）。",
    inputSchema: { type: "object", properties: { faces: { type: "boolean" } } },
  },
  {
    name: "run_commands",
    description: `パーツを作る・直すコマンドを順に実行する。途中で失敗したら止まり、理由を返す（それまでの分は残る。atomic:true なら全部取り消して、始める前に戻す）。{"do":"help"} でコマンドの一覧を返す。保存していないパーツがあるときの new_part は、force:true がないと止まる。\n${SCRIPT_HELP}`,
    inputSchema: {
      type: "object",
      properties: {
        commands: { type: "array", items: { type: "object" }, description: "コマンドの並び" },
        atomic: { type: "boolean", description: "true：途中で失敗したら全部取り消す（全部できたか、何もしないか）" },
        force: { type: "boolean", description: "true：保存していないパーツがあっても new_part する" },
      },
      required: ["commands"],
    },
  },
  { name: "undo", description: "直前の run_commands を取り消す。", inputSchema: { type: "object", properties: {} } },
  {
    name: "get_script",
    description: "いまのパーツを、作り直せるコマンドの並び（スクリプト）にして返す。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "save_part",
    description: "パーツをカタチラボのファイル（.mcad）に保存する。保存先のフォルダがなければ作る。",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "保存先のファイルパス（.mcad）" } }, required: ["path"] },
  },
  {
    name: "open_part",
    description: "カタチラボのファイル（.mcad / .mcad.json）を開く。保存していないパーツがあるときは、force:true がないと止まる。",
    inputSchema: { type: "object", properties: { path: { type: "string" }, force: { type: "boolean" } }, required: ["path"] },
  },
  {
    name: "export_model",
    description:
      "形をファイルに書き出す。format：step・stl・3mf・obj・glb。STL・3MF は、アプリの書き出しと同じく、スライサーに合わせて Z が上の向きにする（zUp:false でカタチラボの向き＝Y が上のまま）。STL はバイナリ形式（binary:false でテキスト形式）。tolerance：STL の三角形の細かさ（mm、既定 0.01）、angularTolerance：曲面の角度の細かさ（rad、既定 0.1。大きくするとファイルが小さくなる）。保存先のフォルダがなければ作る。",
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["step", "stl", "3mf", "obj", "glb"] },
        path: { type: "string" },
        zUp: { type: "boolean", description: "STL・3MF を Z が上にする（既定 true）" },
        binary: { type: "boolean" },
        tolerance: { type: "number" },
        angularTolerance: { type: "number" },
      },
      required: ["format", "path"],
    },
  },
  {
    name: "screenshot",
    description:
      "アプリの 3D 画面の画像を返す（アプリとつながっているときだけ）。いま表示しているもの（パーツか、AI が作ったアセンブリ）を写す。view：iso・front・top・right・back・left・bottom。path を書くと、PNG でも保存する（フォルダがなければ作る）。" +
      "zoom：拡大の倍率（2 なら 2 倍）。アセンブリのときは、focus：この部品（id か名前の並び）が画面いっぱいになるように写す・hide：隠す部品・ghost：半透明にする部品（中の部品を見るとき）。写したあとは元の表示に戻す。",
    inputSchema: {
      type: "object",
      properties: {
        view: { type: "string", enum: ["iso", "front", "top", "right", "back", "left", "bottom"] },
        path: { type: "string" },
        zoom: { type: "number" },
        focus: { type: "array", items: { type: "string" } },
        hide: { type: "array", items: { type: "string" } },
        ghost: { type: "array", items: { type: "string" } },
      },
    },
  },
  ...ASM_TOOLS,
];

async function currentDoc(): Promise<CadDocument> {
  return app ? askApp<CadDocument>("get_doc") : doc;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<Content[]> {
  const r = await asm.call(name, args);
  if (r !== undefined) return text(r);
  if (name === "get_model") {
    if (app) return text(await askApp("get_model", { faces: !!args.faces }));
    await kernel();
    return text({ mode: portBusy ? `ひとりで動作（${PORT_BUSY()}）` : "ひとりで動作（アプリとはつながっていません）", ...describeModel(doc, buildModel(doc), { faces: !!args.faces }) });
  }
  if (name === "run_commands") {
    const cmds = args.commands as ScriptCommand[];
    if (!Array.isArray(cmds)) throw new Error("commands はコマンドの配列にしてください。");
    const atomic = args.atomic === true;
    if (app) return text(await askApp("run", { commands: cmds, atomic }));
    // 保存していないパーツを、new_part で黙って捨てない
    if (args.force !== true && cmds.some((c) => c && c.do === "new_part") && unsaved()) throw new Error(UNSAVED("new_part をする"));
    await kernel();
    history.push(JSON.stringify(doc));
    if (cmds.some((c) => c && c.do === "new_part")) docPath = null;
    const r = await runScript(doc, cmds, { build: async (d) => buildModel(d) }, true, atomic);
    return text({ ok: r.ok, results: r.results.map((x) => x.message), model: describeModel(doc, buildModel(doc)) });
  }
  if (name === "undo") {
    if (app) return text(await askApp("undo"));
    const prev = history.pop();
    if (!prev) return text("取り消せる操作がありません。");
    doc = JSON.parse(prev);
    return text("取り消しました。");
  }
  if (name === "get_script") return text(docToScript(await currentDoc()));
  if (name === "save_part") {
    const d = await currentDoc();
    const json = JSON.stringify(d, null, 2);
    const file = writeOut(String(args.path), json);
    if (!app) {
      savedJson = JSON.stringify(d.features);
      docPath = file;
    } else await askApp("saved", { path: file, text: json }).catch(() => undefined);
    return text(`保存しました：${file}`);
  }
  if (name === "open_part") {
    const d = JSON.parse(readFileSync(String(args.path), "utf8")) as CadDocument & { kind?: string };
    if (d.kind === "assembly") throw new Error("アセンブリのファイル（.masm）です。アセンブリは open_assembly で開いてください。");
    if (d.version !== 1 || !Array.isArray(d.features)) throw new Error("カタチラボのパーツのファイルではありません。");
    if (app) return text(await askApp("open_doc", { doc: d, path: path.resolve(String(args.path)) }));
    if (args.force !== true && unsaved()) throw new Error(UNSAVED("ほかのファイルを開く"));
    history.push(JSON.stringify(doc));
    doc = d;
    docPath = path.resolve(String(args.path));
    savedJson = JSON.stringify(d.features);
    return text(`開きました：${d.name}（フィーチャー ${d.features.length} 個）`);
  }
  if (name === "export_model") {
    await kernel();
    const d = await currentDoc();
    const fmt = String(args.format);
    // 3D プリンター用（STL・3MF）は、アプリの「書き出し」と同じく Z が上（スライサーの向き）にそろえる
    const zUp = args.zUp !== false;
    let data: Uint8Array | string | null = null;
    if (fmt === "step" || fmt === "stl") {
      const tolerance = typeof args.tolerance === "number" && args.tolerance > 0 ? args.tolerance : undefined;
      const angularTolerance = typeof args.angularTolerance === "number" && args.angularTolerance > 0 ? args.angularTolerance : undefined;
      const blob = exportModel(d, fmt, fmt === "stl" && zUp, { binary: args.binary !== false, tolerance, angularTolerance });
      if (blob) data = new Uint8Array(await blob.arrayBuffer());
    } else {
      const m = exportMesh(d, { zUp: fmt === "3mf" && zUp });
      if (m) data = fmt === "obj" ? toObj(m, d.name) : fmt === "3mf" ? to3mf(m, d.name) : toGlb(m, d.name);
    }
    if (!data) throw new Error("書き出す形がありません。");
    const file = writeOut(String(args.path), data);
    return text(`書き出しました：${file}${(fmt === "stl" || fmt === "3mf") && zUp ? "（Z が上の向き）" : ""}`);
  }
  if (name === "screenshot") {
    if (!app) throw new Error(portBusy ? `画像は、アプリとつながっているときだけ返せます。${PORT_BUSY()}` : "画像は、アプリとつながっているときだけ返せます（カタチラボの「自動化」タブで「AI 連携」をオンにしてください）。");
    // 部品は id でも名前でも書ける（アプリへは id で送る）
    const ids = (v: unknown) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v)) throw new Error("focus・hide・ghost は部品の id（か名前）の並びにしてください。");
      const a = asm.asm;
      return v.map((x) => {
        const c = a?.components.find((k) => k.id === x || k.name === x);
        if (!c) throw new Error(`部品「${String(x)}」がありません。${a ? `いまの部品：${a.components.map((k) => `${k.id}（${k.name}）`).join("・")}` : "アセンブリがありません。"}`);
        return c.id;
      });
    };
    const look = { focus: ids(args.focus), hide: ids(args.hide), ghost: ids(args.ghost), ...(typeof args.zoom === "number" ? { zoom: args.zoom } : {}) };
    const url = await askApp<string>("screenshot", { view: args.view ?? "iso", look });
    const b64 = url.replace(/^data:image\/png;base64,/, "");
    const out: Content[] = [{ type: "image", data: b64, mimeType: "image/png" }];
    if (typeof args.path === "string" && args.path) out.push({ type: "text", text: `保存しました：${writeOut(args.path, Buffer.from(b64, "base64"))}` });
    return out;
  }
  throw new Error(`知らない道具です：${name}`);
}

// ---------------- MCP（JSON-RPC 2.0、1 行 1 メッセージ） ----------------
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(msg: { id?: number | string; method: string; params?: Record<string, unknown> }) {
  const reply = (result: unknown) => msg.id !== undefined && send({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => msg.id !== undefined && send({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  switch (msg.method) {
    case "initialize":
      return reply({
        protocolVersion: (msg.params?.protocolVersion as string) ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "katachi-lab", version: VERSION },
        instructions:
          "カタチラボ（日本語の学習用パラメトリック CAD）を操作する。get_model で状態を確かめ、run_commands でモデリングし、結果をもう一度 get_model で確かめる。単位は mm。" +
          "アセンブリ（組立）は、パーツを .mcad に保存してから new_assembly → add_component → add_mate で組み、get_assembly と check_interference で確かめて save_assembly で保存する。",
      });
    case "notifications/initialized":
    case "notifications/cancelled":
      return;
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name);
      // つながったときの知らせがあれば、結果の最後に添える（1 回だけ。1 つ目の結果はそのまま読めるように）
      const withNotice = (c: Content[]) => {
        if (!notice) return c;
        const n = notice;
        notice = null;
        return [...c, { type: "text" as const, text: n }];
      };
      try {
        return reply({ content: withNotice(await callTool(name, (msg.params?.arguments as Record<string, unknown>) ?? {})) });
      } catch (e) {
        // 道具の失敗は「エラーの結果」として返す（AI が読んで直せるように）
        return reply({ content: withNotice(text(`エラー：${(e as Error).message}`)), isError: true });
      }
    }
    default:
      return fail(-32601, `知らないメソッドです：${msg.method}`);
  }
}

let buf = "";
let chain = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON として読めません" } });
      continue;
    }
    // 1 つずつ順番に処理する（モデルを同時に書き換えないように）
    chain = chain.then(() => handle(msg)).catch((e) => log(String(e)));
  }
});
process.stdin.on("end", () => process.exit(0));
log(`起動しました（アプリとの連携ポート ${PORT}）`);
