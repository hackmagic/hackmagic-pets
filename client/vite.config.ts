import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Tauri 使用固定端口，避免冲突
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  // 单元测试：jsdom 环境可覆盖纯逻辑 + React 组件
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // 组件测试不需要真实 WebGL/AudioContext，由各用例自行 stub
    restoreMocks: true,
  },
});
