// 変数と式（SOLIDWORKS の「方程式」、Fusion の「パラメータ」）。
// ・変数：「幅 = 60」「穴位置 = 幅 / 2」のように名前と式を持つ（ほかの変数を使ってもよい）
// ・寸法の式：寸法（パラメーター）を「幅 / 2」のような式で決める
// どちらもドキュメントに保存し、変更を確定するたびに計算し直して寸法に書き込む。
import type { CadDocument, SketchFeature } from "./types";
import { ExprError, evaluate, namesIn, parse } from "./expr";
import { getParam, listParams, setParam } from "./configs";
import { solveSketch } from "../sketch/solver";

export interface VarResult {
  values: Map<string, number>;
  /** 変数名 → エラーの説明 */
  errors: Map<string, string>;
}

/**
 * 変数をすべて計算する。変数はほかの変数を使えるので、「計算できるものから順に」くり返す。
 * 何周しても計算できずに残ったものは、存在しない変数を使っているか、循環参照（A が B を、B が A を使う）。
 */
export function evalVariables(doc: CadDocument): VarResult {
  const vars = doc.variables ?? [];
  const values = new Map<string, number>();
  const errors = new Map<string, string>();
  const names = new Set(vars.map((v) => v.name));
  let left = vars.filter((v) => {
    try {
      parse(v.expr);
      return true;
    } catch (e) {
      errors.set(v.name, (e as Error).message);
      return false;
    }
  });
  let progress = true;
  while (left.length && progress) {
    progress = false;
    left = left.filter((v) => {
      const deps = namesIn(parse(v.expr));
      // まだ計算していない変数を使っていたら、次の周に回す
      if ([...deps].some((d) => names.has(d) && !values.has(d) && !errors.has(d))) return true;
      try {
        values.set(v.name, evaluate(v.expr, (n) => values.get(n)));
      } catch (e) {
        errors.set(v.name, (e as Error).message);
      }
      progress = true;
      return false;
    });
  }
  for (const v of left) errors.set(v.name, "循環参照です（変数どうしがお互いを使っています）");
  return { values, errors };
}

/** 名前を付けた寸法：名前 → キー（消えた寸法の名前は除く） */
export function namedParams(doc: CadDocument): Map<string, string> {
  const out = new Map<string, string>();
  const keys = new Set(listParams(doc).map((p) => p.key));
  for (const [key, name] of Object.entries(doc.paramNames ?? {})) if (name && keys.has(key)) out.set(name, key);
  return out;
}

/**
 * 寸法の式を計算して、寸法に書き込む。戻り値：パラメーターのキー → エラー。
 * 式には、変数のほか、名前を付けた寸法も使える（「板厚 * 2」など）。
 * 寸法の式が別の寸法の名前を使うことがあるので、値が変わらなくなるまで（最大 8 回）くり返す
 */
export function applyEquations(doc: CadDocument): Map<string, string> {
  let errors = new Map<string, string>();
  const eqs = doc.equations;
  if (!eqs || !Object.keys(eqs).length) return errors;
  const { values } = evalVariables(doc);
  const params = new Map(listParams(doc).map((p) => [p.key, p]));
  const named = namedParams(doc);
  const lookup = (n: string) => values.get(n) ?? (named.has(n) ? getParam(doc, named.get(n)!) : undefined);
  const touched = new Set<string>();
  for (const [key] of Object.entries(eqs)) {
    // フィーチャーや寸法が消えていたら、その式も消す
    if (!params.get(key) || getParam(doc, key) === undefined) delete eqs[key];
  }
  // 自分自身を使う式（循環参照）は計算しない
  const selfRef = (key: string, expr: string, seen = new Set<string>()): boolean => {
    let deps: Set<string>;
    try {
      deps = namesIn(parse(expr));
    } catch {
      return false;
    }
    for (const d of deps) {
      const k = values.has(d) ? undefined : named.get(d);
      if (!k) continue;
      if (k === key || seen.has(k)) return true;
      if (eqs[k] && selfRef(key, eqs[k], new Set([...seen, k]))) return true;
    }
    return false;
  };
  for (let pass = 0; pass < 8; pass++) {
    errors = new Map();
    let changed = false;
    for (const [key, expr] of Object.entries(eqs)) {
      const p = params.get(key)!;
      try {
        if (selfRef(key, expr)) throw new ExprError("循環参照です（寸法の式が、自分自身の値を使っています）");
        let v = evaluate(expr, lookup);
        if (p.int) v = Math.round(v);
        if (!(v > 0) && !/\.(helix|bore|planeOffset)$/.test(key)) throw new ExprError("0 より大きい値になりません");
        if (getParam(doc, key) !== v) changed = true;
        const sid = setParam(doc, key, v);
        if (sid) touched.add(sid);
      } catch (e) {
        errors.set(key, (e as Error).message);
      }
    }
    if (!changed) break;
  }
  for (const id of touched) {
    const f = doc.features.find((x) => x.id === id) as SketchFeature | undefined;
    if (f) solveSketch(f.sketch);
  }
  return errors;
}

/** 寸法の式を付ける（expr が null なら外す） */
export function setEquation(doc: CadDocument, key: string, expr: string | null) {
  if (expr === null) {
    if (doc.equations) delete doc.equations[key];
    return;
  }
  doc.equations = { ...(doc.equations ?? {}), [key]: expr.replace(/^\s*=\s*/, "").trim() };
}

/** 変数の値だけを返す関数（式の入力欄で使う） */
export function variableLookup(doc: CadDocument): (name: string) => number | undefined {
  const { values } = evalVariables(doc);
  const named = namedParams(doc);
  return (n) => values.get(n) ?? (named.has(n) ? getParam(doc, named.get(n)!) : undefined);
}
