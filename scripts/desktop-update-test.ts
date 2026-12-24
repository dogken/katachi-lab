// アプリの更新の動作確認（デスクトップ版）。
// 先に、更新を確かめる先を手元のサーバーにしたものを作っておく：
//   npm run desktop:release -- --endpoint http://127.0.0.1:47555/latest.json
// このテストは、手元のサーバーで「新しい版 0.7.99」の latest.json と、署名つきのインストーラーを配り、
//   ・アプリが新しい版を見つけ、お知らせの文を受け取る
//   ・ダウンロードして署名を確かめられる（インストールはしない。入っているカタチラボを書き換えないように）
//   ・署名が合わないファイルは入れない
//   ・「新しい版があります」の画面が出る
// を確かめる。終わったら、ふつうの版を npm run desktop:release で作り直すこと。
import { chromium } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const version: string = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const nsis = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
const built = fs.readdirSync(nsis).find((f) => f.endsWith(`_${version}_x64-setup.exe`))!;
// 署名には「どの版のファイルか」が入っていて、アプリは latest.json の版と合うかも確かめる（ほかの版を入れさせない）。
// そこで、インストーラーの写しを 0.7.99 の名前で、同じ秘密鍵で署名し直して配る
const keyPath = process.env.KATACHI_UPDATER_KEY ?? path.join(os.homedir(), ".tauri", "katachi-lab.key");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "katachi-update-file-"));
const copy = path.join(tmp, "KatachiLab_0.7.99_x64-setup.exe");
fs.copyFileSync(path.join(nsis, built), copy);
execFileSync("npx", ["tauri", "signer", "sign", "-f", `"${keyPath}"`, "-p", '""', `"${copy}"`], { cwd: root, stdio: "ignore", shell: true });
const setup = fs.readFileSync(copy);
const sig = fs.readFileSync(copy + ".sig", "utf8").trim();
const sigOld = fs.readFileSync(path.join(nsis, built + ".sig"), "utf8").trim();
const PORT = 47555;

let fails = 0;
const check = (name: string, cond: boolean, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${cond ? "" : info}`);
  if (!cond) fails++;
};

// 手元のサーバー：mode によって、正しい署名・合わない署名・新しい版なし を配る
let mode: "ok" | "bad" | "wrongver" | "none" = "ok";
const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/latest.json")) {
    const latest = {
      version: mode === "none" ? version : "0.7.99",
      notes: "テストの版\n・更新のテスト",
      pub_date: new Date().toISOString(),
      platforms: { "windows-x86_64": { signature: mode === "wrongver" ? sigOld : sig, url: `http://127.0.0.1:${PORT}/setup.exe` } },
    };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(latest));
  } else if (req.url === "/setup.exe") {
    // bad：インストーラーの中身を 1 バイトだけ書き換えたもの（途中ですり替えられたファイル）
    const body = mode === "bad" ? Buffer.concat([setup.subarray(0, 1000), Buffer.from([setup[1000] ^ 0xff]), setup.subarray(1001)]) : setup;
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(body.length) }).end(body);
  } else res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

const exe = path.join(root, "src-tauri", "target", "release", "katachi-lab.exe");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "katachi-update-"));
const cdp = 9334;
const proc = spawn(exe, [], {
  env: { ...process.env, KATACHI_MULTI_INSTANCE: "1", WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdp}`, WEBVIEW2_USER_DATA_FOLDER: path.join(dir, "webview2") },
  stdio: "ignore",
});
let browser;
try {
  for (let i = 0; i < 60 && !browser; i++) {
    await new Promise((r) => setTimeout(r, 500));
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`).catch(() => undefined);
  }
  if (!browser) throw new Error("アプリに接続できませんでした");
  const page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => (window as any).__katachiUpdate && (window as any).__app, null, { timeout: 60000 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // 起動したときに確かめて、知らせる（起動から 4 秒ほどあと）
  const startup = await page.locator(".dialog", { hasText: "新しい版があります" }).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
  check("起動したときに新しい版を見つけて、知らせる", startup);
  if (startup) await page.locator(".dialog", { hasText: "新しい版があります" }).getByRole("button", { name: "あとで" }).click();

  const found = await page.evaluate(async () => {
    const u = await (window as any).__katachiUpdate.findUpdate();
    (window as any).__u = u;
    return u && { version: u.version, current: u.currentVersion, body: u.body };
  });
  check("新しい版を見つける（latest.json の版と、お知らせの文）", found?.version === "0.7.99" && found.current === version && found.body?.includes("更新のテスト"), JSON.stringify(found));

  const dl = await page.evaluate(async () => {
    let total = 0;
    let got = 0;
    try {
      await (window as any).__u.download((e: any) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") got += e.data.chunkLength;
      });
      return { ok: true, total, got };
    } catch (e) {
      return { ok: false, err: String(e) };
    }
  });
  check("ダウンロードして、署名を確かめられる（進み具合も届く）", dl.ok && dl.got === setup.length, JSON.stringify(dl));

  mode = "bad";
  const bad = await page.evaluate(async () => {
    try {
      const u = await (window as any).__katachiUpdate.findUpdate();
      await u.download();
      return "入ってしまった";
    } catch (e) {
      return String(e);
    }
  });
  check("中身を書き換えられたファイルは、署名が合わないので入れない", bad !== "入ってしまった" && /signature|署名/i.test(bad), bad);

  mode = "wrongver";
  const wrong = await page.evaluate(async () => {
    try {
      const u = await (window as any).__katachiUpdate.findUpdate();
      await u.download();
      return "入ってしまった";
    } catch (e) {
      return String(e);
    }
  });
  check("ほかの版のために署名したファイルは入れない（版のすり替えを防ぐ）", /signed for version/.test(wrong), wrong);

  mode = "none";
  const none = await page.evaluate(() => (window as any).__katachiUpdate.findUpdate());
  check("同じ版なら、新しい版はない", none === null, JSON.stringify(none));

  // 「新しい版があります」の画面
  mode = "ok";
  await page.evaluate(async () => {
    const u = await (window as any).__katachiUpdate.findUpdate();
    (window as any).__katachiUpdate.offerUpdate(u, () => false);
  });
  const dlg = await page.locator(".dialog").last().innerText();
  check("「新しい版があります」の画面に、版とお知らせと 3 つのボタン", dlg.includes("新しい版があります") && dlg.includes(`v${version} → 新しい版 v0.7.99`) && dlg.includes("更新のテスト") && dlg.includes("この版はとばす") && dlg.includes("あとで") && dlg.includes("更新する"), dlg);
  await page.screenshot({ path: path.join(root, "screenshots", "update-dialog.png") });
  await page.getByRole("button", { name: "この版はとばす" }).click();
  check("「この版はとばす」で、その版を覚える", (await page.evaluate(() => localStorage.getItem("katachi-update-skip"))) === "0.7.99");
  check("エラーなし", errors.length === 0, errors.join(" / "));
} finally {
  await browser?.close().catch(() => undefined);
  proc.kill();
  server.close();
}
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
