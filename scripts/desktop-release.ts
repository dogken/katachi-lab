// 配布用のデスクトップ版を作る：インストーラー（更新用の署名つき）と、アプリが更新を確かめる latest.json。
// 使い方：npm run desktop:release
//   → installer/KatachiLab_<版>_x64-setup.exe と installer/latest.json（どちらも Releases に添付する。installer/ はコミットしない）
// 署名の秘密鍵：KATACHI_UPDATER_KEY（鍵のファイルの場所）か、~/.tauri/katachi-lab.key。なくすと、入っているアプリに更新を届けられなくなる。
// テスト用：--endpoint <URL> で、アプリが更新を確かめる先を変えたものを作る（http のときは安全でない通信も許す）。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NEWS } from "../src/ui/news";

const root = path.resolve(import.meta.dirname, "..");
const version: string = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const keyPath = process.env.KATACHI_UPDATER_KEY ?? path.join(os.homedir(), ".tauri", "katachi-lab.key");
if (!fs.existsSync(keyPath)) {
  console.error(`署名の秘密鍵がありません：${keyPath}\n（KATACHI_UPDATER_KEY で場所を指定できます）`);
  process.exit(1);
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const endpoint = arg("--endpoint");
const config: Record<string, unknown> = { bundle: { createUpdaterArtifacts: true } };
if (endpoint) config.plugins = { updater: { endpoints: [endpoint], dangerousInsecureTransportProtocol: endpoint.startsWith("http:") } };

// Rust は、エラーの文のためにソースの場所を exe に残す。配る exe に、このパソコンのフォルダ（ユーザー名）が入らないように、
// ホームフォルダは ~、プロジェクトは . に置き換える（区切りは 0x1f）
const rustflags = [process.env.CARGO_ENCODED_RUSTFLAGS, `--remap-path-prefix=${os.homedir()}=~`, `--remap-path-prefix=${root}=.`].filter(Boolean).join("\x1f");
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustflags, TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(keyPath, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "" };
const cfgFile = path.join(os.tmpdir(), `katachi-release-${process.pid}.json`);
fs.writeFileSync(cfgFile, JSON.stringify(config));
try {
  execFileSync("npx", ["tauri", "build", "--config", cfgFile], { cwd: root, env, stdio: "inherit", shell: true });
} finally {
  fs.rmSync(cfgFile, { force: true });
}

const nsis = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
const built = fs.readdirSync(nsis).find((f) => f.endsWith(`_${version}_x64-setup.exe`));
if (!built || !fs.existsSync(path.join(nsis, built + ".sig"))) {
  console.error("インストーラーか署名（.sig）が見つかりません");
  process.exit(1);
}
// 配る前に、ユーザー名の入ったフォルダが残っていないか確かめる
const user = path.basename(os.homedir());
for (const f of [path.join(root, "src-tauri", "target", "release", "katachi-lab.exe"), path.join(nsis, built)]) {
  if (fs.readFileSync(f).includes(Buffer.from(`\\${user}\\`))) {
    console.error(`${path.basename(f)} に、このパソコンのフォルダ（${user}）が残っています。配らないでください。`);
    process.exit(1);
  }
}
const name = `KatachiLab_${version}_x64-setup.exe`;
const outDir = path.join(root, "installer");
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(path.join(nsis, built), path.join(outDir, name));
const news = NEWS.find((n) => n.version === version);
const latest = {
  version,
  notes: news ? [news.title, ...news.items.map((s) => `・${s}`)].join("\n") : "",
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: fs.readFileSync(path.join(nsis, built + ".sig"), "utf8").trim(),
      url: `https://github.com/dogken/katachi-lab/releases/download/v${version}/${name}`,
    },
  },
};
fs.writeFileSync(path.join(outDir, "latest.json"), JSON.stringify(latest, null, 2) + "\n");
console.log(`\nできました：installer/${name} と installer/latest.json${news ? "" : "（news.ts にこの版の項目がないので、notes は空です）"}`);
