// スケッチの複写：ミラー（対称コピー）と、直線パターン・円形パターン（並べてコピー）
import type { SketchData, SkConstraint, SkEntity } from "../model/types";
import { addConstraint, addPoint, entityPointIds, isDimension, uid } from "./ops";
import { solveSketch } from "./solver";

type P = [number, number];

/** 複写の対象：選択のうち、線・円・円弧・スプライン・文字（点や拘束は除く） */
export function copyTargets(sk: SketchData, ids: Iterable<string>): SkEntity[] {
  const set = new Set(ids);
  return sk.entities.filter((e) => set.has(e.id));
}

/** 文字の輪郭の座標を変換する（種類の印 0/1 はそのまま） */
export function mapContour(c: number[], f: (p: P) => P): number[] {
  const out = c.slice();
  const put = (i: number) => {
    const [x, y] = f([c[i], c[i + 1]]);
    out[i] = Math.round(x * 1e4) / 1e4;
    out[i + 1] = Math.round(y * 1e4) / 1e4;
  };
  put(0);
  let i = 2;
  while (i < c.length) {
    if (c[i] === 0) {
      put(i + 1);
      i += 3;
    } else {
      put(i + 1), put(i + 3), put(i + 5);
      i += 7;
    }
  }
  return out;
}

/**
 * 要素をまとめて写す。xf：点の移し方。reuse：その点を新しく作らずに使い回すとき、その点 id を返す。
 * 戻り値：元の点 id → 新しい点 id、元の要素 id → 新しい要素 id
 */
function copyEntities(
  sk: SketchData,
  ents: SkEntity[],
  xf: (p: P) => P,
  opts: { mirror?: boolean; rot?: number; reuse?: (id: string) => string | null } = {},
): { pmap: Map<string, string>; emap: Map<string, string> } {
  const pmap = new Map<string, string>();
  const emap = new Map<string, string>();
  const byId = new Map(sk.points.map((p) => [p.id, p]));
  const np = (id: string) => {
    let n = pmap.get(id);
    if (n) return n;
    n = opts.reuse?.(id) ?? undefined;
    if (!n) {
      const p = byId.get(id)!;
      const [x, y] = xf([p.x, p.y]);
      n = addPoint(sk, x, y).id;
    }
    pmap.set(id, n);
    return n;
  };
  for (const e of ents) {
    const cons = e.construction ? { construction: true } : {};
    let c: SkEntity;
    if (e.type === "line") c = { id: uid("l"), type: "line", p1: np(e.p1), p2: np(e.p2), ...cons };
    else if (e.type === "circle") c = { id: uid("ci"), type: "circle", c: np(e.c), r: e.r, ...cons };
    // 円弧は「始点から終点へ反時計回り」なので、裏返すと向きが逆になる → 始点と終点を入れ替える
    else if (e.type === "arc") c = opts.mirror ? { id: uid("a"), type: "arc", c: np(e.c), p1: np(e.p2), p2: np(e.p1), ...cons } : { id: uid("a"), type: "arc", c: np(e.c), p1: np(e.p1), p2: np(e.p2), ...cons };
    else if (e.type === "spline") c = { id: uid("s"), type: "spline", pts: e.pts.map(np), ...cons };
    else if (e.type === "ellipse") c = { id: uid("el"), type: "ellipse", c: np(e.c), p: np(e.p), r: e.r, ...cons };
    else {
      const rot = opts.rot ?? 0;
      const cs = Math.cos(rot), sn = Math.sin(rot);
      c = { id: uid("t"), type: "text", p: np(e.p), text: e.text, size: e.size, contours: rot ? e.contours.map((k) => mapContour(k, ([x, y]) => [x * cs - y * sn, x * sn + y * cs])) : e.contours.map((k) => k.slice()), ...cons };
    }
    sk.entities.push(c);
    emap.set(e.id, c.id);
  }
  return { pmap, emap };
}

// ---------------- ミラー ----------------

/**
 * 軸の線 axisId に対して、要素を対称にコピーする。
 * 対応する点どうしに「対称」拘束を付けるので、元を動かすとコピーも付いてくる（SOLIDWORKS の「エンティティのミラー」と同じ）。
 * 戻り値：エラーメッセージ（成功なら null）
 */
export function mirrorEntities(sk: SketchData, ids: Iterable<string>, axisId: string): string | null {
  const axis = sk.entities.find((e) => e.id === axisId);
  if (axis?.type !== "line") return "対称の軸には、直線（中心線など）を選んでください。";
  const ents = copyTargets(sk, ids).filter((e) => e.id !== axisId);
  if (!ents.length) return "ミラーする要素を選んでください（軸の線以外）。";
  if (ents.some((e) => e.type === "text")) return "文字はミラーできません（裏返しの文字になってしまうため）。文字以外を選んでください。";
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const a = pts.get(axis.p1)!, b = pts.get(axis.p2)!;
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 < 1e-12) return "軸の線の長さが 0 です。";
  // 点 p を直線 ab で折り返す：p から直線に下ろした足 f を求め、p' = 2f − p
  const reflect = ([x, y]: P): P => {
    const t = ((x - a.x) * dx + (y - a.y) * dy) / L2;
    const fx = a.x + t * dx, fy = a.y + t * dy;
    return [2 * fx - x, 2 * fy - y];
  };
  const distToAxis = (id: string) => {
    const p = pts.get(id)!;
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / Math.sqrt(L2);
  };
  // 軸の上にある点は、新しく作らずにそのまま使う（左右がつながった形になる）
  const onAxis = (id: string) => id === axis.p1 || id === axis.p2 || distToAxis(id) < 1e-6;
  const before = structuredClone(sk);
  const { pmap, emap } = copyEntities(sk, ents, reflect, { mirror: true, reuse: (id) => (onAxis(id) ? id : null) });
  const added: string[] = [];
  for (const [o, n] of pmap) {
    if (o === n) {
      // 軸上の点：軸の上から動かないようにする（軸の端点そのものなら不要）
      if (o === axis.p1 || o === axis.p2) continue;
      const already = sk.constraints.some((c) => (c.type === "pointOnLine" || c.type === "midpoint") && c.refs[0] === o && c.refs[1] === axisId);
      if (!already) added.push(addConstraint(sk, "pointOnLine", [o, axisId]).id);
      continue;
    }
    addConstraint(sk, "symmetric", [o, n, axisId]);
  }
  // 円は中心が対称でも半径は決まらないので、「等しい値」を付ける
  for (const e of ents) if (e.type === "circle" || e.type === "ellipse") addConstraint(sk, "equal", [e.id, emap.get(e.id)!]);
  // 付け足した「線上」拘束が、すでにある拘束とぶつかる（過剰定義）なら外す
  let r = solveSketch(structuredClone(sk));
  if (r.status === "over" && added.length) {
    sk.constraints = sk.constraints.filter((c) => !added.includes(c.id));
    r = solveSketch(structuredClone(sk));
  }
  if (r.status === "over") {
    Object.assign(sk, before);
    return "ミラーすると拘束が矛盾します（過剰定義）。選んだ要素や軸を見直してください。";
  }
  return null;
}

// ---------------- パターン ----------------

export interface LinearPatternOpts {
  /** 元を含めた個数 */
  count: number;
  /** 間隔（mm） */
  spacing: number;
  /** 並べる向き（度。0＝右、90＝上） */
  angle: number;
}
export interface CircularPatternOpts {
  /** 回転の中心（スケッチ座標） */
  center: P;
  /** 元を含めた個数 */
  count: number;
  /** 全体の角度（度）。360 なら一周に等間隔 */
  total: number;
}

/** コピーに付ける拘束の「型紙」：元の要素 → コピーの要素 の対応表から、拘束の参照先を作る */
type Template = { type: SkConstraint["type"]; refs: (m: Map<string, string>) => string[] };

/**
 * コピーの形を保つ拘束の型紙を作る。
 * ・元の要素どうしの幾何拘束（一致・平行など。寸法と固定は除く）をそのまま写す
 * ・回すコピー（円形パターン）では、水平・垂直は成り立たないので、線どうしの平行・直交に置き換える
 * ・大きさは元と「等しい値」でつなぐ（元の寸法を変えるとコピーも変わる）
 */
function templates(before: SkConstraint[], ents: SkEntity[], rotated: boolean): Template[] {
  const ids = new Set<string>(ents.flatMap((e) => [e.id, ...entityPointIds(e)]));
  const inside = (c: SkConstraint) => c.refs.every((r) => ids.has(r));
  const out: Template[] = [];
  const hv: { line: string; h: boolean }[] = [];
  for (const c of before) {
    if (isDimension(c.type) || c.type === "fix" || !inside(c)) continue;
    if (rotated && (c.type === "horizontal" || c.type === "vertical")) {
      // 線 1 本の水平・垂直だけ覚えておく（2 点の水平・垂直は回すと意味がないので捨てる）
      if (c.refs.length === 1) hv.push({ line: c.refs[0], h: c.type === "horizontal" });
      continue;
    }
    out.push({ type: c.type, refs: (m) => c.refs.map((r) => m.get(r)!) });
  }
  // 水平・垂直だった線を、最初の 1 本を基準に平行（同じ向き）／直交（違う向き）でつなぐ
  for (const x of hv.slice(1)) out.push({ type: x.h === hv[0].h ? "parallel" : "perpendicular", refs: (m) => [m.get(hv[0].line)!, m.get(x.line)!] });
  for (const e of ents) if (e.type === "line" || e.type === "circle" || e.type === "arc" || e.type === "ellipse") out.push({ type: "equal", refs: (m) => [e.id, m.get(e.id)!] });
  return out;
}

/**
 * 型紙の拘束を付ける。最初のコピーでは 1 つずつ付けて解いてみて、矛盾（過剰定義）になるもの＝ほかの拘束で
 * すでに決まっているもの（四角の上の辺と下の辺の両方に「等しい値」など）は付けない。残った型紙を返す。
 */
function applyTemplates(sk: SketchData, ts: Template[], m: Map<string, string>, check: boolean): Template[] {
  const kept: Template[] = [];
  for (const t of ts) {
    const c = addConstraint(sk, t.type, t.refs(m));
    if (check && solveSketch(structuredClone(sk)).status === "over") {
      sk.constraints = sk.constraints.filter((k) => k.id !== c.id);
      continue;
    }
    kept.push(t);
  }
  return kept;
}

function checkPattern(sk: SketchData, ids: Iterable<string>, count: number): SkEntity[] | string {
  const ents = copyTargets(sk, ids);
  if (!ents.length) return "パターンにする要素を選んでください。";
  if (!(count >= 2) || !Number.isInteger(count)) return "個数は 2 以上の整数にしてください（元の図形も 1 個と数えます）。";
  if (count > 100) return "個数が多すぎます（100 個まで）。";
  return ents;
}

/** 点の移し方 xf(k) で k 番目のコピーを作る（共通部分）。preview なら形だけ（拘束を付けない） */
function pattern(sk: SketchData, ents: SkEntity[], count: number, xf: (k: number) => { f: (p: P) => P; rot?: number }, rotated: boolean, preview?: boolean) {
  let ts = preview ? [] : templates([...sk.constraints], ents, rotated);
  for (let k = 1; k < count; k++) {
    const { f, rot } = xf(k);
    const { pmap, emap } = copyEntities(sk, ents, f, { rot });
    if (ts.length) ts = applyTemplates(sk, ts, new Map([...pmap, ...emap]), k === 1);
  }
}

/**
 * 直線パターン：選んだ要素を、向き angle に間隔 spacing で count 個（元を含む）並べる。
 * コピーには元と同じ形の拘束（水平・一致など）と、大きさをそろえる「等しい値」を付ける。位置は自由（ドラッグで動かせる）。
 */
export function linearPattern(sk: SketchData, ids: Iterable<string>, o: LinearPatternOpts, preview = false): string | null {
  const ents = checkPattern(sk, ids, o.count);
  if (typeof ents === "string") return ents;
  if (!(o.spacing > 0)) return "間隔は 0 より大きくしてください。";
  const rad = (o.angle * Math.PI) / 180;
  const ux = Math.cos(rad), uy = Math.sin(rad);
  pattern(sk, ents, o.count, (k) => ({ f: ([x, y]) => [x + ux * o.spacing * k, y + uy * o.spacing * k] }), false, preview);
  return null;
}

/** 円形パターン：選んだ要素を、中心 center のまわりに count 個（元を含む）並べる */
export function circularPattern(sk: SketchData, ids: Iterable<string>, o: CircularPatternOpts, preview = false): string | null {
  const ents = checkPattern(sk, ids, o.count);
  if (typeof ents === "string") return ents;
  if (!(Math.abs(o.total) > 0) || Math.abs(o.total) > 360) return "角度は 0 より大きく、360 以下にしてください。";
  // 360° なら最後が最初に重なるので count 等分、それ以外は両端を含めて (count − 1) 等分
  const full = Math.abs(Math.abs(o.total) - 360) < 1e-9;
  const step = ((o.total / (full ? o.count : o.count - 1)) * Math.PI) / 180;
  const [cx, cy] = o.center;
  pattern(
    sk,
    ents,
    o.count,
    (k) => {
      const t = step * k;
      const cs = Math.cos(t), sn = Math.sin(t);
      return { f: ([x, y]) => [cx + (x - cx) * cs - (y - cy) * sn, cy + (x - cx) * sn + (y - cy) * cs], rot: t };
    },
    true,
    preview,
  );
  return null;
}

/** プレビュー用：操作したあとのスケッチと、増えた要素 */
export function previewCopy(sk: SketchData, op: (s: SketchData) => string | null): { sk: SketchData; added: SkEntity[] } | null {
  const trial = structuredClone(sk);
  const n = trial.entities.length;
  if (op(trial)) return null;
  return { sk: trial, added: trial.entities.slice(n) };
}

export { entityPointIds };
