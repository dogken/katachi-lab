// アセンブリの部品参照：パーツを直す → アセンブリに反映（合致の面も付け直す）／保存して開き直す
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

// 保存・開くのダイアログは、ブラウザ内の仮想ファイル（OPFS）に差し替える
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => fileFor(sessionStorage.getItem("nextSaveName") ?? o.suggestedName);
  window.showOpenFilePicker = async () => [await fileFor(sessionStorage.getItem("nextOpenName"))];
});
const setNext = (k, v) => page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [k, v]);
const comps = () => page.evaluate(() => window.__app.asm.asm.components.map((c) => ({ id: c.id, name: c.name, ref: c.ref, pos: c.pos, e1: c.part.features.find((f) => f.id === "e1")?.distance })));
const setBaseThickness = (t) =>
  page.evaluate((t) => window.__store.commit("厚み", (d) => (d.features.find((f) => f.id === "e1").distance = t)), t);

await page.goto(url);
await page.evaluate(async () => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  indexedDB.deleteDatabase("mcad-files");
  const d = await navigator.storage.getDirectory();
  for await (const k of d.keys()) await d.removeEntry(k);
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);

// パーツを保存してからアセンブリへ
await setNext("nextSaveName", "bracket.mcad.json");
await page.keyboard.press("Control+s");
await wait(800);
await page.click('[data-cmd="assembly"]');
await wait(800);
await page.click('[data-cmd="insert-current"]');
await wait(2500);
let cs = await comps();
check("保存済みのパーツは参照として挿入", cs.length === 1 && cs[0].ref?.file === "bracket.mcad.json" && (await page.locator('[data-link="ok"]').count()) === 1, JSON.stringify(cs[0]?.ref));

// ピンを挿入して、頭の裏をベース上面に一致させる
await page.click('[data-cmd="insert-sample"]');
await wait(300);
await page.locator(".menu button", { hasText: "段付きピン" }).click();
await wait(2500);
await page.evaluate(() => {
  const w = window.__app.asm;
  const [br, pin] = w.asm.components;
  w.asm.mates.push({ id: "m1", type: "coincident", a: { comp: br.id, point: [10, 8, 0], dir: [0, 1, 0], kind: "plane" }, b: { comp: pin.id, point: [0, 0, 0], dir: [0, -1, 0], kind: "plane" } });
  w.flipMate("m1");
  w.flipMate("m1"); // 2回反転＝元の向きで解く
});
await wait(800);
cs = await comps();
check("合致：ピンの頭の裏がベース上面（y=8）", Math.abs(cs[1].pos[1] - 8) < 1e-6, JSON.stringify(cs[1].pos));

// パーツに戻ってベースの厚みを 8 → 10 にして保存 → アセンブリに戻ると反映
await page.click('[data-cmd="exit-assembly"]');
await wait(1500);
await setBaseThickness(10);
await wait(1500);
await page.keyboard.press("Control+s");
await wait(800);
await page.click('[data-cmd="assembly"]');
await wait(3000);
cs = await comps();
check("パーツの変更がアセンブリに反映", cs[0].e1 === 10, `e1=${cs[0].e1}`);
check("合致の面を付け直して、ピンが新しい上面（y=10）へ", Math.abs(cs[1].pos[1] - 10) < 1e-6 && (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 1, JSON.stringify(cs[1].pos));

// 保存していない変更も、アセンブリに戻るだけで反映（編集中のパーツ）
await page.click('[data-cmd="exit-assembly"]');
await wait(1500);
await setBaseThickness(12);
await wait(1500);
await page.click('[data-cmd="assembly"]');
await wait(3000);
cs = await comps();
check("編集中（未保存）のパーツの変更も反映", cs[0].e1 === 12 && Math.abs(cs[1].pos[1] - 12) < 1e-6, `e1=${cs[0].e1} y=${cs[1].pos[1]}`);

// アセンブリを保存 → 再読み込み → 開く
await setNext("nextSaveName", "asm.masm.json");
await page.keyboard.press("Control+s");
await wait(800);
// 部品ファイルの方は厚み 10 のまま（12 は未保存）。いったんパーツを保存して 12 にそろえる
await page.click('[data-cmd="exit-assembly"]');
await wait(1200);
await page.keyboard.press("Control+s");
await wait(800);
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(2000);
// 新しいパーツに切り替えて（編集中のパーツとは無関係にして）からアセンブリを開く
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "新規パーツ" }).click();
await wait(300);
if (await page.locator(".dialog .btn.filled").count()) await page.locator(".dialog .btn.filled").click();
await wait(600);
// パーツファイル側を直接書き換える（ほかの人が直した想定：厚み 6）
await page.evaluate(async () => {
  const h = await (await navigator.storage.getDirectory()).getFileHandle("bracket.mcad.json");
  const doc = JSON.parse(await (await h.getFile()).text());
  doc.features.find((f) => f.id === "e1").distance = 6;
  const w = await h.createWritable();
  await w.write(JSON.stringify(doc));
  await w.close();
});
await page.click('[data-cmd="assembly"]');
await wait(800);
await setNext("nextOpenName", "asm.masm.json");
await page.click('[data-cmd="asm-open"]');
await wait(3500);
cs = await comps();
check("アセンブリを開くと、部品ファイルの最新の内容（厚み6）になる", cs.length === 2 && cs[0].e1 === 6 && Math.abs(cs[1].pos[1] - 6) < 1e-6, `e1=${cs[0].e1} y=${cs[1]?.pos[1]}`);
check("参照のアイコン", (await page.locator('[data-link="ok"]').count()) === 1);

// ファイルから挿入（参照）
await setNext("nextOpenName", "bracket.mcad.json");
await page.click('[data-cmd="insert-file"]');
await wait(2500);
cs = await comps();
check("ファイルから挿入すると参照になる", cs.length === 3 && cs[2].ref?.recentId === cs[0].ref?.recentId, JSON.stringify(cs[2]?.ref));

// 参照を外す
await page.locator(`[data-comp="${cs[2].id}"] .icon-btn`).last().click();
await page.locator(".menu button", { hasText: "参照を外す" }).click();
await wait(300);
cs = await comps();
check("参照を外すとコピーになる", !cs[2].ref && (await page.locator('[data-link="ok"]').count()) === 1);
await page.screenshot({ path: "screenshots/61-asm-ref.png" });

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
