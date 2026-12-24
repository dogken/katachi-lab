// v0.3：リボンのタブ・スケッチのミラー／パターン・変数と式・断面表示・日本語の文字・アセンブリの計測
import { chromium } from "@playwright/test";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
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
const clickSk = async (x, y, opts) => { const [px, py] = await sk(x, y); await page.mouse.click(px, py, opts); await wait(150); };
const visible = (sel) => page.locator(sel).first().isVisible();
const tab = async (label) => { await page.locator(".ribbon-tab", { hasText: label }).click(); await wait(200); };
const edSk = () => page.evaluate(() => window.__app.editor.sk);
const circles = async () => (await edSk()).entities.filter((e) => e.type === "circle").map((e) => { const s = window; return e; });
const circleCenters = () =>
  page.evaluate(() => {
    const s = window.__app.editor.sk;
    const P = new Map(s.points.map((p) => [p.id, p]));
    return s.entities.filter((e) => e.type === "circle").map((e) => [+P.get(e.c).x.toFixed(3), +P.get(e.c).y.toFixed(3), +e.r.toFixed(3)]);
  });
const solveStatus = () => page.evaluate(() => window.__app.editor.result?.status);

await page.goto(url);
// v0.7.3 からの画面下のタイムラインを隠す（3D 画面の大きさ＝拡大率に頼ったクリック位置を、前と同じにするため）
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); localStorage.setItem("katachi-prefs", JSON.stringify({ display: { timeline: false } })); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);

// ---------- リボンのタブ ----------
const tabs = await page.locator(".ribbon-tab").allTextContents();
check("パーツのタブ：フィーチャー／参照・変数／検査／図面・組立／自動化／表示", tabs.join("|") === "フィーチャー|参照・変数|検査|図面・組立|自動化|表示", tabs.join("|"));
check("最初は「フィーチャー」タブ：押し出しが見えて、計測は隠れている", (await visible('[data-cmd="extrude"]')) && !(await visible('[data-cmd="measure"]')));
await tab("検査");
check("「検査」タブを開くと計測・質量特性・断面表示が見える", (await visible('[data-cmd="measure"]')) && (await visible('[data-cmd="section"]')) && !(await visible('[data-cmd="extrude"]')));
await page.screenshot({ path: "screenshots/v03-01-tabs.png", clip: { x: 0, y: 0, width: 1440, height: 160 } });
await tab("フィーチャー");

// ---------- 変数を先に作る ----------
await tab("参照・変数");
await page.click('[data-cmd="equations"]');
await wait(300);
await page.click('[data-eq-add="var"]');
await page.locator('[data-var="0"]').fill("幅");
await page.locator('[data-var="0"]').dispatchEvent("change");
await page.locator('[data-var-expr="0"]').fill("30*2");
await page.locator('[data-var-expr="0"]').dispatchEvent("change");
await wait(200);
check("変数の値がその場で計算される（30*2 = 60）", (await page.locator(".eq-val").first().innerText()) === "60");
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(500);
check("変数がドキュメントに保存される", await page.evaluate(() => JSON.stringify(window.__store.doc.variables) === JSON.stringify([{ name: "幅", expr: "30*2" }])));
check("ツリーに「変数と式」が出る", await visible('[data-tree="equations"]'));

// ---------- スケッチ：四角・中心線・円 ----------
await tab("フィーチャー");
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
const stabs = await page.locator(".ribbon-tab").allTextContents();
check("スケッチのタブ：作図／編集／表示", stabs.join("|") === "作図|編集|表示", stabs.join("|"));
check("「スケッチ終了」はどのタブでも見える（左端に固定）", await visible('[data-cmd="finish-sketch"]'));
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(40, 25);
await page.keyboard.press("Escape");
// 下の辺に寸法「幅」（変数を使った式）
await page.keyboard.press("d");
await clickSk(20, 0);
const [dx, dy] = await sk(20, -8);
await page.mouse.click(dx, dy);
await wait(300);
await page.keyboard.type("幅");
await page.keyboard.press("Enter");
await wait(600);
const bottomLen = () =>
  page.evaluate(() => {
    const s = window.__app.editor.sk;
    const P = new Map(s.points.map((p) => [p.id, p]));
    const xs = s.points.filter((p) => p.id !== "o").map((p) => p.x);
    return Math.max(...xs) - Math.min(...xs);
  });
check("寸法に変数「幅」を入れると 60 になる", Math.abs((await bottomLen()) - 60) < 1e-3, String(await bottomLen()));
check("寸法の式がドキュメントに記録される", await page.evaluate(() => Object.values(window.__store.doc.equations ?? {}).includes("幅")));
check("式で決まる寸法には Σ が付く", (await page.locator(".sk-dim.driven").first().innerText()).startsWith("Σ"));
await page.keyboard.press("Escape");

// 中心線（x = 55 の縦線）と円
await page.click('[data-tool="centerline"]');
await clickSk(55, -10);
await clickSk(55, 40);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("c");
await clickSk(47, 10);
await clickSk(50, 10);
await page.keyboard.press("Escape");
await wait(200);
check("円が 1 つ", (await circleCenters()).length === 1, JSON.stringify(await circleCenters()));

// ---------- ミラー ----------
await page.keyboard.press("Escape");
await clickSk(44, 10); // 円を選ぶ
await tab("編集");
check("「編集」タブに ミラー・直線パターン・円形パターン", (await visible('[data-tool="skmirror"]')) && (await visible('[data-tool="sklinpat"]')) && (await visible('[data-tool="skcircpat"]')));
await page.click('[data-tool="skmirror"]');
await wait(200);
check("先に選んだ要素があれば、すぐ「軸を選ぶ」段階になる", (await page.evaluate(() => window.__app.editor.step)) === 1);
await clickSk(55, 30); // 中心線
await wait(400);
let cc = await circleCenters();
check("ミラーで中心線の反対側（x = 63）に円ができる", cc.length === 2 && cc.some(([x, y, r]) => Math.abs(x - 63) < 1e-3 && Math.abs(y - 10) < 1e-3 && Math.abs(r - 3) < 1e-3), JSON.stringify(cc));
check("対応する点に「対称」拘束が付く", await page.evaluate(() => window.__app.editor.sk.constraints.some((c) => c.type === "symmetric")));
check("ミラー後も過剰定義にならない", (await solveStatus()) !== "over", await solveStatus());
// 元の円を動かすと、ミラーした円もついてくる（対称拘束が効いている）
await page.click('[data-tool="select"]');
{
  const [ax, ay] = await sk(47, 10);
  const [bx, by] = await sk(43, 16);
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move((ax + bx) / 2, (ay + by) / 2, { steps: 4 });
  await page.mouse.move(bx, by, { steps: 4 });
  await page.mouse.up();
  await wait(400);
}
cc = await circleCenters();
{
  // 中心線は拘束していないので、ソルバーが少し動かすこともある → いまの中心線の位置で対称かを確かめる
  const axX = await page.evaluate(() => {
    const s = window.__app.editor.sk;
    const P = new Map(s.points.map((p) => [p.id, p]));
    const l = s.entities.find((e) => e.type === "line" && e.construction);
    return (P.get(l.p1).x + P.get(l.p2).x) / 2;
  });
  check("元の円を動かすと、ミラーした円も対称に動く", cc.length === 2 && Math.abs(cc[0][0] + cc[1][0] - 2 * axX) < 1e-2 && Math.abs(cc[0][1] - cc[1][1]) < 1e-2 && Math.abs(cc[0][0] - 43) < 0.5, `${JSON.stringify(cc)} 軸 x=${axX.toFixed(3)}`);
}
await page.keyboard.press("Control+z");
await wait(400);

// ---------- 直線パターン ----------
await page.keyboard.press("Escape");
await page.click('[data-tool="sklinpat"]');
await wait(200);
await clickSk(44, 10); // 円を選ぶ（ツールの中で選ぶ）
check("パターンの要素を選べる", (await page.evaluate(() => window.__app.editor.selection.size)) === 1);
await page.keyboard.press("Enter");
await wait(300);
check("Enter で個数・間隔・向きの入力欄が出る", await visible(".form-input"));
await page.locator('.form-input input[data-key="count"]').fill("3");
await page.locator('.form-input input[data-key="spacing"]').fill("12");
await page.locator('.form-input input[data-key="angle"]').fill("90");
await page.locator('.form-input input[data-key="angle"]').dispatchEvent("input");
await wait(200);
await page.screenshot({ path: "screenshots/v03-02-linpat-preview.png" });
await page.locator('.form-input input[data-key="angle"]').press("Enter");
await wait(500);
cc = await circleCenters();
check("直線パターン：上向きに 12mm 間隔で 2 個増える（合計 4 個）", cc.length === 4 && cc.some(([x, y]) => Math.abs(x - 47) < 1e-3 && Math.abs(y - 22) < 1e-3) && cc.some(([x, y]) => Math.abs(x - 47) < 1e-3 && Math.abs(y - 34) < 1e-3), JSON.stringify(cc));
check("パターンの円は元と「等しい値」でつながる", await page.evaluate(() => window.__app.editor.sk.constraints.filter((c) => c.type === "equal").length >= 3));

// ---------- 円形パターン（原点のまわりに 4 個） ----------
await page.click('[data-tool="select"]');
await clickSk(44, 10);
await page.click('[data-tool="skcircpat"]');
await wait(200);
check("円形パターン：先に選んだ要素で中心を選ぶ段階へ", (await page.evaluate(() => window.__app.editor.step)) === 1);
await clickSk(0, 0); // 原点
await wait(200);
await page.locator('.form-input input[data-key="count"]').fill("4");
await page.locator('.form-input input[data-key="total"]').fill("360");
await page.locator('.form-input input[data-key="total"]').press("Enter");
await wait(500);
cc = await circleCenters();
check("円形パターン：原点のまわりに 90° ずつ 3 個増える（合計 7 個）", cc.length === 7 && cc.some(([x, y]) => Math.abs(x + 10) < 1e-3 && Math.abs(y - 47) < 1e-3), JSON.stringify(cc));
check("パターン後も過剰定義にならない", (await solveStatus()) !== "over", await solveStatus());
await page.screenshot({ path: "screenshots/v03-03-sketch-copies.png" });

// ---------- 変数を変えると寸法が変わる ----------
await page.click('[data-cmd="finish-sketch"]');
await wait(1500);
await page.locator('[data-tree="equations"]').click();
await wait(300);
await page.locator('[data-var-expr="0"]').fill("80");
await page.locator('[data-var-expr="0"]').dispatchEvent("change");
await wait(200);
await page.screenshot({ path: "screenshots/v03-04-equations.png" });
await page.locator(".dialog .btn.filled", { hasText: "OK" }).click();
await wait(800);
const width = await page.evaluate(() => {
  const s = window.__store.sketches()[0].sketch;
  const xs = s.points.filter((p) => p.id !== "o" && Math.abs(p.y) < 1e-6 || Math.abs(p.y - 25) < 1e-6).map((p) => p.x);
  const P = new Map(s.points.map((p) => [p.id, p]));
  const l = s.entities.find((e) => e.type === "line" && !e.construction && Math.abs(P.get(e.p1).y) < 1e-6 && Math.abs(P.get(e.p2).y) < 1e-6);
  return Math.abs(P.get(l.p1).x - P.get(l.p2).x);
});
check("変数「幅」を 80 にすると、寸法も 80 になる", Math.abs(width - 80) < 1e-3, String(width));
await page.keyboard.press("Control+z");
await wait(500);
check("Undo 1 回で変数が 60 の式に戻る", await page.evaluate(() => window.__store.doc.variables[0].expr === "30*2"));
// 式のエラー表示
await page.locator('[data-tree="equations"]').click();
await wait(300);
await page.locator('[data-var-expr="0"]').fill("高さ*2");
await page.locator('[data-var-expr="0"]').dispatchEvent("change");
await wait(200);
check("存在しない変数を使うとエラーを表示", (await page.locator(".eq-err").first().innerText()).includes("高さ"));
await page.locator(".dialog .btn", { hasText: "キャンセル" }).click();
await wait(300);

// ---------- 押し出して断面表示 ----------
await tab("フィーチャー");
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.click(".prop .btn.filled");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await tab("検査");
await page.click('[data-cmd="section"]');
await wait(500);
const sec = () => page.evaluate(() => window.__app.vp.section);
let s = await sec();
check("断面表示：正面（Z 方向）で切る", s && Math.abs(s.normal[2] - 1) < 1e-9, JSON.stringify(s));
await page.screenshot({ path: "screenshots/v03-05-section-front.png" });
await page.locator('[data-panel="section"] .segmented button', { hasText: "右側面" }).click();
await wait(300);
s = await sec();
check("右側面に切り替え（X 方向）", s && Math.abs(s.normal[0] - 1) < 1e-9);
await page.locator('[data-sec="offset"]').fill("20");
await page.locator('[data-sec="offset"]').press("Enter");
await wait(300);
s = await sec();
check("位置を 20 に", s && Math.abs(s.offset - 20) < 1e-9);
check("切った手前（x > 20）は選べない", await page.evaluate(() => !window.__app.vp.kept([30, 10, 5]) && window.__app.vp.kept([10, 10, 5])));
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(400);
await page.screenshot({ path: "screenshots/v03-06-section-right.png" });
await page.click('[data-cmd="close-section"]');
await wait(300);
check("閉じると断面表示が消える", (await sec()) === null);

// ---------- 日本語の文字 ----------
await tab("フィーチャー");
await page.locator(".tree-item.ref", { hasText: "平面（上）" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.click('[data-tool="text"]');
await clickSk(0, 40);
await wait(200);
await page.locator(".text-input .tx").fill("日本ロボ2");
await page.locator(".text-input .sz").fill("8");
await page.locator(".text-input .tx").press("Enter");
await page.waitForFunction(() => window.__app.editor.sk.entities.some((e) => e.type === "text"), null, { timeout: 30000 }).catch(() => {});
const txt = await page.evaluate(() => window.__app.editor.sk.entities.find((e) => e.type === "text"));
check("日本語の文字を作れる（「日本ロボ2」）", !!txt && txt.text === "日本ロボ2" && txt.contours.length >= 10, txt ? `輪郭 ${txt.contours.length}` : "なし");
await page.screenshot({ path: "screenshots/v03-07-japanese-text.png" });
await page.click('[data-cmd="finish-sketch"]');
await wait(1200);
await page.locator(".tree-item", { hasText: "スケッチ2" }).click();
// 押し出しを開くとプレビューで体積が変わることがあるので、開く前に測る
const v0 = await page.evaluate(() => window.__app.volume);
await page.click('[data-cmd="extrude"]');
await wait(800);
await page.click(".prop .btn.filled");
await page.waitForFunction((v) => Math.abs((window.__app.volume ?? 0) - v) > 1, v0, { timeout: 30000 }).catch(() => {});
const st = await page.evaluate(() => [...window.__app.lastStatus.values()].every((x) => x.ok));
check("日本語の文字を押し出せる（エラーなし・体積が増える）", st && (await page.evaluate(() => window.__app.volume)) > v0, `${v0} → ${await page.evaluate(() => window.__app.volume)}`);
await page.screenshot({ path: "screenshots/v03-08-japanese-extrude.png" });

// ---------- アセンブリの計測 ----------
await tab("図面・組立");
await page.click('[data-cmd="assembly"]');
await wait(2500);
const atabs = await page.locator(".ribbon-tab").allTextContents();
check("アセンブリのタブ：組立／検査・モーション／ファイル／表示", atabs.join("|") === "組立|検査・モーション|ファイル|表示", atabs.join("|"));
const insertSample = async (label) => {
  await page.click('[data-cmd="insert-sample"]');
  await wait(300);
  await page.locator(".menu button", { hasText: label }).click();
  await wait(2500);
};
await insertSample("取り付けブラケット");
await insertSample("取り付けブラケット");
// 2 つ目を X 方向に 100 動かす
await page.evaluate(() => {
  const ws = window.__app.asm;
  ws.selected = ws.asm.components[1].id;
  ws.move([100, 0, 0]);
});
await wait(1500);
await tab("検査・モーション");
check("アセンブリの「検査」タブに計測と断面表示", (await visible('[data-cmd="measure"]')) && (await visible('[data-cmd="section"]')));
await page.click('[data-cmd="measure"]');
await wait(300);
const pickFace = (idx) =>
  page.evaluate((idx) => {
    const ws = window.__app.asm;
    const c = ws.asm.components[idx];
    const faces = ws.meshCache.get(JSON.stringify(c.part)).faces;
    const f = faces.find((f) => f.normal && Math.abs(f.normal[0] - 1) < 1e-6);
    window.__app.measureTool.add({ kind: "face", face: f, comp: c.id, point: f.center });
    return !!f;
  }, idx);
await pickFace(0);
await wait(1500);
await pickFace(1);
await page.waitForSelector('[data-measure="result"]', { timeout: 30000 });
await wait(500);
const res = await page.locator('[data-measure="result"]').innerText();
const gap = await page.evaluate(() => {
  const [a, b] = window.__app.asm.asm.components;
  return Math.abs(b.pos[0] - a.pos[0]);
});
const gm = /面の間隔（平行）\s*([\d,.]+)/.exec(res);
check("2 つの部品の同じ面（+X 向き）の間隔 ＝ 部品の位置の差", !!gm && Math.abs(Number(gm[1].replace(/,/g, "")) - gap) < 1e-3 && gap >= 100, `${res.replace(/\s+/g, " ")}（位置の差 ${gap}）`);
await page.screenshot({ path: "screenshots/v03-09-asm-measure.png" });
await page.keyboard.press("Escape");
await wait(300);
check("Esc で計測を閉じると、部品を選ぶモードに戻る", await page.evaluate(() => !window.__app.measureTool && window.__app.vp.pickable.has("face")));
// アセンブリでも断面表示
await page.click('[data-cmd="section"]');
await wait(500);
check("アセンブリでも断面表示ができる", !!(await sec()));
await page.screenshot({ path: "screenshots/v03-10-asm-section.png" });
await page.click('[data-cmd="close-section"]');

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
