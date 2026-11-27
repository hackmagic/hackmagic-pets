/**
 * 两个窗口共用一个入口，按 URL 参数分流。
 *
 * `tauri.conf.json` 里 `pet` 窗口用 `index.html?window=pet` 打开。
 * 为什么不分两个 HTML 入口：Vite 多入口要额外配置，而且两边的 i18n、
 * store、字体都要重复初始化；一个入口 + 一个分支更省事，也不会漏掉共享样式。
 */
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
// 初始化 i18next（语言资源 + 检测）
import "./i18n";
import "./pet/petBubble.css";

const isPetWindow = new URLSearchParams(window.location.search).get("window") === "pet";

if (isPetWindow) {
  // 桌面宠物窗：透明底，不加载控制台样式，避免把桌面糊成深色。
  document.documentElement.classList.add("is-pet-window");
  void import("./assistant/DesktopPet").then(({ default: DesktopPet }) => {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <React.StrictMode>
        <ErrorBoundary>
          <DesktopPet />
        </ErrorBoundary>
      </React.StrictMode>,
    );
  });
} else {
  void import("./styles.css");
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}
