// v0.6.3：対称に押し出したボディの面を選んで「押し出し」→ その面から押し出す（対称の基準の面からではない）
import { chromium } from "@playwright/test";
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

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
// 40×40 の四角に、直径 10 の穴（面に穴があっても、その形のまま押し出せるか）
const sketch = {
  points: [{ id: "a", x: -20, y: -20 }, { id: "b", x: 20, y: -20 }, { id: "c", x: 20, y: 20 }, { id: "d", x: -20, y: 20 }, { id: "o2", x: 0, y: 0 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }, { id: "h", type: "circle", c: "o2", r: 5 }],
  constraints: [],
};
const load = () =>
  page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "対称", features: [
    { id: "s1", type: "sketch", name: "スケッチ1", plane, sketch },
    { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 20, direction: "symmetric", op: "join" },
  ] }), [sketch, plane]);
await load();
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(800);
const area = 40 * 40 - Math.PI * 25;
const v0 = await page.evaluate(() => window.__app.volume);
check("対称の押し出し：z = −10〜10", Math.abs(v0 - area * 20) < 1, String(v0));

const selectTop = () =>
  page.evaluate(() => {
    const m = window.__app.vp.faceMeshes.find((m) => m.userData.face.normal?.[2] > 0.9);
    window.__app.vp.selection = [{ kind: "face", face: m.userData.face, point: m.userData.face.center }];
    window.__app.vp.refreshHighlight();
  });
const zRange = () => page.evaluate(() => { let lo = 1e9, hi = -1e9; for (const m of window.__app.vp.faceMeshes) { const z = m.userData.face.center[2]; lo = Math.min(lo, z); hi = Math.max(hi, z); } return [lo, hi]; });

// 上の面を選んで「押し出し」
await selectTop();
await page.click('[data-cmd="extrude"]');
await page.waitForFunction(() => !!window.__app.cmd, null, { timeout: 20000 });
await wait(800);
const made = await page.evaluate(() => { const fs = window.__store.doc.features; const d = window.__app.cmd.draft; const sk = fs.find((f) => f.id === d.sketchId); return { name: sk?.name, z: sk?.plane.origin[2], n: sk?.sketch.entities.length }; });
check("選んだ面の形から、新しいスケッチ（z = 10）を作って使う", made.name === "スケッチ2" && Math.abs(made.z - 10) < 1e-6 && made.n >= 5, JSON.stringify(made));
await page.screenshot({ path: "screenshots/v063b-01-face-extrude.png" });
await page.click(".prop .btn.filled");
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v0, { timeout: 30000 }).catch(() => {});
await wait(500);
const v1 = await page.evaluate(() => window.__app.volume);
const z1 = await zRange();
check("上の面から外へ 10 mm（z = 10〜20）", Math.abs(v1 - area * 30) < 1 && Math.abs(z1[1] - 20) < 1e-6, `${v1} / z ${JSON.stringify(z1)}`);
await page.screenshot({ path: "screenshots/v063b-02-result.png" });

// 下の面を選んで押し出しカット → 取り消すと、自動で作ったスケッチも消える
const n0 = await page.evaluate(() => window.__store.doc.features.length);
await page.evaluate(() => {
  const m = window.__app.vp.faceMeshes.find((m) => m.userData.face.normal?.[2] < -0.9);
  window.__app.vp.selection = [{ kind: "face", face: m.userData.face, point: m.userData.face.center }];
});
await page.click('[data-cmd="extrude"]');
await page.waitForFunction(() => !!window.__app.cmd, null, { timeout: 20000 });
await wait(500);
check("下の面からも作れる（z = −10）", await page.evaluate(() => { const d = window.__app.cmd.draft; const sk = window.__store.doc.features.find((f) => f.id === d.sketchId); return Math.abs(sk.plane.origin[2] + 10) < 1e-6; }));
await page.keyboard.press("Escape");
await wait(500);
check("取り消すと、自動で作ったスケッチも消える", (await page.evaluate(() => window.__store.doc.features.length)) === n0);

// スケッチをツリーで選んでいるときは、そのスケッチを使う（これまでどおり）
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(600);
check("スケッチを選んでいるときは、そのスケッチを使う", await page.evaluate(() => window.__store.doc.features.find((f) => f.id === window.__app.cmd.draft.sketchId)?.name === "スケッチ1"));
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
