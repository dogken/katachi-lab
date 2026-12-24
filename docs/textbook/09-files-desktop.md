# 第 9 章 ファイルとデスクトップ版 ── ブラウザの外とつながる

ブラウザは、安全のために「勝手にパソコンのファイルを読み書きできない」ようになっています。
この章では、その制限の中でどうやってファイルを保存しているか（ブラウザ版）と、
制限のないデスクトップ版を **Tauri** と **Rust** でどう作ったかを見ます。

## 9-1 ブラウザ版：File System Access API

Chrome や Edge には、ユーザーが選んだファイルに限って読み書きできる **File System Access API** があります。

```ts
// src/ui/files.ts（pickSaveTarget の一部）
return await w.showSaveFilePicker({
  suggestedName: safeName(baseName) + t.ext,          // 最初に入っているファイル名
  types: [{ description: t.description, accept: t.accept }],   // 選べる種類
  id: `mcad-${kind}`,                                  // 種類ごとに、前回のフォルダを覚えてもらう
});
```

`showSaveFilePicker` を呼ぶと「名前を付けて保存」の画面が出て、ユーザーが選んだファイルの **ハンドル**（そのファイルを指す札）が返ってきます。
ハンドルを持っていれば、次からは画面を出さずに同じファイルへ **上書き保存**（Ctrl+S）できます。

```ts
// src/ui/files.ts
export async function writeTo(h: Handle, data: Blob | string) {
  if (isDesk(h)) return writeDesktopFile(h.path, data);     // デスクトップ版はこちら（9-3 節）
  if (!(await ensurePermission(h, "readwrite"))) throw new Error("ファイルへの書き込みが許可されませんでした");
  const ws = await (h as any).createWritable();             // 書き込み口を開く
  await ws.write(data);
  await ws.close();                                         // 閉じたときに、実際にファイルが置き換わる
}
```

### 対応していないブラウザでは「ダウンロード」

Firefox などは File System Access API に対応していないので、ダウンロードで代用します。

```ts
// src/ui/files.ts（download の一部）
const a = document.createElement("a");          // 見えないリンクを作って
a.href = URL.createObjectURL(blob);             // データを指す一時的な URL を作り
a.download = name;                              // 「このファイル名でダウンロード」と指定して
a.click();                                      // クリックしたことにする
setTimeout(() => URL.revokeObjectURL(a.href), 1000);   // 少ししたら一時的な URL を片付ける
```

- **Blob** は「ファイルの中身のかたまり」を表すオブジェクトです。文字列でもバイナリ（STL など）でも入れられます。
- このように、**新しい機能があれば使い、なければ代わりの方法で動かす** 書き方を、**段階的な機能向上（プログレッシブ・エンハンスメント）** と言います。

### 「最近使ったファイル」は IndexedDB に

ハンドルは文字列ではないので `localStorage`（第 4 章）には入れられません。
そこで、ブラウザの中にあるもう少し本格的なデータベース **IndexedDB** に保存しています（`rememberFile`）。
次に開いたとき、「最近使ったファイル」からすぐに開けるのはこのおかげです。

## 9-2 デスクトップ版のしくみ：Tauri

デスクトップ版は **Tauri**（タウリ）で作っています。Tauri のアプリは 2 つの部分でできています。

```mermaid
flowchart LR
  subgraph exe[katachi-lab.exe]
    R[Rust の部分<br>ファイルの読み書き<br>起動時のファイル]
    W[WebView2<br>（中身はブラウザ版と同じ<br>HTML・JS・CSS）]
  end
  W -- invoke("write_file", …) --> R
  R -- 結果 --> W
  R --> F[(パソコンのファイル)]
```

- **画面と計算は、ブラウザ版とまったく同じ**です（`npm run build` で作った `dist/` をそのまま入れています）。
- ファイルの読み書きのように、ブラウザではできないことだけを **Rust** で書き、JavaScript から `invoke`（呼び出し）で頼みます。

似た道具に **Electron** がありますが、Electron はアプリの中にブラウザ（Chromium）を丸ごと入れるので、アプリが 100MB 以上になります。
Tauri は Windows に最初から入っている WebView2 を使うので、インストーラーが約 13MB と小さく済みます。

### JavaScript から Rust を呼ぶ

```ts
// src/ui/desktop.ts
export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function readDesktopFile(path: string): Promise<Uint8Array> {
  const { invoke } = await core();
  const buf = await invoke<ArrayBuffer>("read_file", { path });   // Rust の read_file を呼ぶ
  return new Uint8Array(buf);
}
```

- `isDesktop` … Tauri の中で動いているときだけ、`window` に `__TAURI_INTERNALS__` という印があります。これでブラウザ版かデスクトップ版かを見分けています。
- `invoke("read_file", { path })` … Rust 側の `read_file` 関数を、引数 `path` 付きで呼びます。結果は Promise で返ってきます。

## 9-3 Rust 入門：lib.rs を読む

`src-tauri/src/lib.rs` は 90 行ほどの短いファイルです。Rust は TypeScript とは違う言語ですが、似ているところも多いので、読んでみましょう。

### ファイルを読む

```rust
// src-tauri/src/lib.rs
/// ファイルを読む（中身はバイト列のまま返す）
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("{path} を読めませんでした：{e}"))
}
```

| Rust | 意味 | TypeScript でいうと |
|---|---|---|
| `fn read_file(path: String)` | 関数の定義。引数 path は文字列 | `function read_file(path: string)` |
| `-> Result<Response, String>` | 戻り値は「成功なら Response、失敗なら String（エラー文）」 | `Promise` の成功／失敗に近い |
| `#[tauri::command]` | 「この関数を JavaScript から呼べるようにして」という印（**属性**） | — |
| `std::fs::read(&path)` | 標準ライブラリの「ファイルを全部読む」関数 | — |
| `.map(Response::new)` | 成功していたら、中身を Response に包む | `.then(...)` |
| `.map_err(\|e\| format!(...))` | 失敗していたら、エラーを日本語の文に変える | `.catch(...)` |
| `\|e\| …` | クロージャー（無名関数） | `(e) => …` |
| `format!("{path} を…{e}")` | 文字列を組み立てる（`!` 付きは **マクロ**） | テンプレート文字列 |

Rust には `try / catch` がありません。その代わり、**失敗するかもしれない関数は `Result` を返し、呼ぶ側は成功と失敗の両方を必ず扱う** 決まりです。
「エラー処理を忘れる」ことが、言語のしくみとしてできないようになっています。

### ファイルに書く：途中で失敗しても壊さない

```rust
// src-tauri/src/lib.rs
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
```

読みどころ：

- **`?` 演算子** … 「失敗していたら、ここでそのエラーを返して関数を終わる。成功なら中身を取り出して続ける」。
  `try / catch` を書かずに、エラーを上に伝えられる Rust の便利な記号です。
- **`let … else`** … 「データが `Raw`（生のバイト列）の形なら中身を `data` に取り出す。そうでなければ else の中を実行」。
- **安全な保存（アトミックな保存）** … いきなり本物のファイルに書くと、書いている途中で電源が切れたらファイルが壊れます。
  そこで、まず `〇〇.saving` という **別のファイルに書き**、書き終わってから **名前を変えて置き換え** ます（`rename`）。
  名前の変更は一瞬で終わるので、「古いファイル」か「新しいファイル」のどちらかが必ず残ります。
- **保存先をヘッダーで受け取る理由** … ファイルの中身（大きいことがある）は、文字に変換せずバイト列のまま送りたいので本文に入れ、
  保存先のパスは別の「見出し（ヘッダー）」に入れています。日本語のパスはヘッダーにそのまま入れられないので、
  JavaScript 側で `encodeURIComponent`（`設計` → `%E8%A8%AD%E8%A8%88`）してから送り、Rust 側の `percent_decode` で元に戻しています。

### ダブルクリックで開いたファイルを受け取る

```rust
// src-tauri/src/lib.rs
/// 起動時に渡されたファイル（エクスプローラーでダブルクリックしたとき）
#[tauri::command]
fn startup_files() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-') && std::path::Path::new(a).is_file())
        .collect()
}
```

`.mcad` ファイルをダブルクリックすると、Windows は `katachi-lab.exe "C:\…\部品.mcad"` のように、**ファイルのパスを引数にして**アプリを起動します。

- `std::env::args()` … 起動したときの引数の一覧。最初の 1 つはアプリ自身のパスなので `skip(1)` で飛ばします。
- `.filter(…)` … 「`-` で始まらない（オプションではない）」かつ「実際にあるファイル」だけ残す。
- `.collect()` … 結果を `Vec<String>`（文字列の配列）に集める。

`filter` や `map` をつなげて書くのは、TypeScript の配列のメソッドとそっくりです（Rust では **イテレーター** と呼びます）。

### テストも同じファイルに

```rust
#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_japanese_path() {
        assert_eq!(percent_decode("C%3A%5C%E8%A8%AD%E8%A8%88%5Ca.mcad"), "C:\\設計\\a.mcad");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
```

`#[test]` を付けた関数は、`cargo test` というコマンドで自動テストとして実行されます。
`assert_eq!(A, B)` は「A と B が等しくなければ失敗」。日本語のパスや、`%` のあとに数字が来ない変な入力もちゃんと扱えるかを確かめています。

## 9-4 設定ファイルとインストーラー

`src-tauri/tauri.conf.json` が、デスクトップ版の設定です。

```json
{
  "productName": "カタチラボ",
  "version": "0.2.0",
  "identifier": "com.dogken.katachilab",
  "app": { "windows": [{ "title": "カタチラボ", "width": 1440, "height": 900, "minWidth": 1024, … }] },
  "bundle": {
    "targets": ["nsis"],
    "fileAssociations": [
      { "ext": ["mcad"], "name": "KatachiLab.Part", "description": "カタチラボ パーツ", … },
      { "ext": ["masm"], "name": "KatachiLab.Assembly", "description": "カタチラボ アセンブリ", … }
    ],
    "windows": { "nsis": { "installMode": "currentUser", "languages": ["Japanese"] } }
  }
}
```

- `identifier` … アプリを見分ける世界でただ 1 つの名前。インストール先や設定の保存場所はこれで決まります。上書き更新ができるのも、同じ identifier だからです。
- `fileAssociations` … `.mcad` と `.masm` をカタチラボで開くように Windows に登録します（ファイルの関連付け）。
- `nsis` … **NSIS** というインストーラー作成ツールでインストーラーを作ります。`currentUser` は「管理者権限なしで、自分のユーザーにだけ入れる」設定です。

`npm run desktop:build` を実行すると、

1. `npm run build` で画面（`dist/`）を作る
2. Rust のコードを、Windows 用の実行ファイル（`katachi-lab.exe`）にコンパイルする
3. NSIS でインストーラー（`カタチラボ_0.2.0_x64-setup.exe`）にまとめる

という順に進みます。Rust のコンパイルに C++ のビルドツール（Visual Studio Build Tools）が必要だったのは、2 の段階のためです。

## まとめ

- ブラウザ版は **File System Access API** でユーザーが選んだファイルだけを読み書き。対応していなければダウンロードで代用。
- デスクトップ版は **Tauri**：画面はブラウザ版と同じで、ファイル操作だけを **Rust** で書いて `invoke` で呼ぶ。
- Rust は失敗を `Result` で返し、`?` で上に伝える。エラー処理を忘れられないしくみ。
- 保存は「別ファイルに書いてから名前を変える」ことで、途中で失敗しても元のファイルを壊さない。

## やってみよう

1. 保存した `.mcad` ファイルをメモ帳で開いて、第 3 章で見たドキュメントの JSON になっていることを確かめましょう。
2. `src-tauri/tauri.conf.json` の `"minWidth": 1024` を変えて `npm run desktop:dev` で起動すると、ウィンドウをどこまで小さくできるかが変わります。
   （`desktop:dev` は、インストーラーを作らずにデスクトップ版を試せるコマンドです。初回は Rust のコンパイルに数分かかります）
3. （発展）`src-tauri` フォルダで `cargo test` を実行して、9-3 節の Rust のテストが通るのを確かめましょう。

---
[← 前：第 8 章](08-assembly.md) ｜ [目次へ](README.md) ｜ [次：第 10 章 自動テスト →](10-testing.md)
