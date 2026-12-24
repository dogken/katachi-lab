// v0.7.17：アセンブリの参照先の変更・自動化タブ（スクリプト）・色を部品ごとに・同じ形は 1 回だけ保存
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

// 保存・開くのダイアログは、ブラウザ内の仮想ファイル（OPFS）に差し替える
await page.addInitScript(() => {
  const fileFor = async (name) => (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
  window.showSaveFilePicker = async (o) => fileFor(sessionStorage.getItem("nextSaveName") ?? o.suggestedName);
  window.showOpenFilePicker = async () => [await fileFor(sessionStorage.getItem("nextOpenName"))];
});
const setNext = (k, v) => page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [k, v]);
const opfsRead = (name) => page.evaluate(async (n) => (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).text(), name);
const opfsWrite = (name, text) =>
  page.evaluate(
    async ([n, t]) => {
      const w = await (await (await navigator.storage.getDirectory()).getFileHandle(n, { create: true })).createWritable();
      await w.write(t);
      await w.close();
    },
    [name, text],
  );
const opfsRemove = (name) => page.evaluate(async (n) => (await navigator.storage.getDirectory()).removeEntry(n), name);
const comps = () =>
  page.evaluate(() =>
    window.__app.asm.asm.components.map((c) => ({ id: c.id, name: c.name, ref: c.ref?.file ?? null, color: c.color ?? null, pos: c.pos.map((v) => Math.round(v * 100) / 100), e1: c.part.features.find((f) => f.id === "e1")?.distance })),
  );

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

// ブラケットを保存して、アセンブリに参照として入れる。ピン（サンプル。ファイルなし）も入れる
await setNext("nextSaveName", "bracket.mcad.json");
await page.keyboard.press("Control+s");
await wait(800);
await page.click('[data-cmd="assembly"]');
await wait(800);
await page.click('[data-cmd="insert-current"]');
await wait(2500);
await page.click('[data-cmd="insert-sample"]');
await wait(300);
await page.locator(".menu button", { hasText: "段付きピン" }).click();
await wait(2500);
const [br, pin] = await comps();
// ピンの頭の裏を、ブラケットのベースの上面に一致させる
await page.evaluate(([b, p]) => {
  const w = window.__app.asm;
  w.asm.mates.push({ id: "m1", type: "coincident", a: { comp: b, point: [10, 8, 0], dir: [0, 1, 0], kind: "plane" }, b: { comp: p, point: [0, 0, 0], dir: [0, -1, 0], kind: "plane" } });
  w.flipMate("m1");
  w.flipMate("m1");
}, [br.id, pin.id]);
await wait(800);

// ---------- 自動化タブ ----------
await page.click('.ribbon-tab[data-tab="auto"]');
await wait(300);
check("アセンブリにも「自動化」タブがあり、スクリプトと AI 連携のボタンがある", (await page.locator('[data-cmd="asm-script"]:visible').count()) === 1 && (await page.locator('[data-cmd="ai-link"]:visible').count()) === 1);
await page.click('[data-cmd="asm-script"]');
await wait(500);
const initial = JSON.parse(await page.locator('[data-script="text"]').inputValue());
check(
  "スクリプト：いまのアセンブリを、作り直せるコマンドにして出す（ファイルのある部品と合致）",
  initial[0].do === "new_assembly" && initial[1].do === "add_component" && initial[1].file === "bracket.mcad.json" && initial.some((c) => c.do === "add_mate") === false,
  JSON.stringify(initial).slice(0, 300),
);
check("ファイルとつながっていない部品（ピン）は、入れられないと知らせる", (await page.locator('[data-script="note"]').textContent()).includes("段付きピン"));
await page.screenshot({ path: "screenshots/v0717-asm-script.png" });

// 部品を並べる・まとめて動かす・色を付ける・ファイル名でもう 1 つ入れる
const script = [
  { do: "pattern_component", id: pin.id, count: 3, by: [0, 0, 15] },
  { do: "move_component", id: pin.id, color: "#d0453a" },
  { do: "add_component", file: "bracket.mcad.json", id: "b2", pos: [0, 0, 80] },
];
await page.locator('[data-script="text"]').fill(JSON.stringify(script));
await page.click('[data-script="run"]');
await page.waitForSelector('[data-script="ok"], [data-script="ng"]', { timeout: 30000 });
const res = await page.locator(".script-results li").allTextContents();
check("スクリプトを実行できる", (await page.locator('[data-script="ok"]').count()) === 1, res.join(" / "));
let cs = await comps();
check("pattern_component：ピンが 3 本に（間隔 15 mm）", cs.length === 5 && cs.filter((c) => c.name.startsWith("段付きピン")).length === 3, JSON.stringify(cs.map((c) => [c.name, c.pos])));
check("色は部品ごと（ピンの 1 本だけ赤）", cs.filter((c) => c.color === "#d0453a").length === 1 && cs.find((c) => c.id === pin.id).color === "#d0453a");
const b2 = cs.find((c) => c.id === "b2");
check("ブラウザ版でも、最近使ったファイルの名前で部品を入れられる（参照つき）", b2?.ref === "bracket.mcad.json" && b2.e1 === 8, JSON.stringify(b2));
const shownColor = await page.evaluate((id) => {
  let col = null;
  window.__app.vp.scene.traverse((g) => {
    if (g.userData?.comp !== id) return;
    g.traverse((o) => {
      if (o.isMesh && o.material?.color && !col) col = "#" + o.material.color.getHexString();
    });
  });
  return col;
}, pin.id);
check("3D 画面でも、部品の色で表示", shownColor === "#d0453a", String(shownColor));
await page.keyboard.press("Escape");
await wait(300);
await page.keyboard.press("Control+z");
await wait(1200);
check("スクリプトの実行は、元に戻す 1 回で取り消せる", (await comps()).length === 2);
await page.keyboard.press("Control+y");
await wait(1200);
cs = await comps();
check("やり直し", cs.length === 5);

// ---------- 保存：色は部品ごと、同じ形は 1 回だけ ----------
await setNext("nextSaveName", "組立.masm.json");
await page.click('.ribbon-tab[data-tab="file"]');
await page.click('[data-cmd="asm-save"]');
await wait(1000);
const saved = JSON.parse(await opfsRead("組立.masm.json"));
check("保存：同じ部品の形は 1 回だけ（部品 5 個・形 2 つ）", saved.components.length === 5 && Object.keys(saved.parts).length === 2 && saved.components.every((c) => !c.part && saved.parts[c.partId]), `${saved.components.length} / ${Object.keys(saved.parts ?? {}).length}`);
check("保存：色が部品ごとに入る", saved.components.find((c) => c.id === pin.id).color === "#d0453a");

// 開き直すと同じ
await page.evaluate(() => window.__app.asm.reset());
await wait(500);
await setNext("nextOpenName", "組立.masm.json");
await page.click('[data-cmd="asm-open"]');
await wait(3000);
cs = await comps();
check("新しい形式のファイルを開ける（部品・色・参照）", cs.length === 5 && cs.find((c) => c.id === pin.id).color === "#d0453a" && cs.filter((c) => c.ref === "bracket.mcad.json").length === 2, JSON.stringify(cs.map((c) => [c.name, c.color, c.ref])));

// ---------- 参照先の変更：ファイルを移したことにする ----------
const brText = await opfsRead("bracket.mcad.json");
const moved = JSON.parse(brText);
moved.features.find((f) => f.id === "e1").distance = 10; // 移した先では、ベースの厚みが 10
await opfsWrite("部品/bracket.mcad.json".replace("/", "_"), JSON.stringify(moved));
await opfsRemove("bracket.mcad.json");
// 編集中のパーツがブラケットだと、その内容を使うので、新しいタブ（別のパーツ）にしてからアセンブリに戻る
await page.click('[data-cmd="exit-assembly"]');
await wait(800);
await page.evaluate(() => window.__app.newTab());
await wait(800);
await page.click('[data-cmd="assembly"]');
await wait(1500);
await page.click('[data-cmd="asm-sync"]');
await wait(2000);
check("元の場所にないと、切れた鎖のボタンが出る（2 個）", (await page.locator('[data-link="missing"]').count()) === 2);
await page.screenshot({ path: "screenshots/v0717-missing.png" });
await setNext("nextOpenName", "部品_bracket.mcad.json");
await page.locator('[data-link="missing"]').first().click();
await wait(3000);
cs = await comps();
const brs = cs.filter((c) => c.ref === "部品_bracket.mcad.json");
check("切れた鎖のボタンで選び直すと、同じファイルを指す部品をまとめてつなぎ直す", brs.length === 2 && (await page.locator('[data-link="missing"]').count()) === 0 && (await page.locator('[data-link="ok"]').count()) === 2, JSON.stringify(cs.map((c) => c.ref)));
check("つなぎ直すと、新しいファイルの形になる（厚み 10）", brs.every((c) => c.e1 === 10));
const pinNow = cs.find((c) => c.id === pin.id);
check("合致は残り、ピンは新しい上面（y=10）へ", (await page.evaluate(() => window.__app.asm.asm.mates.length)) === 1 && Math.abs(pinNow.pos[1] - 10) < 1e-6, JSON.stringify(pinNow.pos));
// 右のメニューからも選び直せる
await page.locator(`[data-comp="${pin.id}"] button[aria-label="メニュー"]`).click();
await wait(200);
check("メニュー：ファイルとつながっていない部品は「ファイルとつなぐ…」", (await page.locator(".menu button", { hasText: "ファイルとつなぐ" }).count()) === 1);
await page.keyboard.press("Escape");
await wait(200);
await page.locator(`[data-comp="${brs[0].id}"] button[aria-label="メニュー"]`).click();
await wait(200);
check("メニュー：参照している部品は「参照先を変更…」", (await page.locator(".menu button", { hasText: "参照先を変更" }).count()) === 1);
await page.keyboard.press("Escape");
await page.screenshot({ path: "screenshots/v0717-relinked.png" });

// ---------- ミラー：ミラーをもう一度ミラー・別のボディをミラー（英語のエラーが出ない） ----------
await page.click('[data-cmd="exit-assembly"]');
await wait(1500);
const mir = await page.evaluate(async () => {
  const doc = { version: 1, name: "ミラー", features: [] };
  const { runScript, describeModel } = await import("/src/model/script.ts");
  const app = window.__app;
  const r = await runScript(
    doc,
    [
      { do: "sketch", plane: "XY", shapes: [{ rect: { corner: [-5, -5], size: [10, 10] } }] },
      { do: "extrude", sketch: "スケッチ1", distance: 5 },
      { do: "sketch", plane: "XY", shapes: [{ rect: { corner: [20, 0], size: [5, 5] } }] },
      { do: "extrude", sketch: "スケッチ2", distance: 5, op: "new" },
      { do: "mirror", features: ["押し出し2"], plane: "YZ" },
      { do: "mirror", features: ["ミラー1"], plane: "XZ" },
    ],
    { build: (d) => app.kernel.build(d) },
  );
  const m = describeModel(doc, await app.kernel.build(doc));
  return { ok: r.ok, msg: r.results.map((x) => x.message).join(" / "), vol: m.volume_mm3 };
});
check("ミラー：別のボディのミラー、ミラーのミラーができる", mir.ok && Math.abs(mir.vol - (500 + 125 * 3)) < 1e-3, `${mir.vol} ${mir.msg}`);

check("エラーなし", errors.length === 0, errors.slice(0, 3).join(" / "));
await browser.close();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
