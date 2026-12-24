// v0.7.7：①ヒントの吹き出しの上でもクリックで描ける（低い画面）②削除で、ほかのフィーチャーがエラーになるときに知らせる
import { chromium } from "@playwright/test";
import { autoReveal } from "./reveal.mjs";
const url = process.env.URL ?? "http://localhost:5173/";
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
// タッチパッドのノート PC のような、低めの画面
const page = await browser.newPage({ viewport: { width: 1280, height: 680 }, locale: "ja-JP" });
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
const sk = (x, y) => page.evaluate(([x, y]) => window.__app.vp.planeToScreen(window.__app.editor.feature.plane, x, y), [x, y]);
const clickSk = async (x, y) => {
  const [px, py] = await sk(x, y);
  await page.mouse.move(px, py, { steps: 3 });
  await page.mouse.click(px, py);
  await wait(150);
};
const feats = () => page.evaluate(() => window.__store.doc.features.map((f) => f.name));

await page.goto(url);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem("welcomed", "1"); });
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(1200);

// ---------- ① 吹き出しの上でクリック ----------
await page.locator(".tree-item.ref", { hasText: "正面" }).click();
await page.click('[data-cmd="sketch"]');
await wait(1200);
await page.keyboard.press("l");
await clickSk(0, 0);
await clickSk(40, 0);
const hb = await page.locator(".vp-hint span").nth(1).boundingBox(); // 吹き出しの文の上
const hx = hb.x + hb.width / 2, hy = hb.y + hb.height / 2;
await page.mouse.move(hx, hy, { steps: 4 });
await wait(150);
check("吹き出しの文にマウスが重なると薄くなる", await page.evaluate(() => document.querySelector(".vp-hint").classList.contains("ghost")));
const n0 = await page.evaluate(() => window.__app.editor.sk.entities.length);
await page.mouse.click(hx, hy);
await wait(300);
const n1 = await page.evaluate(() => window.__app.editor.sk.entities.length);
check("吹き出しの上をクリックしても、線の点が置ける", n1 === n0 + 1, `${n0} → ${n1}`);
await page.screenshot({ path: "screenshots/v077-01-hint-through.png" });
await page.mouse.move(hx, hy + 200, { steps: 3 });
await wait(100);
check("離れると元の濃さに戻る", !(await page.evaluate(() => document.querySelector(".vp-hint").classList.contains("ghost"))));
// つまみ（電球）で動かせる・× は押せる
const g = await page.locator(".vp-hint .hint-grip").boundingBox();
await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
await page.mouse.down();
await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 100, { steps: 6 });
await page.mouse.up();
await wait(200);
const g2 = await page.locator(".vp-hint .hint-grip").boundingBox();
check("電球のつまみをドラッグで動かせる", Math.abs(g2.y - g.y - 100) < 2, `${Math.round(g2.y - g.y)}`);
check("動かしている間に線は増えない", (await page.evaluate(() => window.__app.editor.sk.entities.length)) === n1);
await page.locator(".vp-hint .hint-grip").dblclick();
await wait(200);
await page.click('[data-hint="close"]');
await wait(200);
check("× で閉じられる", !(await page.evaluate(() => document.querySelector(".vp-hint").childNodes.length)));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("Control+Enter");
await wait(600);

// ---------- ② 削除の影響 ----------
const rect = (id, x0, y0, x1, y1) => ({
  points: [{ id: `${id}a`, x: x0, y: y0 }, { id: `${id}b`, x: x1, y: y0 }, { id: `${id}c`, x: x1, y: y1 }, { id: `${id}d`, x: x0, y: y1 }],
  entities: [{ id: `${id}1`, type: "line", p1: `${id}a`, p2: `${id}b` }, { id: `${id}2`, type: "line", p1: `${id}b`, p2: `${id}c` }, { id: `${id}3`, type: "line", p1: `${id}c`, p2: `${id}d` }, { id: `${id}4`, type: "line", p1: `${id}d`, p2: `${id}a` }],
  constraints: [],
});
const load = () =>
  page.evaluate(([a, b]) => window.__store.load({ version: 1, name: "削除のテスト", features: [
    { id: "s1", type: "sketch", name: "スケッチ1", plane: { label: "正面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: a },
    { id: "e1", type: "extrude", name: "押し出し1", sketchId: "s1", distance: 20, direction: "normal", op: "new" },
    { id: "s2", type: "sketch", name: "スケッチ2", plane: { label: "底の面", origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, sketch: b },
    { id: "e2", type: "extrude", name: "押し出しカット1", sketchId: "s2", distance: 5, direction: "normal", op: "cut", through: true },
  ] }), [rect("r", 0, 0, 60, 40), rect("i", 20, 10, 40, 30)]);
await load();
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await wait(500);
check("はじめ：穴のあいた箱（60×40×20 − 20×20×20）", Math.abs((await page.evaluate(() => window.__app.volume)) - (48000 - 400 * 20)) < 1, String(await page.evaluate(() => window.__app.volume)));
const del = async () => {
  await page.locator(".tree-item", { hasText: "スケッチ1" }).click({ button: "right" });
  await page.locator(".menu button", { hasText: "削除" }).click();
  await page.waitForSelector(".dialog", { timeout: 15000 });
  await wait(200);
};
await del();
const text = await page.locator(".dialog").innerText();
check("一緒に消える「押し出し1」を知らせる", text.includes("「押し出し1」は「スケッチ1」を使っている"), text.replace(/\n/g, " "));
check("エラーになる「押し出しカット1」を知らせる", text.includes("「押し出しカット1」が作れなくなります"));
check("エラーにならない「スケッチ2」は出さない", !text.includes("スケッチ2"));
await page.screenshot({ path: "screenshots/v077-02-delete-dialog.png" });
// Esc → 何も消えない
await page.keyboard.press("Escape");
await wait(300);
check("Esc で閉じると、何も消えない", (await feats()).length === 4);
// 残す
await del();
await page.locator(".dialog .btn", { hasText: "エラーのものは残す" }).click();
await wait(1200);
check("「残す」：スケッチ1・押し出し1 だけ消える", JSON.stringify(await feats()) === JSON.stringify(["スケッチ2", "押し出しカット1"]), JSON.stringify(await feats()));
await page.keyboard.press("Control+z");
await wait(1200);
check("元に戻すで、ぜんぶ戻る", (await feats()).length === 4);
// まとめて削除
await del();
await page.locator(".dialog .btn", { hasText: "エラーのものも削除" }).click();
await wait(1200);
check("「エラーのものも削除」：押し出しカット1 も消える（スケッチ2 は残る）", JSON.stringify(await feats()) === JSON.stringify(["スケッチ2"]), JSON.stringify(await feats()));
check("ツリーにエラーが残らない", (await page.locator(".tree-item .material-symbols-rounded", { hasText: "error" }).count()) === 0);
await page.keyboard.press("Control+z");
await wait(1200);
// 影響がないものは、すぐ消える
await page.locator(".tree-item", { hasText: "押し出しカット1" }).click({ button: "right" });
await page.locator(".menu button", { hasText: "削除" }).click();
await wait(1500);
check("影響がないものは、確認なしで消える", (await page.locator(".dialog").count()) === 0 && (await feats()).length === 3, JSON.stringify(await feats()));

// ---------- ③ 押し出しの距離：正しくない値では OK を押せない ----------
await load();
await page.waitForFunction(() => (window.__app.volume ?? 0) > 1, null, { timeout: 30000 });
await page.locator(".tree-item", { hasText: "スケッチ1" }).click();
await page.click('[data-cmd="extrude"]');
await wait(1200);
const dist = page.locator('.prop [data-field="distance"] input');
const okDisabled = () => page.locator(".prop .btn.filled").isDisabled();
const msg = async () => (await page.locator(".prop .status-msg").allInnerTexts()).join(" ");
await dist.fill("-10");
await wait(300);
check("-10：OK を押せない", await okDisabled());
check("-10：「反対」を使うように案内する", (await msg()).includes("「反対」"), await msg());
await page.screenshot({ path: "screenshots/v077-03-negative.png" });
await page.keyboard.press("Enter");
await wait(500);
check("-10：Enter でも確定しない", await page.evaluate(() => !!window.__app.cmd));
await dist.fill("abc");
await wait(300);
check("abc：OK を押せない", await okDisabled());
await dist.fill("1e9");
await wait(300);
check("1e9：大きすぎると知らせる", (await okDisabled()) && (await msg()).includes("大きすぎ"), await msg());
await dist.fill("15");
await wait(1500);
check("15：OK を押せるようになり、案内も消える", !(await okDisabled()) && !(await msg()), await msg());
await page.keyboard.press("Escape");
await wait(500);

// ---------- ⑤ 作れない形（大きすぎるフィレット）は確定できない ----------
await page.click('[data-cmd="fillet"]');
await wait(500);
{
  const [x, y] = await page.evaluate(() => window.__app.vp.worldToScreen([60, 40, 10]));
  await page.mouse.move(x, y, { steps: 3 });
  await wait(100);
  await page.mouse.click(x, y);
  await wait(300);
}
await page.locator('.prop input[aria-label="半径"]').fill("500");
await page.waitForFunction(() => !!document.querySelector(".prop .status-msg.error"), null, { timeout: 30000 }).catch(() => {});
await wait(300);
check("半径 500：作れないので OK を押せない", await okDisabled(), await msg());
await page.keyboard.press("Enter");
await wait(800);
check("半径 500：Enter でも確定せず、フィレットは増えない", (await page.evaluate(() => !!window.__app.cmd)) && !(await feats()).some((n) => n.startsWith("フィレット")));
await page.screenshot({ path: "screenshots/v077-04-fillet-blocked.png" });
await page.locator('.prop input[aria-label="半径"]').fill("3");
await page.waitForFunction(() => !document.querySelector(".prop .btn.filled")?.disabled, null, { timeout: 30000 }).catch(() => {});
await wait(300);
check("半径 3：OK を押せる", !(await okDisabled()));
await page.keyboard.press("Enter");
await wait(1500);
check("半径 3：フィレットができる", (await feats()).some((n) => n.startsWith("フィレット")));

// ---------- ④⑥ スケッチ：大きすぎる寸法・警告が残らない・Ctrl+A ----------
await page.locator(".tree-item", { hasText: "スケッチ1" }).dblclick();
await wait(1200);
await page.keyboard.press("d");
await clickSk(30, 0);
await clickSk(30, -10);
await page.waitForSelector(".dim-input input");
await page.fill(".dim-input input", "1e9");
await page.keyboard.press("Enter");
await wait(300);
check("寸法 1e9：受け付けない（入力欄が残る）", (await page.locator(".dim-input input").count()) === 1);
check("寸法 1e9：大きすぎると知らせる", (await page.locator(".snackbar").innerText()).includes("大きすぎ"));
await page.fill(".dim-input input", "70");
await page.keyboard.press("Enter");
await wait(400);
check("正しい値にすると、警告の通知が消える", (await page.locator(".snackbar.warn").count()) === 0, await page.locator(".snackbar").allInnerTexts().then((t) => t.join(" ")));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await wait(200);
await page.keyboard.press("Control+a");
await wait(200);
const sel = await page.evaluate(() => { const e = window.__app.editor; return [e.selection.size, e.sk.points.filter((p) => p.id !== "o").length + e.sk.entities.length, e.selection.has("o")]; });
check("Ctrl+A：原点以外をすべて選択", sel[0] === sel[1] && !sel[2], JSON.stringify(sel));
await page.keyboard.press("Escape");

check("ページエラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
