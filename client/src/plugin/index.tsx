/**
 * dsh-hackmagic-pets — 浏览器半边入口。
 *
 * 由 DSH 的 ModuleLoader 以 `window.__ModuleLoader__.load({ id, factory })` 方式加载，
 * factory 内 `require` 由宿主提供，只有模块表里那几个包可用
 * （react / react/jsx-runtime / react-dom / react-dom/client / @deepseek-ai/* 等）。
 * 因此 three / zustand / i18next 这些必须打进本 bundle，不能 require。
 *
 * 挂载策略：**不占用任何 slot 位置来放宠物窗**。
 * 宠物是浮在所有内容之上的常驻挂件，塞进 slot 会被宿主布局裁剪或重排；
 * 所以自己建一个 body 末尾的容器 + 独立 React root。
 * 设置项则走正式的 `settings.plugin.item` slot，让它出现在 设置 → 插件 里。
 */
import { createRoot, type Root } from "react-dom/client";

import { loadHealth } from "./bridge";
import { hydrate, setBackend } from "./configStore";
import { attachLocale, type LocaleService } from "./i18n";
import { PetSettingsCard } from "./SettingsCard";
import { PetWindow } from "./PetWindow";
import styles from "./styles.css?inline";

/**
 * Cordis 服务依赖。
 * - slots：设置卡要注册进 slot 表。
 * - locale：外壳文案要跟随 DSH 界面语言。
 */
export const inject = ["slots", "locale"];

const CONTAINER_ID = "dsh-hackmagic-pets-root";
const STYLE_ID = "dsh-hackmagic-pets-style";
const PLUGIN_KEY = "dsh-hackmagic-pets";

/**
 * 注入作用域样式（幂等）。
 * 单独建 <style> 而不是把 CSS 打进 JS 字符串里 eval，便于 DevTools 里直接改。
 */
function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = styles;
  document.head.appendChild(style);
}

/**
 * 建容器并挂载浮窗。先把配置读进来再渲染，避免「用户明明关了宠物却闪一下」。
 * @returns 清理函数
 */
function mountPet(): () => void {
  ensureStyles();

  if (document.getElementById(CONTAINER_ID)) {
    // 热重载或重复 apply：先清掉旧容器，避免两个宠物同时跑 RAF
    document.getElementById(CONTAINER_ID)?.remove();
  }

  const host = document.createElement("div");
  host.id = CONTAINER_ID;
  document.body.appendChild(host);

  let root: Root | null = null;
  let disposed = false;

  void hydrate().then(() => {
    if (disposed) return;
    root = createRoot(host);
    root.render(<PetWindow />);
  });

  // 后端探测是增强信息，失败不影响宠物本身
  void loadHealth().then((result) => {
    if (disposed) return;
    setBackend(result.backend);
  });

  return () => {
    disposed = true;
    root?.unmount();
    root = null;
    host.remove();
  };
}

/**
 * 插件入口。
 * @param ctx Cordis 客户端上下文
 */
export function apply(ctx: any): void {
  // 外壳文案并入 DSH 语言服务（没有 locale 服务时退回内置中英文表）
  try {
    if (ctx.locale) attachLocale(ctx.locale as LocaleService);
  } catch (error) {
    console.warn(`[${PLUGIN_KEY}] locale service unavailable:`, error);
  }

  ctx.effect(() => mountPet(), `${PLUGIN_KEY}: floating pet window`);

  // 设置卡片：slot API 属于宿主内部契约，注册失败只降级为“没有设置面板”，
  // 不能让整只宠物跟着消失。
  try {
    ctx.slots.inject("settings.plugin.item", () =>
      ctx.slots.register(
        {
          name: "settings.plugin.item",
          id: `${PLUGIN_KEY}-settings`,
          key: PLUGIN_KEY,
          order: 60,
        },
        PetSettingsCard,
      ),
    );
  } catch (error) {
    console.warn(`[${PLUGIN_KEY}] settings card unavailable:`, error);
  }
}

export default { inject, apply };
