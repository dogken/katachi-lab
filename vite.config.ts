import { defineConfig } from "vite";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  // ホーム画面に出す版の番号
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 5173 },
  optimizeDeps: { exclude: ["replicad-opencascadejs"] },
  worker: { format: "es" },
  build: { target: "es2022" },
});
