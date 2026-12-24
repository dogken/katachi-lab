// STL の読み込み：書き出した STL を読み戻す・テキスト形式・閉じていないメッシュ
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
await page.evaluate(() => window.__app.loadSample(false));
await wait(3000);
const v0 = await page.evaluate(() => window.__app.volume);

// サンプルを STL で書き出して、新しいパーツに読み込む
const r = await page.evaluate(async () => {
  const a = window.__app;
  const blob = await a.kernel.export(window.__store.doc, "stl");
  const buf = new Uint8Array(await blob.arrayBuffer());
  window.__store.load({ version: 1, name: "無題のパーツ", features: [] });
  await new Promise((r) => setTimeout(r, 800));
  const t0 = performance.now();
  await a.importStep(new File([buf], "ブラケット.stl"));
  return { bytes: buf.length, ms: performance.now() - t0 };
});
await wait(1000);
let d = await page.evaluate(() => ({ fs: window.__store.doc.features.map((f) => [f.type, f.format, f.name]), name: window.__store.doc.name, vol: window.__app.volume, st: [...window.__app.lastStatus.values()], faces: window.__app.vp.faceSamples().length }));
check("STL（書き出したもの）を読み込める", d.fs.length === 1 && d.fs[0][0] === "import" && d.fs[0][1] === "stl" && d.st.every((s) => s.ok), `${JSON.stringify(d.fs)} ${r.bytes}B ${r.ms.toFixed(0)}ms ${JSON.stringify(d.st)}`);
check("体積が元とほぼ同じ（曲面は三角形の近似なので少しだけ違う）", Math.abs(d.vol - v0) / v0 < 0.01, `${d.vol?.toFixed(1)} vs ${v0.toFixed(1)}`);
check("パーツ名がファイル名に", d.name === "ブラケット");
check("平らな部分は 1 枚の面にまとまる（三角形のままではない）", d.faces > 5 && d.faces < 400, `${d.faces} 面`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(800);
await page.screenshot({ path: "screenshots/93-stl-import.png" });

// 読み込んだ STL の平らな面にスケッチして穴をあける（ほかのフィーチャーと組み合わせられる）
const top = await page.evaluate(() => {
  const m = window.__app.vp.faceMeshes.filter((m) => m.userData.face.type === "PLANE" && Math.abs(m.userData.face.normal?.[1] - 1) < 1e-6).sort((a, b) => b.userData.face.area - a.userData.face.area)[0];
  return m?.userData.face ?? null;
});
check("STL の上面が平面として選べる", !!top && top.area > 1000, top ? String(top.area.toFixed(0)) : "");

// テキスト形式の STL（10mm の立方体）
const cube = (() => {
  const P = (x, y, z) => `${x * 10} ${y * 10} ${z * 10}`;
  const quads = [
    [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]],
    [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]],
    [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
    [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
  ];
  let s = "solid cube\n";
  for (const q of quads) for (const t of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) s += ` facet normal 0 0 0\n  outer loop\n${t.map((v) => `   vertex ${P(...v)}\n`).join("")}  endloop\n endfacet\n`;
  return s + "endsolid cube\n";
})();
await page.evaluate(async (txt) => {
  window.__store.load({ version: 1, name: "無題のパーツ", features: [] });
  await new Promise((r) => setTimeout(r, 500));
  await window.__app.importStep(new File([txt], "cube.stl"));
}, cube);
await wait(800);
d = await page.evaluate(() => ({ vol: window.__app.volume, faces: window.__app.vp.faceSamples().length, st: [...window.__app.lastStatus.values()] }));
check("テキスト形式の STL（立方体）→ 体積 1000・面は 6 枚", Math.abs(d.vol - 1000) < 1e-3 && d.faces === 6, `${d.vol} ${d.faces} ${JSON.stringify(d.st)}`);

// 閉じていないメッシュ（立方体の面を 1 枚抜く）→ わかりやすいエラー
const open = cube.split(" facet").slice(0, 11).join(" facet") + "endsolid cube\n";
await page.evaluate(async (txt) => {
  window.__store.load({ version: 1, name: "無題のパーツ", features: [] });
  await new Promise((r) => setTimeout(r, 500));
  await window.__app.importStep(new File([txt], "open.stl"));
}, open);
await wait(800);
d = await page.evaluate(() => [...window.__app.lastStatus.values()]);
check("閉じていない STL → 「閉じていない」と説明するエラー", d.length === 1 && !d[0].ok && /閉じて/.test(d[0].message), JSON.stringify(d));

// STL ではないファイル
const before = await page.evaluate(() => window.__store.doc.features.length);
await page.evaluate(async () => await window.__app.importStep(new File(["hello"], "bad.stl")));
await wait(300);
check("STL ではないファイル → 追加しない", (await page.evaluate(() => window.__store.doc.features.length)) === before);

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
