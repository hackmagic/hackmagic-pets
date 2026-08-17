/**
 * 语言检测（独立工具）
 */
import type { Lang } from "./index";

/** 语言检测：返回文本所属语言（通过 Unicode 字符集判断） */
export function detectLang(text: string): Lang {
  // 泰文
  if (/[\u0e00-\u0e7f]/.test(text)) return "th-TH";
  // 日文假名
  if (/[\u3040-\u30ff\u31f0-\u31ff]/.test(text)) return "ja-JP";
  // 韩文
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return "ko-KR";
  // 越南文（拉丁字母 + 组合变音符）
  if (/[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(text)) return "vi-VN";
  // 西里尔字母（俄语）
  if (/[\u0400-\u04ff]/.test(text)) return "ru-RU";
  // 中日韩统一表意文字（繁体/简体判断）
  if (/[\u4e00-\u9fff]/.test(text)) {
    // 繁体常用字特征（裡/為/說/這/與/點/頁/愛/國/來/學/沒）
    if (/[裡為說這與沒點頁邊愛國來學們個對時間後經]/.test(text)) return "zh-TW";
    return "zh-CN";
  }
  // 葡萄牙语变音
  if (/[ãõçáéíóúâêô]/i.test(text)) return "pt-BR";
  // 印尼/马来语特征词
  if (/\b(apa|kamu|saya|yang|dan|di)\b/i.test(text)) return "id-ID";
  return "en-US";
}
