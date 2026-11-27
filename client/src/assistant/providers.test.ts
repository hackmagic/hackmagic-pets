import { describe, expect, it } from "vitest";
import {
  CUSTOM_MODEL,
  DEFAULT_PROVIDER_ID,
  PROVIDER_PRESETS,
  defaultBaseUrlFor,
  defaultModelFor,
  isPresetModel,
  providerById,
  resolveProviderConfig,
} from "./providers";

describe("供应商预设", () => {
  it("默认是 DeepSeek 且默认模型为 deepseek-flash", () => {
    expect(DEFAULT_PROVIDER_ID).toBe("deepseek");
    expect(defaultModelFor(DEFAULT_PROVIDER_ID)).toBe("deepseek-flash");
    expect(defaultBaseUrlFor(DEFAULT_PROVIDER_ID)).toBe("https://api.deepseek.com/v1");
  });

  it("每个预设都有地址、至少一个模型与唯一 id", () => {
    const ids = new Set<string>();
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.id).toBeTruthy();
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);
      expect(preset.baseUrl).toMatch(/^https?:\/\//);
      expect(preset.models.length).toBeGreaterThan(0);
      expect(preset.models.every((m) => m.id && m.label)).toBe(true);
    }
  });

  it("本地模型只指向回环地址", () => {
    const ollama = providerById("ollama");
    expect(ollama?.baseUrl).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):/);
  });

  it("未知供应商不给默认值，交给界面提示手填", () => {
    expect(providerById("nope")).toBeUndefined();
    expect(defaultModelFor("nope")).toBe("");
    expect(defaultBaseUrlFor("nope")).toBe("");
  });

  it("CUSTOM_MODEL 不落在任何预设模型里", () => {
    expect(isPresetModel("deepseek", CUSTOM_MODEL)).toBe(false);
    expect(isPresetModel("deepseek", "deepseek-chat")).toBe(true);
  });
});

describe("resolveProviderConfig", () => {
  it("选定供应商与模型后写入规范化的配置", () => {
    const config = resolveProviderConfig({
      providerId: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com/v1",
    });
    expect(config).toEqual({
      id: "deepseek",
      base_url: "https://api.deepseek.com/v1",
      model: "deepseek-flash",
      auth: "byok",
    });
  });

  it("模型或地址留空时回退到预设默认", () => {
    const config = resolveProviderConfig({ providerId: "openai", model: "  ", baseUrl: "" });
    expect(config.model).toBe("gpt-4o-mini");
    expect(config.base_url).toBe("https://api.openai.com/v1");
  });

  it("自定义模型与地址保留用户输入并去掉首尾空白", () => {
    const config = resolveProviderConfig({
      providerId: "siliconflow",
      model: "  deepseek-ai/DeepSeek-V3  ",
      baseUrl: "  https://api.siliconflow.cn/v1  ",
    });
    expect(config.model).toBe("deepseek-ai/DeepSeek-V3");
    expect(config.base_url).toBe("https://api.siliconflow.cn/v1");
  });

  it("未知供应商原样保留 id，地址为空时不编造", () => {
    const config = resolveProviderConfig({ providerId: "my-proxy", model: "my-model", baseUrl: "" });
    expect(config.id).toBe("my-proxy");
    expect(config.model).toBe("my-model");
    expect(config.base_url).toBe("");
    expect(config.auth).toBe("byok");
  });
});
