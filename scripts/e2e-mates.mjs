// 合致の種類（平行・垂直・角度・正接）と同時ソルバー・自由度表示を、アセンブリ画面で使う
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
autoReveal(page);
const errors = [];
page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`[console] ${m.text()}`));
let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const insertSample = async (label) => {
  await page.click('[data-cmd="insert-sample"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).click();
  await wait(2500);
};
/** 部品 idx の面（法線 or 軸で探す）を、合致ツールに選ばせる */
const pickFace = (idx, test) =>
  page.evaluate(
    ([idx, test]) => {
      const ws = window.__app.asm;
      const c = ws.asm.components[idx];
      const faces = ws.meshCache.get(JSON.stringify(c.part)).faces;
      const f = faces.find((f) => (test.normal ? f.normal && test.normal.every((v, i) => Math.abs(f.normal[i] - v) < 1e-6) && (test.y === undefined || Math.abs(f.center[1] - test.y) < 1e-6) : f.axis && (test.r === undefined || Math.abs(f.axis.r - test.r) < 1e-3)));
      if (!f) return false;
      ws.onMatePick({ kind: "face", face: f, comp: c.id, point: f.center });
      return true;
    },
    [idx, test],
  );
const mateErr = () => page.evaluate(() => window.__app.asm.asm.mates.map((m) => +window.__mateError(window.__app.asm.asm, m).toExponential(2)));
const dofText = () => page.locator("[data-dof]").getAttribute("data-dof");
const worldDir = (idx, d) =>
  page.evaluate(
    ([idx, d]) => {
      const c = window.__app.asm.asm.components[idx];
      const [x, y, z, w] = c.rot;
      const u = [x, y, z];
      const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const t = cr(u, d).map((v) => v * 2);
      const r = cr(u, t);
      return [d[0] + t[0] * w + r[0], d[1] + t[1] * w + r[1], d[2] + t[2] * w + r[2]];
    },
    [idx, d],
  );
const angDeg = (u, v) => (Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))) * 180) / Math.PI;

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(async () => {
  const m = await import("/src/model/assembly.ts");
  window.__mateError = m.mateError;
});
await page.click('[data-cmd="assembly"]');
await wait(800);
const labels = await page.locator('[data-cmd^="mate-"]').allTextContents();
check("リボン：合致 8 種類（一致・同心・距離・平行・垂直・角度・正接・歯車）", labels.length === 8 && ["平行", "垂直", "角度", "正接", "歯車"].every((l) => labels.some((x) => x.includes(l))), labels.join(" "));
await insertSample("取り付けブラケット");
await insertSample("取り付けブラケット");

// 一致：A のベース上面（y=8）と B のベース底面 → 自由度 3（平面上の移動 2 ＋ 回転 1）
await page.click('[data-cmd="mate-coincident"]');
await pickFace(0, { normal: [0, 1, 0], y: 8 });
await pickFace(1, { normal: [0, -1, 0], y: 0 });
await wait(1500);
check("一致合致 → 自由度 3", (await dofText()) === "3", `dof=${await dofText()} err=${await mateErr()}`);
check("ステータスバーにも自由度", (await page.locator('[data-asm-dof="3"]').count()) === 1);

// 角度：A と B の壁の外面（法線 -X）を 30° に → 自由度 2
await page.click('[data-cmd="mate-angle"]');
await pickFace(0, { normal: [-1, 0, 0] });
await pickFace(1, { normal: [-1, 0, 0] });
await page.locator(".dialog input").fill("30");
await page.locator(".dialog input").press("Enter");
await wait(1500);
let nB = await worldDir(1, [-1, 0, 0]);
check("角度合致：壁どうしが 30°（一致も保つ）", Math.abs(angDeg(nB, [-1, 0, 0]) - 30) < 1e-3 && (await mateErr()).every((e) => e < 1e-6) && (await dofText()) === "2", `${angDeg(nB, [-1, 0, 0]).toFixed(3)} dof=${await dofText()}`);
await page.evaluate(() => window.__app.vp.setView("top"));
await wait(800);
await page.screenshot({ path: "screenshots/76-mate-angle.png" });

// 角度を変更（合致一覧の編集ボタン）→ 90°
await page.locator('[data-mate] button[aria-label="値を変更"]').click();
await page.locator(".dialog input").fill("90");
await page.locator(".dialog input").press("Enter");
await wait(1500);
nB = await worldDir(1, [-1, 0, 0]);
check("角度の変更：90° に回る", Math.abs(angDeg(nB, [-1, 0, 0]) - 90) < 1e-3 && (await mateErr()).every((e) => e < 1e-6), angDeg(nB, [-1, 0, 0]).toFixed(3));

// 角度合致を消して、平行合致に（向きがそろう）
await page.locator("[data-mate]").nth(1).locator("button").last().click();
await wait(800);
await page.click('[data-cmd="mate-parallel"]');
await pickFace(0, { normal: [-1, 0, 0] });
await pickFace(1, { normal: [-1, 0, 0] });
await wait(1500);
nB = await worldDir(1, [-1, 0, 0]);
const pa = angDeg(nB, [-1, 0, 0]);
check("平行合致：壁どうしが平行（自由度 2）", (pa < 1e-3 || pa > 180 - 1e-3) && (await dofText()) === "2", `${pa.toFixed(3)} dof=${await dofText()}`);

// 正接：ピンの軸（円筒）を A のベース上面に寝かせる
await insertSample("段付きピン");
const r = await page.evaluate(() => {
  const ws = window.__app.asm;
  const c = ws.asm.components[2];
  return Math.min(...ws.meshCache.get(JSON.stringify(c.part)).faces.filter((f) => f.axis).map((f) => f.axis.r));
});
await page.click('[data-cmd="mate-tangent"]');
await pickFace(0, { normal: [0, 1, 0], y: 8 });
await pickFace(2, { r });
await wait(1500);
const tg = await page.evaluate(() => {
  const a = window.__app.asm.asm;
  const m = a.mates[a.mates.length - 1];
  return { type: m.type, err: window.__mateError(a, m) };
});
const axisDir = await worldDir(2, (await page.evaluate(() => window.__app.asm.asm.mates.at(-1).b.dir)));
check("正接合致：ピンの軸が上面と平行、半径の分だけ浮く", tg.type === "tangent" && tg.err < 1e-6 && Math.abs(axisDir[1]) < 1e-6, `r=${r} err=${tg.err}`);
// 平面どうしは正接にできない
await page.click('[data-cmd="mate-tangent"]');
await pickFace(0, { normal: [0, 1, 0], y: 8 });
await pickFace(1, { normal: [0, -1, 0], y: 0 });
await wait(400);
check("正接合致：平面どうしは選べないと案内", (await page.locator(".snackbar", { hasText: "円筒面" }).count()) >= 1 && (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 3);
await page.keyboard.press("Escape");
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/77-mate-tangent.png" });

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
