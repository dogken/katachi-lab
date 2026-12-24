// 歯車合致とモーション：歯数 12 と 24 の歯車をつないで回す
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

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// 歯車のパーツを 2 つ作ってアセンブリに入れる
await page.evaluate(async () => {
  const gear = (name, teeth) => ({
    version: 1,
    name,
    features: [{ id: "g", type: "gear", name: "歯車1", module: 2, teeth, pressureAngle: 20, width: 8, helix: 0, bore: 6, plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, op: "new" }],
  });
  const a = window.__app;
  await a.enterAssembly();
  await a.asm.insert(gear("小歯車", 12));
  await a.asm.insert(gear("大歯車", 24));
  // 中心距離 = 2 ×（12 + 24）÷ 2 = 36mm
  a.asm.asm.components[1].pos = [36, 0, 0];
  await a.asm.refresh();
});
await wait(1500);
check("モーションは歯車合致がないと使えない（ボタンが無効）", await page.locator('[data-cmd="asm-motion"]').isDisabled());

// 歯車合致：2 つの歯車の軸穴（円筒面）を選ぶ
await page.click('[data-cmd="mate-gear"]');
await wait(300);
await page.evaluate(async () => {
  const a = window.__app;
  const bore = (comp) => {
    const m = a.vp.faceMeshes.find((m) => m.userData.comp === comp && m.userData.face.axis && Math.abs(m.userData.face.axis.r - 3) < 1e-6);
    return { kind: "face", face: m.userData.face, point: m.userData.face.center, comp };
  };
  const [A, B] = a.asm.asm.components;
  await a.asm.onMatePick(bore(A.id));
  await a.asm.onMatePick(bore(B.id));
});
await wait(800);
const mate = await page.evaluate(() => window.__app.asm.asm.mates[0]);
check("歯車合致：歯数から比を自動で決める（12 ÷ 24 = 0.5）", mate?.type === "gear" && Math.abs(mate.ratio - 0.5) < 1e-9, JSON.stringify(mate && { type: mate.type, ratio: mate.ratio }));
check("合致の一覧に「歯車 ×0.5」", (await page.locator(".tree-item", { hasText: "歯車 ×0.5" }).count()) === 1);
const snack = await page.locator(".snackbar").last().innerText().catch(() => "");
check("中心距離が合っているときは注意を出さない", snack.includes("歯車合致を追加しました") && !snack.includes("中心距離は"), snack.replace(/\s+/g, " ").slice(0, 80));

// 歯がぶつからない向きに合わせる → 干渉なし
const interf0 = await page.evaluate(async () => {
  const ws = window.__app.asm;
  const r = await window.__app.kernel.interference(ws.asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot })));
  return r.reduce((s, x) => s + x.volume, 0);
});
check("歯車合致を付けると、歯が互い違いになり重ならない（干渉なし）", interf0 < 0.5, `${interf0.toFixed(3)} mm³`);
const rots0 = await page.evaluate(() => window.__app.asm.asm.components.map((c) => c.rot));
// モーション
await page.click('[data-cmd="asm-motion"]');
await wait(1200);
const info = await page.evaluate(() => {
  const ws = window.__app.asm;
  const m = ws.motion;
  m.playing = false;
  m.angle = 0.4; // 原動の部品を 0.4 rad 回す
  ws.poseMotion();
  const ang = (q, b) => {
    // 相対回転 q·b⁻¹ の z 軸まわりの角度
    const [x, y, z, w] = q, [bx, by, bz, bw] = b;
    const r = [bw * x - bx * w - by * z + bz * y, bw * y + bx * z - by * w - bz * x, bw * z - bx * y + by * x - bz * w, bw * w + bx * x + by * y + bz * z];
    return 2 * Math.atan2(r[2], r[3]);
  };
  const comps = ws.asm.components;
  return {
    driver: comps.findIndex((c) => c.id === m.driver),
    angles: comps.map((c, i) => ang(c.rot, m.base[i].rot)),
    posKept: comps.map((c, i) => Math.hypot(c.pos[0] - m.base[i].pos[0] - 0, c.pos[1] - m.base[i].pos[1]) < 1e-6),
    viewQ: window.__app.vp.modelGroup.children.map((g) => g.quaternion.toArray()),
    rots: comps.map((c) => c.rot),
  };
});
check("原動は固定していない方（大歯車）", info.driver === 1, String(info.driver));
check("大歯車が 0.4 rad 回ると、小歯車は逆向きに 2 倍（−0.8 rad）回る", Math.abs(Math.abs(info.angles[1]) - 0.4) < 1e-6 && Math.abs(info.angles[0] + 2 * info.angles[1]) < 1e-6, info.angles.map((v) => v.toFixed(4)).join(" "));
check("回転は自分の軸のまわり（中心は動かない）", info.posKept.every(Boolean));
check("ビューの表示も同じ向きに更新", info.viewQ.every((q, i) => q.every((v, k) => Math.abs(v - info.rots[i][k]) < 1e-6)));
const interf1 = await page.evaluate(async () => {
  const ws = window.__app.asm;
  const r = await window.__app.kernel.interference(ws.asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot })));
  return r.reduce((s, x) => s + x.volume, 0);
});
check("回したあとも、歯どうしは重ならない（かみ合ったまま回る）", interf1 < 0.5, `${interf1.toFixed(3)} mm³`);
check("回転の比の表示（逆・×2）", (await page.locator("[data-motion] .sub", { hasText: "逆・×2" }).count()) === 1);
// 再生すると角度が進む
await page.evaluate(() => { const m = window.__app.asm.motion; m.playing = true; m.last = performance.now(); });
const a0 = await page.evaluate(() => window.__app.asm.motion.angle);
await wait(800);
const a1 = await page.evaluate(() => window.__app.asm.motion.angle);
check("再生中は回り続ける", a1 > a0 + 0.3, `${a0.toFixed(2)} → ${a1.toFixed(2)}`);
await page.screenshot({ path: "screenshots/94-gear-motion.png" });
// 終了 → 元の位置
await page.click("[data-motion-stop]");
await wait(500);
const back = await page.evaluate((r0) => window.__app.asm.asm.components.map((c, i) => c.rot.every((v, k) => Math.abs(v - r0[i][k]) < 1e-12)), rots0);
check("終了すると元の向きに戻る", back.every(Boolean) && !(await page.evaluate(() => !!window.__app.asm.motion)));

// 同じ向き（反転）
await page.locator(".tree-item", { hasText: "歯車 ×0.5" }).locator("button").nth(0).click();
await wait(300);
const al = await page.evaluate(() => window.__app.asm.asm.mates[0].aligned);
check("向きを反転 → 同じ向きに回る（内歯車・ベルト）", al === true);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
