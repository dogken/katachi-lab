// 2D 幾何拘束ソルバー
// 変数: 各点の (x, y) と各円の半径 r。
// 各拘束を残差関数 f(x)=0 として表し、Levenberg-Marquardt 法（最小ノルム更新）で解く。
// 最小ノルム更新なので、ドラッグ時に「なるべく元の形を保ったまま」動く。
import type { SketchData, SkConstraint, SkEntity, SkLine, SkPoint } from "../model/types";

export const ORIGIN_ID = "o";

export interface SolveResult {
  ok: boolean;
  /** 残差の最大値 */
  error: number;
  iterations: number;
  /** 自由度（残っている動ける量） */
  dof: number;
  /** 完全に位置が決まっている点 */
  fixedPoints: Set<string>;
  /** 完全に決まっているエンティティ */
  fixedEntities: Set<string>;
  /** 矛盾・重複している拘束 */
  conflicting: Set<string>;
  status: "under" | "full" | "over";
}

interface VarMap {
  idx: Map<string, number>; // "p:id:x" -> index
  x: number[];
}

function buildVars(sk: SketchData): VarMap {
  const idx = new Map<string, number>();
  const x: number[] = [];
  for (const p of sk.points) {
    idx.set(`${p.id}.x`, x.length);
    x.push(p.x);
    idx.set(`${p.id}.y`, x.length);
    x.push(p.y);
  }
  for (const e of sk.entities) {
    // 円の半径・楕円のもう一方の半径も、解く量（変数）にする
    if (e.type === "circle" || e.type === "ellipse") {
      idx.set(`${e.id}.r`, x.length);
      x.push(e.r);
    }
  }
  return { idx, x };
}

type Residual = (x: number[]) => number;

interface Eq {
  cid: string | null; // 由来の拘束 id（null は暗黙の拘束）
  f: Residual;
}

function makeEquations(sk: SketchData, vm: VarMap, extra: SkConstraint[] = []): Eq[] {
  const ents = new Map<string, SkEntity>(sk.entities.map((e) => [e.id, e]));
  const I = (k: string) => {
    const i = vm.idx.get(k);
    if (i === undefined) throw new Error("unknown var " + k);
    return i;
  };
  const P = (id: string) => [I(`${id}.x`), I(`${id}.y`)] as const;
  const eqs: Eq[] = [];

  // 原点は固定
  if (vm.idx.has(`${ORIGIN_ID}.x`)) {
    const [ox, oy] = P(ORIGIN_ID);
    eqs.push({ cid: null, f: (x) => x[ox] });
    eqs.push({ cid: null, f: (x) => x[oy] });
  }
  // 円弧の暗黙拘束：|p1-c| = |p2-c|
  // （中心と両端がすべて固定されている円弧は、固定だけで形が決まるので付けない。付けると冗長＝過剰定義になる）
  const fixedPts = new Set([ORIGIN_ID, ...[...sk.constraints, ...extra].filter((c) => c.type === "fix" && c.refs.length === 1).map((c) => c.refs[0])]);
  for (const e of sk.entities) {
    if (e.type === "arc" && !(fixedPts.has(e.c) && fixedPts.has(e.p1) && fixedPts.has(e.p2))) {
      const [cx, cy] = P(e.c);
      const [ax, ay] = P(e.p1);
      const [bx, by] = P(e.p2);
      eqs.push({
        cid: null,
        f: (x) => Math.hypot(x[ax] - x[cx], x[ay] - x[cy]) - Math.hypot(x[bx] - x[cx], x[by] - x[cy]),
      });
    }
  }

  const lineVars = (id: string) => {
    const l = ents.get(id) as SkLine;
    return [...P(l.p1), ...P(l.p2)] as const;
  };
  // 円/円弧の中心と半径の取得関数
  const circ = (id: string): { c: readonly [number, number]; r: (x: number[]) => number } => {
    const e = ents.get(id)!;
    // 楕円は「もう一方の半径」を半径として扱う（半径の寸法・等しい値・同心で使う）
    if (e.type === "circle" || e.type === "ellipse") {
      const c = P(e.c);
      const ri = I(`${e.id}.r`);
      return { c, r: (x) => x[ri] };
    }
    if (e.type === "arc") {
      const c = P(e.c);
      const p = P(e.p1);
      return { c, r: (x) => Math.hypot(x[p[0]] - x[c[0]], x[p[1]] - x[c[1]]) };
    }
    throw new Error("not a circle");
  };
  const isPoint = (id: string) => vm.idx.has(`${id}.x`);
  const typeOf = (id: string) => ents.get(id)?.type;

  for (const c of [...sk.constraints, ...extra]) {
    const add = (f: Residual) => eqs.push({ cid: c.id, f });
    const [r0, r1] = c.refs;
    const v = c.value ?? 0;
    try {
      switch (c.type) {
        case "coincident": {
          const [a, b] = [P(r0), P(r1)];
          add((x) => x[a[0]] - x[b[0]]);
          add((x) => x[a[1]] - x[b[1]]);
          break;
        }
        case "fix": {
          if (isPoint(r0)) {
            const [px, py] = P(r0);
            const at = c.at ?? [0, 0];
            add((x) => x[px] - at[0]);
            add((x) => x[py] - at[1]);
          } else if (typeOf(r0) === "circle") {
            // 円の固定：半径（中心は点の固定で別に固定する。エンティティ変換で使う）
            const C = circ(r0);
            add((x) => C.r(x) - v);
          }
          break;
        }
        case "horizontal":
        case "vertical": {
          const k = c.type === "horizontal" ? 1 : 0;
          if (c.refs.length === 1) {
            const [ax, ay, bx, by] = lineVars(r0);
            const a = k ? ay : ax;
            const b = k ? by : bx;
            add((x) => x[a] - x[b]);
            void ax;
            void bx;
          } else {
            const a = P(r0)[k];
            const b = P(r1)[k];
            add((x) => x[a] - x[b]);
          }
          break;
        }
        case "parallel":
        case "perpendicular": {
          const [a1, a2, a3, a4] = lineVars(r0);
          const [b1, b2, b3, b4] = lineVars(r1);
          const par = c.type === "parallel";
          add((x) => {
            const dx1 = x[a3] - x[a1], dy1 = x[a4] - x[a2];
            const dx2 = x[b3] - x[b1], dy2 = x[b4] - x[b2];
            const n = Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2) || 1;
            return (par ? dx1 * dy2 - dy1 * dx2 : dx1 * dx2 + dy1 * dy2) / n;
          });
          break;
        }
        case "equal": {
          const t0 = typeOf(r0), t1 = typeOf(r1);
          if (t0 === "line" && t1 === "line") {
            const [a1, a2, a3, a4] = lineVars(r0);
            const [b1, b2, b3, b4] = lineVars(r1);
            add((x) => Math.hypot(x[a3] - x[a1], x[a4] - x[a2]) - Math.hypot(x[b3] - x[b1], x[b4] - x[b2]));
          } else if (t0 !== "line" && t1 !== "line") {
            const A = circ(r0), B = circ(r1);
            add((x) => A.r(x) - B.r(x));
          }
          break;
        }
        case "concentric": {
          const A = circ(r0), B = circ(r1);
          add((x) => x[A.c[0]] - x[B.c[0]]);
          add((x) => x[A.c[1]] - x[B.c[1]]);
          break;
        }
        case "tangent": {
          const [lid, cid] = typeOf(r0) === "line" ? [r0, r1] : [r1, r0];
          // 端点を共有している正接（スケッチフィレットや、線の続きに描いた円弧）：
          // 「共有点での半径が線に直交」「2つの中心と共有点が一直線」で表す。
          // 距離＝半径の式だと接点で重根になり、自由度の判定がずれるため
          const endsOf = (id: string) => {
            const e = ents.get(id);
            return e?.type === "line" || e?.type === "arc" ? [e.p1, e.p2] : [];
          };
          const shared = endsOf(r0).find((p) => endsOf(r1).includes(p));
          if (shared && typeOf(lid) === "line" && typeOf(cid) === "arc") {
            const [a1, a2, a3, a4] = lineVars(lid);
            const C = circ(cid);
            const [sx, sy] = P(shared);
            add((x) => {
              const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
              const rx = x[sx] - x[C.c[0]], ry = x[sy] - x[C.c[1]];
              return (dx * rx + dy * ry) / ((Math.hypot(dx, dy) || 1) * (Math.hypot(rx, ry) || 1));
            });
            break;
          }
          if (shared && typeOf(r0) === "arc" && typeOf(r1) === "arc") {
            const A = circ(r0), B = circ(r1);
            const [sx, sy] = P(shared);
            add((x) => {
              const ax = x[sx] - x[A.c[0]], ay = x[sy] - x[A.c[1]];
              const bx = x[sx] - x[B.c[0]], by = x[sy] - x[B.c[1]];
              return (ax * by - ay * bx) / ((Math.hypot(ax, ay) || 1) * (Math.hypot(bx, by) || 1));
            });
            break;
          }
          if (typeOf(lid) === "line") {
            const [a1, a2, a3, a4] = lineVars(lid);
            const C = circ(cid);
            add((x) => {
              const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
              const n = Math.hypot(dx, dy) || 1;
              const d = Math.abs((x[C.c[0]] - x[a1]) * dy - (x[C.c[1]] - x[a2]) * dx) / n;
              return d - C.r(x);
            });
          } else {
            const A = circ(r0), B = circ(r1);
            add((x) => Math.hypot(x[A.c[0]] - x[B.c[0]], x[A.c[1]] - x[B.c[1]]) - (A.r(x) + B.r(x)));
          }
          break;
        }
        case "midpoint": {
          const [px, py] = P(r0);
          const [a1, a2, a3, a4] = lineVars(r1);
          add((x) => x[px] - (x[a1] + x[a3]) / 2);
          add((x) => x[py] - (x[a2] + x[a4]) / 2);
          break;
        }
        case "pointOnLine": {
          const [px, py] = P(r0);
          const [a1, a2, a3, a4] = lineVars(r1);
          add((x) => {
            const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
            const n = Math.hypot(dx, dy) || 1;
            return ((x[px] - x[a1]) * dy - (x[py] - x[a2]) * dx) / n;
          });
          break;
        }
        case "symmetric": {
          // 2点 p, q が直線 ab に対して対称：
          //  ① pq が ab に直交（内積 0）　② pq の中点が直線 ab の上（外積 0）
          const [px, py] = P(r0);
          const [qx, qy] = P(r1);
          const [a1, a2, a3, a4] = lineVars(c.refs[2]);
          add((x) => {
            const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
            return ((x[qx] - x[px]) * dx + (x[qy] - x[py]) * dy) / (Math.hypot(dx, dy) || 1);
          });
          add((x) => {
            const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
            const mx = (x[px] + x[qx]) / 2, my = (x[py] + x[qy]) / 2;
            return ((mx - x[a1]) * dy - (my - x[a2]) * dx) / (Math.hypot(dx, dy) || 1);
          });
          break;
        }
        case "pointOnCircle": {
          const [px, py] = P(r0);
          const C = circ(r1);
          add((x) => Math.hypot(x[px] - x[C.c[0]], x[py] - x[C.c[1]]) - C.r(x));
          break;
        }
        case "distance": {
          if (c.refs.length === 1) {
            const [a1, a2, a3, a4] = lineVars(r0);
            add((x) => Math.hypot(x[a3] - x[a1], x[a4] - x[a2]) - v);
          } else if (isPoint(r0) && isPoint(r1)) {
            const [a, b] = [P(r0), P(r1)];
            add((x) => Math.hypot(x[a[0]] - x[b[0]], x[a[1]] - x[b[1]]) - v);
          } else {
            // 点と直線の距離
            const [pid, lid] = isPoint(r0) ? [r0, r1] : [r1, r0];
            const [px, py] = P(pid);
            const [a1, a2, a3, a4] = lineVars(lid);
            add((x) => {
              const dx = x[a3] - x[a1], dy = x[a4] - x[a2];
              const n = Math.hypot(dx, dy) || 1;
              return Math.abs((x[px] - x[a1]) * dy - (x[py] - x[a2]) * dx) / n - v;
            });
          }
          break;
        }
        case "hdistance":
        case "vdistance": {
          const k = c.type === "hdistance" ? 0 : 1;
          let a: number, b: number;
          if (c.refs.length === 1) {
            const lv = lineVars(r0);
            a = lv[k];
            b = lv[2 + k];
          } else {
            a = P(r0)[k];
            b = P(r1)[k];
          }
          add((x) => Math.abs(x[b] - x[a]) - v);
          break;
        }
        case "radius":
        case "diameter": {
          const C = circ(r0);
          const m = c.type === "diameter" ? 2 : 1;
          add((x) => m * C.r(x) - v);
          break;
        }
        case "angle": {
          const [a1, a2, a3, a4] = lineVars(r0);
          const [b1, b2, b3, b4] = lineVars(r1);
          const target = (v * Math.PI) / 180;
          const s = c.supplement ? -1 : 1;
          add((x) => {
            const dx1 = x[a3] - x[a1], dy1 = x[a4] - x[a2];
            const dx2 = s * (x[b3] - x[b1]), dy2 = s * (x[b4] - x[b2]);
            const ang = Math.abs(Math.atan2(dx1 * dy2 - dy1 * dx2, dx1 * dx2 + dy1 * dy2));
            return ang - target;
          });
          break;
        }
      }
    } catch {
      // 参照先が消えた拘束は無視
    }
  }
  return eqs;
}

/** ヤコビ行列（中心差分：前進差分より誤差が小さく、収束が安定する） */
function jacobian(eqs: Eq[], x: number[]): number[][] {
  const J: number[][] = [];
  for (let i = 0; i < eqs.length; i++) J.push(new Array(x.length).fill(0));
  const h = 1e-6;
  for (let j = 0; j < x.length; j++) {
    const old = x[j];
    x[j] = old + h;
    const fp = eqs.map((e) => e.f(x));
    x[j] = old - h;
    for (let i = 0; i < eqs.length; i++) J[i][j] = (fp[i] - eqs[i].f(x)) / (2 * h);
    x[j] = old;
  }
  return J;
}

/** 対称正定値行列の連立方程式（コレスキー分解、失敗時はガウス消去） */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-14) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = col + 1; r < n; r++) {
      const k = M[r][col] / M[col][col];
      if (k === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= k * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}

function maxAbs(v: number[]) {
  return v.reduce((m, a) => Math.max(m, Math.abs(a)), 0);
}

/** LM 法（最小ノルム）。x を直接更新する。 */
function lm(eqs: Eq[], x: number[], maxIter = 100): { err: number; it: number } {
  let lambda = 1e-3;
  let f = eqs.map((e) => e.f(x));
  let err = maxAbs(f);
  let cost = f.reduce((s, a) => s + a * a, 0);
  let it = 0;
  for (; it < maxIter && err > 1e-9; it++) {
    const J = jacobian(eqs, x);
    const m = eqs.length;
    // (J J^T + λI) y = -f ; dx = J^T y
    const A: number[][] = [];
    for (let i = 0; i < m; i++) {
      A.push(new Array(m).fill(0));
      for (let k = 0; k <= i; k++) {
        let s = 0;
        const Ji = J[i], Jk = J[k];
        for (let j = 0; j < x.length; j++) s += Ji[j] * Jk[j];
        A[i][k] = s;
        A[k][i] = s;
      }
    }
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const Al = A.map((row, i) => row.map((v, k) => (i === k ? v + lambda : v)));
      const y = solveLinear(Al, f.map((v) => -v));
      if (!y) {
        lambda *= 10;
        continue;
      }
      const xn = x.slice();
      for (let j = 0; j < x.length; j++) {
        let s = 0;
        for (let i = 0; i < m; i++) s += J[i][j] * y[i];
        xn[j] += s;
      }
      const fn = eqs.map((e) => e.f(xn));
      const cn = fn.reduce((s, a) => s + a * a, 0);
      if (Number.isFinite(cn) && cn < cost) {
        for (let j = 0; j < x.length; j++) x[j] = xn[j];
        f = fn;
        cost = cn;
        err = maxAbs(f);
        lambda = Math.max(lambda / 10, 1e-12);
        improved = true;
        break;
      }
      lambda *= 10;
    }
    if (!improved) break;
  }
  return { err, it };
}

/** 行列のランクと零空間（自由に動ける方向）を求める */
function nullSpace(J: number[][], n: number): { rank: number; basis: number[][]; pivotRows: number[] } {
  const M = J.map((r) => r.slice());
  const rows = M.length;
  const pivCols: number[] = [];
  const pivotRows: number[] = [];
  const rowOrder = M.map((_, i) => i);
  let r = 0;
  for (let c = 0; c < n && r < rows; c++) {
    let piv = r;
    for (let i = r + 1; i < rows; i++) if (Math.abs(M[i][c]) > Math.abs(M[piv][c])) piv = i;
    if (Math.abs(M[piv][c]) < 1e-7) continue;
    [M[r], M[piv]] = [M[piv], M[r]];
    [rowOrder[r], rowOrder[piv]] = [rowOrder[piv], rowOrder[r]];
    const d = M[r][c];
    for (let k = c; k < n; k++) M[r][k] /= d;
    for (let i = 0; i < rows; i++) {
      if (i === r) continue;
      const k = M[i][c];
      if (k === 0) continue;
      for (let j = c; j < n; j++) M[i][j] -= k * M[r][j];
    }
    pivCols.push(c);
    pivotRows.push(rowOrder[r]);
    r++;
  }
  const free: number[] = [];
  for (let c = 0; c < n; c++) if (!pivCols.includes(c)) free.push(c);
  const basis = free.map((fc) => {
    const v = new Array(n).fill(0);
    v[fc] = 1;
    pivCols.forEach((pc, i) => (v[pc] = -M[i][fc]));
    return v;
  });
  return { rank: pivCols.length, basis, pivotRows };
}

/** スケッチを解いて点座標・半径を更新する（sk を直接書き換える） */
export function solveSketch(sk: SketchData, extra: SkConstraint[] = []): SolveResult {
  const vm = buildVars(sk);
  const eqs = makeEquations(sk, vm, extra);
  const x = vm.x;
  const { err, it } = eqs.length ? lm(eqs, x) : { err: 0, it: 0 };
  writeBack(sk, vm, x);
  return analyze(sk, vm, eqs, x, err, it);
}

function writeBack(sk: SketchData, vm: VarMap, x: number[]) {
  for (const p of sk.points) {
    p.x = x[vm.idx.get(`${p.id}.x`)!];
    p.y = x[vm.idx.get(`${p.id}.y`)!];
  }
  for (const e of sk.entities) if (e.type === "circle" || e.type === "ellipse") e.r = x[vm.idx.get(`${e.id}.r`)!];
}

function analyze(sk: SketchData, vm: VarMap, eqs: Eq[], x: number[], err: number, it: number): SolveResult {
  const n = x.length;
  const J = eqs.length ? jacobian(eqs, x) : [];
  const { rank, basis } = nullSpace(J, n);
  const dof = n - rank;
  const isFixedVar = (i: number) => basis.every((v) => Math.abs(v[i]) < 1e-6);
  const fixedPoints = new Set<string>();
  for (const p of sk.points) {
    if (isFixedVar(vm.idx.get(`${p.id}.x`)!) && isFixedVar(vm.idx.get(`${p.id}.y`)!)) fixedPoints.add(p.id);
  }
  const fixedEntities = new Set<string>();
  for (const e of sk.entities) {
    const ok =
      e.type === "line"
        ? fixedPoints.has(e.p1) && fixedPoints.has(e.p2)
        : e.type === "arc"
          ? fixedPoints.has(e.c) && fixedPoints.has(e.p1) && fixedPoints.has(e.p2)
          : e.type === "spline"
            ? e.pts.every((id) => fixedPoints.has(id))
            : e.type === "text"
              ? fixedPoints.has(e.p)
              : e.type === "ellipse"
                ? fixedPoints.has(e.c) && fixedPoints.has(e.p) && isFixedVar(vm.idx.get(`${e.id}.r`)!)
                : fixedPoints.has(e.c) && isFixedVar(vm.idx.get(`${e.id}.r`)!);
    if (ok) fixedEntities.add(e.id);
  }
  // 矛盾検出：残差が残る拘束 / 冗長な拘束
  const conflicting = new Set<string>();
  const ok = err < 1e-6;
  if (!ok) {
    eqs.forEach((e) => {
      if (e.cid && Math.abs(e.f(x)) > 1e-6) conflicting.add(e.cid);
    });
  }
  const redundant = eqs.length > rank;
  if (redundant) {
    // 1つずつ外してランクが変わらないものを冗長とみなす
    for (let i = 0; i < eqs.length; i++) {
      const cid = eqs[i].cid;
      if (!cid) continue;
      const Jm = J.filter((_, k) => k !== i);
      if (nullSpace(Jm, n).rank === rank) conflicting.add(cid);
    }
  }
  const status: SolveResult["status"] = !ok || conflicting.size > 0 ? "over" : dof === 0 ? "full" : "under";
  return { ok, error: err, iterations: it, dof, fixedPoints, fixedEntities, conflicting, status };
}

/** 点をドラッグ：ドラッグ点を目標位置に「仮固定」して解く */
export function dragPoint(sk: SketchData, pointId: string, to: [number, number]): SolveResult {
  const backup = sk.points.map((p) => ({ ...p }));
  const backupR = sk.entities.map((e) => (e.type === "circle" || e.type === "ellipse" ? e.r : 0));
  const res = solveSketch(sk, [{ id: "__drag", type: "fix", refs: [pointId], at: to }]);
  if (!res.ok) {
    // 拘束上動けない → 元に戻して、仮固定なしで解く
    sk.points.forEach((p, i) => {
      p.x = backup[i].x;
      p.y = backup[i].y;
    });
    sk.entities.forEach((e, i) => {
      if (e.type === "circle" || e.type === "ellipse") e.r = backupR[i];
    });
    return solveSketch(sk);
  }
  return solveSketch(sk);
}

export function pointMap(sk: SketchData): Map<string, SkPoint> {
  return new Map(sk.points.map((p) => [p.id, p]));
}
