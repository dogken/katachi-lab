// v0.6：コマンド検索（Ctrl+K）・履歴の再生・3D 画面上のつまみ・ほかを選択・マウス操作の型と画面の拡大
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
const vol = () => page.evaluate(() => window.__app.volume ?? 0);
const loadDoc = (features, name = "テスト") => page.evaluate(([features, name]) => window.__store.load({ version: 1, name, features }), [features, name]);
const plane = { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const box = (w, h, t) => [
  { id: "s1", type: "sketch", name: "スケッチ1", plane, sketch: { points: [{ id: "o", x: 0, y: 0 }, { id: "a", x: w, y: 0 }, { id: "b", x: w, y: h }, { id: "c", x: 0, y: h }], entities: [{ id: "l1", type: "line", p1: "o", p2: "a" }, { id: "l2", type: "line", p1: "a", p2: "b" }, { id: "l3", type: "line", p1: "b", p2: "c" }, { id: "l4", type: "line", p1: "c", p2: "o" }], constraints: [{ id: "k1", type: "distance", refs: ["o", "a"], value: w }] } },
  { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: t, direction: "normal", op: "new" },
];
const palette = async (q) => {
  await page.keyboard.press("Control+k");
  await page.waitForSelector('[data-palette="input"]');
  await page.locator('[data-palette="input"]').fill(q);
  await wait(150);
};
const items = () => page.locator(".palette-item .pl-label").allInnerTexts();

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);
await loadDoc(box(40, 20, 10), "箱");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });

// ---------- コマンド検索 ----------
await palette("ふぃれ");
let got = await items();
check("Ctrl+K で開き、「ふぃれ」でフィレットが先頭に出る", got[0] === "フィレット", got.slice(0, 3).join(" / "));
await page.screenshot({ path: "screenshots/v06-01-palette.png" });
await page.keyboard.press("Escape");
check("Esc で閉じる", (await page.locator(".palette").count()) === 0);
await palette("ボス");
got = await items();
check("SOLIDWORKS の呼び名「ボス」で押し出しが見つかる", got.includes("押し出し"), got.slice(0, 4).join(" / "));
await page.keyboard.press("Escape");
await palette("extrude");
got = await items();
check("英語「extrude」でも見つかる", got.some((x) => x.startsWith("押し出し")), got.slice(0, 4).join(" / "));
await page.keyboard.press("Escape");
// 隠れたタブのコマンド（分割は「フィーチャー」タブ、表示タブを開いておく）
await page.click('.ribbon-tab[data-tab="view"]');
await wait(200);
await palette("分割");
await page.keyboard.press("Enter");
await wait(800);
check("Enter で実行（別のタブのコマンドでも、タブを開いて始まる）", (await page.evaluate(() => window.__app.cmd?.kind)) === "split" && (await page.locator('.ribbon-tab.on').innerText()) === "フィーチャー");
await page.keyboard.press("Escape");
await wait(400);
await palette("押し出し1");
got = await items();
check("フィーチャーの名前で「押し出し1 を編集」が出る", got.includes("押し出し1 を編集"), got.slice(0, 3).join(" / "));
await page.keyboard.press("Escape");
await palette("距離");
got = await items();
const dimIdx = got.findIndex((x) => /距離@押し出し1 = 10 mm/.test(x));
check("寸法が「名前 = 値」で出る", dimIdx >= 0, got.slice(0, 4).join(" / "));
if (dimIdx >= 0) {
  await page.locator(".palette-item").nth(dimIdx).click();
  await page.waitForSelector(".dialog input");
  await page.locator(".dialog input").fill("12");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => Math.abs((window.__app.volume ?? 0) - 9600) < 1, null, { timeout: 30000 }).catch(() => {});
  check("寸法を選んで値を変えると、形が変わる（10 → 12）", Math.abs((await vol()) - 9600) < 1, String(await vol()));
}
await palette("ねじやま");
got = await items();
check("用語も出る（読みがなで「ねじ山」）", got.includes("ねじ山"), got.slice(0, 4).join(" / "));
await page.keyboard.press("Escape");
await palette('{"do":"rename","feature":"押し出し1","name":"本体"}');
await page.keyboard.press("Enter");
await page.waitForFunction(() => window.__store.doc.features.some((f) => f.name === "本体"), null, { timeout: 15000 }).catch(() => {});
check("{ で始めると、スクリプトのコマンドを実行できる", await page.evaluate(() => window.__store.doc.features.some((f) => f.name === "本体")));
await palette("zzzzqqq");
check("見つからないときは案内が出る", (await page.locator(".palette-empty").count()) === 1);
await page.keyboard.press("Escape");
await page.click('[data-cmd="palette"]');
check("上のバーの検索ボタンでも開く", (await page.locator(".palette").count()) === 1);
await page.keyboard.press("Escape");

// ---------- 履歴の再生 ----------
await palette('{"do":"fillet","radius":2,"edges":{"parallel":"Z"}}');
await page.keyboard.press("Enter");
await page.waitForFunction(() => window.__store.doc.features.length === 3, null, { timeout: 10000 });
await wait(1200);
const full = await vol();
const before = await page.evaluate(() => JSON.stringify(window.__store.doc));
const undoLen = await page.evaluate(() => window.__store.undoStack.length);
await page.click('[data-cmd="playback"]');
await page.waitForSelector('[data-playback="bar"]:not([hidden])');
check("再生のバーが出て、1 番目（スケッチ1）から始まる", (await page.locator('[data-pb="count"]').innerText()) === "1 / 3" && (await page.locator('[data-pb="name"]').innerText()) === "スケッチ1");
await page.click('[data-pb="play"]'); // いったん止める
await wait(200);
await page.click('[data-pb="next"]');
await page.waitForFunction(() => document.querySelector('[data-pb="count"]')?.textContent === "2 / 3", null, { timeout: 10000 });
await wait(1200);
check("「1 つ先へ」で押し出しまで（体積 40×20×12）", Math.abs((await vol()) - 9600) < 1 && (await page.locator('[data-pb="name"]').innerText()) === "本体", String(await vol()));
await page.screenshot({ path: "screenshots/v06-02-playback.png" });
await page.keyboard.press("ArrowRight");
await page.waitForFunction(() => document.querySelector('[data-pb="count"]')?.textContent === "3 / 3", null, { timeout: 10000 });
await wait(1200);
check("→ キーで次へ（フィレットまで）", Math.abs((await vol()) - full) < 1, `${await vol()} ${full}`);
await page.locator('[data-pb="slider"]').fill("0");
await page.waitForFunction(() => document.querySelector('[data-pb="count"]')?.textContent === "1 / 3", null, { timeout: 10000 });
check("スライダーで最初に戻せる", true);
// 自動の再生（速い）
await page.locator(".pb-speed-btn", { hasText: "速い" }).click();
await page.click('[data-pb="play"]');
await page.waitForFunction(() => document.querySelector('[data-pb="count"]')?.textContent === "3 / 3", null, { timeout: 15000 }).catch(() => {});
check("再生で最後まで自動で進む", (await page.locator('[data-pb="count"]').innerText()) === "3 / 3");
await page.keyboard.press("Escape");
await wait(1200);
check("Esc で終わると、元に戻る（ロールバックなし・パーツは変わらない）", (await page.locator('[data-playback="bar"]').isHidden()) && (await page.evaluate(() => window.__store.rollback)) === null && (await page.evaluate(() => JSON.stringify(window.__store.doc))) === before && Math.abs((await vol()) - full) < 1);
check("再生しても Undo の履歴は増えない", (await page.evaluate(() => window.__store.undoStack.length)) === undoLen);

// ---------- 3D 画面のつまみ ----------
await loadDoc([box(40, 20, 10)[0]], "つまみ");
await wait(800);
await page.evaluate(() => window.__app.vp.setView("iso"));
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await page.waitForSelector('[data-handle="distance"]', { timeout: 10000 }).catch(() => {});
check("押し出しを始めると、3D 画面に距離のつまみが出る", (await page.locator('[data-handle="distance"]').count()) === 1);
const d0 = await page.evaluate(() => window.__app.cmd.draft.distance);
const drag = async (to) => {
  const g = await page.locator('[data-handle="distance"]').boundingBox();
  const [tx, ty] = await page.evaluate((to) => {
    const hd = window.__app.handles.list[0];
    return window.__app.vp.worldToScreen(hd.base.map((b, k) => b + hd.dir[k] * to));
  }, to);
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(g.x + g.width / 2 + ((tx - g.x - g.width / 2) * i) / 8, g.y + g.height / 2 + ((ty - g.y - g.height / 2) * i) / 8);
  await page.mouse.up();
  await wait(900);
};
await drag(d0 + 15);
const d1 = await page.evaluate(() => window.__app.cmd.draft.distance);
const inp = await page.locator('.prop [data-field="distance"] input').inputValue();
check("つまみをドラッグすると距離が変わり、きりのよい数になる（入力欄も同じ値）", Math.abs(d1 - (d0 + 15)) <= 1 && Number.isInteger(d1) && Number(inp) === d1, `${d0} → ${d1}（欄 ${inp}）`);
check("ドラッグ中の数字の表示", (await page.locator('[data-handle-tag="distance"]').innerText()).includes(`${d1} mm`));
await page.screenshot({ path: "screenshots/v06-03-handle.png" });
await page.locator('.prop .segmented button', { hasText: "対称" }).click();
await wait(400);
await drag(d1 / 2 - 5);
const d2 = await page.evaluate(() => window.__app.cmd.draft.distance);
check("対称のときは、つまみは半分の位置（ドラッグで全体が 2 倍の割合で変わる）", Math.abs(d2 - (d1 - 10)) <= 1, `${d1} → ${d2}`);
await page.click(".prop .btn.filled");
await page.waitForFunction((d) => Math.abs((window.__app.volume ?? 0) - 800 * d) < 1, d2, { timeout: 20000 }).catch(() => {});
check("OK で、ドラッグした距離の押し出しができる", Math.abs((await vol()) - 800 * d2) < 1, String(await vol()));
check("コマンドを終えると、つまみは消える", (await page.locator("[data-handle]").count()) === 0);

// ---------- ほかを選択 ----------
await loadDoc(box(40, 20, 10), "重なり");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.evaluate(() => window.__app.vp.setView("front"));
await wait(600);
{
  // 正面から見た、手前の面の真ん中（x=10, y=10, z=10）
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([10, 10, 10]));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await wait(900);
  await page.mouse.up();
  await page.waitForSelector("[data-other]", { timeout: 5000 }).catch(() => {});
  const rows = await page.locator("[data-other]").allInnerTexts();
  check("長押しで「ほかを選択」の一覧が出る（手前の面と、隠れた奥の面）", rows.length >= 2 && rows[0].includes("平らな面") && rows.some((r) => r.includes("隠れている")), rows.join(" / "));
  check("長押しのあと、クリックとして選ばれていない", (await page.evaluate(() => window.__app.vp.selection.length)) === 0);
  const hiddenIdx = rows.findIndex((r) => r.includes("隠れている") && r.includes("面"));
  await page.locator(`[data-other="${hiddenIdx}"]`).hover();
  await wait(200);
  const hov = await page.evaluate(() => window.__app.vp.hovered?.kind === "face" && window.__app.vp.hovered.face.center[2]);
  check("一覧にマウスを乗せると、そのもの（奥の面 z=0）が光る", hov === 0, String(hov));
  await page.screenshot({ path: "screenshots/v06-04-select-other.png" });
  await page.locator(`[data-other="${hiddenIdx}"]`).click();
  await wait(300);
  const sel = await page.evaluate(() => window.__app.vp.selection.map((p) => p.kind === "face" && p.face.center[2]));
  check("選ぶと、奥の面が選択される", sel.length === 1 && sel[0] === 0, JSON.stringify(sel));
  // コマンドで選んでいる途中の右クリック
  await page.evaluate(() => window.__app.vp.clearSelection());
  await page.click('[data-cmd="shell"]');
  await wait(600);
  await page.mouse.click(x, y, { button: "right" });
  await page.waitForSelector("[data-other]", { timeout: 5000 }).catch(() => {});
  const rows2 = await page.locator("[data-other]").allInnerTexts();
  const hi2 = rows2.findIndex((r) => r.includes("隠れている") && r.includes("面"));
  if (hi2 >= 0) await page.locator(`[data-other="${hi2}"]`).click();
  await wait(500);
  const sf = await page.evaluate(() => window.__app.cmd?.draft.faces?.length ?? 0);
  check("シェルで面を選ぶ途中の右クリックでも一覧が出て、奥の面を選べる", hi2 >= 0 && sf === 1, `${rows2.length} 行, faces ${sf}`);
  await page.keyboard.press("Escape");
  await wait(300);
}

// ---------- マウス操作の型・画面の大きさ ----------
await page.click('[data-cmd="settings"]');
await page.waitForSelector(".settings");
await page.click('[data-nav="fusion"]');
await wait(200);
check("型を Fusion にすると、中ボタン＝移動・右ボタン＝なし", await page.evaluate(() => window.__app.vp.controls.mouseButtons.MIDDLE === 2 && window.__app.vp.controls.mouseButtons.RIGHT == null));
check("設定の画面に、型の操作の説明が出る", (await page.locator("[data-nav-rows]").innerText()).includes("Shift + 中ボタン ドラッグ"));
{ const st = await page.locator('[data-status="nav"]').innerText(); check("下のステータスバーの説明も変わる", st.includes("中:移動"), st); }
await page.click('[data-nav="onshape"]');
await wait(200);
check("Onshape：右ボタン＝回転・中ボタン＝移動", await page.evaluate(() => window.__app.vp.controls.mouseButtons.RIGHT === 0 && window.__app.vp.controls.mouseButtons.MIDDLE === 2));
await page.locator(".settings .switch-row", { hasText: "ホイール" }).click();
await wait(200);
check("ホイールの向きを逆にする設定", await page.evaluate(() => window.__app.vp.wheelInvert === true));
await page.click('[data-scale="1.25"]');
await wait(400);
check("画面の大きさ 125%", (await page.evaluate(() => document.documentElement.style.zoom)) === "1.25");
await page.screenshot({ path: "screenshots/v06-05-settings.png" });
await page.keyboard.press("Escape");
await wait(300);
check("設定は覚えておかれる（読み込み直しても同じ）", await page.evaluate(() => JSON.parse(localStorage.getItem("katachi-prefs")).nav === "onshape"));
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1500);
check("読み込み直しても、型と大きさが同じ", await page.evaluate(() => window.__app.vp.navPreset === "onshape" && document.documentElement.style.zoom === "1.25"));
// 125% でも、クリックした所が選ばれる（座標がずれない）
await loadDoc(box(40, 20, 10), "大きさ");
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.evaluate(() => window.__app.vp.setView("front"));
await wait(600);
{
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([20, 10, 10]));
  const z = await page.evaluate(() => Number(document.documentElement.style.zoom || 1));
  // worldToScreen は CSS の座標。マウスは画面の座標なので、zoom の分だけかける（Chromium の標準の zoom の扱い）
  const pt = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y);
    return el?.tagName;
  }, [x, y]);
  await page.mouse.click(x, y);
  await wait(300);
  const sel = await page.evaluate(() => window.__app.vp.selection.map((p) => p.kind === "face" && p.face.center[2]));
  check("画面の大きさを変えても、クリックした面が正しく選ばれる", sel.length === 1 && sel[0] === 10, `${JSON.stringify(sel)} zoom=${z} el=${pt}`);
}
await page.keyboard.press("Control+0");
await wait(300);
check("Ctrl + 0 で 100% に戻る", (await page.evaluate(() => document.documentElement.style.zoom)) === "");
await page.keyboard.press("Control+=");
await wait(300);
check("Ctrl + ＋ で 1 段大きく（110%）", (await page.evaluate(() => document.documentElement.style.zoom)) === "1.1");
await page.keyboard.press("Control+0");
await page.evaluate(() => localStorage.removeItem("katachi-prefs"));

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
