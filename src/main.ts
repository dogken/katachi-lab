import "./styles/app.css";
import { initTheme } from "./ui/theme";
import { App } from "./ui/app";
import { store } from "./model/store";

initTheme();
const app = new App();
(window as any).__app = app; // E2E テスト用
(window as any).__store = store;
app.mount(document.getElementById("app")!);
