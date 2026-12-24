// アセンブリのファイル（.masm）の読み書き。アプリと AI 連携（MCP サーバー）の両方で使う。
//
// ファイルの中では：
//   ・部品の形（パーツの中身）は parts に 1 回だけ入れ、部品は partId でそれを指す（同じ部品を何個入れても、形は 1 つ）
//   ・部品のファイルの場所（source）は、.masm のあるフォルダからの相対パスにする（フォルダごと移しても、別の PC でも開ける）
// 読み込むと、ふだんの形（部品ごとに part を持ち、source は絶対パス）に戻す。
import type { CadDocument } from "./types";
import type { AsmComponent, AsmDocument } from "./assembly";

/** 絶対パスか（C:\… ・ \\server\… ・ /…） */
export const isAbsPath = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]/.test(p);

/** パスの区切り（Windows のパスなら \） */
const sepOf = (p: string) => (/^[a-zA-Z]:/.test(p) || p.startsWith("\\\\") || (p.includes("\\") && !p.includes("/")) ? "\\" : "/");

/** パスの入っているフォルダ */
export function dirOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i < 0 ? "" : i === 2 && /^[a-zA-Z]:/.test(p) ? p.slice(0, 3) : p.slice(0, i);
}

/** パスのファイル名 */
export const fileNameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** パスを部分に分ける（先頭のドライブ・\\server は 1 つ目にまとめる） */
function parts(p: string): { root: string; segs: string[] } {
  const m = /^([a-zA-Z]:)[\\/]?|^(\\\\[^\\/]+[\\/][^\\/]+)[\\/]?|^([\\/])/.exec(p);
  const root = m ? (m[1] ?? m[2] ?? "").toLowerCase() || "/" : "";
  return { root, segs: p.slice(m ? m[0].length : 0).split(/[\\/]+/).filter(Boolean) };
}

/** フォルダ dir と相対パス rel をつなぐ（. と .. を整理する）。rel が絶対パスならそのまま */
export function joinPath(dir: string, rel: string): string {
  if (isAbsPath(rel)) return rel;
  const sep = sepOf(dir || rel);
  const m = /^([a-zA-Z]:)[\\/]?|^(\\\\[^\\/]+[\\/][^\\/]+)[\\/]?|^([\\/])/.exec(dir);
  const head = m ? (m[1] ? m[1] + sep : m[2] ? m[2] + sep : sep) : "";
  const out = parts(dir).segs;
  for (const s of rel.split(/[\\/]+/)) {
    if (!s || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return head + out.join(sep);
}

/** フォルダ fromDir から見た abs の相対パス（区切りは /）。ドライブが違うなど、相対にできなければ abs のまま */
export function relativePath(fromDir: string, abs: string): string {
  if (!isAbsPath(abs) || !fromDir) return abs;
  const a = parts(fromDir), b = parts(abs);
  if (a.root !== b.root) return abs;
  const win = a.root.endsWith(":") || a.root.startsWith("\\\\");
  const same = (x: string, y: string) => (win ? x.toLowerCase() === y.toLowerCase() : x === y);
  let i = 0;
  while (i < a.segs.length && i < b.segs.length && same(a.segs[i], b.segs[i])) i++;
  return [...a.segs.slice(i).map(() => ".."), ...b.segs.slice(i)].join("/") || ".";
}

/** ファイルの中の部品（形は partId で parts を指す） */
type FileComponent = Omit<AsmComponent, "part"> & { part?: CadDocument; partId?: string };
interface AsmFile extends Omit<AsmDocument, "components"> {
  components: FileComponent[];
  parts?: Record<string, CadDocument>;
}

/**
 * アセンブリを、ファイルに書く文字列にする。
 * dir：.masm を保存するフォルダ（分かれば、部品の場所をそこからの相対パスにする）
 */
export function asmToFile(asm: AsmDocument, dir: string | null): string {
  const shapes = new Map<string, string>();
  const parts: Record<string, CadDocument> = {};
  const components: FileComponent[] = asm.components.map((c) => {
    const key = JSON.stringify(c.part);
    let id = shapes.get(key);
    if (!id) {
      id = `p${shapes.size + 1}`;
      shapes.set(key, id);
      parts[id] = c.part;
    }
    const { part: _part, ...rest } = c;
    const out: FileComponent = { ...rest, partId: id };
    if (c.source && dir) out.source = relativePath(dir, c.source);
    return out;
  });
  const file: AsmFile = { ...asm, components, parts };
  return JSON.stringify(file, null, 2);
}

/**
 * ファイルの文字列から、アセンブリに戻す（古い形式＝部品ごとに part を持つファイルも読める）。
 * dir：.masm のあるフォルダ（分かれば、相対パスの部品の場所を絶対パスにする）
 */
export function asmFromFile(text: string, dir: string | null): AsmDocument {
  const d = JSON.parse(text) as AsmFile;
  if (!d || d.kind !== "assembly" || !Array.isArray(d.components)) throw new Error("アセンブリのファイルではありません。");
  const parts = d.parts ?? {};
  const components: AsmComponent[] = d.components.map((c) => {
    const { partId, ...rest } = c;
    const part = c.part ?? (partId ? parts[partId] : undefined);
    if (!part) throw new Error(`部品「${c.name ?? c.id}」の形がファイルにありません。`);
    const out: AsmComponent = { ...rest, part: structuredClone(part) };
    if (c.source && dir && !isAbsPath(c.source)) out.source = joinPath(dir, c.source);
    return out;
  });
  const { parts: _parts, ...asm } = d;
  return { ...asm, components, mates: d.mates ?? [] };
}

/** 部品の表示の色（部品ごとの色があれば、パーツの色より優先） */
export function compAppearance(c: AsmComponent): CadDocument["appearance"] {
  return c.color ? { ...(c.part.appearance ?? {}), color: c.color } : c.part.appearance;
}
