// v0.7：パラメータの表（寸法に名前・式）／数式曲線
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
const vol = () => page.evaluate(() => window.__app.volume);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-home", "off"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const sketch = {
  points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "c", x: 40, y: 20 }, { id: "d", x: 0, y: 20 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }],
  constraints: [
    { id: "k0", type: "fix", refs: ["a"], at: [0, 0] }, { id: "kh", type: "horizontal", refs: ["l1"] }, { id: "kh2", type: "horizontal", refs: ["l3"] }, { id: "kv", type: "vertical", refs: ["l2"] }, { id: "kv2", type: "vertical", refs: ["l4"] },
    { id: "kw", type: "distance", refs: ["l1"], value: 40 }, { id: "kt", type: "distance", refs: ["l2"], value: 20 },
  ],
};
await page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "パラメータ", features: [
  { id: "s1", type: "sketch", name: "スケッチ1", plane, sketch },
  { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 5, direction: "normal", op: "new" },
] }), [sketch, plane]);
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
check("はじめ：40×20×5", Math.abs((await vol()) - 4000) < 1);

// ---------- パラメータの表 ----------
await page.click('[data-cmd="equations"]');
await wait(400);
const rows = await page.$$eval("tr[data-param]", (trs) => trs.map((t) => t.getAttribute("data-param")));
check("モデルのパラメータが全部並ぶ（寸法 2・押し出しの距離）", rows.includes("s1/kw") && rows.includes("s1/kt") && rows.includes("e1.distance"), JSON.stringify(rows));
await page.screenshot({ path: "screenshots/v07-04-params.png" });
// 名前を付ける・式でつなぐ
const setIn = async (sel, v) => { await page.locator(sel).fill(v); await page.locator(sel).dispatchEvent("change"); await wait(150); };
await setIn('[data-pname="s1/kw"]', "幅");
await setIn('[data-pname="e1.distance"]', "厚さ");
await setIn('[data-pexpr="s1/kt"]', "幅 / 4");
await setIn('[data-pexpr="e1.distance"]', "8");
check("式の値がその場で計算される（幅/4 = 10）", (await page.locator('tr[data-param="s1/kt"] .eq-val').innerText()).startsWith("10"));
// 絞り込み
await page.locator("[data-eq-filter]").fill("押し出し");
await wait(150);
const shown = await page.$$eval("tr[data-param]", (trs) => trs.filter((t) => !t.hidden).map((t) => t.getAttribute("data-param")));
check("絞り込み：押し出し1 の行だけ", JSON.stringify(shown) === '["e1.distance"]', JSON.stringify(shown));
await page.locator("[data-eq-filter]").fill("");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1200);
check("OK：40×10×8 になる（式と、直接変えた値）", Math.abs((await vol()) - 3200) < 1, String(await vol()));
check("名前・式がドキュメントに残る", await page.evaluate(() => window.__store.doc.paramNames["s1/kw"] === "幅" && window.__store.doc.equations["s1/kt"] === "幅 / 4"));
// 名前を付けた寸法を変えると、式の寸法も変わる
await page.click('[data-cmd="equations"]');
await wait(300);
await setIn('[data-pexpr="s1/kw"]', "60");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1200);
check("「幅」を 60 にすると、幅/4 の寸法も 15 になる（60×15×8）", Math.abs((await vol()) - 7200) < 1, String(await vol()));
await page.keyboard.press("Control+z");
await wait(1000);
check("Undo 1 回で戻る", Math.abs((await vol()) - 3200) < 1);
// 循環参照はエラー
await page.click('[data-cmd="equations"]');
await wait(300);
await setIn('[data-pexpr="s1/kw"]', "s_x");
await setIn('[data-pname="s1/kt"]', "高さ");
await setIn('[data-pexpr="s1/kw"]', "高さ * 2");
check("循環参照（幅 = 高さ*2、高さ = 幅/4）はエラー表示", (await page.locator('tr[data-param="s1/kw"] .eq-err').count()) === 1);
await page.locator(".dialog .btn", { hasText: "キャンセル" }).click();
await wait(300);

// ---------- 数式曲線 ----------
await page.evaluate(() => window.__app.enterSketch("s1"));
await wait(1000);
await page.click('[data-cmd="eq-curve"]');
await wait(300);
check("数式曲線のダイアログに、プレビューの曲線", (await page.locator(".eqc-preview polyline").count()) === 1);
await page.locator('[data-eqc="y"]').fill("5*sin(x*6)+30");
await page.locator('[data-eqc="t1"]').fill("幅");
await wait(150);
check("式に変数（名前を付けた寸法「幅」= 40）も使える", (await page.locator('[data-eqc="msg"]').innerText()).includes("40"), await page.locator('[data-eqc="msg"]').innerText());
await page.locator('[data-eqc="y"]').fill("5*sin(x*");
await wait(150);
check("式がまちがっていたらエラーを出す", (await page.locator('[data-eqc="msg"].err').count()) === 1);
await page.locator('[data-eqc="y"]').fill("5*sin(x*6)+30");
await page.screenshot({ path: "screenshots/v07-05-eqcurve-dialog.png" });
await page.locator(".dialog .btn.filled", { hasText: "描く" }).click();
await wait(600);
const eqc = await page.evaluate(() => {
  const sk = window.__app.editor.sk;
  const e = sk.entities.find((x) => x.type === "spline" && x.eq);
  if (!e) return null;
  const P = new Map(sk.points.map((p) => [p.id, p]));
  const fixed = e.pts.every((id) => sk.constraints.some((c) => c.type === "fix" && c.refs[0] === id));
  const mid = P.get(e.pts[Math.floor(e.pts.length / 2)]);
  return { n: e.pts.length, fixed, first: P.get(e.pts[0]), last: P.get(e.pts.at(-1)), mid, glyphs: document.querySelectorAll(".sk-glyph").length };
});
check("曲線ができる（点 41 個、すべて固定）", eqc?.n === 41 && eqc.fixed, JSON.stringify(eqc && { n: eqc.n, fixed: eqc.fixed }));
check("曲線の点は式どおり（x=0→y=30、x=40→y=30+5sin240°）", Math.abs(eqc.first.y - 30) < 1e-6 && Math.abs(eqc.last.x - 40) < 1e-6 && Math.abs(eqc.last.y - (30 + 5 * Math.sin((240 * Math.PI) / 180))) < 1e-6);
check("曲線の点ごとの「固定」アイコンは出さない", eqc.glyphs < 10, String(eqc.glyphs));
await page.screenshot({ path: "screenshots/v07-06-eqcurve.png" });
// ドラッグしても動かない
const sp = await page.evaluate(() => { const a = window.__app; const sk = a.editor.sk; const e = sk.entities.find((x) => x.type === "spline" && x.eq); const p = sk.points.find((q) => q.id === e.pts[10]); return a.vp.planeToScreen(a.editor.feature.plane, p.x, p.y); });
await page.evaluate(() => window.__app.editor.setTool("select"));
await page.mouse.move(sp[0], sp[1]);
await page.mouse.down();
await page.mouse.move(sp[0] + 40, sp[1] + 40, { steps: 5 });
await page.mouse.up();
await wait(300);
const after = await page.evaluate(() => { const sk = window.__app.editor.sk; const e = sk.entities.find((x) => x.type === "spline" && x.eq); return sk.points.find((q) => q.id === e.pts[10]); });
check("曲線はドラッグしても動かない", Math.abs(after.y - (30 + 5 * Math.sin((10 * 6 * Math.PI) / 180))) < 1e-6, JSON.stringify(after));
// ダブルクリックで式を変える
await page.mouse.move(sp[0], sp[1]);
await wait(100);
await page.mouse.dblclick(sp[0], sp[1]);
await wait(400);
check("ダブルクリックで式の変更ダイアログ（いまの式が入っている）", (await page.locator('[data-eqc="y"]').inputValue()) === "5*sin(x*6)+30");
await page.locator('[data-eqc="y"]').fill("8*sin(x*6)+30");
await page.locator(".dialog .btn.filled", { hasText: "変更" }).click();
await wait(500);
const n2 = await page.evaluate(() => window.__app.editor.sk.entities.filter((x) => x.type === "spline" && x.eq).length);
check("変更すると、曲線が入れ替わる（1 本のまま）", n2 === 1);
// 変数を変えると曲線もかわる（t1 = 幅）
await page.click('[data-cmd="finish-sketch"]');
await wait(1000);
await page.click('[data-cmd="equations"]');
await wait(300);
await setIn('[data-pexpr="s1/kw"]', "50");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(1000);
const lastX = await page.evaluate(() => { const sk = window.__store.doc.features[0].sketch; const e = sk.entities.find((x) => x.type === "spline" && x.eq); return sk.points.find((q) => q.id === e.pts.at(-1)).x; });
check("「幅」を 50 にすると、曲線も x = 50 まで伸びる", Math.abs(lastX - 50) < 1e-6, String(lastX));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
