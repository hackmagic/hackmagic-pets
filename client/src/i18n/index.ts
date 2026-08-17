/**
 * 国际化配置（标准 i18next + react-i18next）
 *
 * - 语言包独立 JSON 资源（src/locales/{lang}/*.json）
 * - 命名空间：common（可扩展 app/pet/studio 等）
 * - keySeparator: false —— 保持点号扁平 key，兼容现有 t("app.title")
 * - 语言持久化 + 浏览器自动检测
 */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import zhCN from "../locales/zh-CN/common.json";
import zhTW from "../locales/zh-TW/common.json";
import enUS from "../locales/en-US/common.json";
import jaJP from "../locales/ja-JP/common.json";
import koKR from "../locales/ko-KR/common.json";
import esES from "../locales/es-ES/common.json";
import frFR from "../locales/fr-FR/common.json";
import deDE from "../locales/de-DE/common.json";
import ruRU from "../locales/ru-RU/common.json";
import ptBR from "../locales/pt-BR/common.json";
import thTH from "../locales/th-TH/common.json";
import idID from "../locales/id-ID/common.json";
import viVN from "../locales/vi-VN/common.json";

export const LANG_KEY = "hackmagic_pets_lang";

/** 支持的语言（13 种） */
export type Lang =
  | "zh-CN"
  | "zh-TW"
  | "en-US"
  | "ja-JP"
  | "ko-KR"
  | "es-ES"
  | "fr-FR"
  | "de-DE"
  | "ru-RU"
  | "pt-BR"
  | "th-TH"
  | "id-ID"
  | "vi-VN";

/** 所有支持的语言标识 */
export const SUPPORTED_LANGS: Lang[] = [
  "zh-CN",
  "zh-TW",
  "en-US",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "pt-BR",
  "th-TH",
  "id-ID",
  "vi-VN",
];

/** 语言 → 原生名称（语言选择器显示） */
export const LANG_NAMES: Record<Lang, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  "en-US": "English",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
  "es-ES": "Español",
  "fr-FR": "Français",
  "de-DE": "Deutsch",
  "ru-RU": "Русский",
  "pt-BR": "Português",
  "th-TH": "ไทย",
  "id-ID": "Bahasa Indonesia",
  "vi-VN": "Tiếng Việt",
};

/** 浏览器语言 → 支持的 Lang（含繁体中文/东南亚语言） */
export function browserLang(): Lang {
  const navLang = (navigator.language || "en-US").toLowerCase();
  if (navLang.startsWith("zh")) {
    // 繁体中文区域（tw/hk/mo）→ 繁体，否则简体
    return /^zh-(tw|hk|mo)/.test(navLang) ? "zh-TW" : "zh-CN";
  }
  if (navLang.startsWith("ja")) return "ja-JP";
  if (navLang.startsWith("ko")) return "ko-KR";
  if (navLang.startsWith("es")) return "es-ES";
  if (navLang.startsWith("fr")) return "fr-FR";
  if (navLang.startsWith("de")) return "de-DE";
  if (navLang.startsWith("ru")) return "ru-RU";
  if (navLang.startsWith("pt")) return "pt-BR";
  if (navLang.startsWith("th")) return "th-TH";
  if (navLang.startsWith("id")) return "id-ID";
  if (navLang.startsWith("vi")) return "vi-VN";
  if (navLang.startsWith("en")) return "en-US";
  return "en-US";
}

/** 读取已保存语言 */
export function savedLang(): Lang | null {
  try {
    const s = localStorage.getItem(LANG_KEY);
    if (SUPPORTED_LANGS.includes(s as Lang)) return s as Lang;
  } catch {
    /* ignore */
  }
  return null;
}

/** 获取初始语言：已保存 > 浏览器检测 > 默认英文 */
function initialLang(): Lang {
  return savedLang() ?? browserLang();
}

// 初始化 i18next
void i18n.use(initReactI18next).init({
  resources: {
    "zh-CN": { common: zhCN },
    "zh-TW": { common: zhTW },
    "en-US": { common: enUS },
    "ja-JP": { common: jaJP },
    "ko-KR": { common: koKR },
    "es-ES": { common: esES },
    "fr-FR": { common: frFR },
    "de-DE": { common: deDE },
    "ru-RU": { common: ruRU },
    "pt-BR": { common: ptBR },
    "th-TH": { common: thTH },
    "id-ID": { common: idID },
    "vi-VN": { common: viVN },
  },
  lng: initialLang(),
  fallbackLng: "en-US",
  ns: ["common"],
  defaultNS: "common",
  // 扁平 key（key 含点号，不按嵌套解析）
  keySeparator: false,
  nsSeparator: false,
  interpolation: {
    escapeValue: false, // React 已处理 XSS
  },
  react: {
    useSuspense: false,
  },
});

export default i18n;
