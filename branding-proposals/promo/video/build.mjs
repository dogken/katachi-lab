// frames/ の PNG 連番 + music.wav を ffmpeg で MP4 にする。確認用の静止画も check/ に出す。
// 実行：node branding-proposals/promo/video/build.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FPS, OUT_NAME } from "./timeline.mjs";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const FFDIR = process.env.FFMPEG_DIR ?? ""; // ffmpeg のフォルダ（PATH に通っていれば不要）
const ffmpeg = FFDIR && fs.existsSync(path.join(FFDIR, "ffmpeg.exe")) ? path.join(FFDIR, "ffmpeg.exe") : "ffmpeg";
const ffprobe = FFDIR && fs.existsSync(path.join(FFDIR, "ffprobe.exe")) ? path.join(FFDIR, "ffprobe.exe") : "ffprobe";
const out = path.join(here, OUT_NAME);
const run = (bin, args) => execFileSync(bin, args, { stdio: ["ignore", "pipe", "inherit"] }).toString();

run(ffmpeg, [
  "-hide_banner", "-y",
  "-framerate", String(FPS), "-i", path.join(here, "frames", "f%05d.png"),
  "-i", path.join(here, "music.wav"),
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.1",
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
  "-shortest", "-movflags", "+faststart",
  out,
]);
console.log("wrote", out);
console.log(run(ffprobe, ["-v", "error", "-show_entries", "stream=codec_name,width,height,r_frame_rate,duration,sample_rate,channels:format=duration,size", "-of", "default=noprint_wrappers=1", out]));

// 確認用：2 秒ごとの静止画
const chk = path.join(here, "check");
fs.mkdirSync(chk, { recursive: true });
for (const f of fs.readdirSync(chk)) fs.unlinkSync(path.join(chk, f));
run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-i", out, "-vf", "fps=1/2", path.join(chk, "s%02d.png")]);
console.log("check stills:", fs.readdirSync(chk).join(" "));
