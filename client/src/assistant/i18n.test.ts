import { describe, expect, it } from "vitest";
import {
  allAssistantDicts,
  assistantKeys,
  tAssistant,
  toAssistantLang,
  type AssistantLang,
} from "./i18n";

const LANGS: AssistantLang[] = ["zh-CN", "en-US", "ja-JP"];

describe("管家文案字典", () => {
  it("三种语言的 key 集合完全一致", () => {
    const base = assistantKeys("zh-CN");
    expect(base.length).toBeGreaterThan(60);
    for (const lang of LANGS) {
      expect(assistantKeys(lang)).toEqual(base);
    }
  });

  it("没有空值或纯空白", () => {
    for (const lang of LANGS) {
      const dict = allAssistantDicts()[lang];
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `${lang} 的 ${key} 是空的`).toBeGreaterThan(0);
      }
    }
  });

  it("覆盖全部 17 个错误码", () => {
    const dict = allAssistantDicts()["zh-CN"];
    const errorKeys = Object.keys(dict).filter((k) => k.startsWith("error."));
    expect(errorKeys.length).toBe(17);
    expect(errorKeys).toContain("error.ASSIST_BRIDGE_UNAVAILABLE");
    expect(errorKeys).toContain("error.ASSIST_CONSENT_MISSING");
  });

  it("六步引导、四个授权项、四类用途都有文案", () => {
    const keys = assistantKeys("zh-CN");
    for (const step of ["intro", "role", "stage", "goals", "consent", "provider", "done"]) {
      expect(keys).toContain(`${step}.title`);
    }
    for (const purpose of ["software", "browser", "activity", "recent_files"]) {
      expect(keys).toContain(`consent.${purpose}`);
      expect(keys).toContain(`consent.${purpose}.desc`);
    }
    for (const tag of ["study", "work", "life", "entertainment"]) {
      expect(keys).toContain(`purpose.${tag}`);
    }
  });
});

describe("tAssistant", () => {
  it("按语言取文案", () => {
    expect(tAssistant("zh-CN", "actions.next")).toBe("下一步");
    expect(tAssistant("en-US", "actions.next")).toBe("Next");
    expect(tAssistant("ja-JP", "actions.next")).toBe("次へ");
  });

  it("替换 {name} 占位符", () => {
    expect(tAssistant("zh-CN", "panel.step_of", { current: 2, total: 6 })).toBe("第 2 / 6 步");
    expect(tAssistant("en-US", "panel.step_of", { current: 2, total: 6 })).toBe("Step 2 of 6");
  });

  it("未提供的占位符原样保留，便于一眼发现漏传", () => {
    expect(tAssistant("zh-CN", "panel.step_of", { current: 1 })).toBe("第 1 / {total} 步");
  });

  it("未知 key 返回 key 本身，不返回空串", () => {
    expect(tAssistant("zh-CN", "no.such.key")).toBe("no.such.key");
  });
});

describe("toAssistantLang", () => {
  it("支持的三档原样返回", () => {
    expect(toAssistantLang("zh-CN")).toBe("zh-CN");
    expect(toAssistantLang("ja-JP")).toBe("ja-JP");
    expect(toAssistantLang("en-US")).toBe("en-US");
  });

  it("其他中文变体归到简中，其余归到英文", () => {
    expect(toAssistantLang("zh-TW")).toBe("zh-CN");
    expect(toAssistantLang("ja")).toBe("ja-JP");
    expect(toAssistantLang("ko-KR")).toBe("en-US");
    expect(toAssistantLang(null)).toBe("en-US");
    expect(toAssistantLang(undefined)).toBe("en-US");
  });
});
