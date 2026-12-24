# 使っているライブラリのライセンス

カタチラボ自身のコードは [MIT ライセンス](LICENSE) です。アプリ（Web 版・デスクトップ版のインストーラー）には、次のライブラリが含まれます。それぞれのライセンスの全文は、各ライブラリの配布物（`node_modules/<名前>/` など）に入っています。

| ライブラリ | ライセンス | 使い道 |
|---|---|---|
| [replicad-opencascadejs](https://github.com/sgenoud/replicad)（OpenCascade Technology を WebAssembly にしたもの） | LGPL-2.1-only | 形状計算のエンジン |
| [replicad](https://github.com/sgenoud/replicad) | MIT | OpenCascade を使いやすくするライブラリ |
| [three.js](https://github.com/mrdoob/three.js) | MIT | 3D 表示 |
| [opentype.js](https://github.com/opentypejs/opentype.js) | MIT | スケッチの文字（フォントの読み込み） |
| [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) | MIT | メイキング映像の MP4 書き出し |
| [@material/material-color-utilities](https://github.com/material-foundation/material-color-utilities) | Apache-2.0 | Material You の配色 |
| [material-symbols](https://github.com/marella/material-symbols) | Apache-2.0 | アイコン |
| [@fontsource/noto-sans-jp](https://github.com/fontsource/font-files) | SIL Open Font License 1.1 | 日本語フォント（Noto Sans JP） |
| [@fontsource/roboto](https://github.com/fontsource/font-files) | SIL Open Font License 1.1 | 英数字フォント（Roboto） |
| [Tauri](https://github.com/tauri-apps/tauri)（@tauri-apps/api・plugin-dialog と Rust のクレート） | MIT または Apache-2.0 | デスクトップ版 |

## OpenCascade（LGPL-2.1）について

- OpenCascade Technology は Open Cascade SAS の著作物で、GNU Lesser General Public License 2.1 で配布されています。
- カタチラボは、変更していない `replicad-opencascadejs` の WebAssembly ファイルを、別のファイルとして読み込んで使っています。
- ソースコード：OpenCascade は https://github.com/Open-Cascade-SAS/OCCT 、WebAssembly 版のビルドは https://github.com/sgenoud/replicad （`packages/replicad-opencascadejs`）から入手できます。
- 別の版の OpenCascade に差し替えたいときは、`node_modules/replicad-opencascadejs` を差し替えてビルドし直せます。
