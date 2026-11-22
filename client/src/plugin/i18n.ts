/**
 * 插件自身的文案表 + 与 DSH 语言服务的对接。
 *
 * 两套 i18n 要分清：
 *   - **外壳文案**（按钮、设置项标题）：走 DSH 的 `ctx.locale`，
 *     这样插件跟随 DSH 的界面语言，用户不用在两处设置语言。
 *   - **宠物内容语言**（13 套宠物台词）：仍由 client/src/i18n 的 i18next 实例负责，
 *     由 config.lang 驱动。宠物说什么和插件按钮长什么样是两件事。
 */
import { useSyncExternalStore } from "react";

type Lang = "zh" | "en";

const DICT = {
  zh: {
    title: "宠物",
    collapse: "折叠",
    expand: "展开",
    hide: "隐藏宠物",
    show: "显示宠物",
    voiceOn: "语音已开",
    voiceOff: "语音已关",
    quietOn: "安静模式",
    quietOff: "安静模式已关",
    settings: "设置",
    backendLocal: "本地模式",
    backendOnline: "已连后端",
    backendOffline: "后端离线",
    sectionGeneral: "通用",
    sectionWindow: "窗口",
    sectionInteraction: "交互",
    sectionBackend: "后端（可选）",
    sectionGate: "AI 引导（AgentGate）",
    gateBridgeBase: "Bridge 地址",
    gateBridgeBaseHint: "留空则不接入；填写后由宠物呈现审批引导，所有请求经宿主代理",
    gatePollIntervalMs: "轮询间隔",
    gateStatus: "接入状态",
    gateConnectedHint: "已配置",
    gateNotConfigured: "未接入",
    enabled: "启用宠物",
    enabledHint: "关闭后不渲染任何宠物界面，立即生效",
    scale: "缩放",
    opacity: "不透明度",
    collapsed: "折叠成徽标",
    resetPosition: "恢复默认位置",
    voice: "语音命令",
    voiceHint: "需要浏览器授权麦克风；关闭后不采集音频",
    quiet: "安静模式",
    quietHint: "不播放声音、不朗读对话",
    logEnabled: "记录动作日志",
    logHint: "在宠物窗内可导出 JSON/文本",
    musicEnabled: "音乐联动",
    musicHint: "宠物动作触发程序化音效",
    petLang: "宠物语言",
    petLangFollow: "跟随浏览器",
    backendBase: "后端地址",
    backendBaseHint: "留空则完全离线运行；填写后所有请求经宿主代理，不跨源",
    tokenConfigured: "令牌已配置",
    tokenMissing: "令牌未配置",
    save: "保存",
    saving: "保存中…",
    saved: "已保存",
    saveFailed: "保存失败",
    reload: "重新加载",
    resetAll: "恢复默认值",
    healthOk: "后端可达",
    healthFail: "后端不可达",
    logExportJson: "导出 JSON",
    logExportText: "导出文本",
    logEmpty: "暂无动作记录",
  },
  en: {
    title: "Pet",
    collapse: "Collapse",
    expand: "Expand",
    hide: "Hide pet",
    show: "Show pet",
    voiceOn: "Voice on",
    voiceOff: "Voice off",
    quietOn: "Quiet mode",
    quietOff: "Quiet mode off",
    settings: "Settings",
    backendLocal: "Local only",
    backendOnline: "Backend online",
    backendOffline: "Backend offline",
    sectionGeneral: "General",
    sectionWindow: "Window",
    sectionInteraction: "Interaction",
    sectionBackend: "Backend (optional)",
    sectionGate: "AI guidance (AgentGate)",
    gateBridgeBase: "Bridge URL",
    gateBridgeBaseHint: "Empty disables it; when set, the pet surfaces approval prompts through the host proxy",
    gatePollIntervalMs: "Poll interval",
    gateStatus: "Bridge",
    gateConnectedHint: "Configured",
    gateNotConfigured: "Not connected",
    enabled: "Enable pet",
    enabledHint: "Off renders nothing and takes effect immediately",
    scale: "Scale",
    opacity: "Opacity",
    collapsed: "Collapse to badge",
    resetPosition: "Reset position",
    voice: "Voice commands",
    voiceHint: "Requires microphone permission; off never captures audio",
    quiet: "Quiet mode",
    quietHint: "No sound, no spoken dialogue",
    logEnabled: "Record action log",
    logHint: "Export JSON/text from the pet window",
    musicEnabled: "Music hooks",
    musicHint: "Pet actions trigger procedural audio",
    petLang: "Pet language",
    petLangFollow: "Follow browser",
    backendBase: "Backend base URL",
    backendBaseHint: "Empty runs fully offline; requests go through the host proxy, never cross-origin",
    tokenConfigured: "Token configured",
    tokenMissing: "Token missing",
    save: "Save",
    saving: "Saving…",
    saved: "Saved",
    saveFailed: "Save failed",
    reload: "Reload",
    resetAll: "Reset to defaults",
    healthOk: "Backend reachable",
    healthFail: "Backend unreachable",
    logExportJson: "Export JSON",
    logExportText: "Export text",
    logEmpty: "No actions recorded yet",
  },
} as const;

export type I18nKey = keyof (typeof DICT)["zh"];

/** 在 DSH 语言服务里的命名空间。 */
export const LOCALE_NS = "dsh-hackmagic-pets";

/**
 * DSH 语言服务的最小接口（来自宿主 asar 勘察）。
 * register(ns, {zh, en}) / bind(ns) / subscribe(fn) / getSnapshot()
 */
export interface LocaleService {
  register(ns: string, dicts: Record<string, Record<string, string>>): void;
  bind(ns: string): (key: string, params?: Record<string, string>) => string;
  subscribe(fn: () => void): () => void;
  getSnapshot(): { active: string; revision: number };
}

/** 已绑定的翻译函数；未接上 DSH 语言服务时为 null，走内置回退。 */
let bound: ((key: string, params?: Record<string, string>) => string) | null = null;

/** 当前语言服务实例，供 React 订阅用。 */
let service: LocaleService | null = null;

/**
 * 缓存的语言快照。
 *
 * useSyncExternalStore 要求 getSnapshot **每次返回同一引用**，否则 React 认为
 * store 一直在变，会陷入无限重渲染（Maximum update depth exceeded）。
 * 所以这里只在收到变更通知时才替换快照对象。
 */
let cachedSnapshot: { active: string; revision: number } = {
  active: "zh",
  revision: 0,
};

/** 由浏览器语言决定回退文案用哪套。 */
function detect(): Lang {
  if (typeof navigator === "undefined") return "zh";
  const raw = navigator.language || "zh";
  return raw.toLowerCase().startsWith("zh") ? "zh" : "en";
}

const fallbackLang: Lang = detect();

/**
 * 把插件文案注册进 DSH 语言服务。
 * 注册后 DSH 切换界面语言时，已挂载的界面会直接拿到新文案（字典后注册也会被拾取）。
 * @param locale DSH 语言服务
 */
export function attachLocale(locale: LocaleService): void {
  service = locale;
  locale.register(LOCALE_NS, { zh: DICT.zh, en: DICT.en });
  bound = locale.bind(LOCALE_NS);
  // 订阅语言变化：只在真正变了的时候替换快照引用
  locale.subscribe(() => {
    const next = locale.getSnapshot();
    if (next.active === cachedSnapshot.active && next.revision === cachedSnapshot.revision) {
      return;
    }
    cachedSnapshot = next;
  });
  cachedSnapshot = locale.getSnapshot();
}

/**
 * 取文案。优先用 DSH 语言服务，其次用浏览器语言回退。
 * @param key 词条名
 * @returns 文案
 */
export function t(key: I18nKey): string {
  if (bound) {
    const value = bound(key);
    // bind 找不到时返回 key 本身，那说明没注册上，回退到内置表
    if (value && value !== key) return value;
  }
  return DICT[fallbackLang][key] ?? DICT.zh[key] ?? key;
}

/** 没有语言服务时的空订阅。 */
function noopSubscribe(): () => void {
  return () => {};
}

/**
 * 订阅 DSH 语言变化。函数引用必须稳定，否则每次渲染都会退订重订。
 * @param fn 变更回调
 * @returns 退订函数
 */
function subscribeLocale(fn: () => void): () => void {
  return service ? service.subscribe(fn) : noopSubscribe();
}

/**
 * 当前语言快照（引用稳定）。
 * @returns 快照
 */
function localeSnapshot(): { active: string; revision: number } {
  return cachedSnapshot;
}

/**
 * 订阅 DSH 语言变化并返回取文案函数。
 * 组件用它在 DSH 切换界面语言时重新渲染。
 * @returns 取文案函数
 */
export function useText(): (key: I18nKey) => string {
  useSyncExternalStore(subscribeLocale, localeSnapshot, localeSnapshot);
  return t;
}
