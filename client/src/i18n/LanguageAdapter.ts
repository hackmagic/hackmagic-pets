/**
 * 语言适配器（桥接 i18next）
 *
 * 底层使用标准 i18next（见 ./index.ts），语言包为独立 JSON 资源。
 * 本类保留向后兼容：现有组件通过 t(key) 调用，实际委托 i18next。
 *
 * 新组件推荐直接使用 react-i18next 的 useTranslation() 标准用法。
 */
import i18n from "./index";
import { detectLang as detect } from "./detect";
import type { Lang } from "./index";

export type { Lang } from "./index";
export { SUPPORTED_LANGS as supportedLangs, LANG_NAMES, browserLang } from "./index";

/** 绑定模式：动态运行时切换 / 唯一锁定 */
export type BindMode = "dynamic" | "locked";

/** 自动文本语言检测 */
export function detectLang(text: string): Lang {
  return detect(text);
}

/**
 * 自动文本语言适配器：
 * - 动态绑定：运行时切换语言即时生效
 * - 唯一绑定：锁定语言不随环境变化
 * - 自动适配：对话内容根据输入语言切换
 */
export class LanguageAdapter {
  private mode: BindMode = "dynamic";
  private listeners = new Set<(lang: Lang) => void>();

  /** 初始化：优先已保存语言，否则浏览器检测（i18next 已在 init 处理） */
  init(): void {
    // i18next 已在 ./index.ts 初始化语言，无需额外处理
    void i18n.language;
  }

  /** 获取当前语言 */
  get current(): Lang {
    return (i18n.language as Lang) || "zh-CN";
  }

  get bindMode(): BindMode {
    return this.mode;
  }

  /** 切换语言（持久化 + 通知订阅者） */
  setLanguage(lang: Lang): void {
    void i18n.changeLanguage(lang).then(() => {
      this.listeners.forEach((l) => l(lang));
    });
  }

  /** 设置绑定模式 */
  setMode(mode: BindMode): void {
    this.mode = mode;
  }

  /** 订阅语言变化 */
  subscribe(fn: (lang: Lang) => void): () => void {
    this.listeners.add(fn);
    // 同步 i18next 的 languageChanged 事件
    const onChanged = (lng: string) => fn(lng as Lang);
    i18n.on("languageChanged", onChanged);
    return () => {
      this.listeners.delete(fn);
      i18n.off("languageChanged", onChanged);
    };
  }

  /** 静态文案翻译（委托 i18next） */
  t(key: string): string {
    return i18n.t(key);
  }

  /** 批量翻译 */
  tAll(keys: string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of keys) out[k] = i18n.t(k);
    return out;
  }

  /** 自动适配：根据输入文本语言返回合适回复（运行时内容） */
  adapt(text: string): string {
    if (this.mode === "dynamic") {
      void i18n.changeLanguage(detect(text));
    }
    return text;
  }
}
