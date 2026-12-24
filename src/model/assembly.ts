// アセンブリ（組立）：部品（コンポーネント）の配置と合致（メイト）
// すべての合致を同時に解く：固定されていない部品の位置（3）と回転（3）を変数にして、
// 合致ごとの「ずれ」を 0 にする（Levenberg–Marquardt 法・最小ノルム更新。合致で決まらない方向は動かさない）。
import type { CadDocument, FaceInfo, Vec3 } from "./types";

export type Quat = [number, number, number, number]; // x, y, z, w

/** 部品の参照先ファイル（ファイルを直すとアセンブリにも反映される） */
export interface PartRef {
  /** 表示用のファイル名 */
  file: string;
  /** 最近使ったファイル（IndexedDB）の id。ファイルの場所を覚えている */
  recentId: string;
  kind: "part" | "step";
}

export interface AsmComponent {
  id: string;
  name: string;
  /** 部品の形状データ（参照先を読めないときもこれで表示できるよう、最後に読んだ内容を持っておく） */
  part: CadDocument;
  ref?: PartRef;
  /** 部品のファイルの場所（絶対パス。ファイルの中では .masm からの相対パス）。デスクトップ版と AI 連携で、読み直しに使う */
  source?: string;
  /** 表示の色（"#e07a3a" など）。パーツの色より優先する。同じパーツを色違いで入れられる */
  color?: string;
  pos: Vec3;
  rot: Quat;
  /** 固定（グラウンド）：合致で動かさない */
  grounded?: boolean;
  /** 材料（未指定ならパーツの材料） */
  material?: string;
  /** 質量を直接入力した値（g）。モーターなど、買ってくる部品の重さに使う */
  massOverride?: number;
}

/** 部品ローカル座標での面の参照 */
export interface MateGeom {
  comp: string;
  /** 平面：中心と法線 / 円筒：軸上の点と軸方向 */
  point: Vec3;
  dir: Vec3;
  kind: "plane" | "axis";
  /** 円筒面の半径（正接合致で使う） */
  r?: number;
}

export type MateType = "coincident" | "concentric" | "distance" | "parallel" | "perpendicular" | "angle" | "tangent" | "gear" | "slider";

export interface Mate {
  id: string;
  type: MateType;
  a: MateGeom;
  b: MateGeom;
  /** 向きをそろえる（平面どうしを同じ向きに：既定は向かい合わせ） */
  aligned?: boolean;
  /** 距離合致のオフセット（mm） */
  offset?: number;
  /** 角度合致の角度（°） */
  angle?: number;
  /** 歯車合致：a が 1 回転すると b が何回転するか（＝ a の歯数 ÷ b の歯数）。aligned なら同じ向きに回る（内歯車・ベルト） */
  ratio?: number;
  /** 動く範囲（距離合致・スライダーは mm、角度合致は °）。モーションと、動かしながらの干渉チェックに使う */
  min?: number;
  max?: number;
  /** スライダー：軸のまわりに回らないようにする向き（部品ごとの座標。軸に直交する向き。付けたときの向きを覚える） */
  ref?: { a: Vec3; b: Vec3 };
}

/** 姿勢（ポーズ）：部品の位置・向きと、距離・角度・スライダー合致の値をまとめて名前を付けたもの */
export interface AsmPose {
  name: string;
  comps: Record<string, { pos: Vec3; rot: Quat }>;
  /** 合致の値。null は「スライダーの位置を決めていない（自由に動く）」 */
  values: Record<string, number | null>;
}

export interface AsmDocument {
  version: 1;
  kind: "assembly";
  name: string;
  components: AsmComponent[];
  mates: Mate[];
  /** 重量制限（kg）。ロボコンのルールの重さ */
  weightLimit?: number;
  /** 干渉チェックで無視する部品の組（歯車のかみ合いなど、わざと重ねている所）。部品の id の組 */
  interferenceIgnore?: [string, string][];
  /** 保存した姿勢（ケージを上げた状態・下げた状態など） */
  poses?: AsmPose[];
}

// ---------- 合致の値・動く範囲・姿勢 ----------
/** 値を持つ合致（距離・角度・スライダーの位置）。スライダーは位置を決めていなければ null */
export function mateValue(m: Mate): number | null {
  if (m.type === "distance" || m.type === "slider") return m.offset ?? null;
  if (m.type === "angle") return m.angle ?? null;
  return null;
}
/** 値を動かせる合致か（動く範囲を付けられる） */
export const hasValue = (m: Mate) => m.type === "distance" || m.type === "angle" || m.type === "slider";
export function setMateValue(m: Mate, v: number) {
  if (m.type === "angle") m.angle = v;
  else m.offset = v;
}
export const mateUnit = (m: Mate) => (m.type === "angle" ? "°" : "mm");

/** いまの合致の値（スライダーで位置を決めていなければ、いまの軸に沿った位置）。部品がなければ null */
export function currentMateValue(doc: AsmDocument, m: Mate): number | null {
  const v = mateValue(m);
  if (v !== null || m.type !== "slider") return v;
  const A = doc.components.find((c) => c.id === m.a.comp), B = doc.components.find((c) => c.id === m.b.comp);
  if (!A || !B) return null;
  return dot(sub(toWorld(B, m.b.point), toWorld(A, m.a.point)), unit(dirWorld(A, m.a.dir)));
}

/**
 * スライダーの軸の向きを、アセンブリの座標でいちばん大きい成分が + になる向きにそろえる（+Y の軸なら、値が大きいほど上）。
 * 円筒面の軸の向きは面の作り方でどちらにもなるので、位置の値の向きが分かりやすいように
 */
export function orientSlider(doc: AsmDocument, m: Mate) {
  const A = doc.components.find((c) => c.id === m.a.comp);
  if (!A) return;
  const d = dirWorld(A, m.a.dir);
  const big = [0, 1, 2].reduce((k, i) => (Math.abs(d[i]) > Math.abs(d[k]) + 1e-9 ? i : k), 0);
  if (d[big] < 0) m.a = { ...m.a, dir: mul(m.a.dir, -1) };
}

/** スライダー合致を付けたときの、回らないようにする向きを覚える（いまの部品の向きのまま） */
export function sliderRefs(doc: AsmDocument, m: Mate) {
  const A = doc.components.find((c) => c.id === m.a.comp), B = doc.components.find((c) => c.id === m.b.comp);
  if (!A || !B) return;
  const da = unit(dirWorld(A, m.a.dir));
  const any: Vec3 = Math.abs(da[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const w = unit(cross(da, any));
  const inv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
  m.ref = { a: qrot(inv(A.rot), w), b: qrot(inv(B.rot), w) };
}

/** いまの姿勢を、名前を付けて保存する（同じ名前があれば上書き） */
export function savePose(doc: AsmDocument, name: string): AsmPose {
  const p: AsmPose = { name, comps: {}, values: {} };
  for (const c of doc.components) p.comps[c.id] = { pos: [...c.pos] as Vec3, rot: [...c.rot] as Quat };
  for (const m of doc.mates) {
    const v = mateValue(m);
    if (v !== null) p.values[m.id] = v;
    else if (m.type === "slider") p.values[m.id] = null;
  }
  const list = (doc.poses ??= []);
  const i = list.findIndex((x) => x.name === name);
  if (i >= 0) list[i] = p;
  else list.push(p);
  return p;
}

/** 保存した姿勢にする。そのあとに足した部品・合致はそのまま。残った合致の誤差を返す */
export function applyPose(doc: AsmDocument, name: string): number {
  const p = doc.poses?.find((x) => x.name === name);
  if (!p) throw new Error(`姿勢「${name}」はありません。保存した姿勢：${(doc.poses ?? []).map((x) => x.name).join("、") || "なし"}`);
  for (const c of doc.components) {
    const s = p.comps[c.id];
    if (s) ((c.pos = [...s.pos] as Vec3), (c.rot = [...s.rot] as Quat));
  }
  for (const m of doc.mates) {
    const v = p.values[m.id];
    if (v === undefined || !hasValue(m)) continue;
    if (v === null) delete m.offset;
    else setMateValue(m, v);
  }
  return doc.mates.length ? solveAssembly(doc) : 0;
}

/**
 * 合致の値を from から to まで steps 回に分けて動かし、それぞれの姿勢で check を呼ぶ（動かしながらの干渉チェックなど）。
 * 終わったら、部品の位置と合致の値を元に戻す
 */
export async function sweepMate<T>(doc: AsmDocument, mateId: string, from: number, to: number, steps: number, check: (value: number, err: number) => Promise<T> | T): Promise<{ value: number; err: number; result: T }[]> {
  const m = doc.mates.find((x) => x.id === mateId);
  if (!m || !hasValue(m)) throw new Error(`合致「${mateId}」は、値を動かせる合致（距離・角度・スライダー）ではありません。`);
  const base = doc.components.map((c) => ({ pos: c.pos, rot: c.rot }));
  const old = mateValue(m);
  const out: { value: number; err: number; result: T }[] = [];
  const n = Math.max(1, Math.round(steps));
  try {
    for (let i = 0; i <= n; i++) {
      const v = from + ((to - from) * i) / n;
      setMateValue(m, v);
      const err = solveAssembly(doc);
      out.push({ value: v, err, result: await check(v, err) });
    }
  } finally {
    doc.components.forEach((c, i) => ((c.pos = base[i].pos), (c.rot = base[i].rot)));
    if (old === null) delete m.offset;
    else setMateValue(m, old);
  }
  return out;
}

/** 干渉チェックで、この部品の組を無視するか */
export function ignoredPair(asm: AsmDocument, a: string, b: string): boolean {
  return (asm.interferenceIgnore ?? []).some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

export const MATE_LABEL: Record<MateType, string> = { coincident: "一致", concentric: "同心", distance: "距離", parallel: "平行", perpendicular: "垂直", angle: "角度", tangent: "正接", gear: "歯車", slider: "スライダー" };

// ---------- ベクトル・クォータニオン ----------
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));

export const QI: Quat = [0, 0, 0, 1];
export function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}
export function qrot(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const u: Vec3 = [x, y, z];
  const t = mul(cross(u, v), 2);
  return add(add(v, mul(t, w)), cross(u, t));
}
export function qaxis(axis: Vec3, angleRad: number): Quat {
  const a = unit(axis);
  const s = Math.sin(angleRad / 2);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(angleRad / 2)];
}
/** from を to に重ねる最小回転 */
export function qbetween(from: Vec3, to: Vec3): Quat {
  const f = unit(from), t = unit(to);
  const d = dot(f, t);
  if (d > 1 - 1e-12) return QI;
  if (d < -1 + 1e-12) {
    // 180° 回転：from に垂直な任意の軸
    let ax = cross([1, 0, 0], f);
    if (len(ax) < 1e-6) ax = cross([0, 1, 0], f);
    return qaxis(ax, Math.PI);
  }
  const c = cross(f, t);
  const q: Quat = [c[0], c[1], c[2], 1 + d];
  const n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

// ---------- 配置 ----------
export const toWorld = (c: AsmComponent, p: Vec3): Vec3 => add(qrot(c.rot, p), c.pos);
export const dirWorld = (c: AsmComponent, d: Vec3): Vec3 => qrot(c.rot, d);

/** コンポーネントを、点 pivot を中心に回転 */
export function rotateAbout(c: AsmComponent, q: Quat, pivot: Vec3) {
  c.rot = qmul(q, c.rot);
  c.pos = add(qrot(q, sub(c.pos, pivot)), pivot);
}

/** 1つの合致を、動かす側を動かして満たす */
function applyMate(doc: AsmDocument, m: Mate) {
  const A0 = doc.components.find((c) => c.id === m.a.comp);
  const B0 = doc.components.find((c) => c.id === m.b.comp);
  if (!A0 || !B0 || A0 === B0 || m.type === "gear") return;
  // 動かす側：固定でない方（両方固定なら何もしない）。既定は b を動かす
  let [A, B, ga, gb] = [A0, B0, m.a, m.b];
  if (B.grounded && !A.grounded) [A, B, ga, gb] = [B0, A0, m.b, m.a];
  if (B.grounded) return;
  const pa = toWorld(A, ga.point), da = unit(dirWorld(A, ga.dir));
  const pb = toWorld(B, gb.point), db = unit(dirWorld(B, gb.dir));
  if (m.type !== "coincident" && m.type !== "distance" && m.type !== "concentric" && m.type !== "slider") {
    // 向きだけ合わせる（平行・垂直・角度・正接）：仕上げは同時ソルバーに任せる
    const same = ga.kind === gb.kind;
    if (m.type === "parallel" && same) rotateAbout(B, qbetween(db, dot(db, da) >= 0 ? da : mul(da, -1)), pb);
    else if ((m.type === "parallel" && !same) || (m.type === "perpendicular" && same) || (m.type === "tangent" && !same)) {
      const proj = sub(db, mul(da, dot(db, da)));
      if (len(proj) > 1e-9) rotateAbout(B, qbetween(db, unit(proj)), pb);
    } else if (m.type === "perpendicular" || m.type === "tangent") rotateAbout(B, qbetween(db, dot(db, da) >= 0 ? da : mul(da, -1)), pb);
    return;
  }
  if (m.type === "coincident" || m.type === "distance") {
    // 平面の法線を向かい合わせ（aligned なら同じ向き）にそろえる
    const target = m.aligned ? da : mul(da, -1);
    rotateAbout(B, qbetween(db, target), pb);
    // 法線方向にだけ移動して、平面を重ねる（距離合致はオフセット）
    const pb2 = toWorld(B, gb.point);
    const gap = dot(sub(pb2, pa), da) - (m.type === "distance" ? (m.offset ?? 0) : 0);
    B.pos = sub(B.pos, mul(da, gap));
  } else {
    // 同心：軸の向きをそろえ（近い方の向き）、軸に直交する方向だけ移動
    const target = dot(db, da) >= 0 ? da : mul(da, -1);
    rotateAbout(B, qbetween(db, target), pb);
    const pb2 = toWorld(B, gb.point);
    const off = sub(pb2, pa);
    const perp = sub(off, mul(da, dot(off, da)));
    B.pos = sub(B.pos, perp);
    // スライダーの位置（a から見た b の、軸に沿った位置。b を動かすときだけ合わせる）
    if (m.type === "slider" && m.offset !== undefined && B === B0) B.pos = add(B.pos, mul(da, m.offset - dot(off, da)));
  }
}

/** 向きのずれ（無次元）を mm と同じくらいの重みにする係数 */
const W = 10;

/** 合致の「ずれ」（すべて 0 なら満たされている） */
export function mateResiduals(doc: AsmDocument, m: Mate): number[] {
  const A = doc.components.find((c) => c.id === m.a.comp), B = doc.components.find((c) => c.id === m.b.comp);
  if (!A || !B) return [];
  const pa = toWorld(A, m.a.point), da = unit(dirWorld(A, m.a.dir));
  const pb = toWorld(B, m.b.point), db = unit(dirWorld(B, m.b.dir));
  if (m.type === "gear") return []; // 歯車合致は回転の連動だけ（位置は決めない）
  const same = m.a.kind === m.b.kind;
  const v3w = (v: Vec3) => [v[0] * W, v[1] * W, v[2] * W];
  switch (m.type) {
    case "coincident":
    case "distance": {
      // 平面どうし：法線を向かい合わせ（aligned なら同じ向き）、法線方向の間隔 = 0（距離合致はオフセット）
      const target = m.aligned ? da : mul(da, -1);
      return [...v3w(sub(db, target)), dot(sub(pb, pa), da) - (m.type === "distance" ? (m.offset ?? 0) : 0)];
    }
    case "concentric": {
      const off = sub(pb, pa);
      return [...v3w(cross(da, db)), ...sub(off, mul(da, dot(off, da)))];
    }
    case "slider": {
      // 同心と同じく軸をそろえ、さらに軸のまわりに回らない。offset があれば、軸に沿った位置も決める
      const off = sub(pb, pa);
      const out = [...v3w(cross(da, db)), ...sub(off, mul(da, dot(off, da)))];
      if (m.ref) out.push(dot(cross(unit(dirWorld(A, m.ref.a)), unit(dirWorld(B, m.ref.b))), da) * W);
      if (m.offset !== undefined) out.push(dot(off, da) - m.offset);
      return out;
    }
    case "parallel":
      // 同じ種類（面・面／軸・軸）は向きが平行、面と軸は「軸が面に沿う」＝法線と軸が直交
      return same ? v3w(cross(da, db)) : [dot(da, db) * W];
    case "perpendicular":
      return same ? [dot(da, db) * W] : v3w(cross(da, db));
    case "angle": {
      const t = ((m.angle ?? 90) * Math.PI) / 180;
      const b2 = m.aligned ? mul(db, -1) : db;
      return [(Math.atan2(len(cross(da, b2)), dot(da, b2)) - t) * W];
    }
    case "tangent": {
      if (same) {
        // 円筒どうし：軸が平行で、軸の間隔 = 半径の和（aligned なら内側で接する：半径の差）
        const off = sub(pb, pa);
        const d = len(sub(off, mul(da, dot(off, da))));
        const want = m.aligned ? Math.abs((m.a.r ?? 0) - (m.b.r ?? 0)) : (m.a.r ?? 0) + (m.b.r ?? 0);
        return [...v3w(cross(da, db)), d - want];
      }
      // 平面と円筒：軸が平面と平行で、軸から平面までの距離 = 半径（既定は法線の側）
      const [pp, n, pc, ax, cyl] = m.a.kind === "plane" ? [pa, da, pb, db, m.b] : [pb, db, pa, da, m.a];
      return [dot(n, ax) * W, dot(sub(pc, pp), n) - (m.aligned ? -1 : 1) * (cyl.r ?? 0)];
    }
  }
}

export function mateError(doc: AsmDocument, m: Mate): number {
  return Math.max(0, ...mateResiduals(doc, m).map(Math.abs));
}

/** すべての合致を同時に満たす（doc を直接書き換える）。残った誤差を返す */
export function solveAssembly(doc: AsmDocument): number {
  if (!doc.mates.length) return 0;
  let err = lmSolve(doc);
  if (err > 1e-6) {
    // 向きが反対など、初めの位置が離れすぎていて解けないとき：順番に合わせて近づけてから解き直す
    const backup = doc.components.map((c) => ({ pos: c.pos, rot: c.rot }));
    for (let i = 0; i < 12; i++) for (const m of doc.mates) applyMate(doc, m);
    const err2 = lmSolve(doc);
    if (err2 < err) err = err2;
    else doc.components.forEach((c, i) => ((c.pos = backup[i].pos), (c.rot = backup[i].rot)));
  }
  // それでも解けないとき：ちょうど平行など「どちらへ回せばよいか決まらない」位置で止まっていることがある。
  // 少しだけ回してから解き直す（何通りか試して一番よいものを使う）
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let k = 0; k < 6 && err > 1e-6; k++) {
    const backup = doc.components.map((c) => ({ pos: c.pos, rot: c.rot }));
    for (const c of movable(doc)) c.rot = qnorm(qmul(qaxis([rnd(), rnd(), rnd()], 0.05 * (k + 1)), c.rot));
    const e = lmSolve(doc);
    if (e < err) err = e;
    else doc.components.forEach((c, i) => ((c.pos = backup[i].pos), (c.rot = backup[i].rot)));
  }
  return err;
}

/** 合致で動ける部品（固定されていない・合致がある） */
function movable(doc: AsmDocument) {
  const ids = new Set(doc.mates.flatMap((m) => [m.a.comp, m.b.comp]));
  return doc.components.filter((c) => !c.grounded && ids.has(c.id));
}

/** 変数（部品ごとに 移動 3 + 回転ベクトル 3）だけ部品を動かす */
function applyDelta(comps: AsmComponent[], x: number[]) {
  comps.forEach((c, i) => {
    const t: Vec3 = [x[i * 6], x[i * 6 + 1], x[i * 6 + 2]];
    const r: Vec3 = [x[i * 6 + 3], x[i * 6 + 4], x[i * 6 + 5]];
    const ang = len(r);
    if (ang > 1e-15) c.rot = qnorm(qmul(qaxis(r, ang), c.rot));
    c.pos = add(c.pos, t);
  });
}
const qnorm = (q: Quat): Quat => {
  const n = Math.hypot(...q) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};

/** 合致の残差。extra：ドラッグのときに足す「引っぱる」残差 */
function allResiduals(doc: AsmDocument, extra?: () => number[]) {
  const f = doc.mates.flatMap((m) => mateResiduals(doc, m));
  return extra ? [...f, ...extra()] : f;
}

function jacobian(doc: AsmDocument, comps: AsmComponent[], extra?: () => number[]): number[][] {
  const n = comps.length * 6;
  const res = () => allResiduals(doc, extra);
  const f0 = res();
  const J = f0.map(() => new Array(n).fill(0));
  const h = 1e-6;
  for (let j = 0; j < n; j++) {
    const save = comps.map((c) => ({ pos: c.pos, rot: c.rot }));
    const dx = new Array(n).fill(0);
    dx[j] = h;
    applyDelta(comps, dx);
    const fp = res();
    comps.forEach((c, i) => ((c.pos = save[i].pos), (c.rot = save[i].rot)));
    dx[j] = -h;
    applyDelta(comps, dx);
    const fm = res();
    comps.forEach((c, i) => ((c.pos = save[i].pos), (c.rot = save[i].rot)));
    for (let i = 0; i < f0.length; i++) J[i][j] = (fp[i] - fm[i]) / (2 * h);
  }
  return J;
}

function solveSym(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k) for (let k2 = c; k2 <= n; k2++) M[r][k2] -= k * M[c][k2];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** LM 法（最小ノルム更新：(J Jᵀ + λI) y = −f、Δ = Jᵀ y） */
function lmSolve(doc: AsmDocument, maxIter = 200, extra?: () => number[], only?: AsmComponent[]): number {
  const comps = only ?? movable(doc);
  let f = allResiduals(doc, extra);
  const cost = (v: number[]) => v.reduce((s, a) => s + a * a, 0);
  let c0 = cost(f);
  if (!comps.length) return Math.max(0, ...f.map(Math.abs));
  let lambda = 1e-3;
  for (let it = 0; it < maxIter && Math.max(0, ...f.map(Math.abs)) > (extra ? 0 : 1e-9); it++) {
    const J = jacobian(doc, comps, extra);
    const m = f.length, n = comps.length * 6;
    const A = J.map((ri) => J.map((rk) => ri.reduce((s, v, j) => s + v * rk[j], 0)));
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const y = solveSym(A.map((row, i) => row.map((v, k) => (i === k ? v + lambda : v))), f.map((v) => -v));
      if (!y) {
        lambda *= 10;
        continue;
      }
      const dx = new Array(n).fill(0);
      for (let j = 0; j < n; j++) for (let i = 0; i < m; i++) dx[j] += J[i][j] * y[i];
      const save = comps.map((c) => ({ pos: c.pos, rot: c.rot }));
      applyDelta(comps, dx);
      const fn = allResiduals(doc, extra);
      const cn = cost(fn);
      if (Number.isFinite(cn) && cn < c0) {
        f = fn;
        c0 = cn;
        // ドラッグ（方程式より条件が多い）では、λ を小さくしすぎると計算が不安定になるので下限を上げる
        lambda = Math.max(lambda / 10, extra ? 1e-6 : 1e-12);
        improved = true;
        break;
      }
      comps.forEach((c, i) => ((c.pos = save[i].pos), (c.rot = save[i].rot)));
      lambda *= 10;
    }
    if (!improved) break;
  }
  return Math.max(0, ...f.map(Math.abs));
}

/**
 * ドラッグ：部品 compId の、部品の中の点 grab（つかんだ所）を、target へ近づける。合致は守る。
 * 1) 合致の残差と「つかんだ点 − 目標」の残差（重み小さめ）を一緒に小さくする（つり合う所まで動く）
 * 2) 合致だけでもう一度解いて、合致をきっちり満たす
 * 合致の無い部品は、そのまま平行移動する。戻り値：合致の残りの誤差
 */
export function dragSolve(doc: AsmDocument, compId: string, grab: Vec3, target: Vec3): number {
  const c = doc.components.find((x) => x.id === compId);
  if (!c || c.grounded) return 0;
  const world = () => add(qrot(c.rot, grab), c.pos);
  const mov = movable(doc);
  if (!mov.includes(c)) {
    c.pos = add(c.pos, sub(target, world()));
    return 0;
  }
  const W = 0.1;
  lmSolve(doc, 100, () => sub(world(), target).map((v) => v * W), mov);
  return lmSolve(doc, 100);
}

/** 合致で決まっていない動き（自由度）の数。0 なら完全に位置が決まっている */
export function assemblyDof(doc: AsmDocument): { dof: number; free: string[] } {
  const comps = doc.components.filter((c) => !c.grounded);
  if (!comps.length) return { dof: 0, free: [] };
  const J = doc.mates.length ? jacobian(doc, comps) : [];
  const n = comps.length * 6;
  // ランク（ガウスの消去法）と、部品ごとに動ける方向が残るか
  const M = J.map((r) => r.slice());
  const piv: number[] = [];
  let row = 0;
  for (let c = 0; c < n && row < M.length; c++) {
    let p = row;
    for (let r = row + 1; r < M.length; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-7) continue;
    [M[row], M[p]] = [M[p], M[row]];
    for (let r = 0; r < M.length; r++) {
      if (r === row) continue;
      const k = M[r][c] / M[row][c];
      if (k) for (let k2 = c; k2 < n; k2++) M[r][k2] -= k * M[row][k2];
    }
    piv.push(c);
    row++;
  }
  const freeCols = new Set([...Array(n).keys()].filter((c) => !piv.includes(c)));
  const free = comps.filter((_, i) => [0, 1, 2, 3, 4, 5].some((k) => freeCols.has(i * 6 + k))).map((c) => c.id);
  return { dof: n - piv.length, free };
}

/**
 * 分解図：部品ごとの表示のずらし量。
 * 固定部品から合致をたどり、合致の向き（穴の軸・面の法線）に沿って相手から離れる方向へずらす。
 * 合致の先にある部品ほど、手前の部品のずらし量に足していくので、重なった部品が順に分かれる。
 */
export function explodeOffsets(doc: AsmDocument, centers: Map<string, Vec3>, dist: number): Map<string, Vec3> {
  const out = new Map<string, Vec3>();
  const comps = doc.components;
  if (!comps.length) return out;
  const roots = comps.filter((c) => c.grounded);
  const queue = (roots.length ? roots : [comps[0]]).map((c) => c.id);
  queue.forEach((id) => out.set(id, [0, 0, 0]));
  while (queue.length) {
    const pid = queue.shift()!;
    const P = comps.find((c) => c.id === pid)!;
    // この部品につながる部品ごとに、どの合致の向きで離すかを決める
    const kids = new Map<string, { m: Mate; gp: MateGeom }[]>();
    for (const m of doc.mates) {
      const [gp, gc] = m.a.comp === pid ? [m.a, m.b] : m.b.comp === pid ? [m.b, m.a] : [null, null];
      if (!gp || !gc || out.has(gc.comp) || m.type === "gear") continue;
      if (!kids.has(gc.comp)) kids.set(gc.comp, []);
      kids.get(gc.comp)!.push({ m, gp });
    }
    for (const [cid, list] of kids) {
      const C = comps.find((c) => c.id === cid);
      if (!C || C.grounded) continue;
      // 面を向かい合わせる合致があれば、相手の面の向き（相手の外側）へ。なければ軸・面の向きで、部品のある側へ
      const face = list.find((x) => (x.m.type === "coincident" || x.m.type === "distance") && !x.m.aligned && x.gp.kind === "plane");
      const pick = face ?? list.find((x) => x.m.type === "concentric") ?? list[0];
      const d = unit(dirWorld(P, pick.gp.dir));
      const rel = sub(centers.get(C.id) ?? C.pos, centers.get(P.id) ?? P.pos);
      const s = face ? 1 : dot(rel, d) >= 0 ? 1 : -1;
      out.set(C.id, add(out.get(pid)!, mul(d, s * dist)));
      queue.push(C.id);
    }
  }
  // 合致のない部品は、全体の中心から外へ
  const all = [...centers.values()];
  const mid: Vec3 = all.length ? mul(all.reduce((s, v) => add(s, v), [0, 0, 0] as Vec3), 1 / all.length) : [0, 0, 0];
  for (const c of comps) {
    if (out.has(c.id)) continue;
    const v = sub(centers.get(c.id) ?? c.pos, mid);
    out.set(c.id, mul(len(v) > 1e-6 ? unit(v) : [0, 1, 0], dist));
  }
  return out;
}

// ---------- モーション（歯車の連動） ----------

/** 部品の回転軸（ワールド座標）：歯車合致の軸、なければ同心合致の軸 */
export function rotationAxis(doc: AsmDocument, compId: string): { point: Vec3; dir: Vec3 } | null {
  const c = doc.components.find((x) => x.id === compId);
  if (!c) return null;
  const pick = (types: MateType[]) => {
    for (const m of doc.mates) {
      if (!types.includes(m.type)) continue;
      const g = m.a.comp === compId ? m.a : m.b.comp === compId ? m.b : null;
      if (g?.kind === "axis") return { point: toWorld(c, g.point), dir: unit(dirWorld(c, g.dir)) };
    }
    return null;
  };
  return pick(["gear"]) ?? pick(["concentric"]);
}

/** 歯車合致でつながった部品（モーションで回す候補） */
export function gearTrain(doc: AsmDocument): string[] {
  const ids = new Set<string>();
  for (const m of doc.mates) if (m.type === "gear") ids.add(m.a.comp).add(m.b.comp);
  return doc.components.filter((c) => ids.has(c.id)).map((c) => c.id);
}

/**
 * モーション：driver を自分の軸まわりに angle（ラジアン）回し、歯車合致でつながった部品を連動して回す。
 * 外歯車どうしは逆向き（aligned なら同じ向き）に、歯数の比で回る。doc を直接書き換える。
 * 戻り値：部品ごとの回転角（driver の軸の向きを基準にしたラジアン）
 */
export function driveGears(doc: AsmDocument, driverId: string, angle: number): Map<string, number> {
  const turned = new Map<string, number>();
  const ax0 = rotationAxis(doc, driverId);
  if (!ax0) return turned;
  // 基準の向き：driver の軸。平行な軸の部品は、この向きのまわりの角度で連動を計算する
  const ref = ax0.dir;
  const axes = new Map<string, { point: Vec3; dir: Vec3 }>();
  for (const c of doc.components) {
    const a = rotationAxis(doc, c.id);
    if (a) axes.set(c.id, a);
  }
  turned.set(driverId, angle);
  const queue = [driverId];
  while (queue.length) {
    const id = queue.shift()!;
    const th = turned.get(id)!;
    for (const m of doc.mates) {
      if (m.type !== "gear") continue;
      const other = m.a.comp === id ? m.b.comp : m.b.comp === id ? m.a.comp : null;
      if (!other || turned.has(other)) continue;
      const r = m.ratio && m.ratio > 0 ? m.ratio : 1;
      // a が θ 回ると b は ratio·θ。外歯車なら逆向き
      const k = (m.a.comp === id ? r : 1 / r) * (m.aligned ? 1 : -1);
      turned.set(other, th * k);
      queue.push(other);
    }
  }
  for (const [id, th] of turned) {
    const c = doc.components.find((x) => x.id === id);
    const a = axes.get(id);
    if (!c || !a || Math.abs(th) < 1e-15) continue;
    // 軸の向きが基準と逆なら、同じ回転は逆向きの角度になる
    const s = dot(a.dir, ref) >= 0 ? 1 : -1;
    rotateAbout(c, qaxis(a.dir, th * s), a.point);
  }
  return turned;
}

type GearInfo = { teeth: number; module: number; rotation?: number; center?: [number, number]; plane: { origin: Vec3; xDir: Vec3; normal: Vec3 } };
const gearOf = (part: CadDocument) => part.features.find((f) => f.type === "gear" && !f.suppressed) as GearInfo | undefined;

/**
 * 歯車合致を付けたとき、歯と歯がぶつからないように、片方の歯車を自分の軸まわりに少し回す
 * （相手の歯が、こちらの歯と歯のあいだに入る位置）。外歯車どうしのときだけ。回した角度（ラジアン）を返す
 */
export function phaseGears(doc: AsmDocument, m: Mate): number {
  if (m.type !== "gear" || m.aligned) return 0;
  let A = doc.components.find((c) => c.id === m.a.comp), B = doc.components.find((c) => c.id === m.b.comp);
  if (!A || !B) return 0;
  if (B.grounded && !A.grounded) [A, B] = [B, A];
  const ga = gearOf(A.part), gb = gearOf(B.part);
  if (!ga || !gb) return 0;
  const yOf = (p: GearInfo["plane"]) => unit(cross(p.normal, p.xDir));
  const centerOf = (g: GearInfo): Vec3 => {
    const y = yOf(g.plane), c = g.center ?? [0, 0];
    return add(g.plane.origin, add(mul(unit(g.plane.xDir), c[0]), mul(y, c[1])));
  };
  /** 歯の 1 本の向き（部品の座標）：平面の X 方向を、歯車の回転（°）だけ回したもの */
  const toothOf = (g: GearInfo): Vec3 => {
    const t = ((g.rotation ?? 0) * Math.PI) / 180;
    return add(mul(unit(g.plane.xDir), Math.cos(t)), mul(yOf(g.plane), Math.sin(t)));
  };
  const n = unit(dirWorld(A, ga.plane.normal));
  const cA = toWorld(A, centerOf(ga)), cB = toWorld(B, centerOf(gb));
  const d = sub(cB, cA);
  const uRaw = sub(d, mul(n, dot(d, n)));
  if (len(uRaw) < 1e-6) return 0;
  const u = unit(uRaw);
  const ang = (v: Vec3) => Math.atan2(dot(cross(u, v), n), dot(u, v));
  const pA = (2 * Math.PI) / ga.teeth, pB = (2 * Math.PI) / gb.teeth;
  const wrap = (x: number, p: number) => x - p * Math.round(x / p);
  // A の歯が中心線からどれだけずれているか
  const a0 = wrap(ang(dirWorld(A, toothOf(ga))), pA);
  // A の歯が中心線上にあるとき、B は「歯と歯のあいだ」を A に向ける（B から見て A は角度 π の方向）。
  // そこから A を a0 回すと、B は逆向きに a0·zA/zB 回る
  const target = Math.PI + pB / 2 - a0 * (ga.teeth / gb.teeth);
  const delta = wrap(target - ang(dirWorld(B, toothOf(gb))), pB);
  if (Math.abs(delta) > 1e-9) rotateAbout(B, qaxis(n, delta), cB);
  return delta;
}

/** 部品の歯車の歯数（パーツに歯車フィーチャーがあれば） */
export function gearTeeth(part: CadDocument): number | null {
  const g = part.features.find((f) => f.type === "gear" && !f.suppressed) as { teeth: number; module: number } | undefined;
  return g ? g.teeth : null;
}
export function gearModule(part: CadDocument): number | null {
  const g = part.features.find((f) => f.type === "gear" && !f.suppressed) as { teeth: number; module: number } | undefined;
  return g ? g.module : null;
}

/** 部品の STEP のインポート（STEP をそのまま入れた部品なら、その 1 つ）。なければ null */
export function stepImport(part: CadDocument): { exclude?: number[]; data: string } | null {
  const f = part.features.length === 1 ? part.features[0] : null;
  return f && f.type === "import" && f.format === "step" ? f : null;
}

/** 部品を読み直したとき、前に外していた STEP のボディを、新しい部品でも外す */
export function keepStepExclude(old: CadDocument, next: CadDocument): CadDocument {
  const a = stepImport(old), b = stepImport(next);
  if (a?.exclude?.length && b && !b.exclude) b.exclude = [...a.exclude];
  return next;
}

/** STEP ファイルを「インポートだけのパーツ」として包む */
export function stepPart(fileName: string, data: string): CadDocument {
  const name = fileName.replace(/\.(step|stp)$/i, "");
  return { version: 1, name, features: [{ id: "imp", type: "import", name, format: "step", fileName, data, op: "new" }] };
}

/**
 * 部品の形が変わったあと、合致で使っている面を新しい形状の中から探し直す。
 * 平面：同じ向きの平面のうち、もとの面にいちばん近いもの。円筒：同じ向きの軸のうち、もとの軸にいちばん近いもの。
 * 見つからなければ null（合致が壊れた）。
 */
export function resnapGeom(g: MateGeom, faces: FaceInfo[]): MateGeom | null {
  const d0 = unit(g.dir);
  let best: { score: number; geom: MateGeom } | null = null;
  for (const f of faces) {
    if (g.kind === "plane" && f.normal) {
      const n = unit(f.normal);
      if (dot(n, d0) < 0.9999) continue;
      const off = Math.abs(dot(sub(f.center, g.point), d0)); // 面と面の間隔
      const lateral = len(sub(f.center, g.point));
      const score = off * 1000 + lateral;
      if (!best || score < best.score) best = { score, geom: { ...g, point: f.center, dir: n } };
    } else if (g.kind === "axis" && f.axis) {
      const a = unit(f.axis.dir);
      if (Math.abs(dot(a, d0)) < 0.9999) continue;
      const v = sub(f.axis.point, g.point);
      const perp = len(sub(v, mul(d0, dot(v, d0)))); // 軸と軸の距離
      if (!best || perp < best.score) best = { score: perp, geom: { ...g, point: f.axis.point, dir: dot(a, d0) >= 0 ? a : mul(a, -1) } };
    }
  }
  return best?.geom ?? null;
}

export function newAssembly(name = "無題のアセンブリ"): AsmDocument {
  return { version: 1, kind: "assembly", name, components: [], mates: [] };
}
