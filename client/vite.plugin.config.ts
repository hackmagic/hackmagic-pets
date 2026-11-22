/**
 * DSH 插件客户端产物的构建配置。
 *
 * 产物要求（由 DSH 的 ModuleLoader 定义）：
 *   - 必须是 CommonJS，且整段被包成
 *     `window.__ModuleLoader__.load({ id, factory: (require) => { …; return module.exports } })`
 *   - `require` 由 factory 参数提供，因此 react 系列可以保持 external，
 *     直接命中宿主注入的模块表；其余依赖（three / zustand / i18next）全部内联。
 *
 * 为什么不复用 client/vite.config.ts：
 *   那是给独立 SPA 用的（有 index.html、多入口、CSS 抽成独立文件）。
 *   插件不能有独立 CSS 文件（宿主不会加载），样式必须走 `?inline` 进 JS。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, "..", "plugin", "lib");

/** 宿主模块表里确实存在的包，才可以 external。 */
const HOST_MODULES = ["react", "react/jsx-runtime", "react-dom", "react-dom/client"];

const BANNER = [
  "window.__ModuleLoader__.load({",
  '  id: "dsh-hackmagic-pets",',
  "  factory: (require) => {",
  "    var module = { exports: {} };",
  "    var exports = module.exports;",
  '    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
].join("\n");

const FOOTER = ["    return module.exports;", "  },", "});"].join("\n");

export default defineConfig({
  plugins: [react()],
  define: {
    // 强制 React 走生产分支，否则打到宿主里的 dev 版会打一堆重复告警
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    lib: {
      entry: path.resolve(HERE, "src", "plugin", "index.tsx"),
      formats: ["cjs"],
      fileName: () => "client.js",
    },
    outDir: OUT_DIR,
    emptyOutDir: true,
    // 不压缩：插件是本地可信代码，可读产物更利于排障
    minify: false,
    sourcemap: false,
    target: "es2020",
    rollupOptions: {
      external: HOST_MODULES,
      output: {
        format: "cjs",
        exports: "named",
        inlineDynamicImports: true,
        banner: BANNER,
        footer: FOOTER,
      },
    },
  },
});
