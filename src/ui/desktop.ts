// デスクトップ版（Tauri）とのつなぎ。ブラウザで動いているときは何もしない。
// ファイルの読み書きは Rust 側のコマンド（src-tauri/src/lib.rs）、保存・開く画面は dialog プラグインを使う。

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** デスクトップ版のファイル（パスで指す）。ブラウザ版の FileSystemFileHandle の代わりに使う */
export interface DesktopHandle {
  desktop: true;
  path: string;
  name: string;
}

export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;
export const desktopHandle = (path: string): DesktopHandle => ({ desktop: true, path, name: baseName(path) });

async function core() {
  return import("@tauri-apps/api/core");
}

export async function readDesktopFile(path: string): Promise<Uint8Array> {
  const { invoke } = await core();
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeDesktopFile(path: string, data: Blob | string): Promise<void> {
  const { invoke } = await core();
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(await data.arrayBuffer());
  await invoke("write_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
}

export async function desktopFileExists(path: string): Promise<boolean> {
  const { invoke } = await core();
  return invoke<boolean>("file_exists", { path });
}

/** フォルダ dir とその下から、名前が name のファイルを探す（見つからなければ null） */
export async function findDesktopFile(dir: string, name: string): Promise<string | null> {
  if (!isDesktop) return null;
  const { invoke } = await core();
  return invoke<string | null>("find_file", { dir, name }).catch(() => null);
}

// ---------- スライサー（3D プリンター用のソフト）へ送る ----------
export interface SlicerApp {
  id: string;
  name: string;
  path: string;
}
/** インストールされているスライサーを探す */
export async function findSlicers(): Promise<SlicerApp[]> {
  if (!isDesktop) return [];
  const { invoke } = await core();
  return invoke<SlicerApp[]>("find_slicers").catch(() => []);
}
/** ファイルを一時フォルダに書き、スライサー（program が null なら既定のアプリ）で開く。書いたパスを返す */
export async function openInApp(program: string | null, fileName: string, data: Blob): Promise<string> {
  const { invoke } = await core();
  const path = await invoke<string>("temp_file_path", { name: fileName });
  await writeDesktopFile(path, data);
  if (program) await invoke("open_with", { program, file: path });
  else await invoke("open_default", { file: path });
  return path;
}

/** エクスプローラーでダブルクリックして起動したときのファイル */
export async function startupFiles(): Promise<string[]> {
  if (!isDesktop) return [];
  const { invoke } = await core();
  return invoke<string[]>("startup_files").catch(() => []);
}

/** カタチラボが開いているときに、別のファイルをダブルクリックしたとき（2 つ目は起動せず、ここに渡される） */
export async function onOpenFiles(fn: (paths: string[]) => void) {
  if (!isDesktop) return;
  const { listen } = await import("@tauri-apps/api/event");
  await listen<string[]>("open-files", (e) => fn(e.payload));
}

export async function saveDialog(defaultName: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath: defaultName, filters });
}

export async function openDialog(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, directory: false, filters });
  return typeof r === "string" ? r : null;
}

/** ウィンドウを閉じる前に確認する（保存していない変更があるときなど）。ok() が false なら閉じない */
export async function onCloseRequested(ok: () => Promise<boolean>) {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().onCloseRequested(async (e) => {
    if (!(await ok())) e.preventDefault();
  });
}

/** ウィンドウのタイトル（ファイル名と未保存マーク） */
export async function setWindowTitle(title: string) {
  if (!isDesktop) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().setTitle(title).catch(() => {});
}

/** インターネットのページを、ふだん使っているブラウザで開く（デスクトップ版は opener プラグイン、ブラウザ版は新しいタブ） */
export async function openExternal(url: string): Promise<void> {
  if (isDesktop) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.open(url, "_blank", "noopener");
}
