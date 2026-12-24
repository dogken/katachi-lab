// カタチラボの MCP サーバー：アセンブリ（組立）の道具。
// アセンブリはこのプログラムの中に持ち、形の計算（面・干渉・書き出し）もここでする。
// アプリとつながっていれば、変えるたびにアプリのアセンブリのタブへ送って表示する。
// 部品を入れる・動かす・合致を付けるなどの操作は、アプリのスクリプトと同じもの（src/model/asmscript.ts）を使う。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildModel, clearances, exportAssembly, interference, massProps, placedBounds, stepBodies, stepNote } from "../../src/kernel/build";
import type { CadDocument, FaceInfo, Vec3 } from "../../src/model/types";
import { asmFromFile, asmToFile } from "../../src/model/asmfile";
import { assemblyMass } from "../../src/model/asmmass";
import { MATERIALS, materialOf } from "../../src/model/materials";
import { ASM_FACE_HELP, ASM_MATE_TYPES, ASM_ROT_HELP, ASM_SCRIPT_HELP, AsmRunner, STD_HELP, type AsmCommand } from "../../src/model/asmscript";
import { keepStepExclude, stepImport, MATE_LABEL, assemblyDof, currentMateValue, dirWorld, ignoredPair, mateError, mateUnit, resnapGeom, solveAssembly, stepPart, sub, sweepMate, toWorld, type AsmDocument } from "../../src/model/assembly";
import { cylinderList } from "../../src/model/script";

export interface AsmHost {
  /** OpenCascade を使えるようにする */
  kernel(): Promise<void>;
  /** アプリとつながっていれば、アプリに表示する */
  show(asm: AsmDocument): Promise<void>;
  /** アプリとつながっていれば、干渉している所をアプリで赤く表示する */
  showInterference(): Promise<void>;
  /** アプリとつながっていれば、アプリのいまのアセンブリ（手で変えた分も入っている）。なければ null */
  pull(): Promise<AsmDocument | null>;
}

const VERBOSE = { verbose: { type: "boolean", description: "true で、全部品と全合致の状態を返す（既定は、変わった部品と自由度・誤差だけ）" } };

export const ASM_TOOLS = [
  {
    name: "new_assembly",
    description: "新しいアセンブリ（組立）を始める。座標はパーツと同じく mm で、Y が上。部品を入れるのは add_component。",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
  },
  {
    name: "open_assembly",
    description: "アセンブリのファイル（.masm）を開く。部品のファイルが元の場所になければ、.masm と同じフォルダ（とその下）から同じ名前のファイルを探してつなぎ直す。返事は部品と合致の数・自由度だけ（verbose:true で全部品の状態。get_assembly でも見られる）。",
    inputSchema: { type: "object", properties: { path: { type: "string" }, ...VERBOSE }, required: ["path"] },
  },
  {
    name: "add_component",
    description: `アセンブリに部品を入れる。file：パーツ（.mcad / .mcad.json）か STEP（.step / .stp）のファイル。std：標準部品（アルミフレーム・ボルト・ナット・座金・ベアリング・スペーサー・モーター。ファイルは要らない。中実の棒で描くより重さも正しい）。copy：すでに入っている部品の id（同じ部品をもう 1 つ。pos・rotate・rot は file と同じく絶対で、元の部品の向きには足さない。書かなければ元と同じ位置・向き）。pos：部品の原点を置く位置 [x,y,z]（既定 [0,0,0]）。${ASM_ROT_HELP}。grounded：固定（合致で動かさない。最初の部品は既定で固定）。color：表示の色（"#e07a3a" など。部品ごとに保存される）。`,
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string" },
        copy: { type: "string" },
        std: { type: "object", description: STD_HELP },
        id: { type: "string", description: "部品の id（省けば c1, c2…）" },
        name: { type: "string" },
        pos: { type: "array", items: { type: "number" } },
        rotate: { type: "array", items: { type: "object" } },
        rot: { type: "array", items: { type: "number" } },
        grounded: { type: "boolean" },
        color: { type: "string" },
        ...VERBOSE,
      },
    },
  },
  {
    name: "move_component",
    description: `部品を動かす・回す・固定する。id か ids（いくつもまとめて）。pos：置く位置（部品 1 つのとき）。by：いまの位置からずらす量。${ASM_ROT_HELP}（rotate は about:[x,y,z] の点のまわり。既定は部品の原点）。grounded・name・color も変えられる。合致があれば、動かしたあとに解き直す。`,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ids: { type: "array", items: { type: "string" } },
        pos: { type: "array", items: { type: "number" } },
        by: { type: "array", items: { type: "number" } },
        rotate: { type: "array", items: { type: "object" } },
        about: { type: "array", items: { type: "number" } },
        rot: { type: "array", items: { type: "number" } },
        grounded: { type: "boolean" },
        name: { type: "string" },
        color: { type: "string" },
        ...VERBOSE,
      },
    },
  },
  {
    name: "add_mate",
    description: `合致を付けて、部品の位置を合致に合わせる（固定していない部品が動く）。type：coincident（一致：平らな面を向かい合わせて重ねる）・concentric（同心：円筒面の軸をそろえる）・distance（距離：平らな面の間隔を offset mm に）・parallel（平行）・perpendicular（垂直）・angle（角度：angle °）・tangent（正接）・gear（歯車：ratio＝a が 1 回転すると b が何回転するか）・slider（スライダー＝直動：円筒面の軸をそろえ、軸に沿ってだけ動き、軸のまわりには回らない。offset で軸に沿った位置 mm）。min・max：動く範囲（距離・スライダーは mm、角度は °。motion_sweep に使う）。a・b：${ASM_FACE_HELP}。aligned：true で面を同じ向きにそろえる（既定は向かい合わせ）。結果に、選んだ面と、残った誤差と、まだ決まっていない動き（自由度）を返す。`,
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ASM_MATE_TYPES },
        a: { type: "object" },
        b: { type: "object" },
        aligned: { type: "boolean" },
        offset: { type: "number" },
        angle: { type: "number" },
        ratio: { type: "number" },
        min: { type: "number" },
        max: { type: "number" },
        id: { type: "string" },
        ...VERBOSE,
      },
      required: ["type", "a", "b"],
    },
  },
  {
    name: "set_mate",
    description: "合致の値を変えて、解き直す。value：距離・角度・スライダーの位置。min・max：動く範囲（null で外す）。aligned：向き。昇降機構を上げる・下げるなどに使う。",
    inputSchema: { type: "object", properties: { id: { type: "string" }, value: { type: "number" }, min: { type: ["number", "null"] }, max: { type: ["number", "null"] }, aligned: { type: "boolean" }, ...VERBOSE }, required: ["id"] },
  },
  {
    name: "pose",
    description:
      "姿勢（ポーズ）：いまの部品の位置と、距離・角度・スライダー合致の値に名前を付けて保存する（save）・その姿勢にする（apply）・消す（delete）・一覧（list）。ケージを上げた状態・下げた状態などを、1 つのアセンブリの中で切り替えられる（.masm に保存される）。",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["save", "apply", "delete", "list"] }, name: { type: "string" }, ...VERBOSE }, required: ["action"] },
  },
  {
    name: "motion_sweep",
    description:
      "動かしながらの干渉チェック：合致（距離・角度・スライダー）の値を from から to まで steps 回に分けて動かし、それぞれの位置で干渉チェックをする。from・to を省くと、合致の動く範囲（min〜max）。clearance を書くと、すき間がその値（mm）未満の組も出す。終わったら元の位置に戻す。干渉の無視（check_interference の ignore）も使う。",
    inputSchema: {
      type: "object",
      properties: { mate: { type: "string" }, from: { type: "number" }, to: { type: "number" }, steps: { type: "number" }, minVolume: { type: "number" }, clearance: { type: "number" } },
      required: ["mate"],
    },
  },
  {
    name: "remove_from_assembly",
    description: "部品か合致を、id（または ids でまとめて）取り除く。部品を取り除くと、その部品の合致もなくなる。",
    inputSchema: { type: "object", properties: { id: { type: "string" }, ids: { type: "array", items: { type: "string" } }, ...VERBOSE } },
  },
  {
    name: "pattern_component",
    description: "同じ部品を規則的に並べる（支柱 4 本など）。id：元の部品。count：元を含めた数。直線なら by:[x,y,z]（となりとの間隔）、円形なら axis:\"x\"|\"y\"|\"z\"|[x,y,z] と angle（全体の角度。360 なら一周を等分）と about:[x,y,z]（軸の通る点、既定は原点）。並べた部品には合致を付けない。",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, count: { type: "number" }, by: { type: "array", items: { type: "number" } }, axis: {}, angle: { type: "number" }, about: { type: "array", items: { type: "number" } }, name: { type: "string" }, ...VERBOSE },
      required: ["id", "count"],
    },
  },
  {
    name: "run_assembly",
    description: `アセンブリの操作をまとめて順に実行する（途中で失敗したら止まり、それまでの分は残る）。返事は、変わった部品と自由度・誤差だけ（verbose:true で全部）。\n${ASM_SCRIPT_HELP}`,
    inputSchema: { type: "object", properties: { commands: { type: "array", items: { type: "object" } }, ...VERBOSE }, required: ["commands"] },
  },
  {
    name: "get_assembly",
    description: "いまのアセンブリの状態（部品の位置・向き・外形の箱・色、合致と誤差、自由度、全体の大きさ）を返す。組み立てる前と後に確かめること。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_component",
    description:
      "アセンブリの中の部品 1 つを調べる（STEP の部品も）。faces:true で、円筒面（直径・軸の向き・軸の上の点）と平らな面（法線・中心・面積）を、アセンブリの座標で返す。モーターの出力軸の位置を確かめるとき、合致に使う点を決めるときに使う。平らな面は大きい順に limit 個（既定 40）。",
    inputSchema: { type: "object", properties: { id: { type: "string" }, faces: { type: "boolean" }, limit: { type: "number" } }, required: ["id"] },
  },
  {
    name: "step_bodies",
    description:
      "STEP の部品の中のボディ（ソリッド）の一覧（番号・体積・外形の箱。アセンブリの座標）を返す。exclude：[番号, ...] で、使わないボディ（付属のケーブル・コネクターなど）を、表示・干渉チェック・外形・重さから外す（部品ごとに保存され、読み直しても外したまま）。include：[番号, ...] で戻す。",
    inputSchema: { type: "object", properties: { id: { type: "string" }, exclude: { type: "array", items: { type: "number" } }, include: { type: "array", items: { type: "number" } } }, required: ["id"] },
  },
  {
    name: "check_interference",
    description:
      "干渉チェック：部品どうしが重なっている所（体積がある所）を探す。面が接しているだけなら干渉にしない。アプリとつながっていれば、重なりを赤く表示する。" +
      "ignore：[[\"c1\",\"c2\"], ...] で、わざと重ねている部品の組（歯車のかみ合い・握り込みなど）を無視に登録する（アセンブリに保存される）。unignore で登録を外す。" +
      "minVolume：これより小さい重なり（mm³）は出さない（既定 0.001）。clearance：すき間のチェック。部品どうしの距離がこの値（mm）未満の組を、距離が近い順に返す（重なっている組・接している組は除く）。",
    inputSchema: {
      type: "object",
      properties: {
        ignore: { type: "array", items: { type: "array", items: { type: "string" } } },
        unignore: { type: "array", items: { type: "array", items: { type: "string" } } },
        minVolume: { type: "number" },
        clearance: { type: "number" },
      },
    },
  },
  {
    name: "mass_properties",
    description: `アセンブリ全体の重さ（g）と重心（アセンブリの座標）、部品ごとの重さ・材料・重心を返す。materials：{部品の id: 材料の id} で材料を決められる（部品ごとに保存される）。mass：{部品の id: 重さ g} で重さを直接決められる（モーターなど買ってくる部品）。材料の id：${MATERIALS.map((m) => `${m.id}（${m.name}）`).join("、")}。決めていない部品は、パーツの材料（なければ A5052）。`,
    inputSchema: { type: "object", properties: { materials: { type: "object" }, mass: { type: "object" } } },
  },
  {
    name: "reload_parts",
    description: "部品のファイルを読み直して、アセンブリの部品を新しい形にする（パーツを直したあとに使う）。合致の面は、新しい形の中から探し直す。ファイルが見つからなければ、アセンブリのファイルのフォルダから同じ名前のファイルを探す。",
    inputSchema: { type: "object", properties: { ...VERBOSE } },
  },
  { name: "undo_assembly", description: "アセンブリへの直前の変更を取り消す（run_assembly はまとめて 1 回）。", inputSchema: { type: "object", properties: {} } },
  {
    name: "save_assembly",
    description: "アセンブリをファイル（.masm）に保存する。部品の形もファイルの中に入る（同じ部品の形は 1 回だけ。アプリでそのまま開ける）。部品のファイルの場所は .masm からの相対パスで書くので、フォルダごと移しても開ける。保存先のフォルダがなければ作る。",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "export_assembly",
    description:
      "組み立てた形を 1 つのファイルに書き出す。format：step・stl。STL は既定でスライサーに合わせて Z が上（zUp:false で Y が上のまま）、バイナリ形式（binary:false でテキスト形式）。tolerance：三角形の細かさ（面からのずれの上限 mm、既定 0.01）、angularTolerance：曲面の角度の細かさ（rad、既定 0.1。円や穴の多い形は、こちらを 0.3〜0.5 にするとファイルが小さくなる）。保存先のフォルダがなければ作る。",
    inputSchema: {
      type: "object",
      properties: { format: { type: "string", enum: ["step", "stl"] }, path: { type: "string" }, zUp: { type: "boolean" }, binary: { type: "boolean" }, tolerance: { type: "number" }, angularTolerance: { type: "number" } },
      required: ["format", "path"],
    },
  },
];

const r2 = (v: number) => Math.round(v * 100) / 100;
const v2 = (v: Vec3) => v.map(r2) as Vec3;

/** 道具の名前 → スクリプトのコマンド（同じ中身を、アプリのスクリプトと共通の仕組みで実行する） */
const AS_COMMAND: Record<string, AsmCommand["do"]> = {
  new_assembly: "new_assembly",
  add_component: "add_component",
  move_component: "move_component",
  add_mate: "add_mate",
  remove_from_assembly: "remove",
  pattern_component: "pattern_component",
  set_mate: "set_mate",
};

export class AsmSession {
  private holder: { asm: AsmDocument | null } = { asm: null };
  private history: string[] = [];
  private faceCache = new Map<string, FaceInfo[]>();
  private massCache = new Map<string, { volume: number; center: Vec3 } | null>();
  /** いまのアセンブリのファイルのあるフォルダ（見つからない部品を探す場所） */
  private dir: string | null = null;
  private runner: AsmRunner;

  constructor(private host: AsmHost) {
    this.runner = new AsmRunner(this.holder, {
      readPart: async (file) => {
        const abs = path.resolve(file);
        return { part: this.readPart(abs), source: abs };
      },
      faces: async (part) => this.faces(part),
      why: async (part) => {
        const st = buildModel(part).status.filter((s) => !s.ok && s.message);
        return st.length ? st.map((s) => s.message).join(" / ") : null;
      },
    });
  }

  get asm() {
    return this.holder.asm;
  }

  private need(): AsmDocument {
    if (!this.holder.asm) throw new Error("アセンブリがありません。new_assembly か open_assembly で始めてください。");
    return this.holder.asm;
  }
  private save() {
    this.history.push(JSON.stringify(this.holder.asm));
    if (this.history.length > 100) this.history.shift();
  }

  /** 部品の面の一覧（部品の座標） */
  private faces(part: CadDocument): FaceInfo[] {
    const key = JSON.stringify(part);
    let f = this.faceCache.get(key);
    if (!f) {
      f = buildModel(part).mesh?.faces ?? [];
      this.faceCache.set(key, f);
    }
    return f;
  }

  /** 部品のファイルを読む */
  private readPart(file: string): CadDocument {
    const text = readFileSync(file, "utf8");
    if (/\.(step|stp)$/i.test(file) || /^\s*ISO-10303-21/.test(text.slice(0, 100))) return stepPart(path.basename(file), text);
    const d = JSON.parse(text) as CadDocument & { kind?: string };
    if (d.kind === "assembly") throw new Error(`アセンブリのファイルです（部品にはパーツか STEP を指定してください）：${file}`);
    if (d.version !== 1 || !Array.isArray(d.features)) throw new Error(`パーツのファイルではありません：${file}`);
    return d;
  }

  private boxes(asm: AsmDocument) {
    return placedBounds(asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot })));
  }

  /** 全部の状態 */
  private status(asm: AsmDocument) {
    const boxes = this.boxes(asm);
    const all = boxes.filter((b): b is [Vec3, Vec3] => !!b);
    const lo = all.length ? ([0, 1, 2].map((k) => Math.min(...all.map((b) => b[0][k]))) as Vec3) : null;
    const hi = all.length ? ([0, 1, 2].map((k) => Math.max(...all.map((b) => b[1][k]))) as Vec3) : null;
    const dof = assemblyDof(asm);
    return {
      name: asm.name,
      components: asm.components.map((c, i) => this.compInfo(asm, c.id, boxes[i])),
      mates: asm.mates.map((m) => ({
        id: m.id,
        type: m.type,
        label: MATE_LABEL[m.type],
        a: m.a.comp,
        b: m.b.comp,
        ...(m.aligned ? { aligned: true } : {}),
        ...(m.offset !== undefined ? { offset: m.offset } : {}),
        ...(m.angle !== undefined ? { angle: m.angle } : {}),
        ...(m.ratio !== undefined ? { ratio: m.ratio } : {}),
        ...(m.min !== undefined || m.max !== undefined ? { range: [m.min ?? null, m.max ?? null] } : {}),
        ...(m.type === "slider" ? { position: r2(currentMateValue(asm, m) ?? 0) } : {}),
        error: Math.round(mateError(asm, m) * 1e4) / 1e4,
      })),
      ...(asm.poses?.length ? { poses: asm.poses.map((p) => p.name) } : {}),
      dof: dof.dof,
      notFixed: dof.free.map((id) => asm.components.find((c) => c.id === id)?.name ?? id),
      size: lo && hi ? { min: v2(lo), max: v2(hi), size: v2(sub(hi, lo)) } : null,
    };
  }

  private compInfo(asm: AsmDocument, id: string, box?: [Vec3, Vec3] | null) {
    const c = asm.components.find((x) => x.id === id)!;
    const b = box !== undefined ? box : this.boxes({ ...asm, components: [c] })[0];
    return {
      id: c.id,
      name: c.name,
      file: c.source,
      pos: v2(c.pos),
      rot: c.rot.map((v) => Math.round(v * 1e5) / 1e5),
      grounded: !!c.grounded,
      ...(c.color ? { color: c.color } : {}),
      box: b ? { min: v2(b[0]), max: v2(b[1]) } : "形を作れません",
    };
  }

  /** 短い状態：変わった部品と、全体の数・自由度・合致の誤差だけ */
  private brief(asm: AsmDocument, changed: string[]) {
    const dof = assemblyDof(asm);
    const errs = asm.mates.map((m) => ({ id: m.id, e: mateError(asm, m) }));
    const bad = errs.filter((x) => x.e > 1e-3);
    const ids = [...new Set(changed)].filter((id) => asm.components.some((c) => c.id === id));
    return {
      components: asm.components.length,
      mates: asm.mates.length,
      changed: ids.map((id) => this.compInfo(asm, id)),
      dof: dof.dof,
      notFixed: dof.free.map((id) => asm.components.find((c) => c.id === id)?.name ?? id),
      maxMateError: errs.length ? Math.round(Math.max(...errs.map((x) => x.e)) * 1e4) / 1e4 : 0,
      ...(bad.length ? { badMates: bad.map((x) => x.id) } : {}),
    };
  }

  private async changed(msg: string, changed: string[], verbose: boolean) {
    const asm = this.need();
    await this.host.show(asm);
    return { message: msg, assembly: verbose ? this.status(asm) : this.brief(asm, changed) };
  }

  /** アセンブリの道具なら実行して結果を返す。ほかの道具なら undefined */
  async call(name: string, args: Record<string, unknown>): Promise<unknown | undefined> {
    if (!ASM_TOOLS.some((t) => t.name === name)) return undefined;
    await this.host.kernel();
    // アプリとつながっていれば、アプリのアセンブリから始める（人が画面で動かした・元に戻した分を消さないように）
    const live = await this.host.pull();
    if (live && live.kind === "assembly" && JSON.stringify(live) !== JSON.stringify(this.holder.asm)) this.holder.asm = live;
    const verbose = args.verbose === true;
    if (AS_COMMAND[name]) {
      const { verbose: _v, ...rest } = args;
      const before = JSON.stringify(this.holder.asm);
      const r = await this.runner.run({ ...rest, do: AS_COMMAND[name] } as AsmCommand);
      if (name === "add_component" && this.holder.asm) {
        const added = this.holder.asm.components[this.holder.asm.components.length - 1];
        const imp = added && stepImport(added.part);
        const note = imp && stepNote(imp.data);
        if (note) r.message += `\n注意：${note}`;
        if (imp) r.message += `\nSTEP の中のボディは step_bodies で確かめられます（付属のケーブルなどを外せる）。`;
      }
      this.history.push(before);
      if (this.history.length > 100) this.history.shift();
      if (name === "new_assembly") this.dir = null;
      return this.changed(r.message, r.changed ?? [], verbose);
    }
    switch (name) {
      case "run_assembly": {
        const cmds = args.commands as AsmCommand[];
        if (!Array.isArray(cmds)) throw new Error("commands はコマンドの配列にしてください。");
        const before = JSON.stringify(this.holder.asm);
        const r = await this.runner.runAll(cmds);
        if (before !== JSON.stringify(this.holder.asm)) {
          this.history.push(before);
          if (this.history.length > 100) this.history.shift();
        }
        if (!this.holder.asm) return { ok: r.ok, results: r.results.map((x) => x.message) };
        await this.host.show(this.holder.asm);
        return { ok: r.ok, results: r.results.map((x) => x.message), assembly: verbose ? this.status(this.holder.asm) : this.brief(this.holder.asm, r.changed) };
      }
      case "open_assembly": {
        const file = path.resolve(String(args.path));
        const d = asmFromFile(readFileSync(file, "utf8"), path.dirname(file));
        // 部品のファイルが元の場所になければ、.masm のフォルダ（とその下）から探す
        const notes: string[] = [];
        const memo = new Map<string, string | null>();
        for (const c of d.components) {
          if (!c.source || existsSync(c.source)) continue;
          const old = c.source;
          if (!memo.has(old)) memo.set(old, findFile(path.dirname(file), path.basename(old)));
          const hit = memo.get(old);
          if (hit) {
            notes.push(`部品ファイル「${path.basename(old)}」が元の場所にないので、${hit} につなぎ直しました`);
            c.source = hit;
          } else notes.push(`部品ファイル「${old}」が見つかりません（形はファイルに入っているものを使います）`);
        }
        if (this.holder.asm) this.save();
        this.holder.asm = d;
        this.dir = path.dirname(file);
        return this.changed(`開きました：${d.name}（部品 ${d.components.length} 個・合致 ${d.mates.length} 個）${notes.length ? "\n" + [...new Set(notes)].join("\n") : ""}`, [], verbose);
      }
      case "get_assembly":
        return { mode: "アセンブリ", ...this.status(this.need()) };
      case "pose": {
        const asm = this.need();
        const action = String(args.action);
        if (action === "list") return { poses: (asm.poses ?? []).map((p) => ({ name: p.name, values: p.values })) };
        const before = JSON.stringify(asm);
        const r = await this.runner.run({ do: "pose", action: action as "save", name: String(args.name ?? "") });
        this.history.push(before);
        return this.changed(r.message, r.changed ?? [], args.verbose === true);
      }
      case "motion_sweep": {
        const asm = this.need();
        const m = asm.mates.find((x) => x.id === args.mate);
        if (!m) throw new Error(`合致「${String(args.mate)}」がありません。いまの合致：${asm.mates.map((x) => `${x.id}（${MATE_LABEL[x.type]}）`).join("・") || "なし"}`);
        const from = typeof args.from === "number" ? args.from : m.min;
        const to = typeof args.to === "number" ? args.to : m.max;
        if (from === undefined || to === undefined) throw new Error(`from・to を書くか、合致「${m.id}」に動く範囲（set_mate の min・max）を決めてください。`);
        const steps = typeof args.steps === "number" && args.steps >= 1 ? Math.min(100, Math.round(args.steps)) : 10;
        const minVolume = typeof args.minVolume === "number" && args.minVolume >= 0 ? args.minVolume : 1e-3;
        const limit = typeof args.clearance === "number" && args.clearance > 0 ? args.clearance : 0;
        const skip = (a: string, b: string) => ignoredPair(asm, a, b);
        const nameOf = (id: string) => asm.components.find((c) => c.id === id)?.name ?? id;
        const rows = await sweepMate(asm, m.id, from, to, steps, (_v, err) => {
          const items = asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot }));
          const hits = interference(items, minVolume, skip).map((f) => ({ a: nameOf(f.a), b: nameOf(f.b), ids: [f.a, f.b], volume: Math.round(f.volume * 1000) / 1000 }));
          const near = limit ? clearances(items, limit, skip).map((x) => ({ a: nameOf(x.a), b: nameOf(x.b), distance: r2(x.distance) })) : [];
          return { hits, near, ...(err > 1e-3 ? { mateError: r2(err) } : {}) };
        });
        const u = mateUnit(m);
        const bad = rows.filter((r) => r.result.hits.length);
        const close = rows.filter((r) => r.result.near.length);
        return {
          message:
            `合致「${m.id}」（${MATE_LABEL[m.type]}）を ${r2(from)}〜${r2(to)}${u} で ${steps} 回に分けて動かしました。` +
            (bad.length ? `${bad.length} か所の位置で干渉があります（${bad.map((r) => `${r2(r.value)}${u}`).join("、")}）。` : "どの位置でも干渉はありません。") +
            (limit ? (close.length ? `すき間が ${limit} mm 未満になる位置：${close.map((r) => `${r2(r.value)}${u}`).join("、")}。` : `すき間が ${limit} mm 未満になる位置はありません。`) : ""),
          steps: rows.map((r) => ({ value: r2(r.value), interference: r.result.hits, ...(limit ? { clearance: r.result.near } : {}), ...(r.result.mateError ? { mateError: r.result.mateError } : {}) })),
        };
      }
      case "step_bodies": {
        const asm = this.need();
        const c = asm.components.find((x) => x.id === args.id || x.name === args.id);
        if (!c) throw new Error(`部品「${String(args.id)}」はありません。いまある部品：${asm.components.map((x) => `${x.id}（${x.name}）`).join("、")}`);
        const imp = stepImport(c.part);
        if (!imp) throw new Error(`「${c.name}」は STEP の部品ではありません（STEP のファイルをそのまま入れた部品だけ）。`);
        const all = stepBodies(imp.data);
        const nums = (v: unknown, key: string) => {
          if (v === undefined) return [];
          if (!Array.isArray(v) || !v.every((x) => Number.isInteger(x) && x >= 0 && x < all.length)) throw new Error(`${key} は 0〜${all.length - 1} の番号の並びにしてください。`);
          return v as number[];
        };
        const add = nums(args.exclude, "exclude"), back = nums(args.include, "include");
        if (add.length || back.length) {
          const set = new Set(imp.exclude ?? []);
          add.forEach((i) => set.add(i));
          back.forEach((i) => set.delete(i));
          if (set.size >= all.length) throw new Error("ボディをすべて外すことはできません。1 つ以上は残してください。");
          this.save();
          // 部品の形を書き換える（同じ形のほかの部品には影響しないよう、写しにしてから）
          c.part = structuredClone(c.part);
          const f = stepImport(c.part)!;
          if (set.size) f.exclude = [...set].sort((a, b) => a - b);
          else delete f.exclude;
          await this.host.show(asm);
        }
        const ex = new Set(stepImport(c.part)!.exclude ?? []);
        // 部品の座標の箱を、アセンブリの座標の箱にする（8 つの角を回して囲む）
        const box = (lo: Vec3, hi: Vec3) => {
          const pts = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => toWorld(c, [k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]]));
          return { min: v2([0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]))) as Vec3), max: v2([0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]))) as Vec3) };
        };
        const note = stepNote(imp.data);
        return {
          component: `${c.id}（${c.name}）`,
          bodies: all.map((b) => ({ index: b.index, used: !ex.has(b.index), volume_mm3: Math.round(b.volume * 10) / 10, ...box(b.min, b.max) })),
          ...(ex.size ? { excluded: [...ex] } : {}),
          ...(note ? { note } : {}),
        };
      }
      case "get_component": {
        const asm = this.need();
        const c = asm.components.find((x) => x.id === args.id || x.name === args.id);
        if (!c) throw new Error(`部品「${String(args.id)}」はありません。いまある部品：${asm.components.map((x) => `${x.id}（${x.name}）`).join("、")}`);
        const info: Record<string, unknown> = { ...this.compInfo(asm, c.id), ...(c.material ? { material: c.material } : {}), ...(c.massOverride !== undefined ? { mass_g: c.massOverride } : {}) };
        const why = buildModel(c.part).status.filter((s) => !s.ok && s.message).map((s) => s.message);
        if (why.length) info.errors = why;
        if (args.faces) {
          // 部品の面を、アセンブリの座標に直す
          const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;
          const w = (p: Vec3) => toWorld(c, p);
          const d = (v: Vec3) => dirWorld(c, v);
          const faces = this.faces(c.part).map((f) => ({ ...f, center: w(f.center), ...(f.normal ? { normal: d(f.normal) } : {}), ...(f.axis ? { axis: { point: w(f.axis.point), dir: d(f.axis.dir), r: f.axis.r } } : {}) }));
          info.cylinders = cylinderList(faces);
          const limit = typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 40;
          const planes = faces.filter((f) => f.normal).sort((a, b) => b.area - a.area);
          info.planes = planes.slice(0, limit).map((f) => ({ normal: f.normal!.map(r3), center: f.center.map(r3), area: Math.round(f.area * 10) / 10 }));
          if (planes.length > limit) info.planesNote = `平らな面は ${planes.length} 個あります（大きい順に ${limit} 個だけ。limit で増やせる）`;
          info.otherFaces = faces.filter((f) => !f.normal && !f.axis).length;
        }
        return info;
      }
      case "check_interference": {
        const asm = this.need();
        const pairs = (v: unknown, key: string): [string, string][] => {
          if (v === undefined) return [];
          if (!Array.isArray(v) || !v.every((p) => Array.isArray(p) && p.length === 2 && p.every((x) => typeof x === "string"))) throw new Error(`${key} は [["c1","c2"], ...]（部品の id の組の並び）にしてください。`);
          for (const p of v as string[][]) for (const id of p) if (!asm.components.some((c) => c.id === id)) throw new Error(`部品「${id}」がありません。`);
          return v as [string, string][];
        };
        const add = pairs(args.ignore, "ignore"), drop = pairs(args.unignore, "unignore");
        if (add.length || drop.length) {
          this.save();
          const list = (asm.interferenceIgnore ?? []).filter(([a, b]) => !drop.some(([x, y]) => (x === a && y === b) || (x === b && y === a)));
          for (const [a, b] of add) if (!list.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) list.push([a, b]);
          if (list.length) asm.interferenceIgnore = list;
          else delete asm.interferenceIgnore;
          await this.host.show(asm);
        }
        const minVolume = typeof args.minVolume === "number" && args.minVolume >= 0 ? args.minVolume : 1e-3;
        const items = asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot }));
        const skip = (a: string, b: string) => ignoredPair(asm, a, b);
        const found = interference(items, minVolume, skip);
        const nameOf = (id: string) => asm.components.find((c) => c.id === id)?.name ?? id;
        const list = found.map((f) => {
          const v = f.vertices;
          const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
          for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) ((lo[k] = Math.min(lo[k], v[i + k])), (hi[k] = Math.max(hi[k], v[i + k])));
          return { a: nameOf(f.a), b: nameOf(f.b), ids: [f.a, f.b], volume: Math.round(f.volume * 1000) / 1000, ...(v.length ? { box: { min: v2(lo), max: v2(hi) } } : {}) };
        });
        await this.host.showInterference();
        const ignored = (asm.interferenceIgnore ?? []).map(([a, b]) => `${nameOf(a)} と ${nameOf(b)}`);
        const out: Record<string, unknown> = {
          message: list.length ? `干渉が ${list.length} 件あります。` : "干渉はありません（重なっている部品はありません）。",
          interference: list,
          ...(ignored.length ? { ignored } : {}),
        };
        if (typeof args.clearance === "number" && args.clearance > 0) {
          const near = clearances(items, args.clearance, skip);
          out.clearance = near.map((x) => ({ a: nameOf(x.a), b: nameOf(x.b), distance: r2(x.distance) }));
          out.message += near.length ? ` すき間が ${args.clearance} mm 未満の組が ${near.length} 件あります。` : ` すき間が ${args.clearance} mm 未満の組はありません。`;
        }
        return out;
      }
      case "mass_properties": {
        const asm = this.need();
        const mats = (args.materials ?? {}) as Record<string, string>;
        const masses = (args.mass ?? {}) as Record<string, number>;
        const touched = Object.keys(mats).length + Object.keys(masses).length > 0;
        if (touched) this.save();
        for (const [id, m] of Object.entries(mats)) {
          const c = asm.components.find((x) => x.id === id);
          if (!c) throw new Error(`部品「${id}」がありません。`);
          const mat = MATERIALS.find((x) => x.id === m || x.name === m);
          if (!mat) throw new Error(`材料「${m}」はありません。使えるもの：${MATERIALS.map((x) => x.id).join("・")}`);
          c.material = mat.id;
        }
        for (const [id, g] of Object.entries(masses)) {
          const c = asm.components.find((x) => x.id === id);
          if (!c) throw new Error(`部品「${id}」がありません。`);
          if (typeof g !== "number" || !(g >= 0)) delete c.massOverride;
          else c.massOverride = g;
        }
        const r = assemblyMass(asm, (p) => {
          const k = JSON.stringify(p);
          if (!this.massCache.has(k)) {
            const mp = massProps(p);
            this.massCache.set(k, mp ? { volume: mp.volume, center: mp.center } : null);
          }
          return this.massCache.get(k)!;
        });
        if (touched) await this.host.show(asm);
        return {
          total_g: Math.round(r.total * 100) / 100,
          centerOfMass: r.cog ? v2(r.cog) : null,
          components: r.rows.map((x) => ({ id: x.id, name: x.name, material: `${x.material}（${materialOf(x.material).name}）`, mass_g: Math.round(x.mass * 100) / 100, ...(x.override ? { massGiven: true } : {}), center: x.center ? v2(x.center) : null })),
        };
      }
      case "reload_parts": {
        const asm = this.need();
        this.save();
        const notes: string[] = [];
        const changed: string[] = [];
        for (const c of asm.components) {
          if (!c.source) continue;
          let part: CadDocument;
          if (!existsSync(c.source) && this.dir) {
            const hit = findFile(this.dir, path.basename(c.source));
            if (hit) {
              notes.push(`「${c.name}」の部品ファイルを ${hit} で見つけました`);
              c.source = hit;
            }
          }
          try {
            part = keepStepExclude(c.part, structuredClone(this.readPart(c.source)));
          } catch (e) {
            notes.push(`「${c.name}」：読めませんでした（${(e as Error).message}）`);
            continue;
          }
          if (JSON.stringify(part) === JSON.stringify(c.part)) continue;
          c.part = part;
          changed.push(c.id);
          notes.push(`「${c.name}」を読み直しました`);
          const faces = this.faces(part);
          for (const m of asm.mates)
            for (const k of ["a", "b"] as const) {
              if (m[k].comp !== c.id) continue;
              const g = resnapGeom(m[k], faces);
              if (g) m[k] = g;
              else notes.push(`合致「${m.id}」の面が「${c.name}」の新しい形に見つかりません`);
            }
        }
        const err = asm.mates.length ? solveAssembly(asm) : 0;
        if (err > 1e-3) notes.push(`合致をすべては満たせませんでした（誤差 ${r2(err)}）`);
        return this.changed(notes.length ? notes.join("\n") : "部品のファイルに変わりはありませんでした。", changed, verbose);
      }
      case "undo_assembly": {
        const prev = this.history.pop();
        if (prev === undefined) return "取り消せる変更がありません。";
        this.holder.asm = JSON.parse(prev);
        if (!this.holder.asm) return "取り消しました（アセンブリはありません）。";
        return this.changed("取り消しました。", [], false);
      }
      case "save_assembly": {
        const asm = this.need();
        const file = path.resolve(String(args.path));
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, asmToFile(asm, path.dirname(file)), "utf8");
        this.dir = path.dirname(file);
        return `保存しました：${file}`;
      }
      case "export_assembly": {
        const asm = this.need();
        const fmt = String(args.format);
        if (fmt !== "step" && fmt !== "stl") throw new Error("format は step か stl にしてください。");
        const zUp = args.zUp !== false;
        const binary = args.binary !== false;
        const tolerance = typeof args.tolerance === "number" && args.tolerance > 0 ? args.tolerance : undefined;
        const angularTolerance = typeof args.angularTolerance === "number" && args.angularTolerance > 0 ? args.angularTolerance : undefined;
        const blob = exportAssembly(asm.components.map((c) => ({ id: c.id, part: c.part, pos: c.pos, rot: c.rot })), fmt, fmt === "stl" && zUp, { binary, tolerance, angularTolerance });
        if (!blob) throw new Error("書き出す形がありません。");
        const file = path.resolve(String(args.path));
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, new Uint8Array(await blob.arrayBuffer()));
        const mb = Math.round((blob.size / 1048576) * 10) / 10;
        return `書き出しました：${file}（${mb} MB${fmt === "stl" ? `、${binary ? "バイナリ" : "テキスト"}形式` : ""}${fmt === "stl" && zUp ? "、Z が上の向き" : ""}）`;
      }
    }
    return undefined;
  }
}

/** フォルダ dir とその下（4 階層まで）から、名前が name のファイルを探す（大文字・小文字は区別しない） */
export function findFile(dir: string, name: string, depth = 4, seen = { n: 0 }): string | null {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const want = name.toLowerCase();
  const subs: string[] = [];
  for (const e of entries) {
    if (++seen.n > 20000) return null;
    if (e.isFile() && e.name.toLowerCase() === want) return path.join(dir, e.name);
    if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") subs.push(path.join(dir, e.name));
  }
  if (depth <= 0) return null;
  for (const d of subs.sort()) {
    const hit = findFile(d, name, depth - 1, seen);
    if (hit) return hit;
  }
  return null;
}
