// 不具合・要望の報告：3D 画面の写真（PNG）と、いまの状態（JSON：版・モデル・エラーの記録など）を、2 つのファイルにして保存する。
// デスクトップ版は、一度選んだフォルダ（たとえば feedback）に保存する。ブラウザ版は、ダウンロードフォルダに保存する。
import { dialog, h, icon, snackbar, switchRow } from "./components";
import { isDesktop, openExternal, writeDesktopFile } from "./desktop";
import { APP_VERSION } from "./home";

const DIR_KEY = "katachi-report-dir";
const ISSUES = "https://github.com/dogken/katachi-lab/issues/new";

/** GitHub の不具合報告のページ（ひな形の欄に、書いた内容と版を入れておく） */
export function issueUrl(comment: string, version = APP_VERSION, desktop = isDesktop) {
  const first = comment.split(/\r?\n/)[0].trim().slice(0, 40);
  const q = new URLSearchParams({
    template: "bug.yml",
    title: `[不具合] ${first}`,
    what: comment.slice(0, 2000),
    version,
    env: desktop ? "デスクトップ版（Windows）" : `ブラウザ版（${navigator.userAgent.match(/(Edg|Chrome|Firefox|Safari)\/[\d.]+/)?.[0] ?? "ブラウザ"}）`,
  });
  return `${ISSUES}?${q}`;
}

/** 起きたエラーを覚えておく（報告に入れる）。新しいものから 30 件まで */
const errorLog: { at: string; message: string }[] = [];
let installed = false;
export function installErrorLog() {
  if (installed) return;
  installed = true;
  const push = (message: string) => {
    errorLog.push({ at: new Date().toISOString(), message: message.slice(0, 2000) });
    if (errorLog.length > 30) errorLog.shift();
  };
  window.addEventListener("error", (e) => push(`${e.message}${e.filename ? ` (${e.filename}:${e.lineno})` : ""}`));
  window.addEventListener("unhandledrejection", (e) => push(`Promise: ${String((e.reason as Error)?.stack ?? e.reason)}`));
  const orig = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    push(args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === "string" ? a : safeJson(a))).join(" "));
    orig(...args);
  };
}
function safeJson(v: unknown) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export interface ReportHost {
  /** いまの状態（モード・パーツの名前・エラーなど）。モデルは includeModel のときだけ入れる */
  state(includeModel: boolean): Record<string, unknown>;
  /** 3D 画面の写真 */
  screenshot(): Promise<Blob | null>;
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function download(name: string, data: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function pickFolder(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title: "報告を保存するフォルダを選ぶ" });
  return typeof r === "string" ? r : null;
}

async function openFolder(dir: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_default", { file: dir }).catch(() => {});
}

/** 報告の画面を開く */
export function reportDialog(host: ReportHost) {
  const text = h("textarea", { rows: 5, placeholder: "例：スケッチで円を描いたあと、寸法を付けようとしたら数字が出なかった", "aria-label": "どんなことが起きましたか" });
  text.addEventListener("keydown", (e) => e.stopPropagation());
  let shot = true, model = true;
  let dir = localStorage.getItem(DIR_KEY);
  const where = h("div", { class: "report-where" });
  const renderWhere = () =>
    where.replaceChildren(
      ...[
      icon("folder"),
      h("span", { class: "grow" }, isDesktop ? (dir ? `保存先：${dir}` : "保存先：保存するときに選びます") : "保存先：ダウンロードフォルダ"),
      isDesktop
        ? h(
            "button",
            {
              class: "btn text small",
              onclick: async () => {
                const d = await pickFolder();
                if (d) (dir = d), localStorage.setItem(DIR_KEY, d), renderWhere();
              },
            },
            "変更…",
          )
        : null,
      ].filter((x): x is HTMLElement => !!x),
    );
  renderWhere();
  /** 保存する。保存できたら true */
  const save = async (thenGithub = false): Promise<boolean> => {
    try {
      if (isDesktop && !dir) {
        dir = await pickFolder();
        if (!dir) return false;
        localStorage.setItem(DIR_KEY, dir);
      }
      const base = `katachi-report-${stamp()}`;
      const info = { app: "カタチラボ", version: APP_VERSION, date: new Date().toISOString(), desktop: isDesktop, comment: text.value.trim(), ...host.state(model), errors: [...errorLog], userAgent: navigator.userAgent };
      const json = new Blob([JSON.stringify(info, null, 2)], { type: "application/json" });
      const png = shot ? await host.screenshot() : null;
      if (isDesktop && dir) {
        const sep = dir.includes("\\") ? "\\" : "/";
        await writeDesktopFile(`${dir}${sep}${base}.json`, json);
        if (png) await writeDesktopFile(`${dir}${sep}${base}.png`, png);
        const d = dir;
        if (thenGithub) void openFolder(d);
        else snackbar(`報告を保存しました（${base}${png ? ".png と .json" : ".json"}）。`, { action: { label: "フォルダを開く", run: () => void openFolder(d) } });
      } else {
        download(`${base}.json`, json);
        if (png) download(`${base}.png`, png);
        if (!thenGithub) snackbar(`報告をダウンロードフォルダに保存しました（${base}${png ? ".png と .json" : ".json"}）。`);
      }
      if (thenGithub) {
        await openExternal(issueUrl(text.value.trim()));
        snackbar(`GitHub の報告ページを開きました。保存した ${base}${png ? ".png と .json" : ".json"} を、ページの欄にドラッグして添付してください（GitHub のアカウントが要ります）。`, { ms: 15000 });
      }
      return true;
    } catch (e) {
      snackbar(`報告を保存できませんでした：${(e as Error).message}`, { kind: "warn" });
      return false;
    }
  };
  dialog(
    [
      h("h2", {}, "不具合・要望を報告"),
      h("p", { class: "dim" }, "いまの画面の写真と、状態の記録（モデル・エラー・版の番号）を、ファイルに保存します。そのファイルを渡すと、何が起きたかを確かめやすくなります。インターネットには送りません。"),
      h("p", { class: "dim" }, "「保存して GitHub で報告」は、保存したあと GitHub の報告ページ（公開）を開きます。送られるのは、あなたがそのページで送信したものだけです。"),
      h("div", { class: "field" }, h("label", {}, "どんなことが起きましたか？（要望でも）"), text),
      switchRow("3D 画面の写真を付ける", shot, (v) => (shot = v)),
      switchRow("いまのモデル（パーツのデータ）を付ける", model, (v) => (model = v)),
      where,
    ],
    [
      { label: "キャンセル" },
      { label: "保存して GitHub で報告", kind: "tonal", run: () => void save(true) },
      { label: "保存", kind: "filled", run: () => void save() },
    ],
  );
  setTimeout(() => text.focus());
}
