// AI 連携：MCP サーバー（scripts/mcp/katachi-mcp.ts）と WebSocket でつながり、AI から届いたコマンドをこの画面のパーツに実行する
import type { CadDocument } from "../model/types";
import type { KernelClient } from "../kernel/client";
import { describeModel, runScript, type ScriptCommand } from "../model/script";
import type { ViewName } from "../viewer/viewport";
import type { AsmDocument } from "../model/assembly";

export const AI_PORT = 47321;
/** つなぐポート。MCP サーバーの KATACHI_PORT に合わせるときは、localStorage の katachi-ai-port に書く（テストでも使う） */
function aiPort(): number {
  try {
    const v = Number(localStorage.getItem("katachi-ai-port"));
    if (Number.isInteger(v) && v > 0 && v < 65536) return v;
  } catch {
    /* 読めなければ既定 */
  }
  return AI_PORT;
}

export interface AiHost {
  kernel: KernelClient;
  doc(): CadDocument;
  /** AI の変更をまとめて確定する（Undo 1 回で戻せる） */
  commit(label: string, doc: CadDocument): void;
  undo(): string;
  /** パーツを開く。path：MCP が読んだファイル（デスクトップ版なら、そのファイルにつなぐ） */
  load(doc: CadDocument, path?: string): void;
  /** MCP がいまのパーツをファイルに保存した（デスクトップ版なら、そのファイルにつなぎ、保存済みにする） */
  saved(path: string, text: string): void;
  screenshot(view: ViewName, look?: ShotLook): Promise<string>;
  /** パーツの操作の前に、パーツの画面にする（アセンブリを開いていたら閉じる） */
  showPart(): void;
  /** AI が作ったアセンブリを、アセンブリのタブに表示する */
  showAssembly(d: AsmDocument): Promise<void>;
  /** いまアプリにあるアセンブリ（手で変えた分も入っている）。なければ null */
  assembly(): AsmDocument | null;
  /** 干渉チェックをして、重なっている所を赤く表示する */
  highlightInterference(): Promise<void>;
  /** つながった・切れた・コマンドを受けた（画面の表示を変える） */
  status(s: "off" | "waiting" | "on", note?: string): void;
}

/** 写真の見せ方：focus＝この部品に合わせる・hide＝隠す・ghost＝半透明（部品の id）・zoom＝拡大の倍率 */
export type ShotLook = { focus?: string[]; hide?: string[]; ghost?: string[]; zoom?: number };
type AiRequest = { type: string; path?: string; text?: string; commands?: ScriptCommand[]; doc?: CadDocument; asm?: AsmDocument; view?: ViewName; faces?: boolean; atomic?: boolean; look?: ShotLook };

export class AiLink {
  private ws: WebSocket | null = null;
  private timer = 0;
  on = false;
  connected = false;

  constructor(private host: AiHost) {}

  start() {
    this.on = true;
    this.connect();
  }

  stop() {
    this.on = false;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.host.status("off");
  }

  /** MCP サーバーにつなぐ。まだ起動していなければ、3 秒ごとにつなぎ直す */
  private connect() {
    if (!this.on) return;
    this.host.status("waiting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://127.0.0.1:${aiPort()}`);
    } catch {
      this.timer = window.setTimeout(() => this.connect(), 3000);
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.host.status("on");
    };
    ws.onclose = () => {
      this.connected = false;
      this.ws = null;
      if (this.on) {
        this.host.status("waiting");
        this.timer = window.setTimeout(() => this.connect(), 3000);
      }
    };
    ws.onerror = () => {
      /* onclose でつなぎ直す */
    };
    ws.onmessage = async (ev) => {
      const m = JSON.parse(String(ev.data)) as { id: number } & AiRequest;
      try {
        ws.send(JSON.stringify({ id: m.id, result: await this.handle(m) }));
      } catch (e) {
        ws.send(JSON.stringify({ id: m.id, error: (e as Error).message }));
      }
    };
  }

  private async handle(m: AiRequest): Promise<unknown> {
    const build = (d: CadDocument) => this.host.kernel.build(d);
    switch (m.type) {
      case "get_doc":
        return this.host.doc();
      case "get_model": {
        const d = this.host.doc();
        return { mode: "アプリとつながっています", ...describeModel(d, await build(d), { faces: !!m.faces }) };
      }
      case "run": {
        this.host.showPart();
        // 下書きで実行してから、まとめて確定する（途中で失敗しても、成功した所までは残す）
        const work = structuredClone(this.host.doc());
        // atomic：途中で失敗したら何も確定しない（work は始める前に戻っている）
        const r = await runScript(work, m.commands ?? [], { build }, true, !!m.atomic);
        const done = r.ok || !m.atomic ? r.results.filter((x) => x.ok).length : 0;
        if (done) this.host.commit(`AI：${r.results.filter((x) => x.ok).map((x) => x.feature ?? "").filter(Boolean).join("・") || "変更"}`, work);
        this.host.status("on", r.ok ? `AI がコマンドを ${done} 個実行しました` : `AI のコマンドが途中で失敗しました：${r.results[r.results.length - 1]?.message}`);
        return { ok: r.ok, results: r.results.map((x) => x.message), model: describeModel(work, await build(work)) };
      }
      case "undo":
        return this.host.undo();
      case "open_doc":
        if (!m.doc) throw new Error("開くパーツがありません");
        this.host.showPart();
        this.host.load(m.doc, m.path);
        return `開きました：${m.doc.name}`;
      case "saved":
        if (m.path && m.text) this.host.saved(m.path, m.text);
        return "ok";
      case "screenshot":
        return this.host.screenshot(m.view ?? "iso", m.look);
      case "show_assembly":
        if (!m.asm) throw new Error("表示するアセンブリがありません");
        await this.host.showAssembly(m.asm);
        this.host.status("on", `AI がアセンブリ「${m.asm.name}」を更新しました（部品 ${m.asm.components.length} 個）`);
        return "表示しました";
      case "get_assembly_doc":
        return this.host.assembly();
      case "show_interference":
        await this.host.highlightInterference();
        return "表示しました";
    }
    throw new Error(`知らない頼みごとです：${m.type}`);
  }
}
