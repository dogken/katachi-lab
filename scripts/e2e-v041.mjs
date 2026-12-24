// v0.4.1：アセンブリで部品をドラッグして動かす（合致を守る）・動かしたあとのぶつかり確認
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
/** 部品 idx の上で、マウスの下にその部品が来る画面の位置を探す */
const screenOn = (idx) =>
  page.evaluate((idx) => {
    const ws = window.__app.asm, vp = window.__app.vp;
    const c = ws.asm.components[idx];
    const faces = ws.meshCache.get(JSON.stringify(c.part)).faces;
    const rot = (q, v) => {
      const [x, y, z, w] = q, u = [x, y, z];
      const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const t = cr(u, v).map((s) => s * 2);
      const r = cr(u, t);
      return [v[0] + t[0] * w + r[0], v[1] + t[1] * w + r[1], v[2] + t[2] * w + r[2]];
    };
    // 面の中心を大きい順に試して、ちょうどその部品に当たる所を使う（遠い所ほど回りやすい）
    const cands = faces.filter((f) => f.normal).sort((a, b) => b.area - a.area);
    for (const f of cands) {
      const w = rot(c.rot, f.center).map((v, i) => v + c.pos[i]);
      const [sx, sy] = vp.worldToScreen(w);
      const p = vp.pick({ clientX: sx, clientY: sy });
      if (p && p.comp === c.id) return [sx, sy];
    }
    return null;
  }, idx);
const rotOf = (idx) => page.evaluate((idx) => window.__app.asm.asm.components[idx].rot, idx);
const posOf = (idx) => page.evaluate((idx) => window.__app.asm.asm.components[idx].pos, idx);
const dragBy = async (from, dx, dy) => {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++) {
    await page.mouse.move(from[0] + (dx * k) / 12, from[1] + (dy * k) / 12);
    await wait(40);
  }
  await page.mouse.up();
  await wait(600);
};

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(async () => {
  const m = await import("/src/model/assembly.ts");
  window.__mateError = m.mateError;
});
await page.click('[data-cmd="assembly"]');
await wait(1500);
await insertSample("取り付けブラケット");
await insertSample("取り付けブラケット");

// ---------- 合致の無い部品は、ドラッグで平行移動 ----------
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
let at = await screenOn(1);
check("2 つ目の部品の上の位置が見つかる", !!at);
const p0 = await posOf(1);
await dragBy(at, 120, 0);
const p1 = await posOf(1);
check("合致の無い部品をドラッグすると動く（向きは変わらない）", Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) > 5 && JSON.stringify(await rotOf(1)) === JSON.stringify([0, 0, 0, 1]), `${p0.map((v) => v.toFixed(1))} → ${p1.map((v) => v.toFixed(1))}`);
await page.keyboard.press("Control+z");
await wait(800);
const pu = await posOf(1);
check("Ctrl+Z でドラッグ前の位置に戻る", Math.hypot(pu[0] - p0[0], pu[1] - p0[1], pu[2] - p0[2]) < 1e-6);
// 固定した部品（1 つ目）は動かない
at = await screenOn(0);
const g0 = await posOf(0);
await dragBy(at, 100, 30);
check("固定した部品はドラッグしても動かない", JSON.stringify(await posOf(0)) === JSON.stringify(g0));

// ---------- ヒンジ（穴の同心＋板の一致）にした部品は、軸のまわりに回る ----------
await page.evaluate(() => {
  const ws = window.__app.asm;
  const [A, B] = ws.asm.components;
  const faces = ws.meshCache.get(JSON.stringify(A.part)).faces;
  const hole = faces.filter((f) => f.axis).sort((a, b) => a.axis.r - b.axis.r)[0];
  const ups = faces.filter((f) => f.normal && Math.abs(f.normal[1] - 1) < 1e-6).sort((a, b) => a.center[1] - b.center[1]);
  const downs = faces.filter((f) => f.normal && Math.abs(f.normal[1] + 1) < 1e-6).sort((a, b) => a.center[1] - b.center[1]);
  ws.asm.mates.push(
    { id: "h1", type: "concentric", a: { comp: A.id, point: hole.axis.point, dir: hole.axis.dir, kind: "axis", r: hole.axis.r }, b: { comp: B.id, point: hole.axis.point, dir: hole.axis.dir, kind: "axis", r: hole.axis.r } },
    { id: "h2", type: "coincident", a: { comp: A.id, point: ups[0].center, dir: ups[0].normal, kind: "plane" }, b: { comp: B.id, point: downs[0].center, dir: downs[0].normal, kind: "plane" } },
  );
  ws.solve?.();
});
await page.evaluate(async () => {
  const m = await import("/src/model/assembly.ts");
  m.solveAssembly(window.__app.asm.asm);
  window.__app.asm.applyView();
  window.__app.asm.render();
});
await wait(800);
const errs = () => page.evaluate(() => window.__app.asm.asm.mates.map((m) => window.__mateError(window.__app.asm.asm, m)));
check("ヒンジの合致が成り立っている", (await errs()).every((e) => e < 1e-6), JSON.stringify(await errs()));
await page.evaluate(() => window.__app.vp.setView("top"));
await wait(600);
at = await screenOn(1);
const r0 = await rotOf(1);
await dragBy(at, 0, 140);
const r1 = await rotOf(1);
const turned = Math.abs(r0[3] - r1[3]) > 1e-3 || Math.abs(r0[1] - r1[1]) > 1e-3;
check("ヒンジの部品をドラッグすると回る", turned, `${r0.map((v) => v.toFixed(3))} → ${r1.map((v) => v.toFixed(3))}`);
check("回したあとも合致は守られている", (await errs()).every((e) => e < 1e-5), JSON.stringify(await errs()));
const axisY = await page.evaluate(() => {
  const r = window.__app.asm.asm.components[1].rot;
  // 回転軸は Y（板が上向きのまま）：x, z 成分はほぼ 0
  return Math.hypot(r[0], r[2]);
});
check("回る向きは穴の軸（Y）のまわりだけ（板は傾かない）", axisY < 1e-4, String(axisY));
await page.screenshot({ path: "screenshots/v041-01-drag-hinge.png" });

// ---------- クリックだけなら選択 ----------
at = await screenOn(1);
await page.evaluate(() => (window.__app.asm.selected = null));
await page.mouse.click(at[0], at[1]);
await wait(300);
check("押してすぐ離すと、部品の選択になる", await page.evaluate(() => window.__app.asm.selected === window.__app.asm.asm.components[1].id));

// ---------- 動かしたあとのぶつかり確認 ----------
await page.click('[data-cmd="asm-collide"]');
await wait(300);
check("「ぶつかり確認」をオンにできる", await page.evaluate(() => window.__app.asm.collideOn));
at = await screenOn(1);
await dragBy(at, 40, 40);
await page.waitForFunction(() => window.__app.asm.interf !== null, null, { timeout: 30000 }).catch(() => {});
check("離すと干渉チェックが自動で行われる", await page.evaluate(() => window.__app.asm.interf !== null));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
