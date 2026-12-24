// デスクトップ版（Tauri）の動作確認：ビルドした exe に .mcad を渡して起動し、
// WebView2 にデバッグ接続して「読み込み → 形状計算 → 上書き保存 → ファイルに反映」を確かめる。
// 使い方：npx tsx scripts/desktop-smoke.ts   （先に npx tauri build しておく）
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sampleDocument } from "../src/model/sample";

const exe = path.resolve("src-tauri/target/release/katachi-lab.exe");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "katachi-"));
const file = path.join(dir, "テスト部品.mcad");
const doc = sampleDocument();
doc.name = "テスト部品";
fs.writeFileSync(file, JSON.stringify(doc));

let fails = 0;
const check = (name: string, cond: boolean, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};

const port = 9333;
// WebView2 のデータは別フォルダに（インストール版のカタチラボを開いたままでも、そちらに相乗りしないように）
const webviewData = path.join(dir, "webview2");
// KATACHI_MULTI_INSTANCE：開いているカタチラボに渡さず、テスト用に別に起動する
const proc = spawn(exe, [file], { env: { ...process.env, KATACHI_MULTI_INSTANCE: "1", WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: webviewData }, stdio: "ignore" });
let browser;
try {
  // WebView2 のデバッグポートにつながるまで待つ
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
  }
  if (!browser) throw new Error("アプリに接続できませんでした");
  const page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => (window as any).__app?.volume !== undefined, null, { timeout: 60000 });
  const info = await page.evaluate(() => ({
    desktop: "__TAURI_INTERNALS__" in window,
    name: (window as any).__store.doc.name,
    n: (window as any).__store.doc.features.length,
    vol: (window as any).__app.volume,
    file: (window as any).__app.fileHandle?.path ?? null,
    brand: document.querySelector(".brand")?.textContent,
  }));
  check("デスクトップ版として起動（Tauri）", info.desktop && info.brand === "カタチラボ", JSON.stringify(info.brand));
  check("起動時に渡したファイルを開く（ダブルクリックと同じ）", info.name === "テスト部品" && info.n === doc.features.length && info.file === file, `${info.name} ${info.file}`);
  check("形状計算（WebAssembly）が動く", info.vol > 40000, String(info.vol));
  check("ファイルをダブルクリックして起動したときは、ホームを出さない", (await page.evaluate(() => (window as any).__app.home.isOpen)) === false);
  // 押し出し距離を変えて Ctrl+S（ダイアログなしで同じファイルに上書き）
  await page.evaluate(() => {
    const s = (window as any).__store;
    s.commit("テスト", (d: any) => (d.features.find((f: any) => f.type === "extrude").distance = 12));
  });
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(1500);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  check("上書き保存：ファイルに反映（許可の確認なし）", saved.features.find((f: any) => f.type === "extrude").distance === 12);
  check("保存後は「未保存」が消える", (await page.evaluate(() => (window as any).__store.dirty)) === false);
  const title = await page.title();
  check("ウィンドウのタイトル", title.includes("テスト部品") && title.includes("カタチラボ"), title);
  // スライサーへ送る（v0.7.4）：スライサーを探す・一時フォルダに 3MF を書く・プログラムが無いときはエラー
  const sl = await page.evaluate(async () => {
    const inv = (window as any).__TAURI_INTERNALS__.invoke;
    const apps = await inv("find_slicers");
    const path: string = await inv("temp_file_path", { name: "テスト部品.3mf" });
    const r = await (window as any).__app.exportBlob("3mf");
    const bytes = new Uint8Array(await r.blob.arrayBuffer());
    await inv("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
    const err = await inv("open_with", { program: "C:\\no-such-slicer\\slicer.exe", file: path }).then(() => "").catch((e: unknown) => String(e));
    return { n: Array.isArray(apps) ? apps.length : -1, path, size: bytes.length, err };
  });
  check("スライサーを探せる（この PC で見つかった数）", sl.n >= 0, String(sl.n));
  check("一時フォルダに 3MF を書ける", sl.path.includes("katachi-lab") && fs.existsSync(sl.path) && fs.statSync(sl.path).size === sl.size && sl.size > 500, `${sl.path} ${sl.size}`);
  check("スライサーが無いときは、分かるエラー", sl.err.includes("見つかりません"), sl.err);

  // アセンブリ（v0.7.17）：部品のファイルを下のフォルダへ移しても、.masm のフォルダから探してつなぎ直す。保存すると相対パス
  const asmDir = path.join(dir, "組立");
  const partsDir = path.join(asmDir, "整理した部品");
  fs.mkdirSync(partsDir, { recursive: true });
  const movedDoc = structuredClone(doc);
  movedDoc.name = "移した部品";
  (movedDoc.features.find((f: any) => f.type === "extrude") as any).distance = 15;
  const movedFile = path.join(partsDir, "部品A.mcad");
  fs.writeFileSync(movedFile, JSON.stringify(movedDoc));
  const masm = path.join(asmDir, "組立.masm");
  // 部品は 2 個（同じ形）。元の場所（.masm と同じフォルダ）にはもうない
  fs.writeFileSync(
    masm,
    JSON.stringify({
      version: 1,
      kind: "assembly",
      name: "移動テスト",
      mates: [],
      parts: { p1: doc },
      components: [
        { id: "k1", name: "A1", partId: "p1", source: "部品A.mcad", pos: [0, 0, 0], rot: [0, 0, 0, 1], grounded: true },
        { id: "k2", name: "A2", partId: "p1", source: "部品A.mcad", pos: [100, 0, 0], rot: [0, 0, 0, 1], color: "#22aa66" },
      ],
    }),
  );
  await page.evaluate((p) => (window as any).__app.openPath(p), masm);
  await page.waitForFunction(() => (window as any).__app.mode === "assembly" && (window as any).__app.asm?.asm.components.length === 2, null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  const asmInfo = await page.evaluate(() =>
    (window as any).__app.asm.asm.components.map((c: any) => ({ source: c.source, d: c.part.features.find((f: any) => f.type === "extrude").distance, color: c.color ?? null, link: (window as any).__app.asm.linkState.get(c.id) })),
  );
  check(
    "アセンブリ：見つからない部品を、.masm のフォルダの下から探してつなぎ直す（新しい形を読む）",
    asmInfo.every((c: any) => c.source === movedFile && c.d === 15 && c.link === "ok"),
    JSON.stringify(asmInfo),
  );
  check("アセンブリ：色は部品ごとに読み込む", asmInfo[1].color === "#22aa66" && asmInfo[0].color === null);
  await page.evaluate(() => (window as any).__app.asm.save());
  await page.waitForTimeout(1000);
  const re = JSON.parse(fs.readFileSync(masm, "utf8"));
  check("アセンブリ：保存すると、部品の場所は .masm からの相対パス（形は 1 つ）", re.components.every((c: any) => c.source === "整理した部品/部品A.mcad") && Object.keys(re.parts).length === 1, JSON.stringify(re.components.map((c: any) => c.source)));
  // 参照先を選び直す（ファイルを選ぶ画面の代わりに、選んだファイルを渡す）
  const other = path.join(dir, "別の部品.mcad");
  const otherDoc = structuredClone(doc);
  (otherDoc.features.find((f: any) => f.type === "extrude") as any).distance = 20;
  fs.writeFileSync(other, JSON.stringify(otherDoc));
  const rl = await page.evaluate(async (p) => {
    const a = (window as any).__app.asm;
    const bytes = await (window as any).__TAURI_INTERNALS__.invoke("read_file", { path: p });
    await a.relink("k1", { file: new File([bytes], "別の部品.mcad"), handle: { desktop: true, path: p, name: "別の部品.mcad" } });
    return a.asm.components.map((c: any) => ({ source: c.source, d: c.part.features.find((f: any) => f.type === "extrude").distance }));
  }, other);
  check("アセンブリ：参照先を選び直すと、同じファイルを指す部品をまとめて新しいファイルに", rl.every((c: any) => c.source === other && c.d === 20), JSON.stringify(rl));
} catch (e) {
  check("実行", false, (e as Error).message);
} finally {
  await browser?.close().catch(() => {});
  proc.kill();
  // WebView2 は終了後もしばらくファイルをつかんでいるので、少し待ってから消す（消せなくてもテストは失敗にしない）
  await new Promise((r) => setTimeout(r, 1500));
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
}
// ---- 2 つ目を起動しない（v0.7.11）：開いているときに別のファイルを渡すと、1 つ目のウィンドウで開いて、2 つ目はすぐ終わる ----
// インストール版の v0.7.11 以降を開いたままだと、そちらに渡ってしまうので確かめられない（そのときは閉じてから動かす）
{
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "katachi-si-"));
  const file2 = path.join(dir2, "二つ目の部品.mcad");
  const d2 = sampleDocument();
  d2.name = "二つ目の部品";
  fs.writeFileSync(file2, JSON.stringify(d2));
  const port2 = 9334;
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port2}`, WEBVIEW2_USER_DATA_FOLDER: path.join(dir2, "webview2") };
  const first = spawn(exe, [], { env, stdio: "ignore" });
  let b2;
  try {
    for (let i = 0; i < 60 && !b2; i++) {
      await new Promise((r) => setTimeout(r, 500));
      b2 = await chromium.connectOverCDP(`http://127.0.0.1:${port2}`).catch(() => undefined);
    }
    if (!b2) throw new Error("1 つ目に接続できませんでした");
    const page = b2.contexts()[0].pages()[0];
    await page.waitForFunction(() => (window as any).__app?.home !== undefined, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    check(".exe だけで起動したときは、ホームを出す", await page.evaluate(() => (window as any).__app.home.isOpen));
    const second = spawn(exe, [file2], { env, stdio: "ignore" });
    const exited = await new Promise<boolean>((res) => {
      const t = setTimeout(() => res(false), 15000);
      second.on("exit", () => (clearTimeout(t), res(true)));
    });
    check("2 つ目はウィンドウを出さずにすぐ終わる", exited);
    if (!exited) second.kill();
    const opened = await page
      .waitForFunction(() => (window as any).__store?.doc.name === "二つ目の部品", null, { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    check("渡したファイルは、1 つ目のウィンドウで開く", opened, await page.evaluate(() => (window as any).__store?.doc.name));
  } catch (e) {
    check("2 つ目の起動の確認", false, (e as Error).message);
  } finally {
    await b2?.close().catch(() => {});
    first.kill();
    await new Promise((r) => setTimeout(r, 1500));
    try { fs.rmSync(dir2, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  }
}
console.log(fails ? `${fails} 件失敗` : "すべて成功");
process.exit(fails ? 1 : 0);
