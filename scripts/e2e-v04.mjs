// v0.4：長穴・多角形・楕円、DXF の書き出し、アセンブリの重さ・重心、パーツの材料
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
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py, { steps: 2 }); await page.mouse.click(px, py); await wait(150); };
const ents = () => page.evaluate(() => window.__app.editor.sk.entities.map((e) => e.type + (e.construction ? "*" : "")));

// 保存先を選ぶ画面の代わりに、ブラウザの中の保存場所（OPFS）に書く
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => {
    sessionStorage.setItem("lastSave", o.suggestedName);
    return fileFor(o.suggestedName);
  };
  window.__readOpfs = async (name) => (await (await fileFor(name)).getFile()).text();
});

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- 長穴・多角形・楕円 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
check("「作図」タブに 長穴・多角形・楕円", (await page.locator('[data-tool="slot"]').isVisible()) && (await page.locator('[data-tool="polygon"]').isVisible()) && (await page.locator('[data-tool="ellipse"]').isVisible()));
await page.click('[data-tool="slot"]');
await clickSk(0, 0);
await clickSk(30, 0);
await clickSk(20, 5);
await wait(300);
let e = await ents();
check("長穴：線 2 本＋円弧 2 つ＋中心線", e.filter((x) => x === "line").length === 2 && e.filter((x) => x === "arc").length === 2 && e.includes("line*"), e.join(","));
check("長穴：過剰定義にならない", (await page.evaluate(() => window.__app.editor.result.status)) !== "over");
await page.click('[data-tool="polygon"]');
await clickSk(60, 10);
await clickSk(70, 10);
await wait(300);
check("多角形：辺の数の入力欄（前回の 6）", (await page.locator(".dim-input input").inputValue()) === "6");
await page.locator(".dim-input input").fill("6");
await page.locator(".dim-input input").press("Enter");
await wait(400);
e = await ents();
check("多角形：六角形（線 6 本＋外接円の作図線）", e.filter((x) => x === "line").length === 8 && e.includes("circle*"), e.join(","));
await page.click('[data-tool="ellipse"]');
await clickSk(15, 35);
await clickSk(30, 35);
await clickSk(15, 42);
await wait(300);
const el = await page.evaluate(() => {
  const s = window.__app.editor.sk;
  const e = s.entities.find((x) => x.type === "ellipse");
  if (!e) return null;
  const P = new Map(s.points.map((p) => [p.id, p]));
  return { a: Math.hypot(P.get(e.p).x - P.get(e.c).x, P.get(e.p).y - P.get(e.c).y), r: e.r };
});
check("楕円：半径 15 と 7", !!el && Math.abs(el.a - 15) < 0.6 && Math.abs(el.r - 7) < 0.6, JSON.stringify(el));
await page.screenshot({ path: "screenshots/v04-01-shapes.png" });
await page.click('[data-cmd="finish-sketch"]');
await wait(1200);
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
const st = await page.evaluate(() => [...window.__app.lastStatus.values()].every((x) => x.ok));
const vol = await page.evaluate(() => window.__app.volume);
// 長穴 30×(2r) + πr²、六角形、楕円の合計 × 10
const r5 = 5;
const expect = (30 * 2 * r5 + Math.PI * r5 * r5 + (3 * Math.sqrt(3) / 2) * 100 + Math.PI * 15 * 7) * 10;
check("3 つの形をまとめて押し出せる（体積はだいたい合計）", st && Math.abs(vol / expect - 1) < 0.05, `${vol?.toFixed(0)} vs ${expect.toFixed(0)}`);
await page.screenshot({ path: "screenshots/v04-02-extrude.png" });

// ---------- DXF ----------
await page.locator(".tree-item", { hasText: "スケッチ1" }).click({ button: "right" });
await wait(300);
await page.locator(".menu button", { hasText: "DXF で保存" }).click();
await wait(800);
let name = await page.evaluate(() => sessionStorage.getItem("lastSave"));
let dxf = name ? await page.evaluate((n) => window.__readOpfs(n), name) : "";
check("スケッチを DXF で保存（ファイル名 .dxf）", !!name && name.endsWith(".dxf"), String(name));
check("DXF の中身：LINE と ARC と、楕円の折れ線（作図線は入らない）", dxf.includes("ENTITIES") && (dxf.match(/\nARC\r/g) ?? []).length === 2 && (dxf.match(/\nLINE\r/g) ?? []).length > 100 && !dxf.includes("CIRCLE"), `LINE ${(dxf.match(/\nLINE\r/g) ?? []).length} ARC ${(dxf.match(/\nARC\r/g) ?? []).length}`);
// 面を右クリック → この面を DXF
await page.evaluate(() => window.__app.vp.setView("front"));
await wait(500);
{
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([15, 0, 10]));
  await page.evaluate(() => sessionStorage.removeItem("lastSave"));
  await page.mouse.click(x, y, { button: "right" });
  await wait(800);
  await page.locator(".menu button", { hasText: "この面を DXF で保存" }).click();
  await page.waitForFunction(() => !!sessionStorage.getItem("lastSave"), null, { timeout: 15000 }).catch(() => {});
  name = await page.evaluate(() => sessionStorage.getItem("lastSave"));
  dxf = name ? await page.evaluate((n) => window.__readOpfs(n), name) : "";
  check("面を DXF で保存（長穴の面：線 2 本＋円弧 2 つ）", (dxf.match(/\nLINE\r/g) ?? []).length === 2 && (dxf.match(/\nARC\r/g) ?? []).length === 2, `LINE ${(dxf.match(/\nLINE\r/g) ?? []).length} ARC ${(dxf.match(/\nARC\r/g) ?? []).length}`);
}

// ---------- パーツの材料 ----------
await page.click('[data-cmd="mass"]');
await wait(800);
await page.locator('[data-mass="material"]').selectOption("pla");
await wait(400);
check("質量特性で材料を選ぶと、パーツに保存される", await page.evaluate(() => window.__store.doc.material === "pla"));
const partMass = await page.locator('[data-mass="part"]').innerText();
check("質量が PLA（1.24 g/cm³）で表示される", partMass.includes("1.24"), partMass);
await page.keyboard.press("Escape");
await wait(300);

// ---------- アセンブリの重さ・重心 ----------
await page.click('[data-cmd="assembly"]');
await wait(2500);
await page.click('[data-cmd="insert-sample"]');
await wait(300);
await page.locator(".menu button", { hasText: "取り付けブラケット" }).click();
await wait(2500);
await page.click('[data-cmd="insert-current"]');
await wait(3000);
await page.click('[data-cmd="asm-mass"]');
await page.waitForSelector('[data-mass="total"]', { timeout: 30000 });
await wait(500);
const total1 = await page.locator('[data-mass="total"]').innerText();
check("重さ・重心：合計の重さを表示", /g|kg/.test(total1), total1);
check("重心の印が 3D 画面に出る", await page.evaluate(() => window.__app.vp.cogGroup.children.length === 3));
const matCur = await page.evaluate(() => {
  const ws = window.__app.asm;
  return ws.massSummary().rows.map((r) => r.material);
});
check("材料：パーツで選んだ PLA と、選んでいない部品はアルミ", matCur.includes("pla") && matCur.includes("a5052"), matCur.join(","));
// 重量制限
await page.locator('[data-mass="limit"]').fill("0.01");
await page.locator('[data-mass="limit"]').dispatchEvent("change");
await wait(300);
check("重量制限 0.01 kg → こえている表示", await page.locator('[data-mass="over"]').isVisible());
await page.locator('[data-mass="limit"]').fill("10");
await page.locator('[data-mass="limit"]').dispatchEvent("change");
await wait(300);
check("重量制限 10 kg → あと何 kg か表示", await page.locator('[data-mass="ok"]').isVisible());
// 材料を鋼に変えると重くなる
const first = await page.evaluate(() => window.__app.asm.asm.components[0].id);
const before = await page.evaluate(() => window.__app.asm.massSummary().total);
await page.locator(`[data-mass-mat="${first}"]`).selectOption("steel");
await wait(300);
const after = await page.evaluate(() => window.__app.asm.massSummary().total);
check("部品の材料をアルミ → 鋼にすると重くなる", after > before * 1.5, `${before.toFixed(1)} → ${after.toFixed(1)}`);
await page.screenshot({ path: "screenshots/v04-03-asm-mass.png" });
// 部品表にも材料
await page.click('[data-cmd="asm-bom"]');
await wait(1500);
const bomText = await page.locator(".bom-table").innerText();
check("部品表に部品ごとの材料（鋼・PLA）", bomText.includes("鋼") && bomText.includes("PLA"), bomText.replace(/\s+/g, " ").slice(0, 200));
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
