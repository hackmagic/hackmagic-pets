// 单元测试全局初始化
import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
// 初始化 i18next，让组件里的 useTranslation 拿到实例（与 main.tsx 一致）
import "../i18n";

// React 18 的 act 环境标记：不设置会打印 "not configured to support act(...)" 警告
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 每个用例结束后卸载 React 树，避免状态串味
afterEach(() => {
  cleanup();
});
