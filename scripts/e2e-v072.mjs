// v0.7.2：ミラー・パターンなどの「いまの段階」と選んだものを左に表示／モデルのエッジ・頂点から線を描く（一致の拘束つき）／合致の状態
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
const sk = async (x, y) => page.evaluate(([x, y]) => { const a = window.__app; return a.vp.planeToScreen(a.editor.feature.plane, x, y); }, [x, y]);
const clickSk = async (x, y) => { const [px, py] = await sk(x, y); await page.mouse.move(px, py); await wait(60); await page.mouse.click(px, py); await wait(150); };
const field = (key) => page.evaluate((k) => { const f = document.querySelector(`[data-tool-field="${k}"]`); return f ? { state: f.dataset.state, value: f.querySelector(".skp-field-value").textContent } : null; }, key);
const nowStep = () => page.evaluate(() => document.querySelector(".skp-steps li.now")?.dataset.toolStep);

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- ミラー：段階と選んだもの ----------
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const sketch = {
  points: [{ id: "a", x: 10, y: 0 }, { id: "b", x: 30, y: 0 }, { id: "c", x: 30, y: 15 }, { id: "q", x: 20, y: 30 }, { id: "m1", x: 0, y: -10 }, { id: "m2", x: 0, y: 40 }],
  entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "ci", type: "circle", c: "q", r: 4 }, { id: "ax", type: "line", p1: "m1", p2: "m2", construction: true }],
  constraints: [],
};
await page.evaluate(([sketch, plane]) => window.__store.load({ version: 1, name: "ミラー", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch }] }), [sketch, plane]);
await wait(800);
await page.evaluate(() => window.__app.enterSketch("s1"));
await wait(1000);
await page.click('[data-tool="skmirror"]');
await wait(300);
check("ミラーを選ぶと、左に段階の表示（1 段目が「いまここ」）", (await nowStep()) === "0" && (await field("items"))?.state === "active" && (await field("items")).value.includes("まだ"));
check("対称の軸は「あとで」", (await field("axis"))?.state === "todo");
await clickSk(20, 0);
await clickSk(24, 30);
const it = await field("items");
check("選んだ要素が「線・円」と出る", it.value.includes("線") && it.value.includes("円"), it.value);
check("「次へ（Enter）」のボタンが出る", (await page.locator('[data-prop="tool-next"]').count()) === 1);
await page.screenshot({ path: "screenshots/v072-01-mirror-step1.png" });
await page.click('[data-prop="tool-next"]');
await wait(300);
check("次へ → 2 段目「対称の軸」がいまここ、要素は「済み」", (await nowStep()) === "1" && (await field("axis")).state === "active" && (await field("items")).state === "done");
await page.screenshot({ path: "screenshots/v072-02-mirror-step2.png" });
await clickSk(0, 20);
await wait(400);
const n = await page.evaluate(() => window.__app.editor.sk.entities.length);
check("軸をクリックするとミラーされ（線・円が 1 つずつ増える）、1 段目に戻る", n === 6 && (await nowStep()) === "0", String(n));

// ---------- 円形パターン：中心の表示 ----------
await page.click('[data-tool="skcircpat"]');
await clickSk(24, 30);
await page.keyboard.press("Enter");
await wait(200);
check("円形パターン：2 段目は「回転の中心」", (await field("center")).state === "active");
await clickSk(0, 0);
await wait(300);
const cen = await field("center");
check("中心をクリックすると、座標が出て 3 段目へ", cen.state === "done" && cen.value.includes("(0, 0)") && (await field("params")).state === "active", JSON.stringify(cen));
await page.screenshot({ path: "screenshots/v072-03-circpat.png" });
await page.click('[data-prop="tool-restart"]');
await wait(300);
check("「最初から」で 1 段目に戻る", (await nowStep()) === "0" && (await field("items")).value.includes("まだ"));
await page.click('[data-prop="tool-quit"]');
await wait(200);
check("「やめる」で選択ツールに戻り、表示も消える", (await page.evaluate(() => window.__app.editor.tool)) === "select" && (await page.locator("[data-tool-field]").count()) === 0);

// ---------- オフセット・スマート寸法も ----------
await page.click('[data-tool="offset"]');
await wait(200);
check("オフセットも段階を表示（ずらす輪郭）", (await field("chain"))?.state === "active");
await page.click('[data-tool="dimension"]');
await clickSk(20, 0);
await wait(200);
const f1 = await field("first");
check("スマート寸法：1 つ目に「線」が出て、2 つ目がいまここ", f1?.state === "done" && f1.value.includes("線") && (await field("second")).state === "active", JSON.stringify(f1));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.click('[data-cmd="finish-sketch"]');
await wait(800);

// ---------- 面にスケッチ：モデルの頂点・エッジから描く ----------
const rect = { points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 40, y: 0 }, { id: "c", x: 40, y: 30 }, { id: "d", x: 0, y: 30 }], entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }], constraints: [] };
await page.evaluate(([rect, plane]) => window.__store.load({ version: 1, name: "面", features: [{ id: "s1", type: "sketch", name: "スケッチ1", plane, sketch: rect }, { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 10, direction: "normal", op: "new" }] }), [rect, plane]);
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(600);
await page.evaluate(() => {
  const m = window.__app.vp.faceMeshes.find((m) => m.userData.face.normal?.[2] > 0.9);
  window.__app.vp.selection = [{ kind: "face", face: m.userData.face, point: m.userData.face.center }];
});
await page.click('[data-cmd="sketch"]');
await wait(1500);
const pl = await page.evaluate(() => window.__app.editor.feature.plane);
check("上の面（z = 10）にスケッチ", Math.abs(pl.origin[2] - 10) < 1e-6);
// 面の中心が原点なので、面の角は (-20, -15) など
await page.click('[data-tool="line"]');
const [vx, vy] = await sk(-20.3, -15.2);
await page.mouse.move(vx, vy);
await wait(200);
const tag = await page.evaluate(() => [...document.querySelectorAll(".sk-snap")].map((e) => e.textContent).join("|"));
check("面の角に近づけると「モデルの頂点に一致」", tag.includes("モデルの頂点"), tag);
await page.screenshot({ path: "screenshots/v072-04-vertex-snap.png" });
await page.mouse.click(vx, vy);
await wait(150);
// 上の辺（y = 15）の途中へ
const [ex, ey] = await sk(5, 15.3);
await page.mouse.move(ex, ey);
await wait(200);
const tag2 = await page.evaluate(() => [...document.querySelectorAll(".sk-snap")].map((e) => e.textContent).join("|"));
check("面の縁に近づけると「モデルのエッジ上」", tag2.includes("モデルのエッジ上"), tag2);
await page.screenshot({ path: "screenshots/v072-05-edge-snap.png" });
await page.mouse.click(ex, ey);
await page.keyboard.press("Escape");
await wait(300);
const res = await page.evaluate(() => {
  const s = window.__app.editor.sk;
  const L = s.entities.find((e) => e.type === "line" && !e.construction);
  const P = new Map(s.points.map((p) => [p.id, p]));
  const p1 = P.get(L.p1), p2 = P.get(L.p2);
  const fix1 = s.constraints.some((c) => c.type === "fix" && c.refs[0] === L.p1);
  const onl = s.constraints.find((c) => c.type === "pointOnLine" && c.refs[0] === L.p2);
  const ref = onl && s.entities.find((e) => e.id === onl.refs[1]);
  return { p1: [p1.x, p1.y], p2: [p2.x, p2.y], fix1, onLine: !!onl, refCons: ref?.construction === true };
});
check("始点は面の角にぴったり（固定＝一致）", Math.abs(res.p1[0] + 20) < 1e-6 && Math.abs(res.p1[1] + 15) < 1e-6 && res.fix1, JSON.stringify(res));
check("終点は面の縁の上（作図線の参照に「線上」の拘束）", Math.abs(res.p2[1] - 15) < 1e-6 && res.onLine && res.refCons, JSON.stringify(res));
// 終点をドラッグしても縁の上から外れない
await page.keyboard.press("Escape");
const [dx, dy] = await sk(res.p2[0], res.p2[1]);
await page.mouse.move(dx, dy);
await page.mouse.down();
await page.mouse.move(dx + 30, dy + 40, { steps: 6 });
await page.mouse.up();
await wait(300);
const p2b = await page.evaluate(() => { const s = window.__app.editor.sk; const L = s.entities.find((e) => e.type === "line" && !e.construction); return s.points.find((p) => p.id === L.p2); });
check("終点をドラッグしても、縁（y = 15）の上を動く", Math.abs(p2b.y - 15) < 1e-4, JSON.stringify(p2b));
await page.screenshot({ path: "screenshots/v072-06-face-line.png" });
await page.click('[data-cmd="finish-sketch"]');
await wait(500);

// ---------- アセンブリの合致：選んだ面の表示 ----------
await page.evaluate(() => window.__app.enterAssembly());
await wait(800);
await page.locator('[data-lib="sample:pin"]').click();
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 1, null, { timeout: 20000 }).catch(() => {});
await page.locator('[data-lib="sample:bracket"]').click();
await page.waitForFunction(() => window.__app.asm?.asm.components.length === 2, null, { timeout: 20000 }).catch(() => {});
await page.click('[data-left-tab="main"]');
await page.click('[data-cmd="mate-coincident"]');
await wait(300);
const mf = () => page.evaluate(() => [...document.querySelectorAll("[data-mate-field]")].map((e) => [e.dataset.state, e.querySelector(".skp-field-value").textContent]));
let m = await mf();
check("合致：1 つ目の面がいまここ、2 つ目はあとで", m.length === 2 && m[0][0] === "active" && m[1][0] === "todo", JSON.stringify(m));
await page.evaluate(async () => {
  const a = window.__app.asm;
  const vp = window.__app.vp;
  const fm = vp.faceMeshes.find((x) => x.userData.comp === a.asm.components[0].id && x.userData.face.normal);
  await a.onMatePick({ kind: "face", face: fm.userData.face, point: fm.userData.face.center, comp: fm.userData.comp });
});
await wait(300);
m = await mf();
check("1 つ目を選ぶと、部品名と面の種類が出て、2 つ目がいまここ", m[0][0] === "done" && m[0][1].includes("段付きピン") && m[0][1].includes("平らな面") && m[1][0] === "active", JSON.stringify(m));
await page.screenshot({ path: "screenshots/v072-07-mate.png" });
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
