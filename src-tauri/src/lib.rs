// カタチラボのデスクトップ版（Tauri）。
// 画面と形状計算は Web 版と同じものを使い、ここでは「ファイルの読み書き」と
// 「ダブルクリックで開いたファイルを受け取る」だけを担当する。
use tauri::ipc::{InvokeBody, Request, Response};

/// ファイルを読む（中身はバイト列のまま返す）
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("{path} を読めませんでした：{e}"))
}

/// ファイルに書く。中身はバイト列（本文）、保存先はヘッダー x-path（URL エンコード）で受け取る。
/// 途中で失敗しても元のファイルを壊さないよう、一時ファイルに書いてから置き換える。
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let raw = request
        .headers()
        .get("x-path")
        .ok_or("保存先が指定されていません")?
        .to_str()
        .map_err(|e| e.to_string())?;
    let path = percent_decode(raw);
    let InvokeBody::Raw(data) = request.body() else {
        return Err("保存するデータの形式が違います".into());
    };
    let tmp = format!("{path}.saving");
    std::fs::write(&tmp, data).map_err(|e| format!("{path} に保存できませんでした：{e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{path} に保存できませんでした：{e}")
    })
}

/// ファイルがあるか（最近使ったファイルが移動・削除されていないか）
#[tauri::command]
fn file_exists(path: String) -> bool {
    std::path::Path::new(&path).is_file()
}

/// フォルダ dir とその下（4 階層まで）から、名前が name のファイルを探す（大文字・小文字は区別しない）。
/// アセンブリの部品のファイルが見つからないとき（フォルダごと移した・別の PC にコピーした）に使う。
#[tauri::command]
fn find_file(dir: String, name: String) -> Option<String> {
    let mut seen = 0;
    find_in(std::path::Path::new(&dir), &name.to_lowercase(), 4, &mut seen)
}

/// 先にそのフォルダのファイルを見て、なければ下のフォルダを名前順に探す。数が多すぎるときはあきらめる
fn find_in(dir: &std::path::Path, name: &str, depth: u32, seen: &mut u32) -> Option<String> {
    let mut subdirs = vec![];
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        *seen += 1;
        if *seen > 20000 {
            return None;
        }
        let Ok(ft) = e.file_type() else { continue };
        let n = e.file_name().to_string_lossy().to_string();
        if ft.is_file() && n.to_lowercase() == name {
            return Some(e.path().to_string_lossy().into_owned());
        }
        if ft.is_dir() && !n.starts_with('.') && n != "node_modules" {
            subdirs.push(e.path());
        }
    }
    if depth == 0 {
        return None;
    }
    subdirs.sort();
    subdirs.into_iter().find_map(|d| find_in(&d, name, depth - 1, seen))
}

/// コマンドラインの引数のうち、開くファイル（オプションや、ないファイルは除く）
fn files_in_args<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-') && std::path::Path::new(a).is_file())
        .collect()
}

/// 起動時に渡されたファイル（エクスプローラーでダブルクリックしたとき）
#[tauri::command]
fn startup_files() -> Vec<String> {
    files_in_args(std::env::args())
}

/// 見つかったスライサー（3D プリンター用のソフト）
#[derive(serde::Serialize)]
struct Slicer {
    id: String,
    name: String,
    path: String,
}

/// よく使われるスライサーを、決まった場所から探す（Windows）。
/// フォルダ名に版の番号が入るもの（UltiMaker Cura 5.x など）は、名前の始まりで探す
#[tauri::command]
fn find_slicers() -> Vec<Slicer> {
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LOCALAPPDATA"] {
        if let Ok(v) = std::env::var(key) {
            let mut p = std::path::PathBuf::from(&v);
            if key == "LOCALAPPDATA" {
                p.push("Programs");
            }
            if !roots.contains(&p) {
                roots.push(p);
            }
        }
    }
    // (id, 表示名, フォルダ名の始まり, 実行ファイル名の候補)
    let known: [(&str, &str, &str, &[&str]); 7] = [
        ("bambu", "Bambu Studio", "Bambu Studio", &["bambu-studio.exe"]),
        ("orca", "OrcaSlicer", "OrcaSlicer", &["orca-slicer.exe", "OrcaSlicer.exe"]),
        ("prusa", "PrusaSlicer", "Prusa3D", &["PrusaSlicer\\prusa-slicer.exe", "prusa-slicer.exe"]),
        ("cura", "UltiMaker Cura", "UltiMaker Cura", &["UltiMaker-Cura.exe", "Ultimaker-Cura.exe"]),
        ("cura-old", "Ultimaker Cura", "Ultimaker Cura", &["Ultimaker-Cura.exe", "Cura.exe"]),
        ("creality", "Creality Print", "Creality", &["CrealityPrint.exe", "Creality Print\\CrealityPrint.exe", "Creality Print 5.1\\CrealityPrint.exe", "Creality Print 6.0\\CrealityPrint.exe"]),
        ("anycubic", "Anycubic Slicer", "AnycubicSlicer", &["AnycubicSlicer.exe", "AnycubicSlicerNext.exe"]),
    ];
    let mut out: Vec<Slicer> = Vec::new();
    for root in &roots {
        let Ok(entries) = std::fs::read_dir(root) else { continue };
        let dirs: Vec<std::path::PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
        for (id, name, prefix, exes) in known.iter() {
            for d in dirs.iter().filter(|d| d.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(prefix))) {
                for exe in exes.iter() {
                    let p = d.join(exe);
                    if p.is_file() && !out.iter().any(|s| s.path == p.to_string_lossy()) {
                        let folder = d.file_name().and_then(|n| n.to_str()).unwrap_or(name);
                        // 版の番号がフォルダ名にあれば、名前にも付ける（Cura 5.7 など）
                        let label = if folder.len() > prefix.len() && *id != "prusa" { folder.to_string() } else { name.to_string() };
                        out.push(Slicer { id: id.to_string(), name: label, path: p.to_string_lossy().into_owned() });
                        // Windows は大文字・小文字を区別しないので、同じファイルを 2 回数えないよう、1 つ見つけたら次のフォルダへ
                        break;
                    }
                }
            }
        }
    }
    out
}

/// 一時フォルダの中に、スライサーへ渡すファイルの置き場所を作って、そのパスを返す
#[tauri::command]
fn temp_file_path(name: String) -> Result<String, String> {
    let mut dir = std::env::temp_dir();
    dir.push("katachi-lab");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // ファイル名に使えない文字は _ にする
    let safe: String = name.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    dir.push(safe);
    Ok(dir.to_string_lossy().into_owned())
}

/// 選んだプログラム（スライサー）で、ファイルを開く
#[tauri::command]
fn open_with(program: String, file: String) -> Result<(), String> {
    if !std::path::Path::new(&program).is_file() {
        return Err(format!("プログラムが見つかりません：{program}"));
    }
    std::process::Command::new(&program).arg(&file).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// ファイルを、そのファイルの種類に決められたアプリ（既定のアプリ）で開く
#[tauri::command]
fn open_default(file: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &file])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open").arg(&file).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

/// %XX 形式をもとの文字列に戻す（日本語のパスも通せるよう UTF-8 として解釈）
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    // 2 つ目を起動しようとしたとき（カタチラボが開いているときにファイルをダブルクリックしたなど）は、
    // 新しいウィンドウは出さずに、開いているウィンドウを前に出して、そこへファイルを渡す。
    // KATACHI_MULTI_INSTANCE があるときは切る（動作確認のテストが、開いているカタチラボに相乗りしないように）
    if std::env::var_os("KATACHI_MULTI_INSTANCE").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            use tauri::{Emitter, Manager};
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files = files_in_args(argv);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![read_file, write_file, file_exists, find_file, startup_files, find_slicers, temp_file_path, open_with, open_default])
        .run(tauri::generate_context!())
        .expect("カタチラボを起動できませんでした");
}

#[cfg(test)]
mod tests {
    use super::{find_file, find_slicers, percent_decode, temp_file_path};

    /// 決まった場所に置いたスライサーを見つける（版の番号つきのフォルダも）
    #[test]
    fn finds_slicers_in_program_folders() {
        let root = std::env::temp_dir().join("katachi-slicer-test");
        let _ = std::fs::remove_dir_all(&root);
        let mk = |rel: &str| {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"").unwrap();
        };
        mk("Bambu Studio/bambu-studio.exe");
        mk("UltiMaker Cura 5.7.2/UltiMaker-Cura.exe");
        mk("Prusa3D/PrusaSlicer/prusa-slicer.exe");
        mk("Other/other.exe");
        // SAFETY: テストの中だけで環境変数を差し替える
        unsafe {
            std::env::set_var("ProgramFiles", &root);
            std::env::remove_var("ProgramFiles(x86)");
            std::env::remove_var("ProgramW6432");
            std::env::remove_var("LOCALAPPDATA");
        }
        let found = find_slicers();
        let ids: Vec<&str> = found.iter().map(|s| s.id.as_str()).collect();
        assert!(ids.contains(&"bambu"), "{ids:?}");
        assert!(ids.contains(&"prusa"), "{ids:?}");
        let cura = found.iter().find(|s| s.id == "cura").expect("cura");
        assert_eq!(cura.name, "UltiMaker Cura 5.7.2");
        assert_eq!(found.len(), 3, "{:?}", found.iter().map(|s| (&s.id, &s.path)).collect::<Vec<_>>());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 下のフォルダにあるファイルも、大文字・小文字を問わず見つける。ないものは None
    #[test]
    fn finds_file_below_folder() {
        let root = std::env::temp_dir().join("katachi-find-test");
        let _ = std::fs::remove_dir_all(&root);
        let p = root.join("部品").join("古い").join("ピン.mcad");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"{}").unwrap();
        let found = find_file(root.to_string_lossy().into(), "ピン.MCAD".into()).expect("見つかる");
        assert!(found.ends_with("ピン.mcad"), "{found}");
        assert!(find_file(root.to_string_lossy().into(), "ない.mcad".into()).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn temp_path_is_safe() {
        let p = temp_file_path("a/b:c?.3mf".into()).unwrap();
        assert!(p.ends_with("a_b_c_.3mf"), "{p}");
        assert!(p.contains("katachi-lab"));
    }

    #[test]
    fn decodes_japanese_path() {
        assert_eq!(percent_decode("C%3A%5C%E8%A8%AD%E8%A8%88%5Ca.mcad"), "C:\\設計\\a.mcad");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
