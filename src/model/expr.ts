// 数式の計算：「幅 / 2 + 5」のような式を、変数の値を使って計算する。
// 文字列を「字句（トークン）」に分け、文法に沿って木（構文木）を作ってから計算する（再帰下降構文解析）。
// eval / Function は使わない（どんな文字列が来ても、決めた計算以外は実行しない）。

export class ExprError extends Error {}

/** 構文木：数・変数・関数呼び出し・2項演算・符号反転 */
export type Node =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "call"; fn: string; args: Node[] }
  | { k: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Node; b: Node }
  | { k: "neg"; a: Node };

type Tok = { t: "num"; v: number } | { t: "name"; v: string } | { t: "op"; v: string };

const DEG = Math.PI / 180;
/** 使える関数（三角関数は SOLIDWORKS と同じく「度」で計算） */
export const FUNCS: Record<string, (...a: number[]) => number> = {
  sin: (x) => Math.sin(x * DEG),
  cos: (x) => Math.cos(x * DEG),
  tan: (x) => Math.tan(x * DEG),
  asin: (x) => Math.asin(x) / DEG,
  acos: (x) => Math.acos(x) / DEG,
  atan: (x) => Math.atan(x) / DEG,
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  min: Math.min,
  max: Math.max,
};
export const CONSTS: Record<string, number> = { pi: Math.PI, π: Math.PI };

/** 全角の数字・記号を半角に、× ÷ を * / に。末尾の単位（mm・°・度）は取る */
export function normalize(s: string): string {
  return s
    .replace(/[０-９．＋－＊／（）＾，]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[×]/g, "*")
    .replace(/[÷]/g, "/")
    .replace(/^\s*=/, "")
    .replace(/([\d)])\s*(mm|°|度)\s*$/, "$1")
    .trim();
}

/** 名前に使える文字：最初は文字か _、2文字目からは数字も（日本語の名前も使える） */
const NAME_START = /[\p{L}_]/u;
const NAME_CHAR = /[\p{L}\p{N}_]/u;

export function isValidName(s: string): boolean {
  const chars = [...s];
  return chars.length > 0 && NAME_START.test(chars[0]) && chars.every((c) => NAME_CHAR.test(c)) && !(s in FUNCS) && !(s in CONSTS);
}

/** 字句解析：文字列 → トークンの列 */
function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const s = [...src]; // サロゲートペア（一部の漢字）も 1 文字として扱う
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
    } else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      // 1e-3 のような指数表記
      if ((s[j] === "e" || s[j] === "E") && /[0-9+-]/.test(s[j + 1] ?? "")) {
        j += 2;
        while (j < s.length && /[0-9]/.test(s[j])) j++;
      }
      const text = s.slice(i, j).join("");
      const v = Number(text);
      if (!Number.isFinite(v)) throw new ExprError(`数の書き方がおかしいです：「${text}」`);
      out.push({ t: "num", v });
      i = j;
    } else if (NAME_START.test(c)) {
      let j = i;
      while (j < s.length && NAME_CHAR.test(s[j])) j++;
      out.push({ t: "name", v: s.slice(i, j).join("") });
      i = j;
    } else if ("+-*/^(),".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
    } else {
      throw new ExprError(`使えない文字があります：「${c}」`);
    }
  }
  return out;
}

/**
 * 構文解析（再帰下降）。文法：
 *   式     = 項 { (+|-) 項 }
 *   項     = 単項 { (*|/) 単項 }
 *   単項   = (+|-) 単項 | 累乗
 *   累乗   = 要素 [ ^ 単項 ]
 *   要素   = 数 | 名前 | 名前 ( 式 {, 式} ) | ( 式 )
 * 下の規則ほど先に計算される（* は + より強い）ことが、この入れ子の順番で表される。
 */
export function parse(src: string): Node {
  const toks = tokenize(normalize(src));
  let pos = 0;
  const peek = () => toks[pos];
  const isOp = (v: string) => peek()?.t === "op" && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError(`「${v}」が足りません`);
    pos++;
  };

  const expr = (): Node => {
    let a = term();
    while (isOp("+") || isOp("-")) {
      const op = (toks[pos++] as { v: "+" | "-" }).v;
      a = { k: "bin", op, a, b: term() };
    }
    return a;
  };
  const term = (): Node => {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const op = (toks[pos++] as { v: "*" | "/" }).v;
      a = { k: "bin", op, a, b: unary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (isOp("-")) {
      pos++;
      return { k: "neg", a: unary() };
    }
    if (isOp("+")) {
      pos++;
      return unary();
    }
    return power();
  };
  const power = (): Node => {
    const a = primary();
    if (isOp("^")) {
      pos++;
      return { k: "bin", op: "^", a, b: unary() };
    }
    return a;
  };
  const primary = (): Node => {
    const t = peek();
    if (!t) throw new ExprError("式が途中で終わっています");
    if (t.t === "num") {
      pos++;
      return { k: "num", v: t.v };
    }
    if (t.t === "name") {
      pos++;
      if (isOp("(")) {
        pos++;
        if (!(t.v in FUNCS)) throw new ExprError(`「${t.v}」という関数はありません`);
        const args: Node[] = [];
        if (!isOp(")")) {
          args.push(expr());
          while (isOp(",")) {
            pos++;
            args.push(expr());
          }
        }
        expect(")");
        return { k: "call", fn: t.v, args };
      }
      return { k: "var", name: t.v };
    }
    if (isOp("(")) {
      pos++;
      const e = expr();
      expect(")");
      return e;
    }
    throw new ExprError(`ここに「${t.v}」は書けません`);
  };

  if (!toks.length) throw new ExprError("式が空です");
  const tree = expr();
  if (pos < toks.length) throw new ExprError(`「${(toks[pos] as { v: unknown }).v}」の前で式が終わっています`);
  return tree;
}

/** 構文木を計算する。lookup：変数の値（なければ undefined） */
export function evalNode(n: Node, lookup: (name: string) => number | undefined): number {
  switch (n.k) {
    case "num":
      return n.v;
    case "var": {
      const v = lookup(n.name) ?? CONSTS[n.name];
      if (v === undefined) throw new ExprError(`「${n.name}」という変数はありません`);
      return v;
    }
    case "neg":
      return -evalNode(n.a, lookup);
    case "call":
      return FUNCS[n.fn](...n.args.map((a) => evalNode(a, lookup)));
    case "bin": {
      const a = evalNode(n.a, lookup), b = evalNode(n.b, lookup);
      if (n.op === "+") return a + b;
      if (n.op === "-") return a - b;
      if (n.op === "*") return a * b;
      if (n.op === "/") {
        if (b === 0) throw new ExprError("0 で割っています");
        return a / b;
      }
      return a ** b;
    }
  }
}

/** 式に出てくる変数の名前 */
export function namesIn(n: Node, out = new Set<string>()): Set<string> {
  if (n.k === "var" && !(n.name in CONSTS)) out.add(n.name);
  else if (n.k === "neg") namesIn(n.a, out);
  else if (n.k === "bin") (namesIn(n.a, out), namesIn(n.b, out));
  else if (n.k === "call") n.args.forEach((a) => namesIn(a, out));
  return out;
}

/** 文字列の式を計算する（エラーなら ExprError を投げる） */
export function evaluate(src: string, lookup: (name: string) => number | undefined = () => undefined): number {
  const v = evalNode(parse(src), lookup);
  if (!Number.isFinite(v)) throw new ExprError("計算結果が数になりません");
  return v;
}

/** 式に変数が含まれているか（ただの数なら false） */
export function hasNames(src: string): boolean {
  try {
    return namesIn(parse(src)).size > 0;
  } catch {
    return false;
  }
}
