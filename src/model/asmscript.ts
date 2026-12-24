// アセンブリのスクリプト：アセンブリを組む操作を「コマンド（JSON）の並び」で表す。
// アプリの「自動化」タブのスクリプトと、AI 連携（MCP サーバー）のアセンブリの道具の両方が、ここのコマンドを使う。
// ファイルの読み込みと面の計算は、呼ぶ側（host）に任せるので、ブラウザでも Node.js でも同じように動く。
import type { CadDocument, FaceInfo, Vec3 } from "./types";
import { makeStdPart, STD_CATEGORIES, type StdCategory } from "./stdparts";
import {
  MATE_LABEL,
  add,
  applyPose,
  hasValue,
  orientSlider,
  mateUnit,
  mateValue,
  savePose,
  setMateValue,
  sliderRefs,
  dot,
  len,
  mul,
  newAssembly,
  phaseGears,
  qaxis,
  qmul,
  qrot,
  rotateAbout,
  solveAssembly,
  sub,
  unit,
  type AsmComponent,
  type AsmDocument,
  type Mate,
  type MateGeom,
  type MateType,
  type PartRef,
  type Quat,
} from "./assembly";

export interface AsmScriptHost {
  /** 部品のファイルを読む（file：パス。返す source は覚えておく場所＝絶対パスなど） */
  readPart(file: string): Promise<{ part: CadDocument; source?: string; ref?: PartRef }>;
  /** 部品の面の一覧（部品の座標） */
  faces(part: CadDocument): Promise<FaceInfo[]>;
  /** 形を作れないとき、その理由（分かれば） */
  why?(part: CadDocument): Promise<string | null>;
}

type Rot = { axis: "x" | "y" | "z" | Vec3; deg: number };
type FaceSpec = { comp: string; point: Vec3; local?: boolean; kind?: "plane" | "axis" };

export type AsmCommand =
  | { do: "new_assembly"; name?: string }
  | { do: "add_component"; file?: string; copy?: string; std?: { kind: string; size: string; length?: number }; id?: string; name?: string; pos?: Vec3; rotate?: Rot[]; rot?: Quat; grounded?: boolean; color?: string }
  | { do: "move_component"; id?: string; ids?: string[]; pos?: Vec3; by?: Vec3; rotate?: Rot[]; about?: Vec3; rot?: Quat; grounded?: boolean; name?: string; color?: string }
  | { do: "add_mate"; type: MateType; a: FaceSpec; b: FaceSpec; aligned?: boolean; offset?: number; angle?: number; ratio?: number; min?: number; max?: number; id?: string }
  | { do: "set_mate"; id: string; value?: number; min?: number | null; max?: number | null; aligned?: boolean }
  | { do: "pose"; action: "save" | "apply" | "delete"; name: string }
  | { do: "remove"; id?: string; ids?: string[] }
  | { do: "pattern_component"; id: string; count: number; by?: Vec3; axis?: "x" | "y" | "z" | Vec3; angle?: number; about?: Vec3; name?: string };

export const ASM_MATE_TYPES: MateType[] = ["coincident", "concentric", "distance", "parallel", "perpendicular", "angle", "tangent", "gear", "slider"];
/** 合致の種類ごとに使える面：plane＝平らな面、axis＝円筒面、any＝どちらでも */
const NEED: Record<MateType, "plane" | "axis" | "any"> = { coincident: "plane", concentric: "axis", distance: "plane", parallel: "any", perpendicular: "any", angle: "any", tangent: "any", gear: "axis", slider: "axis" };

/** 標準部品の書き方（種類とサイズの一覧） */
export const STD_HELP =
  "標準部品 std の kind と size：" +
  STD_CATEGORIES.map((c) => `${c.id}（${c.label}）：${c.sizes.map((s) => s.size).join("・")}${c.sizes.some((s) => s.lengths) ? `、length（長さ mm、既定 ${c.defaultLength}）` : ""}`).join("／") +
  "。原点と向き：ボルトは頭の下面が原点で、ねじ部が -Z へ伸びる。アルミフレームは断面の中心が原点で、+Z へ長さぶん伸びる（get_component で面を確かめられる）";

export const ASM_ROT_HELP = "rotate：[{axis:\"x\"|\"y\"|\"z\"|[x,y,z], deg:角度}] の並び（アセンブリの軸のまわりに、書いた順に回す）。rot：クォータニオン [x,y,z,w] で向きを直接決める";
export const ASM_FACE_HELP =
  "面の指し方：{comp:部品の id, point:[x,y,z]}（アセンブリの座標で、面の上かすぐ近くの点。いちばん近い面を使う）。部品の座標で書くときは local:true。平らな面だけ・円筒面だけから選ぶときは kind:\"plane\"|\"axis\"";

/** コマンドの書き方（AI と、スクリプトの画面のヘルプに使う） */
export const ASM_SCRIPT_HELP = `コマンドは {"do": "名前", ...} の JSON。単位は mm と度。座標は Y が上。部品の id は c1, c2…（get_assembly で確かめる）。
- new_assembly {name?}
- add_component {file:"パーツか STEP のファイル" | copy:"部品の id"（同じ部品をもう 1 つ） | std:{kind, size, length?}（標準部品）, pos?:[x,y,z], rotate?, rot?, grounded?, color?:"#e07a3a", id?, name?}  最初の部品は既定で固定
  ${STD_HELP}
  copy の pos・rotate・rot は file のときと同じく絶対（元の部品の位置・向きに足さない）。書かなければ元の部品と同じ位置・向き
- move_component {id | ids:[id,...], pos?（id 1 つのときだけ）, by?:[x,y,z]（いまの位置からずらす）, rotate?, about?:[x,y,z]（回す中心）, rot?, grounded?, name?, color?}
- add_mate {type, a, b, aligned?, offset?, angle?, ratio?, min?, max?, id?}
  type：coincident（一致）・concentric（同心）・distance（距離：offset mm）・parallel（平行）・perpendicular（垂直）・angle（角度：angle °）・tangent（正接）・gear（歯車：ratio）
        ・slider（スライダー＝直動：円筒面の軸をそろえ、軸に沿ってだけ動く。軸のまわりには回らない。offset で軸に沿った位置 mm を決める。書かなければ自由に動く。
          位置は、a の面の軸の上の点から b の面の軸の上の点まで、軸の + 向き（+Y の軸なら上が +）に測る。いまの位置は get_assembly の position）
  min・max：動く範囲（距離・スライダーは mm、角度は °）。モーションと、動かしながらの干渉チェック（sweep）に使う
- set_mate {id, value?（距離・角度・スライダーの位置）, min?, max?（null で外す）, aligned?}  合致の値を変えて解き直す
- pose {action:"save"|"apply"|"delete", name}  姿勢（部品の位置と、距離・角度・スライダーの値）に名前を付けて保存・切り替え・削除
  ${ASM_FACE_HELP}。aligned:true で面を同じ向きに（既定は向かい合わせ）
- remove {id | ids}（部品か合致。部品を消すと、その部品の合致も消える）
- pattern_component {id, count（元を含めた数）, by:[x,y,z]（直線：となりとの間隔）| axis + angle（円形：全体の角度。360 なら一周を等分）+ about?:[x,y,z]（軸の通る点）}
  ${ASM_ROT_HELP}`;

const r2 = (v: number) => Math.round(v * 100) / 100;
const v2 = (v: Vec3) => v.map(r2) as Vec3;
export const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export class AsmScriptError extends Error {}

export interface AsmCommandResult {
  ok: boolean;
  message: string;
  /** 変わった・増えた部品の id */
  changed?: string[];
}

/** アセンブリのコマンドを実行する。holder.asm を書き換える（new_assembly なら入れ替える） */
export class AsmRunner {
  constructor(
    public holder: { asm: AsmDocument | null },
    private host: AsmScriptHost,
  ) {}

  private need(): AsmDocument {
    if (!this.holder.asm) throw new AsmScriptError("アセンブリがありません。new_assembly か open_assembly で始めてください。");
    return this.holder.asm;
  }
  comp(id: unknown): AsmComponent {
    const c = this.need().components.find((x) => x.id === id);
    if (!c) throw new AsmScriptError(`部品「${String(id)}」がありません。いまの部品：${this.need().components.map((x) => `${x.id}（${x.name}）`).join("・") || "なし"}`);
    return c;
  }

  /** rot・rotate から向きを決める */
  private rotation(c: { rot?: unknown; rotate?: unknown }, base: Quat): Quat {
    let q = base;
    if (c.rot !== undefined) {
      const r = c.rot as number[];
      if (!Array.isArray(r) || r.length !== 4 || !r.every(Number.isFinite)) throw new AsmScriptError("rot はクォータニオン [x,y,z,w] にしてください。");
      const n = Math.hypot(...r) || 1;
      q = [r[0] / n, r[1] / n, r[2] / n, r[3] / n];
    }
    for (const s of rotateList(c.rotate)) q = qmul(s, q);
    return q;
  }

  /** 面の指定 → 合致の面（部品の座標） */
  private async geom(spec: unknown, need: "plane" | "axis" | "any", label: string): Promise<{ g: MateGeom; note: string }> {
    const s = spec as FaceSpec;
    if (!s || typeof s !== "object") throw new AsmScriptError(`${label} は {comp, point} にしてください。`);
    const c = this.comp(s.comp);
    if (!isVec3(s.point)) throw new AsmScriptError(`${label}.point を [x,y,z] にしてください。`);
    const p = s.local ? s.point : qrot(conj(c.rot), sub(s.point, c.pos));
    const kind = s.kind ?? (need === "any" ? undefined : need);
    let best: { score: number; d: number; f: FaceInfo } | null = null;
    for (const f of await this.host.faces(c.part)) {
      let d: number;
      if (f.normal && kind !== "axis") d = Math.abs(dot(sub(p, f.center), unit(f.normal)));
      else if (f.axis && kind !== "plane") {
        const a = unit(f.axis.dir), v = sub(p, f.axis.point);
        d = Math.abs(len(sub(v, mul(a, dot(v, a)))) - f.axis.r);
      } else continue;
      // 面からの距離がいちばん小さい面。同じくらいなら、面の中心が近い方
      const score = d + 0.01 * len(sub(p, f.center));
      if (!best || score < best.score) best = { score, d, f };
    }
    const what = kind === "plane" ? "平らな面" : kind === "axis" ? "円筒面" : "平らな面・円筒面";
    if (!best) throw new AsmScriptError(`部品「${c.name}」に${what}が見つかりません。`);
    const f = best.f;
    const g: MateGeom = f.normal && kind !== "axis" ? { comp: c.id, point: f.center, dir: f.normal, kind: "plane" } : { comp: c.id, point: f.axis!.point, dir: f.axis!.dir, kind: "axis", r: f.axis!.r };
    const desc =
      g.kind === "plane"
        ? `平らな面（中心 ${v2(add(qrot(c.rot, f.center), c.pos)).join(", ")}、向き ${v2(qrot(c.rot, unit(f.normal!))).join(", ")}）`
        : `円筒面（半径 ${r2(f.axis!.r)}、軸の向き ${v2(qrot(c.rot, unit(f.axis!.dir))).join(", ")}）`;
    const note = `${label}：部品「${c.name}」の${desc}${best.d > 0.5 ? `。指定した点は面から ${r2(best.d)} mm 離れています（違う面なら点を直してください）` : ""}`;
    return { g, note };
  }

  private newId(prefix: string, want?: unknown): string {
    const asm = this.need();
    const used = (id: string) => asm.components.some((c) => c.id === id) || asm.mates.some((m) => m.id === id);
    if (typeof want === "string" && want) {
      if (used(want)) throw new AsmScriptError(`id「${want}」はもう使われています。`);
      return want;
    }
    for (let i = 1; ; i++) if (!used(`${prefix}${i}`)) return `${prefix}${i}`;
  }
  private uniqueName(base: string): string {
    const asm = this.need();
    let nm = base;
    for (let i = 2; asm.components.some((c) => c.name === nm); i++) nm = `${base} (${i})`;
    return nm;
  }
  private solve(): string {
    const asm = this.need();
    const err = asm.mates.length ? solveAssembly(asm) : 0;
    return err > 1e-3 ? `合致をすべては満たせませんでした（誤差 ${r2(err)}）。合致どうしが矛盾しているかもしれません。` : "";
  }

  /** 動く範囲を決める（null で外す）。値を持つ合致だけ */
  private range(m: Mate, min: unknown, max: unknown) {
    if (min === undefined && max === undefined) return;
    if (!hasValue(m)) throw new AsmScriptError(`動く範囲（min・max）を付けられるのは、距離・角度・スライダー合致だけです。`);
    for (const [k, v] of [["min", min], ["max", max]] as const) {
      if (v === undefined) continue;
      if (v === null) delete m[k];
      else if (typeof v === "number" && Number.isFinite(v)) m[k] = v;
      else throw new AsmScriptError(`${k} は数（外すなら null）にしてください。`);
    }
    if (m.min !== undefined && m.max !== undefined && m.min > m.max) throw new AsmScriptError(`min（${m.min}）が max（${m.max}）より大きくなっています。`);
  }

  /** set_mate の中身を合致に入れて、確かめる（だめなら例外） */
  private checkSetMate(m: Mate, c: Extract<AsmCommand, { do: "set_mate" }>) {
    if (c.value !== undefined) {
      if (!hasValue(m)) throw new AsmScriptError(`「${MATE_LABEL[m.type]}」合致には値がありません（値を変えられるのは距離・角度・スライダー）。`);
      if (typeof c.value !== "number" || !Number.isFinite(c.value)) throw new AsmScriptError("value は数にしてください。");
      setMateValue(m, c.value);
    }
    this.range(m, c.min, c.max);
    if (c.aligned === true) m.aligned = true;
    else if (c.aligned === false) delete m.aligned;
    const v = mateValue(m);
    if (v !== null && m.min !== undefined && v < m.min - 1e-9) throw new AsmScriptError(`値 ${v} が動く範囲（${m.min}〜${m.max ?? ""}）の外です。`);
    if (v !== null && m.max !== undefined && v > m.max + 1e-9) throw new AsmScriptError(`値 ${v} が動く範囲（${m.min ?? ""}〜${m.max}）の外です。`);
  }

  async run(c: AsmCommand): Promise<AsmCommandResult> {
    switch (c.do) {
      case "new_assembly":
        this.holder.asm = newAssembly(typeof c.name === "string" && c.name ? c.name : undefined);
        return { ok: true, message: `新しいアセンブリ「${this.holder.asm.name}」を始めました。` };
      case "add_component": {
        const asm = this.need();
        let part: CadDocument, source: string | undefined, ref: PartRef | undefined, base: string, from: AsmComponent | null = null;
        let stdMass: number | undefined;
        if (c.std !== undefined) {
          // 標準部品（ボルト・アルミフレーム・ベアリングなど）：寸法表から形を作る
          const s = c.std as { kind?: unknown; size?: unknown; length?: unknown };
          const cat = STD_CATEGORIES.find((x) => x.id === s.kind || x.label === s.kind);
          if (!cat) throw new AsmScriptError(`標準部品の kind「${String(s.kind)}」はありません。${STD_HELP}`);
          const opt = cat.sizes.find((x) => x.size === String(s.size));
          if (!opt) throw new AsmScriptError(`「${cat.label}」の size「${String(s.size)}」はありません。使える size：${cat.sizes.map((x) => x.size).join("・")}`);
          if (s.length !== undefined && (typeof s.length !== "number" || !(s.length > 0))) throw new AsmScriptError("length（長さ mm）は 0 より大きい数にしてください。");
          if (s.length !== undefined && !opt.lengths) throw new AsmScriptError(`「${cat.label}」は長さを選べません。`);
          const made = makeStdPart(cat.id as StdCategory, opt.size, s.length as number | undefined);
          part = made.doc;
          base = made.name;
          if (made.mass) stdMass = made.mass;
        } else if (typeof c.copy === "string") {
          from = this.comp(c.copy);
          part = structuredClone(from.part);
          source = from.source;
          ref = from.ref;
          base = from.name.replace(/ \(\d+\)$/, "");
        } else {
          if (typeof c.file !== "string" || !c.file) throw new AsmScriptError("file（部品のファイル）か copy（同じ部品を入れる元の id）を書いてください。");
          const r = await this.host.readPart(c.file);
          part = structuredClone(r.part);
          source = r.source;
          ref = r.ref;
          base = part.name || (c.file.split(/[\\/]/).pop() ?? c.file).replace(/\.(mcad\.json|mcad|step|stp)$/i, "");
          if (!(await this.host.faces(part)).length) {
            const why = this.host.why ? await this.host.why(part) : null;
            throw new AsmScriptError(`部品の形を作れません：${c.file}${why ? `（${why}）` : ""}`);
          }
        }
        if (c.pos !== undefined && !isVec3(c.pos)) throw new AsmScriptError("pos は [x,y,z] にしてください。");
        const id = this.newId("c", c.id);
        const comp: AsmComponent = {
          id,
          name: this.uniqueName(typeof c.name === "string" && c.name ? c.name : base),
          part,
          ...(source ? { source } : {}),
          ...(ref ? { ref } : {}),
          pos: c.pos ?? (from ? from.pos : [0, 0, 0]),
          // 向き：rot も rotate も書かなければ元の部品と同じ。書いたときは、file で入れたときと同じく「向きなし」から決める（元の回転には足さない）
          rot: this.rotation(c, from && c.rot === undefined && c.rotate === undefined ? from.rot : [0, 0, 0, 1]),
          grounded: typeof c.grounded === "boolean" ? c.grounded : asm.components.length === 0,
          ...(typeof c.color === "string" && c.color ? { color: c.color } : from?.color ? { color: from.color } : {}),
          ...(from?.material ? { material: from.material } : {}),
          ...(from?.massOverride !== undefined ? { massOverride: from.massOverride } : stdMass !== undefined ? { massOverride: stdMass } : {}),
        };
        asm.components.push(comp);
        return { ok: true, message: `部品「${comp.name}」（id：${id}）を入れました${comp.grounded ? "（固定）" : ""}。`, changed: [id] };
      }
      case "move_component": {
        const ids = c.ids ?? (c.id !== undefined ? [c.id] : []);
        if (!ids.length) throw new AsmScriptError("id（または ids）で動かす部品を書いてください。");
        const comps = ids.map((id) => this.comp(id));
        if (c.pos !== undefined) {
          if (comps.length > 1) throw new AsmScriptError("pos（置く位置）は、部品 1 つのときだけ使えます。いくつもまとめて動かすときは by（ずらす量）を使ってください。");
          if (!isVec3(c.pos)) throw new AsmScriptError("pos は [x,y,z] にしてください。");
        }
        if (c.by !== undefined && !isVec3(c.by)) throw new AsmScriptError("by は [x,y,z] にしてください。");
        if (c.about !== undefined && !isVec3(c.about)) throw new AsmScriptError("about は [x,y,z] にしてください。");
        const turns = rotateList(c.rotate);
        for (const k of comps) {
          if (c.pos) k.pos = c.pos;
          if (c.by) k.pos = add(k.pos, c.by);
          if (c.rot !== undefined) k.rot = this.rotation({ rot: c.rot }, k.rot);
          const pivot = c.about ?? k.pos;
          for (const q of turns) rotateAbout(k, q, pivot);
          if (typeof c.grounded === "boolean") k.grounded = c.grounded;
          if (typeof c.name === "string" && c.name && comps.length === 1) k.name = c.name;
          if (typeof c.color === "string") {
            if (c.color) k.color = c.color;
            else delete k.color;
          }
        }
        const warn = this.solve();
        return { ok: true, message: `${comps.length > 1 ? `部品 ${comps.length} 個` : `部品「${comps[0].name}」`}を動かしました。${warn}`, changed: comps.map((k) => k.id) };
      }
      case "add_mate": {
        const asm = this.need();
        const type = c.type;
        if (!ASM_MATE_TYPES.includes(type)) throw new AsmScriptError(`type は ${ASM_MATE_TYPES.join("・")} のどれかにしてください。`);
        const a = await this.geom(c.a, NEED[type], "a");
        const b = await this.geom(c.b, NEED[type], "b");
        if (a.g.comp === b.g.comp) throw new AsmScriptError("a と b は、違う部品の面にしてください。");
        if (type === "distance" && typeof c.offset !== "number") throw new AsmScriptError("距離合致には offset（mm）を書いてください。");
        if (type === "angle" && typeof c.angle !== "number") throw new AsmScriptError("角度合致には angle（°）を書いてください。");
        const id = this.newId("m", c.id);
        const m: Mate = { id, type, a: a.g, b: b.g };
        if (c.aligned) m.aligned = true;
        if (typeof c.offset === "number") m.offset = c.offset;
        if (typeof c.angle === "number") m.angle = c.angle;
        if (typeof c.ratio === "number") m.ratio = c.ratio;
        this.range(m, c.min, c.max);
        if (type === "slider") orientSlider(asm, m);
        asm.mates.push(m);
        if (type === "gear") phaseGears(asm, m);
        let warn = this.solve();
        // スライダー：軸をそろえたあとの向きのまま、軸のまわりに回らないようにする
        if (type === "slider") {
          sliderRefs(asm, m);
          warn = this.solve();
        }
        return { ok: true, message: `「${MATE_LABEL[type]}」合致（id：${id}）を付けました。${warn}\n${a.note}\n${b.note}`, changed: [a.g.comp, b.g.comp] };
      }
      case "remove": {
        const asm = this.need();
        const ids = c.ids ?? (c.id !== undefined ? [c.id] : []);
        if (!ids.length) throw new AsmScriptError("id（または ids）で取り除く部品・合致を書いてください。");
        const out: string[] = [];
        for (const id of ids) {
          const k = asm.components.find((x) => x.id === id);
          const m = asm.mates.find((x) => x.id === id);
          if (!k && !m) throw new AsmScriptError(`「${id}」という部品・合致はありません。`);
          if (k) {
            asm.components = asm.components.filter((x) => x !== k);
            const n = asm.mates.length;
            asm.mates = asm.mates.filter((x) => x.a.comp !== id && x.b.comp !== id);
            out.push(`部品「${k.name}」${n !== asm.mates.length ? `（合致 ${n - asm.mates.length} 個も）` : ""}`);
          } else {
            asm.mates = asm.mates.filter((x) => x !== m);
            out.push(`合致「${id}」`);
          }
        }
        this.solve();
        return { ok: true, message: `${out.join("・")}を取り除きました。` };
      }
      case "set_mate": {
        const asm = this.need();
        const m = asm.mates.find((x) => x.id === c.id);
        if (!m) throw new AsmScriptError(`合致「${String(c.id)}」がありません。いまの合致：${asm.mates.map((x) => `${x.id}（${MATE_LABEL[x.type]}）`).join("・") || "なし"}`);
        // 途中で止めたときは、合致を元のままにする
        const keep = structuredClone(m);
        try {
          this.checkSetMate(m, c);
        } catch (e) {
          Object.assign(m, keep);
          for (const k of ["offset", "angle", "min", "max", "aligned"] as const) if (!(k in keep)) delete m[k];
          throw e;
        }
        const v = mateValue(m);
        const warn = this.solve();
        const range = m.min !== undefined || m.max !== undefined ? `、動く範囲 ${m.min ?? "−"}〜${m.max ?? "−"}${mateUnit(m)}` : "";
        return { ok: true, message: `合致「${m.id}」（${MATE_LABEL[m.type]}）${v !== null ? `を ${r2(v)}${mateUnit(m)} にしました` : "を変えました"}${range}。${warn}`, changed: [m.a.comp, m.b.comp] };
      }
      case "pose": {
        const asm = this.need();
        const name = typeof c.name === "string" ? c.name.trim() : "";
        if (!name) throw new AsmScriptError("name（姿勢の名前）を書いてください。");
        if (c.action === "save") {
          const had = asm.poses?.some((x) => x.name === name);
          savePose(asm, name);
          return { ok: true, message: `いまの姿勢を「${name}」として${had ? "上書き" : "保存"}しました（保存した姿勢：${asm.poses!.map((x) => x.name).join("、")}）。` };
        }
        if (c.action === "apply") {
          let err: number;
          try {
            err = applyPose(asm, name);
          } catch (e) {
            throw new AsmScriptError((e as Error).message);
          }
          return { ok: true, message: `姿勢「${name}」にしました。${err > 1e-3 ? `合致をすべては満たせませんでした（誤差 ${r2(err)}）。` : ""}`, changed: asm.components.map((x) => x.id) };
        }
        if (c.action === "delete") {
          if (!asm.poses?.some((x) => x.name === name)) throw new AsmScriptError(`姿勢「${name}」はありません。`);
          asm.poses = asm.poses.filter((x) => x.name !== name);
          if (!asm.poses.length) delete asm.poses;
          return { ok: true, message: `姿勢「${name}」を消しました。` };
        }
        throw new AsmScriptError('action は "save"・"apply"・"delete" のどれかにしてください。');
      }
      case "pattern_component": {
        const src = this.comp(c.id);
        const n = Math.round(Number(c.count));
        if (!(n >= 2 && n <= 200)) throw new AsmScriptError("count（元を含めた数）は 2〜200 にしてください。");
        const made: string[] = [];
        let step: (i: number, k: AsmComponent) => void;
        if (c.by !== undefined) {
          if (!isVec3(c.by)) throw new AsmScriptError("by は [x,y,z] にしてください。");
          step = (i, k) => (k.pos = add(src.pos, mul(c.by!, i)));
        } else if (c.axis !== undefined) {
          const [q1] = rotateList([{ axis: c.axis, deg: 1 }]);
          const ax: Vec3 = unit([q1[0], q1[1], q1[2]]);
          const total = typeof c.angle === "number" ? c.angle : 360;
          const each = Math.abs(total) >= 360 ? total / n : total / (n - 1);
          if (c.about !== undefined && !isVec3(c.about)) throw new AsmScriptError("about は [x,y,z] にしてください。");
          const pivot = c.about ?? [0, 0, 0];
          step = (i, k) => rotateAbout(k, qaxis(ax, (each * i * Math.PI) / 180), pivot);
        } else throw new AsmScriptError("by（直線に並べる間隔）か、axis と angle（円形に並べる）を書いてください。");
        for (let i = 1; i < n; i++) {
          const r = await this.run({ do: "add_component", copy: src.id, grounded: !!src.grounded, ...(c.name ? { name: c.name } : {}) });
          const k = this.comp(r.changed![0]);
          k.pos = src.pos;
          k.rot = src.rot;
          step(i, k);
          made.push(k.id);
        }
        return { ok: true, message: `部品「${src.name}」を ${n} 個に並べました（増えた部品：${made.join("・")}）。合致は付けていません。`, changed: made };
      }
    }
    throw new AsmScriptError(`知らないコマンドです：${JSON.stringify((c as { do?: string }).do)}。使えるもの：new_assembly・add_component・move_component・add_mate・remove・pattern_component`);
  }

  /** コマンドを順に実行する。途中で失敗したら、そこで止める（それまでの変更は残る） */
  async runAll(cmds: AsmCommand[]): Promise<{ ok: boolean; results: AsmCommandResult[]; changed: string[] }> {
    const results: AsmCommandResult[] = [];
    const changed = new Set<string>();
    for (const [i, c] of cmds.entries()) {
      try {
        const r = await this.run(c);
        r.changed?.forEach((id) => changed.add(id));
        results.push(r);
      } catch (e) {
        results.push({ ok: false, message: `${i + 1} 番目（${(c as { do?: string })?.do}）：${(e as Error).message}` });
        return { ok: false, results, changed: [...changed] };
      }
    }
    return { ok: true, results, changed: [...changed] };
  }
}

function rotateList(v: unknown): Quat[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new AsmScriptError("rotate は [{axis:\"x\", deg:90}] のような並びにしてください。");
  return v.map((s: { axis?: unknown; deg?: unknown }) => {
    const ax: Vec3 | null = s.axis === "x" ? [1, 0, 0] : s.axis === "y" ? [0, 1, 0] : s.axis === "z" ? [0, 0, 1] : isVec3(s.axis) ? s.axis : null;
    if (!ax || len(ax) < 1e-9) throw new AsmScriptError(`rotate の axis は "x"・"y"・"z" か [x,y,z] にしてください：${JSON.stringify(s.axis)}`);
    if (typeof s.deg !== "number" || !Number.isFinite(s.deg)) throw new AsmScriptError("rotate の deg（角度）を数で書いてください。");
    return qaxis(ax, (s.deg * Math.PI) / 180);
  });
}

/** いまのアセンブリを、作り直せるコマンドの並びにする（部品はファイルの場所から読む。場所のない部品は書けない） */
export function asmToScript(asm: AsmDocument): { commands: AsmCommand[]; skipped: string[] } {
  const commands: AsmCommand[] = [{ do: "new_assembly", name: asm.name }];
  const skipped: string[] = [];
  const ok = new Set<string>();
  const firstOf = new Map<string, string>();
  for (const c of asm.components) {
    // ファイルの場所が分からない部品（ブラウザ版）は、ファイル名で書く（「最近使ったファイル」から探す）
    const key = c.source ?? c.ref?.file ?? null;
    const base = { id: c.id, name: c.name, pos: v2(c.pos), rot: c.rot.map((v) => Math.round(v * 1e6) / 1e6) as Quat, grounded: !!c.grounded, ...(c.color ? { color: c.color } : {}) };
    if (key && firstOf.has(key)) commands.push({ do: "add_component", copy: firstOf.get(key)!, ...base });
    else if (key) {
      commands.push({ do: "add_component", file: key, ...base });
      firstOf.set(key, c.id);
    } else {
      skipped.push(c.name);
      continue;
    }
    ok.add(c.id);
  }
  // 合致は、面の中心（アセンブリの座標）で指す
  for (const m of asm.mates) {
    if (!ok.has(m.a.comp) || !ok.has(m.b.comp)) continue;
    // 円筒面は、軸の上の点ではなく、面の上の点で指す（軸の上だと、同じ軸の細い円筒面と区別できない）
    const onFace = (g: MateGeom): Vec3 => {
      if (g.kind !== "axis" || !g.r) return g.point;
      const d = unit(g.dir);
      const ref: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const perp = unit(sub(ref, mul(d, dot(ref, d))));
      return add(g.point, mul(perp, g.r));
    };
    const spec = (g: MateGeom): FaceSpec => ({ comp: g.comp, point: v2(onFace(g)), local: true, kind: g.kind });
    commands.push({
      do: "add_mate",
      type: m.type,
      a: spec(m.a),
      b: spec(m.b),
      id: m.id,
      ...(m.aligned ? { aligned: true } : {}),
      ...(m.offset !== undefined ? { offset: m.offset } : {}),
      ...(m.angle !== undefined ? { angle: m.angle } : {}),
      ...(m.ratio !== undefined ? { ratio: m.ratio } : {}),
      ...(m.min !== undefined ? { min: m.min } : {}),
      ...(m.max !== undefined ? { max: m.max } : {}),
    });
  }
  return { commands, skipped };
}
