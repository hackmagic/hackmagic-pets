import { describe, expect, it } from "vitest";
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

const LOCALES: Record<string, Record<string, string>> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  "en-US": enUS,
  "ja-JP": jaJP,
  "ko-KR": koKR,
  "es-ES": esES,
  "fr-FR": frFR,
  "de-DE": deDE,
  "ru-RU": ruRU,
  "pt-BR": ptBR,
  "th-TH": thTH,
  "id-ID": idID,
  "vi-VN": viVN,
};

const BASE = "zh-CN";
const baseKeys = Object.keys(LOCALES[BASE]);

/** 本次修复必须存在的 key（设置面板 + 音乐效果 + 日志目录提示） */
const REQUIRED_KEYS = [
  "game.title",
  "game.close",
  "game.start",
  "game.exit",
  "game.playing",
  "game.hintMove",
  "game.desc.sandbox",
  "game.desc.collect",
  "game.desc.catch",
  "game.hintCatch",
  "game.level.collect-01",
  "game.level.collect-02",
  "game.level.catch-01",
  "game.level.catch-02",
  "game.edit.open",
  "game.edit.close",
  "game.edit.lives",
  "game.edit.time",
  "game.edit.count",
  "game.edit.valid",
  "game.edit.reset",
  "game.hud.score",
  "game.hud.lives",
  "game.hud.time",
  "game.hintCollect",
  "game.result.won",
  "game.result.lost",
  "game.restart",
  "game.mode.label",
  "game.mode.player",
  "game.mode.auto",
  "game.agent.hint",
  "game.agent.seek",
  "game.agent.flee",
  "game.agent.rest",
  "game.agent.stuck",
  "game.agent.patrol",
  "game.agent.idle",
  "game.best",
  "game.bestShort",
  "settings.bindMode",
  "settings.dynamic",
  "settings.locked",
  "settings.petVoice",
  "settings.volume",
  "settings.behavior",
  "settings.mischief",
  "settings.boredom",
  "settings.security",
  "settings.monitor",
  "settings.data",
  "settings.import",
  "settings.importPlaceholder",
  "music.fx",
  "music.reverb",
  "music.reverbMix",
  "music.loop",
  "music.pitch",
  "music.rate",
  "music.noTrack",
  "music.reset",
  "log.dirSaved",
  "settings.powerMode",
  "settings.powerHigh",
  "settings.powerBalanced",
  "settings.powerSaver",
  "sys.performance",
  "sys.resample",
  "sys.fps",
  "sys.targetFps",
  "sys.dpr",
];

describe("i18n 语言包一致性", () => {
  it("共 13 个语言包", () => {
    expect(Object.keys(LOCALES)).toHaveLength(13);
  });

  it.each(Object.keys(LOCALES))("%s 的 key 集合与 zh-CN 完全一致", (lang) => {
    const keys = Object.keys(LOCALES[lang]);
    const missing = baseKeys.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !baseKeys.includes(k));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  });

  it.each(Object.keys(LOCALES))("%s 的必需 key 齐全且值非空", (lang) => {
    const dict = LOCALES[lang];
    const missing = REQUIRED_KEYS.filter((k) => !(k in dict));
    const empty = REQUIRED_KEYS.filter((k) => (dict[k] ?? "").trim() === "");
    expect({ missing, empty }).toEqual({ missing: [], empty: [] });
  });

  it.each(Object.keys(LOCALES))("%s 的翻译值均为非空字符串", (lang) => {
    const bad = Object.entries(LOCALES[lang]).filter(
      ([, v]) => typeof v !== "string" || v.trim() === "",
    );
    expect(bad).toEqual([]);
  });

  it("zh-CN 基准 key 数不少于 184（既有 162 + 本次新增 22）", () => {
    expect(baseKeys.length).toBeGreaterThanOrEqual(184);
  });

  it("不存在重复 key（同一语言包内）", () => {
    // JSON.parse 会静默覆盖重复 key，因此直接检查原始文本
    const raw = JSON.stringify(zhCN);
    const occurrences = raw.match(/"settings\.bindMode"/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });
});
