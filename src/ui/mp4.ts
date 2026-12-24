// こま（canvas）を 1 枚ずつ渡して、MP4 の動画にする（WebCodecs の VideoEncoder ＋ mp4-muxer）。
// こまの時刻は「何枚目か」で決めるので、1 こまを作るのに時間がかかっても、動画はなめらかになる。
import { ArrayBufferTarget, Muxer } from "mp4-muxer";

/** 使える形式を、互換性の高い順に試す（H.264 → VP9） */
const CANDIDATES: { codec: string; mux: "avc" | "vp9" }[] = [
  { codec: "avc1.640028", mux: "avc" }, // H.264 High（1080p まで）
  { codec: "avc1.4d0028", mux: "avc" }, // H.264 Main
  { codec: "avc1.42001f", mux: "avc" }, // H.264 Baseline（720p まで）
  { codec: "vp09.00.40.08", mux: "vp9" },
];

export function canMakeVideo(): boolean {
  return typeof (globalThis as any).VideoEncoder === "function" && typeof (globalThis as any).VideoFrame === "function";
}

export class Mp4Writer {
  private muxer!: Muxer<ArrayBufferTarget>;
  private encoder!: VideoEncoder;
  private n = 0;
  private error: Error | null = null;
  codec = "";

  private constructor(
    readonly width: number,
    readonly height: number,
    readonly fps: number,
  ) {}

  static async create(width: number, height: number, fps = 30): Promise<Mp4Writer> {
    if (!canMakeVideo()) throw new Error("この環境では動画を作れません（WebCodecs に対応していません）");
    const w = new Mp4Writer(width, height, fps);
    const bitrate = Math.round(width * height * fps * 0.12);
    let chosen: (typeof CANDIDATES)[number] | null = null;
    for (const c of CANDIDATES) {
      try {
        const r = await VideoEncoder.isConfigSupported({ codec: c.codec, width, height, bitrate, framerate: fps });
        if (r.supported) {
          chosen = c;
          break;
        }
      } catch {
        /* 次を試す */
      }
    }
    if (!chosen) throw new Error("この環境では MP4 の動画を作れません（使える動画の形式がありません）");
    w.codec = chosen.codec;
    w.muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: chosen.mux, width, height, frameRate: fps }, fastStart: "in-memory" });
    w.encoder = new VideoEncoder({
      output: (chunk, meta) => w.muxer.addVideoChunk(chunk, meta),
      error: (e) => (w.error = e instanceof Error ? e : new Error(String(e))),
    });
    w.encoder.configure({ codec: chosen.codec, width, height, bitrate, framerate: fps, ...(chosen.mux === "avc" ? { avc: { format: "avc" } } : {}) });
    return w;
  }

  /** こまの数（＝いまの長さ × fps） */
  get frames() {
    return this.n;
  }

  /** 1 こま足す */
  async add(canvas: HTMLCanvasElement) {
    if (this.error) throw this.error;
    // 符号化が追いつかないときは、少し待つ（メモリを使いすぎない）
    while (this.encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 5));
    const us = 1_000_000 / this.fps;
    if (this.encoder.state === "closed") throw new Error("動画づくりを終えました");
    const frame = new VideoFrame(canvas, { timestamp: Math.round(this.n * us), duration: Math.round(us) });
    try {
      this.encoder.encode(frame, { keyFrame: this.n % (this.fps * 2) === 0 });
    } finally {
      frame.close();
    }
    this.n++;
  }

  /** 書き終えて、MP4 の Blob を返す */
  async finish(): Promise<Blob> {
    await this.encoder.flush();
    if (this.error) throw this.error;
    this.encoder.close();
    this.muxer.finalize();
    return new Blob([this.muxer.target.buffer], { type: "video/mp4" });
  }

  /** やめる（途中まで作ったものは捨てる） */
  cancel() {
    try {
      if (this.encoder.state !== "closed") this.encoder.close();
    } catch {
      /* もう閉じている */
    }
  }
}
