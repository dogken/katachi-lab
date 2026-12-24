// v0.7.20：参照平面を元にした参照平面も、元の参照平面の距離を変えるとついてくる（その上のスケッチも）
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
const clickSk = async (x, y) => {
  const [px, py] = await page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(150);
};
const feat = (name) => page.evaluate((n) => window.__store.doc.features.find((f) => f.name === n), name);

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-home", "off");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// 参照平面1：平面（上・XZ）から 20 mm（コマンドの既定）
await page.click('[data-cmd="refplane"]');
await wait(500);
await page.click(".prop .btn.filled");
await wait(1000);
const r1 = await feat("参照平面1");
check("参照平面1 を作る（上から 20 mm）", r1?.offset === 20);

// 参照平面2：参照平面1 を元に、さらに 15 mm（3D 画面で参照平面1 をクリックしたのと同じ）
await page.click('[data-cmd="refplane"]');
await wait(500);
await page.locator(".prop button", { hasText: "選ぶ" }).click();
await wait(200);
await page.evaluate(async () => {
  const { refPlaneDef } = await import("/src/kernel/refplane.ts");
  const rp = window.__store.doc.features.find((f) => f.name === "参照平面1");
  window.__app.cmd.onPick({ kind: "plane", plane: rp.id, def: refPlaneDef(rp) });
});
await wait(300);
await page.locator('.prop input[aria-label="距離（オフセット）"]').fill("15");
await page.locator('.prop input[aria-label="距離（オフセット）"]').press("Tab");
await wait(500);
await page.click(".prop .btn.filled");
await wait(1000);
const r2 = await feat("参照平面2");
check("参照平面1 を元にした参照平面2 は、参照平面1 を覚える", r2?.baseRef === r1.id && Math.abs(r2.base.origin[1] - 20) < 1e-9, JSON.stringify(r2?.base?.origin));

// 参照平面2 の上にスケッチを描いて押し出す
await page.evaluate(async () => {
  const { refPlaneDef } = await import("/src/kernel/refplane.ts");
  const rp = window.__store.doc.features.find((f) => f.name === "参照平面2");
  window.__app.startSketch(refPlaneDef(rp));
});
await wait(800);
await page.keyboard.press("r");
await clickSk(-5, -5);
await clickSk(5, 5);
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Enter");
await wait(1200);
await page.keyboard.press("e");
await wait(600);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
const sk = await feat("スケッチ1");
check("スケッチは参照平面2 を覚え、高さ 35（20 + 15）", sk?.planeRef === r2.id && Math.abs(sk.plane.origin[1] - 35) < 1e-9, JSON.stringify(sk?.plane?.origin));

// パラメータの表で、参照平面1 を 20 → 50 に
await page.click('[data-cmd="equations"]');
await wait(400);
await page.locator(`[data-pexpr="${r1.id}.offset"]`).fill("50");
await page.locator(`[data-pexpr="${r1.id}.offset"]`).dispatchEvent("change");
await wait(150);
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1500);
const r2b = await feat("参照平面2");
const skb = await feat("スケッチ1");
check("参照平面1 を 50 にすると、参照平面2 は 65、スケッチも 65 へ", Math.abs(r2b.base.origin[1] - 50) < 1e-9 && Math.abs(skb.plane.origin[1] - 65) < 1e-9, `${r2b.base.origin[1]} ${skb.plane.origin[1]}`);
const minY = await page.evaluate(async () => {
  const r = await window.__app.kernel.build(window.__store.doc);
  return Math.min(...r.mesh.faces.map((f) => f.center[1]));
});
check("押し出した形も、y = 65 から", Math.abs(minY - 65) < 1e-6, String(minY));
await page.screenshot({ path: "screenshots/v0720-chain.png" });
await page.keyboard.press("Control+z");
await wait(1200);
check("元に戻すと、参照平面2 とスケッチも戻る", Math.abs((await feat("スケッチ1")).plane.origin[1] - 35) < 1e-9 && Math.abs((await feat("参照平面2")).base.origin[1] - 20) < 1e-9);

// 参照平面2 を直して、元の平面を「正面」に選び直すと、参照平面1 とのつながりは外れる
await page.evaluate((id) => window.__app.editFeature(id), r2.id);
await wait(600);
await page.locator(".prop button", { hasText: "正面" }).click();
await wait(300);
await page.click(".prop .btn.filled");
await wait(1200);
const r2c = await feat("参照平面2");
check("元の平面を選び直すと、前の参照平面とのつながりは外れる（正面から 15）", !r2c.baseRef && Math.abs(r2c.base.origin[2]) < 1e-9 && JSON.stringify(r2c.base.normal) === "[0,0,1]", JSON.stringify({ ref: r2c.baseRef, base: r2c.base }));

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
