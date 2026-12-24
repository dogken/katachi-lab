// MCP サーバーのテスト：AI の代わりにメッセージを送って、モデリングできるか確かめる（npm run test:mcp）
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let fails = 0;
const check = (name, cond, info = "") => {
  console.log(`${cond ? "✓" : "✗"} ${name} ${info}`);
  if (!cond) fails++;
};
const dir = mkdtempSync(join(tmpdir(), "katachi-mcp-"));
// テストではアプリとつながらないよう、別のポートにする
const p = spawn(process.execPath, ["--import", "tsx", "scripts/mcp/katachi-mcp.ts"], { env: { ...process.env, KATACHI_PORT: "47399" }, stdio: ["pipe", "pipe", "pipe"] });
let buf = "";
const waiting = new Map();
p.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    waiting.get(m.id)?.(m);
  }
});
let id = 0;
const rpc = (method, params) =>
  new Promise((ok) => {
    const n = ++id;
    waiting.set(n, ok);
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
  });
const call = async (name, args = {}) => {
  const r = await rpc("tools/call", { name, arguments: args });
  return { error: !!r.result?.isError, text: r.result?.content?.[0]?.text ?? JSON.stringify(r.error) };
};

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
check("初期化：サーバーの名前と、道具を持っていること", init.result?.serverInfo?.name === "katachi-lab" && !!init.result?.capabilities?.tools);
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
const list = await rpc("tools/list", {});
const names = list.result.tools.map((t) => t.name);
check("道具の一覧（パーツ 8 つ＋アセンブリ 20）", names.length === 28 && names.includes("get_component") && names.includes("motion_sweep") && names.includes("step_bodies") && names.includes("run_commands") && names.includes("export_model") && names.includes("add_mate") && names.includes("check_interference"), names.join(","));

const r = await call("run_commands", {
  commands: [
    { do: "new_part", name: "テスト板" },
    { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [50, 30] } }, { circle: { center: [0, 0], d: 10 } }] },
    { do: "extrude", sketch: "スケッチ1", distance: 4 },
    { do: "fillet", radius: 2, edges: { parallel: "Z" } },
  ],
});
const res = JSON.parse(r.text);
check("run_commands：板を作って角を丸める", res.ok && res.model.features.length === 3 && JSON.stringify(res.model.bbox_mm.size) === "[50,30,4]", r.text.slice(0, 200));
const bad = await call("run_commands", { commands: [{ do: "extrude", sketch: "ない", distance: 3 }] });
check("失敗は理由つきで返す（エラーの印）", JSON.parse(bad.text).ok === false && JSON.parse(bad.text).results[0].includes("ありません"));
const und = await call("undo");
check("undo で取り消せる", und.text.includes("取り消しました"));
const gm = JSON.parse((await call("get_model")).text);
check("get_model：体積（50×30×4 − 穴 − 角）", Math.abs(gm.volume_mm3 - (50 * 30 * 4 - Math.PI * 25 * 4 - (4 - Math.PI) * 4 * 4)) < 0.05, String(gm.volume_mm3));
for (const fmt of ["step", "stl", "3mf", "glb"]) {
  const path = join(dir, `t.${fmt}`);
  await call("export_model", { format: fmt, path });
  check(`export_model：${fmt.toUpperCase()} を書き出せる`, existsSync(path) && readFileSync(path).length > 100);
}
// STL の向き：板は XY 平面に描いて Z へ 4 mm（カタチラボは Y が上）。Z が上にすると、厚み 4 が Y、高さ 30 が Z になる
const stlSize = (path) => {
  const b = readFileSync(path);
  const pts = [];
  if (b.subarray(0, 5).toString() === "solid") {
    for (const m of b.toString().matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) pts.push([+m[1], +m[2], +m[3]]);
  } else {
    const n = b.readUInt32LE(80);
    for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) { const o = 84 + 50 * i + 12 + 12 * j; pts.push([b.readFloatLE(o), b.readFloatLE(o + 4), b.readFloatLE(o + 8)]); }
  }
  return [0, 1, 2].map((k) => Math.round(Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]))));
};
{
  const up = join(dir, "up.stl"), raw = join(dir, "raw.stl");
  const t = await call("export_model", { format: "stl", path: up });
  await call("export_model", { format: "stl", path: raw, zUp: false });
  check("export_model：STL は Z が上（スライサーの向き）", JSON.stringify(stlSize(up)) === "[50,4,30]" && t.text.includes("Z が上"), JSON.stringify(stlSize(up)));
  check("export_model：zUp:false なら Y が上のまま", JSON.stringify(stlSize(raw)) === "[50,30,4]", JSON.stringify(stlSize(raw)));
}
const save = join(dir, "t.mcad");
await call("save_part", { path: save });
check("save_part：.mcad に保存", JSON.parse(readFileSync(save, "utf8")).name === "テスト板");
const sc = await call("screenshot", {});
check("screenshot：アプリとつながっていないときは、理由を返す", sc.error && sc.text.includes("AI 連携"));

// カットの向き：途中の高さ（y=5）の平面から。書かなければ下（reverse）、normal なら上が切れる
{
  const cut = async (direction) => {
    const c = await call("run_commands", {
      force: true,
      commands: [
        { do: "new_part", name: "向き" },
        { do: "sketch", plane: "XZ", shapes: [{ rect: { center: [0, 0], size: [20, 20] } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 10 },
        { do: "sketch", plane: { base: "XZ", offset: 5 }, shapes: [{ rect: { center: [0, 0], size: [30, 30] } }] },
        { do: "extrude", sketch: "スケッチ2", distance: 10, op: "cut", ...(direction ? { direction } : {}) },
      ],
    });
    const bb = JSON.parse(c.text).model.bbox_mm;
    return [bb.min[1], bb.max[1]];
  };
  const def = await cut(null), nor = await cut("normal");
  check("カット：向きを書かなければ、平面の下が切れる", JSON.stringify(def) === "[5,10]", JSON.stringify(def));
  check("カット：normal なら、平面の上が切れる", JSON.stringify(nor) === "[0,5]", JSON.stringify(nor));
  check("説明に、カットの向きの既定が書いてある", names.length > 0 && (await rpc("tools/list")).result.tools.find((t) => t.name === "run_commands").description.includes("カットは \"reverse\""));
}

// パターンの反対向き（reverse／間隔がマイナス）と、id を書かずに足したフィーチャー
{
  const pat = async (extra) => {
    const c = await call("run_commands", {
      force: true,
      commands: [
        { do: "new_part", name: "パターン" },
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 5 },
        { do: "pattern", kind: "linear", features: ["押し出し1"], count: 3, axis: "X", ...extra },
      ],
    });
    const r = JSON.parse(c.text);
    return [r.ok, r.model.bbox_mm.min[0], r.model.bbox_mm.max[0], r.results.at(-1)];
  };
  const fwd = await pat({ spacing: 20 }), rev = await pat({ spacing: 20, reverse: true }), neg = await pat({ spacing: -20 });
  check("pattern：ふつうは軸の向きに並ぶ", fwd[0] && fwd[1] === -5 && fwd[2] === 45, JSON.stringify(fwd));
  check("pattern：reverse で反対向きに並ぶ", rev[0] && rev[1] === -45 && rev[2] === 5 && rev[3].includes("反対向き"), JSON.stringify(rev));
  check("pattern：間隔がマイナスでも反対向きに並ぶ（エラーにしない）", neg[0] && neg[1] === -45 && neg[2] === 5, JSON.stringify(neg));
  const f = JSON.parse(
    (await call("run_commands", { commands: [{ do: "feature", feature: { type: "linpattern", seeds: [], dir: { kind: "axis", axis: "Y" }, spacing: 15, count: 2, dir2: null, spacing2: 20, count2: 2 } }] })).text,
  );
  const last = f.model.features.at(-1);
  const sp = f.model.parameters.find((x) => x.name.startsWith("間隔@") && x.name.endsWith(last.name));
  check("feature：id・名前を書かずに足しても、名前（直線パターン2）が付き、パラメータの値が出る", f.ok && last.name === "直線パターン2" && sp?.value === 15, JSON.stringify({ name: last.name, sp }));
  const sc = JSON.parse((await call("get_script")).text);
  check("feature：足したフィーチャーに id が付く", typeof sc.at(-1).feature?.id === "string" && sc.at(-1).feature.id.length > 3, JSON.stringify(sc.at(-1).feature?.id));
}
// ---------- アセンブリ ----------
{
  const J = (r) => JSON.parse(r.text);
  // ピン：頭 φ16×3（z 0〜3）、軸 φ9.6×20（z 3〜23）
  await call("run_commands", {
    force: true,
    commands: [
      { do: "new_part", name: "ピン" },
      { do: "sketch", plane: "XY", shapes: [{ circle: { center: [0, 0], d: 16 } }] },
      { do: "extrude", sketch: "スケッチ1", distance: 3 },
      { do: "sketch", plane: { base: "XY", offset: 3 }, shapes: [{ circle: { center: [0, 0], d: 9.6 } }] },
      { do: "extrude", sketch: "スケッチ2", distance: 20 },
    ],
  });
  const pinFile = join(dir, "pin.mcad");
  await call("save_part", { path: pinFile });
  const none = await call("get_assembly");
  check("アセンブリ：始める前は、理由を返す", none.error && none.text.includes("new_assembly"));
  await call("new_assembly", { name: "板とピン" });
  const a1 = J(await call("add_component", { file: save, verbose: true }));
  check("add_component：最初の部品は固定、id は c1", a1.assembly.components[0].id === "c1" && a1.assembly.components[0].grounded === true, JSON.stringify(a1.assembly.components[0]));
  const a2 = J(await call("add_component", { file: pinFile, pos: [30, 40, 10], rotate: [{ axis: "x", deg: 90 }], color: "#3c9a5f", verbose: true }));
  const pin0 = a2.assembly.components[1];
  check("add_component：位置と回転（x まわり 90° で、軸が −Y の向きに）", pin0.id === "c2" && !pin0.grounded && JSON.stringify(pin0.box.min) === "[22,17,2]" && JSON.stringify(pin0.box.max) === "[38,40,18]", JSON.stringify(pin0.box));
  const bad = await call("add_mate", { type: "coincident", a: { comp: "c9", point: [0, 0, 0] }, b: { comp: "c1", point: [0, 0, 4] } });
  check("add_mate：ない部品は、いまの部品の一覧つきで返す", bad.error && bad.text.includes("c1（テスト板）・c2（ピン）"), bad.text);
  // 頭の下の面（部品の座標で z=3）を板の上の面（z=4）に。軸を穴の軸に
  const m1 = J(await call("add_mate", { type: "coincident", a: { comp: "c2", point: [0, 6, 3], local: true }, b: { comp: "c1", point: [20, 0, 4] } }));
  check("add_mate：一致（どの面を使ったかを返す）", m1.message.includes("「一致」合致（id：m1）") && m1.message.includes("平らな面"), m1.message);
  const m2 = J(await call("add_mate", { type: "concentric", a: { comp: "c2", point: [4.8, 0, 10], local: true }, b: { comp: "c1", point: [5, 0, 2] }, verbose: true }));
  const pin = m2.assembly.components[1];
  check("add_mate：同心で、ピンが穴に入る（頭が板の上、軸が下へ）", JSON.stringify(pin.box.min) === "[-8,-8,-16]" && JSON.stringify(pin.box.max) === "[8,8,7]", JSON.stringify(pin.box));
  check("合致の誤差は 0、残る自由度は 1（軸まわりの回転）", m2.assembly.mates.every((m) => m.error === 0) && m2.assembly.dof === 1, JSON.stringify({ mates: m2.assembly.mates, dof: m2.assembly.dof }));
  const i0 = J(await call("check_interference"));
  check("check_interference：すきまのあるピンは干渉しない", i0.interference.length === 0, i0.message);
  await call("add_component", { file: save, pos: [0, 0, 2], name: "板2" });
  const i1 = J(await call("check_interference"));
  const pair = (x, y) => i1.interference.find((f) => (f.a === x && f.b === y) || (f.a === y && f.b === x));
  check("check_interference：重ねた板は、2 組（板と板2・ピンと板2）", i1.interference.length === 2 && pair("テスト板", "板2")?.volume > 2000 && !!pair("ピン", "板2"), JSON.stringify(i1.interference));
  const rm = J(await call("remove_from_assembly", { id: "c3", verbose: true }));
  check("remove_from_assembly：部品を取り除く", rm.assembly.components.length === 2);
  const un = J(await call("undo_assembly"));
  check("undo_assembly：取り除く前に戻る", un.assembly.components === 3, JSON.stringify(un.assembly));
  await call("remove_from_assembly", { id: "c3" });
  const mv = J(await call("move_component", { id: "c2", by: [100, 0, 0], verbose: true }));
  check("move_component：合致があれば、動かしても合致に戻る", JSON.stringify(mv.assembly.components[1].box.min) === "[-8,-8,-16]", JSON.stringify(mv.assembly.components[1].box));
  const asmFile = join(dir, "t.masm");
  await call("save_assembly", { path: asmFile });
  const saved = JSON.parse(readFileSync(asmFile, "utf8"));
  check("save_assembly：アプリで開ける形（kind・部品の形・合致）", saved.kind === "assembly" && saved.components.length === 2 && saved.parts[saved.components[1].partId].features.length === 4 && saved.mates.length === 2);
  check("save_assembly：色は部品ごとに保存される", saved.components[1].color === "#3c9a5f" && !saved.parts[saved.components[1].partId].appearance, JSON.stringify(saved.components[1]));
  check("save_assembly：部品の場所は .masm からの相対パス", saved.components[0].source === "t.mcad" && saved.components[1].source === "pin.mcad", saved.components.map((c) => c.source).join(","));
  const stl = join(dir, "asm.stl");
  await call("export_assembly", { format: "stl", path: stl });
  check("export_assembly：組み立てた形を STL に（Z が上）", JSON.stringify(stlSize(stl)) === "[50,23,30]", JSON.stringify(stlSize(stl)));
  const step = join(dir, "asm.step");
  await call("export_assembly", { format: "step", path: step });
  check("export_assembly：STEP", existsSync(step) && readFileSync(step, "utf8").includes("ISO-10303-21"));
  // ピンのファイルを直す（軸を 20 → 30 mm）→ 読み直すと、合致を保ったまま長くなる
  const pj = JSON.parse(readFileSync(pinFile, "utf8"));
  pj.features.find((f) => f.type === "extrude" && f.distance === 20).distance = 30;
  writeFileSync(pinFile, JSON.stringify(pj));
  const rl = J(await call("reload_parts", { verbose: true }));
  check("reload_parts：直した部品を読み直し、合致はそのまま", rl.message.includes("ピン") && JSON.stringify(rl.assembly.components[1].box.min) === "[-8,-8,-26]" && rl.assembly.mates.every((m) => m.error === 0), rl.message + JSON.stringify(rl.assembly.components[1].box));
  await call("new_assembly");
  const brief = J(await call("open_assembly", { path: asmFile }));
  check("open_assembly：返事は既定で短い（数と自由度だけ）", brief.assembly.components === 2 && brief.assembly.mates === 2 && Array.isArray(brief.assembly.changed) && brief.assembly.changed.length === 0, JSON.stringify(brief.assembly));
  const op = J(await call("open_assembly", { path: asmFile, verbose: true }));
  check("open_assembly：保存したものを開く", op.assembly.components.length === 2 && op.assembly.mates.length === 2 && op.assembly.name === "板とピン");
  check("open_assembly：色も戻る", op.assembly.components[1].color === "#3c9a5f", JSON.stringify(op.assembly.components[1]));

  // ---- 返事の短さ・まとめて実行・複数を動かす・並べる・重さ ----
  const br = J(await call("move_component", { id: "c2", by: [0, 0, 0] }));
  check("返事は既定で短い（変わった部品だけ・自由度・誤差）", br.assembly.components === 2 && br.assembly.changed.length === 1 && br.assembly.changed[0].id === "c2" && br.assembly.dof === 1 && br.assembly.maxMateError === 0 && !br.assembly.mates?.length, JSON.stringify(br.assembly));
  const ra = J(
    await call("run_assembly", {
      commands: [
        { do: "add_component", copy: "c2", id: "p2", pos: [40, 0, 0] },
        { do: "add_component", copy: "c2", id: "p3", pos: [40, 30, 0] },
        { do: "move_component", ids: ["p2", "p3"], by: [0, 1.5, 0] },
      ],
    }),
  );
  check("run_assembly：まとめて実行、copy で同じ部品", ra.ok && ra.results.length === 3 && ra.assembly.components === 4 && ra.assembly.changed.map((c) => c.id).join() === "p2,p3", JSON.stringify(ra));
  check("move_component の ids：まとめて 1.5 mm 動く", JSON.stringify(ra.assembly.changed.map((c) => c.pos)) === "[[40,1.5,0],[40,31.5,0]]", JSON.stringify(ra.assembly.changed.map((c) => c.pos)));
  const rbad = J(await call("run_assembly", { commands: [{ do: "remove", id: "p3" }, { do: "move_component", id: "nai", by: [1, 0, 0] }] }));
  check("run_assembly：途中で失敗したら、何番目かと理由を返す", !rbad.ok && rbad.results[1].includes("2 番目") && rbad.results[1].includes("nai"), JSON.stringify(rbad.results));
  const ub = J(await call("undo_assembly"));
  check("undo_assembly：run_assembly の分をまとめて戻す", ub.assembly.components === 4, JSON.stringify(ub.assembly));
  const pt = J(await call("pattern_component", { id: "p2", count: 4, by: [0, 0, 20] }));
  check("pattern_component：直線に 4 個（増えるのは 3 個）", pt.assembly.components === 7 && JSON.stringify(pt.assembly.changed.map((c) => c.pos[2])) === "[20,40,60]", JSON.stringify(pt.assembly.changed.map((c) => c.pos)));
  const pc = J(await call("pattern_component", { id: "p3", count: 4, axis: "y", angle: 360 }));
  check("pattern_component：円形に 4 個（y 軸まわり 90° ずつ）", JSON.stringify(pc.assembly.changed.map((c) => c.pos.map((v) => Math.round(v)))) === JSON.stringify([[0, 32, -40], [-40, 32, 0], [0, 32, 40]]), JSON.stringify(pc.assembly.changed.map((c) => c.pos)));
  const ms = J(await call("mass_properties", { materials: { c1: "abs" }, mass: { c2: 12.5 } }));
  const plateMass = ms.components.find((c) => c.id === "c1");
  check("mass_properties：重さと重心、材料と重さの直接入力", ms.total_g > 12.5 && ms.centerOfMass?.length === 3 && plateMass.material.startsWith("abs") && ms.components.find((c) => c.id === "c2").mass_g === 12.5, JSON.stringify(ms).slice(0, 400));
  await call("save_assembly", { path: asmFile });
  const saved2 = JSON.parse(readFileSync(asmFile, "utf8"));
  check("同じ部品は、形を 1 回だけ保存（部品 10 個・形 2 つ）", saved2.components.length === 10 && Object.keys(saved2.parts).length === 2, `${saved2.components.length} / ${Object.keys(saved2.parts ?? {}).length}`);

  // ---- フォルダを整理したとき：部品のファイルを下のフォルダへ移しても、.masm から探してつなぐ ----
  const moved = join(dir, "整理", "部品");
  mkdirSync(moved, { recursive: true });
  renameSync(pinFile, join(moved, "pin.mcad"));
  const op2 = J(await call("open_assembly", { path: asmFile, verbose: true }));
  check("open_assembly：見つからない部品のファイルを、同じフォルダの下から探してつなぐ", op2.message.includes("つなぎ直しました") && op2.assembly.components.find((c) => c.id === "c2").file === join(moved, "pin.mcad"), op2.message);
  // .masm ごと別のフォルダへ（別の PC にコピーしたのと同じ）
  const other = mkdtempSync(join(tmpdir(), "katachi-copy-"));
  cpSync(dir, other, { recursive: true });
  const op3 = J(await call("open_assembly", { path: join(other, "t.masm"), verbose: true }));
  check("フォルダごとコピーしても、相対パスで部品のファイルを見つける", op3.assembly.components.find((c) => c.id === "c1").file === join(other, "t.mcad"), JSON.stringify(op3.assembly.components.map((c) => c.file)));
  // ---- v0.7.18：.masm を open_part で開いたときの案内・コマンドの一覧・穴の位置・式で書いた寸法 ----
  const om = await call("open_part", { path: asmFile });
  check("open_part に .masm を渡すと、open_assembly を案内する", om.error && om.text.includes("open_assembly"), om.text);
  const hp = J(await call("run_commands", { commands: [{ do: "help" }] }));
  check("run_commands の help：コマンドの一覧", hp.ok && hp.results[0].includes("pattern {kind"), hp.results[0].slice(0, 40));
  const vp = J(
    await call("run_commands", {
      force: true,
      commands: [
        { do: "new_part", name: "変数の板" },
        { do: "variable", name: "幅", expr: "50" },
        { do: "sketch", plane: { base: "XZ", offset: 2 }, shapes: [{ rect: { center: [0, 0], size: ["幅", 20] } }, { circle: { center: [10, 0], d: 6 } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 3 },
      ],
    }),
  );
  check("式で書いた形と、寸法の一覧（D1… がどれか）", vp.ok && vp.results[2].includes("D1 四角1の幅") && vp.model.parameters.some((x) => x.name === "オフセット@スケッチ1"), vp.results.join(" / "));
  const gm = J(await call("get_model", { faces: true }));
  check("get_model の faces：穴の位置（中心 x=10、軸は Y）", gm.cylinders?.length === 1 && gm.cylinders[0].center[0] === 10 && JSON.stringify(gm.cylinders[0].dir) === "[0,1,0]" && gm.cylinders[0].d === 6, JSON.stringify(gm.cylinders));
  const asc = await call("screenshot", {});
  check("アセンブリのあとも、パーツの道具はそのまま使える", !JSON.parse((await call("get_model")).text).error && asc.error);
  // ---- v0.7.21：フィードバック 2（保存の失敗・データ消失・copy の回転・部品の面・干渉・STL・STEP の理由） ----
  {
    const pin2 = join(moved, "pin.mcad");
    // 「変数の板」は保存していない：new_part・open_part は force がないと止まる
    const np = await call("run_commands", { commands: [{ do: "new_part", name: "消える？" }] });
    const still = J(await call("get_model"));
    check("保存していないパーツがあると、new_part は止まり、パーツは残る", np.error && np.text.includes("save_part") && np.text.includes("force:true") && still.name === "変数の板", np.text);
    const opn = await call("open_part", { path: pin2 });
    check("保存していないパーツがあると、open_part も止まる", opn.error && J(await call("get_model")).name === "変数の板");
    // 途中のフォルダがなくても保存できる（フォルダを作る）
    const deep = join(dir, "新しい", "フォルダ", "板.mcad");
    const sv = await call("save_part", { path: deep });
    check("save_part：保存先のフォルダがなければ作る", !sv.error && existsSync(deep), sv.text);
    const np2 = J(await call("run_commands", { commands: [{ do: "new_part", name: "保存したあと" }] }));
    check("保存したあとなら、new_part は force なしでできる", np2.ok);
    const np3 = J(await call("run_commands", { commands: [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [4, 4] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 2 }] }));
    const np4 = J(await call("run_commands", { force: true, commands: [{ do: "new_part", name: "強制" }] }));
    check("force:true なら、保存していなくても new_part できる", np3.ok && np4.ok && J(await call("get_model")).name === "強制");
    // atomic：途中で失敗したら全部取り消す
    const at = J(await call("run_commands", { atomic: true, commands: [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [4, 4] } }] }, { do: "extrude", sketch: "ない", distance: 2 }] }));
    check("run_commands の atomic：失敗したら、何も残らない", !at.ok && at.model.features.length === 0, JSON.stringify(at.model.features));

    // copy の回転は絶対
    await call("new_assembly", { name: "回転" });
    await call("add_component", { file: pin2, id: "w1", rotate: [{ axis: "y", deg: 45 }] });
    const cp = J(await call("add_component", { copy: "w1", id: "w2", pos: [50, 0, 0], rotate: [{ axis: "y", deg: 135 }], verbose: true }));
    const w2 = cp.assembly.components.find((c) => c.id === "w2");
    const q135 = [0, Math.sin((135 * Math.PI) / 360), 0, Math.cos((135 * Math.PI) / 360)];
    check("copy の rotate は、元の部品の向きに足さない（絶対）", w2.rot.every((v, k) => Math.abs(v - q135[k]) < 1e-4), JSON.stringify(w2.rot));
    const cp2 = J(await call("add_component", { copy: "w1", id: "w3", pos: [0, 50, 0], verbose: true }));
    check("copy で向きを書かなければ、元と同じ向き", JSON.stringify(cp2.assembly.components.find((c) => c.id === "w3").rot) === JSON.stringify(cp.assembly.components.find((c) => c.id === "w1").rot));

    // get_component：部品の円筒面と平らな面を、アセンブリの座標で
    await call("new_assembly", { name: "調べる" });
    await call("add_component", { file: pin2, id: "m", pos: [10, 20, 30], rotate: [{ axis: "x", deg: -90 }] });
    const gc = J(await call("get_component", { id: "m", faces: true }));
    const shaft = gc.cylinders?.find((c) => Math.abs(c.d - 9.6) < 1e-6);
    check("get_component：円筒面の直径・軸の向き・位置（アセンブリの座標）", !!shaft && JSON.stringify(shaft.dir) === "[0,1,0]" && shaft.center[0] === 10 && shaft.center[2] === 30, JSON.stringify(gc.cylinders));
    check("get_component：平らな面（法線・中心）も返す", gc.planes?.some((f) => JSON.stringify(f.normal) === "[0,-1,0]" && f.center[1] === 20), JSON.stringify(gc.planes?.slice(0, 3)));
    const gx = await call("get_component", { id: "ない" });
    check("get_component：ない部品なら、いまある部品を出す", gx.error && gx.text.includes("m（ピン）"));

    // 干渉：無視の登録（保存される）・しきい値・すき間
    await call("add_component", { file: pin2, id: "n", pos: [14, 20, 30], rotate: [{ axis: "x", deg: -90 }] });
    await call("add_component", { file: pin2, id: "k", pos: [31, 20, 30], rotate: [{ axis: "x", deg: -90 }] });
    const i1 = J(await call("check_interference", { clearance: 2 }));
    check("干渉：重なっている組を、部品の id も付けて返す", i1.interference.length === 1 && JSON.stringify(i1.interference[0].ids) === '["m","n"]', JSON.stringify(i1.interference));
    // n（x=14）と k（x=31）の頭（φ16）のすき間は 1 mm。m と k は 5 mm なので出ない。重なっている m と n も出ない
    check("すき間のチェック：clearance mm 未満の組と距離", i1.clearance?.length === 1 && i1.clearance[0].distance === 1 && i1.message.includes("すき間"), JSON.stringify(i1.clearance));
    const i2 = J(await call("check_interference", { ignore: [["m", "n"]] }));
    check("干渉：ignore に登録した組は出さない", i2.interference.length === 0 && i2.ignored?.[0]?.includes("ピン"), JSON.stringify(i2));
    const i3 = J(await call("check_interference", { unignore: [["n", "m"]], minVolume: 1e6 }));
    check("干渉：unignore で戻し、minVolume より小さい重なりは出さない", i3.interference.length === 0 && !i3.ignored);
    await call("check_interference", { ignore: [["m", "n"]] });
    const ign = join(dir, "無視.masm");
    await call("save_assembly", { path: ign });
    check("干渉の無視は .masm に保存される", JSON.stringify(JSON.parse(readFileSync(ign, "utf8")).interferenceIgnore) === '[["m","n"]]');

    // STL はバイナリ（フォルダも作る）、細かさを指定できる
    const s1 = join(dir, "書き出し", "組.stl"), s2 = join(dir, "書き出し", "粗い.stl"), s3 = join(dir, "書き出し", "文字.stl");
    const ex = await call("export_assembly", { format: "stl", path: s1 });
    await call("export_assembly", { format: "stl", path: s2, tolerance: 0.2, angularTolerance: 0.5 });
    await call("export_assembly", { format: "stl", path: s3, binary: false });
    const b1 = readFileSync(s1), b2 = readFileSync(s2);
    check("export_assembly：STL は既定でバイナリ（フォルダを作る）", !ex.error && b1.length === 84 + 50 * b1.readUInt32LE(80) && ex.text.includes("バイナリ"), ex.text);
    check("export_assembly：tolerance・angularTolerance を大きくすると小さいファイル、binary:false はテキスト", b2.length < b1.length && readFileSync(s3, "utf8").startsWith("solid"), `${b1.length} ${b2.length}`);
    const pm = join(dir, "書き出し", "板.stl");
    await call("run_commands", { commands: [{ do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [4, 4] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 2 }] });
    await call("export_model", { format: "stl", path: pm });
    const bp = readFileSync(pm);
    check("export_model：STL もバイナリ", bp.length === 84 + 50 * bp.readUInt32LE(80));

    // STEP を読めないとき、理由を返す
    const badStep = join(dir, "壊れた.step");
    writeFileSync(badStep, "ISO-10303-21;\nHEADER;\nこわれている\nENDSEC;\nEND-ISO-10303-21;\n");
    const bs = await call("add_component", { file: badStep });
    check("STEP を読めないとき、理由も返す", bs.error && bs.text.includes("部品の形を作れません") && bs.text.includes("（STEP"), bs.text);
  }
  // ---- v0.7.22：スライダー合致・動く範囲・姿勢・動かしながらの干渉チェック ----
  {
    const part = async (name, cmds) => {
      await call("run_commands", { force: true, commands: [{ do: "new_part", name }, ...cmds] });
      const f = join(dir, `${name}.mcad`);
      await call("save_part", { path: f });
      return f;
    };
    // レール φ10×100（y 0〜100）、キャリッジ 30×30×20 に φ10.4 の穴、止め板 40×40×5 に φ12 の穴
    const rail = await part("レール", [{ do: "sketch", plane: "XZ", shapes: [{ circle: { center: [0, 0], d: 10 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 100 }]);
    const car = await part("キャリッジ", [{ do: "sketch", plane: "XZ", shapes: [{ rect: { center: [0, 0], size: [30, 30] } }, { circle: { center: [0, 0], d: 10.4 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 20 }]);
    const stop = await part("止め板", [{ do: "sketch", plane: "XZ", shapes: [{ rect: { center: [0, 0], size: [40, 40] } }, { circle: { center: [0, 0], d: 12 } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }]);
    await call("new_assembly", { name: "昇降" });
    await call("add_component", { file: rail, id: "r" });
    await call("add_component", { file: car, id: "k", pos: [3, 10, 2], rotate: [{ axis: "y", deg: 20 }] });
    await call("add_component", { file: stop, id: "s", pos: [0, 90, 0], grounded: true });
    const sm = J(await call("add_mate", { type: "slider", id: "sl", a: { comp: "r", point: [5, 50, 0] }, b: { comp: "k", point: [5.2, 10, 0], local: true } }));
    const kOf = (a) => a.components?.find?.((c) => c.id === "k") ?? a.changed?.find((c) => c.id === "k");
    const k0 = kOf(sm.assembly);
    check("スライダー合致：軸をそろえる（キャリッジは x=0・z=0 へ）、残る動きは軸に沿った 1 つ", Math.abs(k0.pos[0]) < 1e-3 && Math.abs(k0.pos[2]) < 1e-3 && sm.assembly.dof === 1 && sm.assembly.maxMateError < 1e-6, JSON.stringify(sm.assembly));
    // 回そうとしても、軸のまわりには回らない
    const rot0 = JSON.stringify(k0.rot);
    const mv = J(await call("move_component", { id: "k", rotate: [{ axis: "y", deg: 30 }] }));
    check("スライダー合致：軸のまわりに回しても、元の向きに戻る", JSON.stringify(kOf(mv.assembly).rot) === rot0, `${rot0} → ${JSON.stringify(kOf(mv.assembly).rot)}`);
    const ga = J(await call("get_assembly"));
    const p0 = ga.mates.find((m) => m.id === "sl").position;
    // 位置を決めると、軸に沿って動き、自由度は 0
    const st = J(await call("set_mate", { id: "sl", value: p0 + 30, min: p0, max: p0 + 70 }));
    const k1 = kOf(st.assembly);
    check("set_mate：スライダーの位置を決めると、軸に沿って 30 動き、自由度は 0", Math.abs(k1.pos[1] - k0.pos[1] - 30) < 1e-3 && Math.abs(k1.pos[0]) < 1e-3 && st.assembly.dof === 0 && st.message.includes("動く範囲"), JSON.stringify(st));
    const out = await call("set_mate", { id: "sl", value: p0 + 100 });
    check("set_mate：動く範囲の外の値は止める", out.error && out.text.includes("の外です"), out.text);
    const ga2 = J(await call("get_assembly"));
    check("get_assembly：合致の動く範囲と、スライダーの位置", JSON.stringify(ga2.mates.find((m) => m.id === "sl").range) === JSON.stringify([p0, p0 + 70]) && Math.abs(ga2.mates.find((m) => m.id === "sl").position - (p0 + 30)) < 1e-3);

    // 姿勢：下げた状態・上げた状態を保存して切り替える
    await call("set_mate", { id: "sl", value: p0 });
    await call("pose", { action: "save", name: "下げた状態" });
    await call("set_mate", { id: "sl", value: p0 + 60 });
    const up = J(await call("pose", { action: "save", name: "上げた状態" }));
    const down = J(await call("pose", { action: "apply", name: "下げた状態", verbose: true }));
    check("pose：保存した姿勢にすると、部品の位置と合致の値が戻る", Math.abs(kOf(down.assembly).pos[1] - k0.pos[1]) < 1e-3 && down.assembly.mates.find((m) => m.id === "sl").offset === p0 && up.message.includes("上げた状態"), JSON.stringify(kOf(down.assembly)));
    const ls = J(await call("pose", { action: "list" }));
    check("pose：一覧", JSON.stringify(ls.poses.map((p) => p.name)) === '["下げた状態","上げた状態"]');
    const nop = await call("pose", { action: "apply", name: "ない" });
    check("pose：ない姿勢は、保存した姿勢の一覧を返す", nop.error && nop.text.includes("下げた状態"));

    // 動かしながらの干渉チェック：上げきると（+70）、キャリッジ（y 80〜100）が止め板（y 90〜95）にぶつかる
    const sw = J(await call("motion_sweep", { mate: "sl", steps: 7, clearance: 3 }));
    const bad = sw.steps.filter((x) => x.interference.length);
    check("motion_sweep：動く範囲を 7 回に分けて動かし、ぶつかる位置を返す", sw.steps.length === 8 && bad.length === 1 && Math.abs(bad[0].value - (p0 + 70)) < 1e-6 && bad[0].interference[0].b === "止め板", JSON.stringify(sw.steps.map((x) => [x.value, x.interference.length])));
    check("motion_sweep：すき間が近い位置も返す（+60 で止め板と接する手前）", sw.steps.some((x) => x.clearance?.length) && sw.message.includes("すき間"), sw.message);
    const after = J(await call("get_assembly"));
    check("motion_sweep：終わったら元の位置に戻す", Math.abs(after.mates.find((m) => m.id === "sl").offset - p0) < 1e-9 && Math.abs(after.components.find((c) => c.id === "k").pos[1] - k0.pos[1]) < 1e-3);
    await call("check_interference", { ignore: [["k", "s"]] });
    const sw2 = J(await call("motion_sweep", { mate: "sl", steps: 7 }));
    check("motion_sweep：干渉の無視も使う", sw2.steps.every((x) => !x.interference.length));
    const asmF = join(dir, "昇降.masm");
    await call("save_assembly", { path: asmF });
    const saved = JSON.parse(readFileSync(asmF, "utf8"));
    check("姿勢・動く範囲・スライダーの向きは .masm に保存される", saved.poses.length === 2 && saved.mates[0].min === p0 && Array.isArray(saved.mates[0].ref?.a));
  }
  // ---- v0.7.23：標準部品・歯車・STEP のボディ・世界座標のスケッチ ----
  {
    await call("new_assembly", { name: "標準部品" });
    const fr = J(await call("add_component", { std: { kind: "frame", size: "2020", length: 300 }, id: "f1", verbose: true }));
    const f1 = fr.assembly.components.find((c) => c.id === "f1");
    check("add_component の std：アルミフレーム 2020×300（断面 20×20、+Z へ 300）", f1.name.includes("2020×300") && JSON.stringify(f1.box.min) === "[-10,-10,0]" && JSON.stringify(f1.box.max) === "[10,10,300]", JSON.stringify(f1));
    const mo = J(await call("add_component", { std: { kind: "motor", size: "RS-540 形" }, id: "m1", pos: [50, 0, 0] }));
    const ms = J(await call("mass_properties"));
    check("add_component の std：モーターはカタログの重さ（165 g）が入る", mo.assembly.components === 2 && ms.components.find((c) => c.id === "m1").mass_g === 165 && ms.components.find((c) => c.id === "f1").mass_g > 50, JSON.stringify(ms.components));
    const bad = await call("add_component", { std: { kind: "frame", size: "9999" } });
    check("add_component の std：ないサイズなら、使えるサイズを返す", bad.error && bad.text.includes("2020・2040・3030"), bad.text);
    const tl = JSON.parse((await rpc("tools/list", {})).result.tools.find((t) => t.name === "add_component").description.length > 0 ? "true" : "false");
    check("add_component の説明に、標準部品がある", tl);

    // 歯車（run_commands）
    const g = J(await call("run_commands", { force: true, commands: [{ do: "new_part", name: "歯車" }, { do: "gear", module: 1, teeth: 24, width: 6, bore: 5 }] }));
    check("run_commands の gear：歯車を作る（歯先円 Φ26）", g.ok && Math.abs(g.model.bbox_mm.size[0] - 26) < 0.3, JSON.stringify(g.model.bbox_mm));

    // 世界座標のスケッチ（run_commands）
    const w = J(await call("run_commands", { force: true, commands: [{ do: "new_part", name: "世界" }, { do: "sketch", plane: "XZ", coords: "world", shapes: [{ rect: { from: [0, 0, 10], to: [20, 0, 30] } }] }, { do: "extrude", sketch: "スケッチ1", distance: 5 }] }));
    check("run_commands の coords:\"world\"：z が + の側にできる", w.ok && w.model.bbox_mm.min[2] === 10 && w.model.bbox_mm.max[2] === 30, JSON.stringify(w.model.bbox_mm));

    // STEP のボディ：2 つのボディの STEP を入れ、片方を外す
    await call("run_commands", {
      force: true,
      commands: [
        { do: "new_part", name: "モーターとケーブル" },
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [0, 0], size: [10, 10] } }] },
        { do: "extrude", sketch: "スケッチ1", distance: 10 },
        { do: "sketch", plane: "XY", shapes: [{ rect: { center: [30, 0], size: [4, 4] } }] },
        { do: "extrude", sketch: "スケッチ2", distance: 50, op: "new" },
      ],
    });
    const stp = join(dir, "モーター.step");
    await call("export_model", { format: "step", path: stp });
    await call("new_assembly", { name: "STEP" });
    const ad = J(await call("add_component", { file: stp, id: "st", pos: [0, 100, 0] }));
    check("STEP を入れると、step_bodies の案内が出る", ad.message.includes("step_bodies"), ad.message);
    const sb = J(await call("step_bodies", { id: "st" }));
    check("step_bodies：ボディの一覧（アセンブリの座標）", sb.bodies.length === 2 && sb.bodies.every((b) => b.used) && sb.bodies[1].max[1] === 102 && sb.bodies[1].max[2] === 50, JSON.stringify(sb.bodies));
    const sx = J(await call("step_bodies", { id: "st", exclude: [1] }));
    const gc = J(await call("get_component", { id: "st" }));
    check("step_bodies の exclude：外したボディは、外形からも外れる", sx.bodies[1].used === false && JSON.stringify(gc.box.max) === "[5,105,10]", JSON.stringify(gc.box));
    const all = await call("step_bodies", { id: "st", exclude: [0] });
    check("step_bodies：全部は外せない", all.error && all.text.includes("1 つ以上"));
    const masm = join(dir, "step.masm");
    await call("save_assembly", { path: masm });
    const rl = J(await call("reload_parts", { verbose: true }));
    check("読み直しても、外したボディは外したまま", JSON.stringify(rl.assembly.components[0].box.max) === "[5,105,10]", JSON.stringify(rl.assembly.components[0].box));
    const inc = J(await call("step_bodies", { id: "st", include: [1] }));
    check("step_bodies の include：戻せる", inc.bodies.every((b) => b.used) && !inc.excluded);
  }
}
p.stdin.end();
p.kill();
console.log(fails ? `\n${fails} 件失敗` : "\nすべて成功");
process.exit(fails ? 1 : 0);
