// ファイルの読み書き。
// 対応ブラウザ（Chrome / Edge）では File System Access API で「同じファイルへの上書き保存」と
// 「最近使ったファイル」を実現する。非対応ならダウンロード／ファイル選択にフォールバックする。
// デスクトップ版（Tauri）では、Windows のパスで読み書きする（許可の確認なし・どのフォルダーでも可）。
import { desktopFileExists, desktopHandle, isDesktop, openDialog, readDesktopFile, saveDialog, writeDesktopFile, type DesktopHandle } from "./desktop";

export type FileKind = "part" | "assembly" | "step" | "stl" | "svg" | "dxf" | "obj" | "3mf" | "glb";

/** desktop：デスクトップ版の拡張子（.mcad.json だと .json 全体を関連付けてしまうので、専用の拡張子にする） */
const TYPES: Record<FileKind, { description: string; accept: Record<string, string[]>; ext: string; desktop: string; open: string[] }> = {
  part: { description: "カタチラボ パーツ", accept: { "application/json": [".mcad.json", ".json"] }, ext: ".mcad.json", desktop: "mcad", open: ["mcad", "json"] },
  assembly: { description: "カタチラボ アセンブリ", accept: { "application/json": [".masm.json", ".json"] }, ext: ".masm.json", desktop: "masm", open: ["masm", "json"] },
  step: { description: "STEP ファイル", accept: { "model/step": [".step", ".stp"] }, ext: ".step", desktop: "step", open: ["step", "stp"] },
  stl: { description: "STL ファイル", accept: { "model/stl": [".stl"] }, ext: ".stl", desktop: "stl", open: ["stl"] },
  dxf: { description: "DXF 図面（レーザー加工など）", accept: { "image/vnd.dxf": [".dxf"] }, ext: ".dxf", desktop: "dxf", open: ["dxf"] },
  obj: { description: "OBJ ファイル", accept: { "model/obj": [".obj"] }, ext: ".obj", desktop: "obj", open: ["obj"] },
  "3mf": { description: "3MF ファイル（3D プリンター用）", accept: { "model/3mf": [".3mf"] }, ext: ".3mf", desktop: "3mf", open: ["3mf"] },
  glb: { description: "glTF ファイル（.glb）", accept: { "model/gltf-binary": [".glb"] }, ext: ".glb", desktop: "glb", open: ["glb"] },
  svg: { description: "SVG 画像", accept: { "image/svg+xml": [".svg"] }, ext: ".svg", desktop: "svg", open: ["svg"] },
};

/** ファイルを指すもの：ブラウザでは FileSystemFileHandle、デスクトップ版ではパス */
export type Handle = FileSystemFileHandle | DesktopHandle;
export const isDesk = (h: Handle): h is DesktopHandle => (h as DesktopHandle).desktop === true;
/** デスクトップ版のファイルなら、そのパス */
export const handlePath = (h: Handle | null | undefined): string | null => (h && isDesk(h) ? h.path : null);
const w = window as any;
export const canPickFiles = isDesktop || (typeof w.showSaveFilePicker === "function" && typeof w.showOpenFilePicker === "function");

/** パスやファイル名から種類を推測（ダブルクリックで開いたとき） */
export function kindOfName(name: string): FileKind | null {
  const n = name.toLowerCase();
  if (n.endsWith(".masm") || n.endsWith(".masm.json")) return "assembly";
  if (n.endsWith(".mcad") || n.endsWith(".mcad.json") || n.endsWith(".json")) return "part";
  if (n.endsWith(".step") || n.endsWith(".stp")) return "step";
  if (n.endsWith(".stl")) return "stl";
  return null;
}

/** ファイルの中身を読む */
export async function readHandle(h: Handle): Promise<File> {
  if (isDesk(h)) return new File([(await readDesktopFile(h.path)) as BlobPart], h.name);
  return h.getFile();
}

/** 権限があるか（デスクトップ版はいつも true） */
export async function hasPermission(h: Handle, mode: "read" | "readwrite"): Promise<boolean> {
  if (isDesk(h)) return true;
  const hh = h as any;
  return !hh.queryPermission || (await hh.queryPermission({ mode })) === "granted";
}

/** パスからハンドルを作る（デスクトップ版） */
export const handleFromPath = (path: string): Handle => desktopHandle(path);

/** ファイル名に使えない文字を除く */
export function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "無題";
}

export function download(blob: Blob, name: string) {
  if (isDesktop) {
    // デスクトップ版：ダウンロードの代わりに保存先を選んでもらう
    const ext = name.includes(".") ? name.split(".").pop()! : "";
    saveDialog(name, ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : [])
      .then((p) => (p ? writeDesktopFile(p, blob) : undefined))
      .catch(() => {});
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const isAbort = (e: unknown) => (e as Error)?.name === "AbortError";

/** 保存先を選ぶ。キャンセルなら null。非対応ブラウザでは "download" */
export async function pickSaveTarget(kind: FileKind, baseName: string): Promise<Handle | "download" | null> {
  if (!canPickFiles) return "download";
  const t = TYPES[kind];
  if (isDesktop) {
    const p = await saveDialog(`${safeName(baseName)}.${t.desktop}`, [{ name: t.description, extensions: [t.desktop] }]);
    return p ? desktopHandle(p) : null;
  }
  try {
    return (await w.showSaveFilePicker({ suggestedName: safeName(baseName) + t.ext, types: [{ description: t.description, accept: t.accept }], id: `mcad-${kind}` })) as Handle;
  } catch (e) {
    if (isAbort(e)) return null;
    throw e;
  }
}

/** 書き込み権限を確認（なければ求める）。ユーザー操作の中で呼ぶこと */
export async function ensurePermission(h: Handle, mode: "read" | "readwrite"): Promise<boolean> {
  if (isDesk(h)) return true;
  const hh = h as any;
  if (!hh.queryPermission) return true;
  if ((await hh.queryPermission({ mode })) === "granted") return true;
  return (await hh.requestPermission({ mode })) === "granted";
}

export async function writeTo(h: Handle, data: Blob | string) {
  if (isDesk(h)) return writeDesktopFile(h.path, data);
  if (!(await ensurePermission(h, "readwrite"))) throw new Error("ファイルへの書き込みが許可されませんでした");
  const ws = await (h as any).createWritable();
  await ws.write(data);
  await ws.close();
}

/** 保存：保存先を選んで書き込む（非対応ならダウンロード）。保存したハンドルを返す。キャンセルなら undefined */
export async function saveAs(kind: FileKind, baseName: string, content: Blob | string | ((h: Handle | null) => Blob | string)): Promise<{ handle: Handle | null; name: string } | undefined> {
  const target = await pickSaveTarget(kind, baseName);
  if (!target) return undefined;
  // 保存先によって中身が変わるもの（アセンブリの部品の相対パス）は、保存先が決まってから作る
  const data = typeof content === "function" ? content(target === "download" ? null : target) : content;
  if (target === "download") {
    const name = safeName(baseName) + TYPES[kind].ext;
    download(typeof data === "string" ? new Blob([data]) : data, name);
    return { handle: null, name };
  }
  await writeTo(target, data);
  return { handle: target, name: target.name };
}

/** 開く：ファイルを選ばせて内容を返す。キャンセルなら null */
export async function openPicker(kinds: FileKind[]): Promise<{ file: File; handle: Handle | null } | null> {
  if (isDesktop) {
    const p = await openDialog([
      { name: kinds.map((k) => TYPES[k].description).join("・"), extensions: [...new Set(kinds.flatMap((k) => TYPES[k].open))] },
    ]);
    if (!p) return null;
    const h = desktopHandle(p);
    return { file: await readHandle(h), handle: h };
  }
  if (canPickFiles) {
    try {
      const [h] = (await w.showOpenFilePicker({ types: kinds.map((k) => ({ description: TYPES[k].description, accept: TYPES[k].accept })), id: `mcad-open-${kinds[0]}` })) as FileSystemFileHandle[];
      return { file: await h.getFile(), handle: h };
    } catch (e) {
      if (isAbort(e)) return null;
      throw e;
    }
  }
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = kinds.flatMap((k) => Object.values(TYPES[k].accept).flat()).join(",");
    inp.onchange = () => resolve(inp.files?.[0] ? { file: inp.files[0], handle: null } : null);
    inp.addEventListener("cancel", () => resolve(null));
    inp.click();
  });
}

// ---------- 最近使ったファイル（ハンドルを IndexedDB に保存） ----------
export interface RecentEntry {
  id: string;
  name: string;
  kind: FileKind;
  handle: Handle;
  at: number;
}

const DB = "mcad-files";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("recent", { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction("recent", mode).objectStore("recent"));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function recentFiles(kind?: FileKind): Promise<RecentEntry[]> {
  try {
    const all = (await tx("readonly", (s) => s.getAll())) as RecentEntry[];
    return all.filter((e) => !kind || e.kind === kind).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/** 最近使ったファイルに追加（同じファイルなら更新）。登録した id を返す */
export async function rememberFile(handle: Handle, kind: FileKind): Promise<string | null> {
  try {
    const list = await recentFiles();
    let id: string | null = null;
    for (const e of list) {
      const same = isDesk(handle) ? isDesk(e.handle) && e.handle.path.toLowerCase() === handle.path.toLowerCase() : !isDesk(e.handle) && (await (e.handle as any).isSameEntry?.(handle));
      if (same) id = e.id;
    }
    id ??= crypto.randomUUID();
    await tx("readwrite", (s) => s.put({ id, name: handle.name, kind, handle, at: Date.now() } satisfies RecentEntry));
    // 古いものを削除（10件まで）
    const after = await recentFiles();
    for (const e of after.slice(10)) await tx("readwrite", (s) => s.delete(e.id));
    return id;
  } catch {
    return null;
  }
}

export async function forgetFile(id: string) {
  try {
    await tx("readwrite", (s) => s.delete(id));
  } catch {
    /* ignore */
  }
}

export async function recentById(id: string): Promise<RecentEntry | null> {
  try {
    return ((await tx("readonly", (s) => s.get(id))) as RecentEntry) ?? null;
  } catch {
    return null;
  }
}

/** 最近使ったファイルを読み込む（権限を求める）。読めなければ null */
export async function readRecent(e: RecentEntry): Promise<File | null> {
  try {
    if (isDesk(e.handle)) return (await desktopFileExists(e.handle.path)) ? await readHandle(e.handle) : null;
    if (!(await ensurePermission(e.handle, "readwrite"))) return null;
    return await readHandle(e.handle);
  } catch {
    return null;
  }
}
