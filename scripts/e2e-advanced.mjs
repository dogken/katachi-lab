// 追加機能（パターン・ミラー・ロフト・スイープ・トリム・計測・図面・面フィレット）の E2E テスト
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
const shot = (n) => page.screenshot({ path: `screenshots/${n}.png` });
const wait = (ms) => page.waitForTimeout(ms);
const vol = () => page.evaluate(() => window.__app.volume ?? 0);
const bad = () => page.evaluate(() => [...window.__app.lastStatus.values()].filter((s) => !s.ok));
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(120);
};
const clickWorld = async (p) => {
  const [x, y] = await page.evaluate((p) => window.__app.vp.worldToScreen(p), p);
  await page.mouse.move(x, y, { steps: 3 });
  await wait(80);
  await page.mouse.click(x, y);
  await wait(200);
};
const ok = async () => {
  await page.click(".prop .btn.filled");
  await wait(1800);
};
/** テスト用のドキュメントを読み込む（スケッチは ops 関数で作る） */
const loadDoc = async (fn) => {
  await page.evaluate(fn);
  await wait(1800);
};

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(800);

// ---------- 直線パターン：取り付け穴を -X 方向に 2 個 ----------
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
const v0 = await vol();
await page.locator(".tree-item", { hasText: "取り付け穴" }).click();
await page.click('[data-cmd="linpattern"]');
await wait(600);
const seeds = await page.evaluate(() => window.__app.cmd?.draft.seeds);
check("ツリーで選んだ穴がシードになる", JSON.stringify(seeds) === '["e3"]', JSON.stringify(seeds));
await page.locator(".prop .switch-row", { hasText: "方向1を反転" }).click();
await page.locator('.prop input[aria-label="間隔1"]').fill("15");
await page.locator('.prop input[aria-label="個数1（元を含む）"]').fill("2");
await wait(1800);
await shot("30-linpattern");
await ok();
const v1 = await vol();
const hole2 = 2 * Math.PI * 16 * 8;
check("直線パターンで穴が2つ増える", Math.abs(v0 - v1 - hole2) < 1 && (await bad()).length === 0, `Δ=${(v0 - v1).toFixed(1)} 期待=${hole2.toFixed(1)}`);

// ---------- ミラー：壁を右側面でミラー ----------
await page.locator(".tree-item", { hasText: "壁の押し出し" }).click();
await page.click('[data-cmd="mirror"]');
await wait(1800);
await ok();
const v2 = await vol();
check("ミラーで壁が反対側にできる", v2 - v1 > 15000 && v2 - v1 < 16300 && (await bad()).length === 0, `Δ=${(v2 - v1).toFixed(1)}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(500);
await shot("31-mirror");

// ---------- 面を選んでフィレット ----------
await page.click('[data-cmd="fillet"]');
await wait(500);
await clickWorld([-36, 48, 10]); // 左の壁の上面
const fsel = await page.evaluate(() => ({ e: window.__app.cmd?.draft.edges.length, f: window.__app.cmd?.draft.faces?.length }));
check("面をクリックで選択", fsel.f === 1 && fsel.e === 0, JSON.stringify(fsel));
await page.locator('.prop input[aria-label="半径"]').fill("1");
await wait(1800);
await ok();
check("面フィレット成功", (await bad()).length === 0 && (await vol()) < v2, `vol=${(await vol()).toFixed(1)}`);

// ---------- 計測 ----------
await page.click('[data-cmd="measure"]');
await wait(300);
await clickWorld([10, 8, 0]); // プレート上面
await wait(1200);
const m1 = await page.locator('[data-measure="result"]').innerText();
check("計測：面積を表示", m1.includes("面積"), m1.replace(/\s+/g, " "));
await clickWorld([10, 0.001, 18]); // プレート側面…ではなく下面を測りたいので回転は不要：下面の代わりに壁の内側
await wait(1200);
const m2 = await page.locator('[data-measure="result"]').innerText().catch(() => "");
check("計測：2要素で最短距離", m2.includes("最短距離"), m2.replace(/\s+/g, " "));
await shot("32-measure");
await page.keyboard.press("Escape");
await wait(200);
check("Esc で計測を閉じる", (await page.locator('[data-cmd="close-measure"]').count()) === 0);

// ---------- 図面 ----------
await page.click('[data-cmd="drawing"]');
await page.waitForSelector(".drawing-overlay svg", { timeout: 20000 });
await wait(500);
const paths = await page.locator(".drawing-overlay svg path").count();
const texts = await page.locator(".drawing-overlay svg text").allTextContents();
check("図面：ビューの線が描かれる", paths > 10, `paths=${paths}`);
check("図面：ビュー名・表題欄・第三角法", ["正面図", "平面図", "右側面図", "等角図", "第三角法", "取り付けブラケット"].every((t) => texts.some((x) => x.includes(t))), texts.slice(0, 12).join(","));
await shot("33-drawing");
await page.keyboard.press("Escape");
await wait(300);

// ---------- 円形パターン：円板の穴を中心穴の円エッジを軸に 6 個 ----------
await loadDoc(() => {
  const S = window.__store;
  const mkSk = (pts, ents) => ({ points: [{ id: "o", x: 0, y: 0 }, ...pts], entities: ents, constraints: [] });
  const XZ = { label: "平面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] };
  S.load({
    version: 1,
    name: "円板",
    features: [
      { id: "s1", type: "sketch", name: "円板スケッチ", plane: XZ, sketch: mkSk([], [{ id: "c1", type: "circle", c: "o", r: 40 }, { id: "c2", type: "circle", c: "o", r: 5 }]) },
      { id: "e1", type: "extrude", name: "円板", sketchId: "s1", distance: 4, direction: "normal", op: "new" },
      { id: "s2", type: "sketch", name: "穴スケッチ", plane: XZ, sketch: mkSk([{ id: "h", x: 25, y: 0 }], [{ id: "c3", type: "circle", c: "h", r: 3 }]) },
      { id: "e2", type: "extrude", name: "穴", sketchId: "s2", distance: 4, direction: "normal", op: "cut", through: true },
    ],
  });
  window.__app.fitAfterBuild = true;
});
const vd = await vol();
await page.locator(".tree-item[data-feature=\"e2\"]").click();
await page.click('[data-cmd="circpattern"]');
await wait(500);
await page.locator(".prop .segmented button", { hasText: "エッジ" }).click();
await wait(200);
await clickWorld([5, 4, 0]); // 中心穴の上側の円エッジ
const axis = await page.evaluate(() => window.__app.cmd?.draft.axis);
check("円形エッジを軸に指定", axis?.kind === "edge", JSON.stringify(axis));
await wait(1800);
await shot("34-circpattern");
await ok();
const hole6 = 5 * Math.PI * 9 * 4;
check("円形パターンで穴が6個", Math.abs(vd - (await vol()) - hole6) < 1 && (await bad()).length === 0, `Δ=${(vd - (await vol())).toFixed(1)} 期待=${hole6.toFixed(1)} ${JSON.stringify(await bad())}`);

// ---------- ロフト ----------
await loadDoc(() => {
  const S = window.__store;
  S.load({
    version: 1,
    name: "ロフト",
    features: [
      {
        id: "s1", type: "sketch", name: "下の断面", plane: { label: "平面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] },
        sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: -15, y: -15 }, { id: "b", x: 15, y: -15 }, { id: "c", x: 15, y: 15 }, { id: "d", x: -15, y: 15 }], entities: [{ id: "l1", type: "line", p1: "a", p2: "b" }, { id: "l2", type: "line", p1: "b", p2: "c" }, { id: "l3", type: "line", p1: "c", p2: "d" }, { id: "l4", type: "line", p1: "d", p2: "a" }], constraints: [] },
      },
      { id: "s2", type: "sketch", name: "上の断面", plane: { label: "高さ40", origin: [0, 40, 0], xDir: [1, 0, 0], normal: [0, 1, 0] }, sketch: { points: [{ id: "o", x: 0, y: 0 }], entities: [{ id: "c", type: "circle", c: "o", r: 8 }], constraints: [] } },
    ],
  });
  window.__app.fitAfterBuild = true;
});
await page.click('[data-cmd="loft"]');
await wait(1800);
await shot("35-loft");
await ok();
const vl = await vol();
check("ロフト（四角→丸）", vl > Math.PI * 64 * 40 && vl < 900 * 40 && (await bad()).length === 0, `vol=${vl.toFixed(1)} ${JSON.stringify(await bad())}`);

// ---------- スイープ ----------
await loadDoc(() => {
  const S = window.__store;
  S.load({
    version: 1,
    name: "スイープ",
    features: [
      {
        id: "p", type: "sketch", name: "パス", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] },
        sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: 40, y: 0 }, { id: "c", x: 40, y: 20 }, { id: "b", x: 60, y: 20 }], entities: [{ id: "l1", type: "line", p1: "o", p2: "a" }, { id: "ar", type: "arc", c: "c", p1: "a", p2: "b" }], constraints: [] },
      },
      { id: "c", type: "sketch", name: "断面", plane: { label: "右側面", origin: [0, 0, 0], xDir: [0, 0, -1], normal: [1, 0, 0] }, sketch: { points: [{ id: "o", x: 0, y: 0 }], entities: [{ id: "ci", type: "circle", c: "o", r: 4 }], constraints: [] } },
    ],
  });
  window.__app.fitAfterBuild = true;
});
await page.click('[data-cmd="sweep"]');
await wait(500);
const sw = await page.evaluate(() => ({ prof: window.__app.cmd?.draft.profileId, path: window.__app.cmd?.draft.pathId }));
check("スイープ：断面とパスの初期値", sw.prof === "c" && sw.path === "p", JSON.stringify(sw));
await wait(1800);
await ok();
const vs = await vol();
const approxS = Math.PI * 16 * (40 + (Math.PI / 2) * 20);
check("スイープ（直線＋円弧のパイプ）", Math.abs(vs - approxS) < approxS * 0.05 && (await bad()).length === 0, `vol=${vs.toFixed(1)} 約${approxS.toFixed(1)} ${JSON.stringify(await bad())}`);
await shot("36-sweep");

// ---------- トリム ----------
await page.click('[data-cmd="file"]');
await page.locator(".menu button", { hasText: "新規パーツ" }).click(); // v0.7.8 から確認なしで新しいタブ
await wait(800);
await page.locator(".tree-item.ref", { hasText: "正面" }).dblclick();
await wait(1000);
await page.keyboard.press("r");
await clickSk(0, 0);
await clickSk(30, 20);
await page.keyboard.press("l");
await clickSk(15, -8);
await clickSk(15, 28);
await page.keyboard.press("Escape");
await page.keyboard.press("t");
await clickSk(15, -4); // 矩形の下にはみ出した部分
await clickSk(15, 24); // 上にはみ出した部分
const segs = await page.evaluate(() => {
  const e = window.__app.editor;
  const P = new Map(e.sk.points.map((p) => [p.id, p]));
  const v = e.sk.entities.find((x) => x.type === "line" && Math.abs(P.get(x.p1).x - 15) < 1e-4 && Math.abs(P.get(x.p2).x - 15) < 1e-4);
  return v ? [P.get(v.p1).y, P.get(v.p2).y].sort((a, b) => a - b) : null;
});
check("トリム：はみ出しを切って 0〜20 の線に", !!segs && Math.abs(segs[0]) < 1e-3 && Math.abs(segs[1] - 20) < 1e-3, JSON.stringify(segs));
await shot("37-trim");
await page.keyboard.press("Control+Enter");
await wait(800);
await page.click('[data-cmd="extrude"]');
await wait(1500);
await ok();
check("トリム後のスケッチ（2つの領域）を押し出し", Math.abs((await vol()) - 30 * 20 * 10) < 1, `vol=${(await vol()).toFixed(1)}`);

// ---------- 新しいチュートリアルが一覧にある ----------
await page.locator(".learn .tab", { hasText: "チュートリアル" }).click();
await wait(200);
const tuts = await page.locator(".tut-card h4").allTextContents();
check("チュートリアル一覧", tuts.length >= 6, tuts.join(" / "));

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
