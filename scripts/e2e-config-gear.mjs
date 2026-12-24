// コンフィギュレーションと歯車を実際の操作で使う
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
const vol = () => page.evaluate(() => window.__app.volume);
const okAll = () => page.evaluate(() => [...window.__app.lastStatus.values()].every((s) => s.ok));
const badMsg = () => page.evaluate(() => JSON.stringify([...window.__app.lastStatus.values()].filter((s) => !s.ok)));
const doc = () => page.evaluate(() => window.__store.doc);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  localStorage.setItem("welcomed", "1");
});
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await page.evaluate(() => window.__app.loadSample(false));
await wait(2500);
const v0 = await vol();

// ---------- コンフィギュレーション ----------
check("コンフィギュレーション欄がある", (await page.locator('.cfg-box [data-cfg="add"]').count()) === 1);
await page.click('.cfg-box [data-cfg="add"]');
await page.locator(".dialog input").fill("厚い版");
await page.locator(".dialog input").press("Enter");
await wait(1500);
let d = await doc();
check("追加：「既定」と「厚い版」、厚い版がアクティブ", d.configs?.length === 2 && d.configs[0].name === "既定" && d.activeConfig === d.configs[1].id && (await page.locator(".cfg-item.active", { hasText: "厚い版" }).count()) === 1);
const [defId, thickId] = d.configs.map((c) => c.id);
const baseExt = d.features.find((f) => f.type === "extrude");
const fillet = d.features.find((f) => f.type === "fillet");

// 表で、厚い版のベース押し出しの距離を変える
await page.click('.cfg-box [data-cfg="table"]');
await page.waitForSelector(".cfg-table");
check("表：パラメーターの行とコンフィギュレーションの列", (await page.locator(".cfg-table th").count()) === 3 && (await page.locator(".cfg-table input[type=text]").count()) > 10);
const cell = page.locator(`.cfg-table input[data-key="${baseExt.id}.distance"][data-cfg="${thickId}"]`);
const before = Number(await cell.inputValue());
await cell.fill(String(before + 8));
await cell.press("Enter");
await wait(1800);
const vThick = await vol();
check("表：アクティブな構成の値を変えると、すぐに形が変わる", (await okAll()) && vThick > v0 + 100, `${v0.toFixed(1)} → ${vThick.toFixed(1)}`);
// 既定だけフィレットを抑制（アクティブではない列）
await page.locator(`.cfg-table input[data-sup="${fillet.id}"][data-cfg="${defId}"]`).check();
await wait(600);
await page.screenshot({ path: "screenshots/72-config-table.png" });
await page.locator(".dialog .actions .btn", { hasText: "閉じる" }).click();
await wait(300);
check("表：アクティブでない構成の変更は、いまの形に影響しない", near(await vol(), vThick, 1e-6));

await page.locator(".cfg-item", { hasText: "既定" }).click();
await wait(1800);
d = await doc();
check("切り替え：既定に戻すと元の厚さ（フィレットは抑制）", d.activeConfig === defId && !!d.features.find((f) => f.id === fillet.id).suppressed && d.features.find((f) => f.id === baseExt.id).distance === before, `${(await vol()).toFixed(1)}`);
const vDef = await vol();
await page.locator(".cfg-item", { hasText: "厚い版" }).click();
await wait(1800);
d = await doc();
check("切り替え：厚い版はフィレットあり・厚い", !d.features.find((f) => f.id === fillet.id).suppressed && near(await vol(), vThick, 1e-6));
check("ステータスバーにアクティブな構成", (await page.locator(".statusbar", { hasText: "厚い版" }).count()) === 1);
// Undo で切り替え前に戻る
await page.keyboard.press("Control+z");
await wait(1800);
check("Undo：切り替えも元に戻せる", (await doc()).activeConfig === defId && near(await vol(), vDef, 1e-6));
await page.keyboard.press("Control+y");
await wait(1800);
// 再読み込みしても残る（自動保存）
await page.reload();
await page.waitForSelector(".app", { timeout: 60000 });
await wait(3000);
d = await doc();
check("再読み込み：コンフィギュレーションが残る", d.configs?.length === 2 && d.activeConfig === thickId && near(await vol(), vThick, 1e-3), `${d.configs?.length} ${(await vol())?.toFixed(1)}`);

// ---------- 歯車 ----------
const vg0 = await vol();
await page.click('[data-cmd="gear"]');
await wait(600);
check("歯車：寸法の目安（ピッチ円・外径）を表示", (await page.locator(".gear-info", { hasText: "⌀20" }).count()) === 1);
await page.locator('.prop input[aria-label="モジュール"]').fill("1.5");
await page.locator('.prop input[aria-label="歯数"]').fill("24");
await page.locator('.prop input[aria-label="中心 X"]').fill("120");
await page.locator('.prop input[aria-label="中心 X"]').press("Tab");
await wait(1500);
check("歯車：ピッチ円 ⌀36・外径 ⌀39 に更新", (await page.locator(".gear-info", { hasText: "⌀36" }).count()) === 1 && (await page.locator(".gear-info", { hasText: "⌀39" }).count()) === 1);
await page.click(".prop .btn.filled");
// 歯車の形状計算は数秒かかることがある（固定時間ではなく、体積が変わるまで待つ）
await page.waitForFunction((v) => Math.abs(window.__app.volume - v) > 1, vg0, { timeout: 30000 }).catch(() => {});
await wait(500);
const g = (await doc()).features.find((f) => f.type === "gear");
const dvg = (await vol()) - vg0;
const approx = (Math.PI * 18 * 18 - Math.PI * 2.5 * 2.5) * 10; // ピッチ円の面積で概算
check("歯車：平歯車ができる", (await okAll()) && !!g && near(dvg / approx, 1, 0.05), `${dvg.toFixed(1)} vs 約 ${approx.toFixed(1)} ${await badMsg()}`);
await page.evaluate(() => window.__app.vp.setView("iso"));
await wait(1200);
await page.screenshot({ path: "screenshots/73-spur-gear.png" });
// 編集してはすば歯車に
await page.locator(".tree-item", { hasText: g.name }).dblclick();
await wait(800);
await page.locator(".prop .segmented button", { hasText: "はすば歯車" }).click();
await wait(400);
check("歯車：はすばにすると、ねじれ角と向きの欄が出る", (await page.locator('.prop input[aria-label="ねじれ角"]').count()) === 1 && (await page.locator(".prop .segmented button", { hasText: "左ねじれ" }).count()) === 1);
await page.click(".prop .btn.filled");
await wait(4000);
const g2 = (await doc()).features.find((f) => f.type === "gear");
check("歯車：はすば歯車（ねじれ角 20°、体積は平歯車と同じ）", (await okAll()) && g2.helix === 20 && near((await vol()) - vg0, dvg, dvg * 0.005), `${((await vol()) - vg0).toFixed(1)} ${await badMsg()}`);
await page.evaluate(() => window.__app.vp.fit());
await wait(800);
await page.screenshot({ path: "screenshots/74-helical-gear.png" });
// 歯車の値もコンフィギュレーションの表に出る
await page.click('.cfg-box [data-cfg="table"]');
await page.waitForSelector(".cfg-table");
check("歯車の値（歯数など）も表で構成ごとに変えられる", (await page.locator(`.cfg-table input[data-key="${g2.id}.teeth"]`).count()) === 2);
await page.keyboard.press("Escape");

console.log(errors.length ? errors.join("\n") : "no page errors");
console.log(fails ? `${fails} 件失敗` : "すべて成功");
await browser.close();
process.exit(fails ? 1 : 0);
