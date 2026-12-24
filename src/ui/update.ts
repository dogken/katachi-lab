// アプリの更新（デスクトップ版だけ）：GitHub の Releases に置いた latest.json を見て、新しい版があれば知らせ、
// 押すとダウンロード → インストール → 新しい版で開き直す。更新のファイルは署名を確かめてから入れる（tauri-plugin-updater）。
import { confirmDialog, dialog, h, snackbar } from "./components";
import { isDesktop } from "./desktop";
import { APP_VERSION } from "./home";

const SKIP_KEY = "katachi-update-skip";

/** plugin-updater の Update のうち、ここで使うところ */
export interface UpdateLike {
  version: string;
  currentVersion: string;
  body?: string;
  downloadAndInstall(onEvent?: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void): Promise<void>;
}

/** 新しい版があれば返す（なければ null。デスクトップ版でなければ何もしない） */
export async function findUpdate(): Promise<UpdateLike | null> {
  if (!isDesktop) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  return (await check({ timeout: 20000 })) as UpdateLike | null;
}

/** 起動したときに、そっと確かめる（つながらないときや、とばした版のときは何も出さない） */
export function checkAtStartup(unsaved: () => boolean, delay = 4000) {
  if (!isDesktop) return;
  setTimeout(async () => {
    try {
      const u = await findUpdate();
      if (u && localStorage.getItem(SKIP_KEY) !== u.version) offerUpdate(u, unsaved);
    } catch (e) {
      console.warn("更新を確かめられませんでした", e);
    }
  }, delay);
}

/** メニューから：結果をかならず知らせる */
export async function checkNow(unsaved: () => boolean) {
  if (!isDesktop) {
    snackbar("ブラウザ版は、ページを開き直すと新しい版になります。アプリの更新はデスクトップ版の機能です。");
    return;
  }
  snackbar("新しい版があるか確かめています…", { ms: 20000 });
  try {
    const u = await findUpdate();
    if (u) offerUpdate(u, unsaved);
    else snackbar(`いまの版（v${APP_VERSION}）が最新です。`);
  } catch (e) {
    snackbar(`新しい版を確かめられませんでした（インターネットにつながっているか確かめてください）：${errText(e)}`, { kind: "warn", ms: 8000 });
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 「新しい版があります」の画面 */
export function offerUpdate(u: UpdateLike, unsaved: () => boolean) {
  const notes = (u.body ?? "").trim();
  dialog(
    [
      h("h2", {}, "新しい版があります"),
      h("p", {}, `いまの版 v${u.currentVersion} → 新しい版 v${u.version}`),
      notes ? h("div", { class: "update-notes", style: { whiteSpace: "pre-wrap", maxHeight: "40vh", overflow: "auto", font: "inherit", opacity: "0.9" } }, notes) : null,
      h("p", { class: "muted", style: { fontSize: "0.9em" } }, "更新すると、カタチラボがいったん閉じて、新しい版で開き直します。"),
    ].filter(Boolean) as HTMLElement[],
    [
      { label: "この版はとばす", kind: "text", run: () => localStorage.setItem(SKIP_KEY, u.version) },
      { label: "あとで", kind: "text" },
      { label: "更新する", kind: "filled", run: () => void install(u, unsaved) },
    ],
  );
}

async function install(u: UpdateLike, unsaved: () => boolean) {
  if (unsaved() && !(await confirmDialog("保存していない変更があります", "更新するとカタチラボが閉じます。保存していない変更は、次に開いたとき自動保存から戻りますが、先に保存しておくのがおすすめです。", "このまま更新する"))) return;
  const bar = h("progress", { max: "100", value: "0", style: { width: "100%" } }) as HTMLProgressElement;
  const label = h("p", {}, "ダウンロードしています…");
  const close = dialog([h("h2", {}, `v${u.version} に更新しています`), label, bar], []);
  let total = 0;
  let got = 0;
  try {
    await u.downloadAndInstall((e) => {
      if (e.event === "Started") total = e.data?.contentLength ?? 0;
      if (e.event === "Progress") {
        got += e.data?.chunkLength ?? 0;
        if (total) {
          bar.value = Math.min(100, (got / total) * 100);
          label.textContent = `ダウンロードしています… ${Math.round(bar.value)}%`;
        }
      }
      if (e.event === "Finished") label.textContent = "インストールしています…（終わると自動で開き直します）";
    });
    // Windows ではインストーラーが動くとアプリは閉じる。ほかの OS 用に開き直す
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    close();
    snackbar(`更新できませんでした：${errText(e)}`, { kind: "warn", ms: 10000 });
  }
}

// 動作確認のテストから呼べるように
if (typeof window !== "undefined") (window as unknown as { __katachiUpdate: unknown }).__katachiUpdate = { findUpdate, offerUpdate };
