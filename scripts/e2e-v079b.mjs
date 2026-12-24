// v0.7.9：①色（外観） ②移動・コピー ③印刷チェック ⑤スケッチの延長、STL・3MF の向き（画面の上 → Z）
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
const ev = (fn, arg) => page.evaluate(fn, arg);
const idle = async () => {
  await wait(300);
  await page.waitForFunction(() => !document.querySelector(".busy.on"), null, { timeout: 30000 }).catch(() => {});
  await wait(300);
};
const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
  localStorage.setItem("katachi-prefs", JSON.stringify({ hints: false, display: { timeline: false } }));
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1000);
await ev(() => window.__app.loadSample(false));
await idle();
await ev(() => window.__app.vp.fit());
await idle();

// ---------- ① 色 ----------
await page.click('[data-cmd="appearance"]');
await wait(300);
check("色のパネルが開く", await page.locator(".paint-pane").isVisible());
await page.click('[data-part-color="#1e88e5"]');
await idle();
check("パーツ全体の色が入る", (await ev(() => window.__store.doc.appearance?.color)) === "#1e88e5");
// 上を向いた面（ベースプレートの上面）を赤く塗る
await page.click('[data-brush="#e53935"]');
const top = await ev(() => {
  const vp = window.__app.vp;
  const faces = vp.faceMeshes.map((m) => m.userData.face).filter((f) => f?.normal && f.normal[1] > 0.99 && Math.abs(f.center[1] - 8) < 0.01);
  const f = faces.sort((a, b) => b.area - a.area)[0];
  const s = vp.faceSamples().find((x) => x.faceId === f.id);
  return { center: f.center, at: vp.worldToScreen(s.p) };
});
await page.mouse.click(top.at[0], top.at[1]);
await idle();
const ap1 = await ev(() => window.__store.doc.appearance);
check("クリックした面が赤く塗られる", ap1?.faces?.length === 1 && ap1.faces[0].color === "#e53935", JSON.stringify(ap1?.faces?.map((f) => f.color)));
check("3D 画面の面の色も赤", (await ev((c) => window.__app.vp.faceColorAt(c), top.center)) === "#e53935");
check("ほかの面はパーツの色（青）", await ev(() => window.__app.vp.faceMeshes.filter((m) => m.userData.color === "#1e88e5").length > 3));
await shot("v079-color");
// 同じ色でもう一度クリックすると外れる
await page.mouse.click(top.at[0], top.at[1]);
await idle();
check("同じ色でもう一度クリックすると外れる", !(await ev(() => window.__store.doc.appearance?.faces?.length)));
await page.mouse.click(top.at[0], top.at[1]);
await idle();
// 元に戻す
await page.keyboard.press("Control+z");
await idle();
check("Ctrl+Z で色を戻せる", !(await ev(() => window.__store.doc.appearance?.faces?.length)));
await page.keyboard.press("Control+y");
await idle();
check("やり直しで、また赤", (await ev(() => window.__store.doc.appearance?.faces?.length)) === 1);
// 3MF に色が入る
const mf = await ev(async () => {
  const r = await window.__app.exportBlob("3mf");
  const txt = new TextDecoder().decode(await r.blob.arrayBuffer());
  return { mats: (txt.match(/<base /g) ?? []).length, p1: (txt.match(/ p1="/g) ?? []).length, red: txt.includes("#E53935FF"), blue: txt.includes("#1E88E5FF") };
});
check("3MF に色（basematerials）が入る", mf.mats === 2 && mf.p1 > 10 && mf.red && mf.blue, JSON.stringify(mf));
await page.keyboard.press("Escape");
await wait(300);
check("Esc で色のパネルが閉じる", !(await page.locator(".paint-pane").count()));

// ---------- 向き：STL・3MF は画面の上（Y）が Z ----------
const ext = await ev(async () => {
  const r = await window.__app.exportBlob("3mf");
  const txt = new TextDecoder().decode(await r.blob.arrayBuffer());
  let zmax = -1e9, zmin = 1e9;
  for (const m of txt.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)) {
    zmax = Math.max(zmax, +m[3]);
    zmin = Math.min(zmin, +m[3]);
  }
  return { zmax, zmin };
});
check("3MF：画面の高さ（Y 0〜48）が Z になる", Math.abs(ext.zmax - 48) < 0.01 && Math.abs(ext.zmin) < 0.01, JSON.stringify(ext));

// ---------- ③ 印刷チェック ----------
await page.click('[data-cmd="printcheck"]');
await idle();
check("印刷チェックのパネルが開く", await page.locator(".print-pane").isVisible());
const pc = async () =>
  ev(() => {
    const r = window.__app.printTool.result;
    return {
      over: r.overhangArea,
      thin: r.thinFound,
      holes: r.smallHoles,
      bed: r.bedArea,
      cls: [...document.querySelectorAll(".pc-item")].map((e) => `${e.dataset.pc}:${e.classList.contains("warn") ? "warn" : "ok"}`).join(" "),
    };
  });
const r0 = await pc();
check("立てたブラケット：オーバーハングなし・床にしっかり乗る", r0.over < 1 && r0.cls.includes("overhang:ok") && r0.cls.includes("bed:ok"), JSON.stringify(r0));
check("ふつうの条件では、薄い壁・小さい穴なし", !r0.thin && r0.holes === 0);
await shot("v079-printcheck");
// 条件を変える：壁 9 mm（板は 8 mm）、穴 10 mm（穴は ⌀8）
for (const [k, v] of [["pc-wall", "9"], ["pc-hole", "10"]]) {
  const inp = page.locator(`[data-field="${k}"] input`);
  await inp.fill(v);
  await inp.press("Enter");
  await wait(400);
}
const r1 = await pc();
check("壁の厚さ 9 mm で調べると、8 mm の板が薄い壁になる", r1.thin && r1.cls.includes("wall:warn"), JSON.stringify(r1));
check("穴の直径 10 mm で調べると、⌀8 の穴が 2 つ見つかる", r1.holes === 2 && r1.cls.includes("hole:warn"));
check("色の重ね表示が出る", await ev(() => window.__app.vp.printGroup.children.length >= 2));
await page.click('[data-cmd="close-printcheck"]');
await wait(300);
check("閉じると色の重ね表示が消える", await ev(() => window.__app.vp.printGroup.children.length === 0));

// ---------- ② 移動・コピー ----------
const vol0 = await ev(() => window.__app.volume);
await page.click('[data-cmd="move"]');
await wait(500);
const setField = async (k, v) => {
  const inp = page.locator(`[data-field="${k}"] input`);
  await inp.fill(String(v));
  await inp.press("Tab"); // Enter は「OK」になるので、Tab で次の欄へ
  await wait(300);
};
await page.getByRole("button", { name: "裏返す" }).click();
await idle();
await page.click(".prop-actions .btn.filled");
await idle();
const b1 = await ev(() => window.__app.vp.modelBounds());
const last = await ev(() => {
  const f = window.__store.doc.features.at(-1);
  return { type: f.type, rot: f.rotate, floor: f.toFloor, ok: window.__app.lastStatus.get(f.id)?.ok };
});
check("「裏返す」で移動のフィーチャーができる", last.type === "move" && last.rot[0] === 180 && last.floor && last.ok, JSON.stringify(last));
check("裏返して床に置く（Y 0〜48 のまま）", Math.abs(b1.min[1]) < 0.01 && Math.abs(b1.max[1] - 48) < 0.01, JSON.stringify(b1));
// 裏返したので、板の下（もとの上面）がオーバーハングになる
await page.click('[data-cmd="printcheck"]');
await idle();
const r2 = await pc();
check("裏返すと、印刷チェックでオーバーハングが見つかる", r2.over > 100 && r2.cls.includes("overhang:warn"), JSON.stringify(r2));
await page.click('[data-cmd="close-printcheck"]');
await wait(300);
// コピー：X に 100 mm ずらして 2 個
await page.click('[data-cmd="move"]');
await wait(500);
await setField("translateX", 100);
await page.locator(".switch-row", { hasText: "コピーを作る" }).click();
await wait(300);
await setField("count", 2);
await idle();
await page.click(".prop-actions .btn.filled");
await idle();
const vol1 = await ev(() => window.__app.volume);
const b2 = await ev(() => window.__app.vp.modelBounds());
check("コピー 2 個で体積が 3 倍", Math.abs(vol1 / vol0 - 3) < 0.01, `${vol0} → ${vol1}`);
check("X に 200 mm 広がる", Math.abs(b2.max[0] - b1.max[0] - 200) < 0.01, JSON.stringify(b2));
await shot("v079-move");
await page.keyboard.press("Control+z");
await page.keyboard.press("Control+z");
await idle();

// ---------- ⑤ スケッチの延長 ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
const sk = (x, y) => ev(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(200);
};
// 横の線（-60, 70）→（-20, 70）と、縦の線（10, 50）→（10, 90）
await page.keyboard.press("l");
await clickSk(-60, 70);
await clickSk(-20, 70);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("l");
await clickSk(10, 50);
await clickSk(10, 90);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await wait(200);
await page.click('[data-tool="extend"]');
await clickSk(-23, 70);
await idle();
const ext1 = await ev(() => {
  const s = window.__app.editor.sk;
  const lines = s.entities.filter((e) => e.type === "line");
  const P = (id) => s.points.find((p) => p.id === id);
  const h = lines.find((l) => Math.abs(P(l.p1).y - P(l.p2).y) < 1e-6);
  return { x1: P(h.p1).x, x2: P(h.p2).x, onLine: s.constraints.some((c) => c.type === "pointOnLine") };
});
check("延長：横の線の右端が、縦の線（x = 10）まで伸びる", Math.abs(Math.max(ext1.x1, ext1.x2) - 10) < 1e-3 && ext1.onLine, JSON.stringify(ext1));
await shot("v079-extend");
// 伸ばした先に何もない
await clickSk(10, 88);
await wait(300);
check("ぶつかるものがないときは知らせる", await page.locator(".snackbar.warn", { hasText: "ぶつかる" }).isVisible());
await page.keyboard.press("Control+z");
await idle();
check(
  "Ctrl+Z で延長を戻せる",
  await ev(() => {
    const s = window.__app.editor.sk;
    const P = (id) => s.points.find((p) => p.id === id);
    return s.entities.filter((e) => e.type === "line").some((l) => Math.abs(Math.max(P(l.p1).x, P(l.p2).x) + 20) < 1e-3);
  }),
);

check("エラーなし", errors.length === 0, errors.join("\n"));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
