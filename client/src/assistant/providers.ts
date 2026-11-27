/**
 * 常见模型供应商与默认模型。
 *
 * 这里的清单只决定界面下拉项与默认值，不做网络探测；
 * 用户始终可以选「自定义」手填模型名与接口地址。
 */

export interface ProviderModel {
  /** 传给接口的模型名 */
  id: string;
  /** 界面显示名 */
  label: string;
}

export interface ProviderPreset {
  id: string;
  label: string;
  /** 官方 OpenAI 兼容地址；留空表示由用户填写 */
  baseUrl: string;
  models: ProviderModel[];
  /** 申请 Key 的入口，展示在输入框下方 */
  keyHint: string;
}

export const CUSTOM_MODEL = "__custom__";

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    keyHint: "platform.deepseek.com",
    models: [
      { id: "deepseek-flash", label: "DeepSeek Flash（默认）" },
      { id: "deepseek-chat", label: "DeepSeek Chat" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner" },
    ],
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyHint: "platform.openai.com",
    models: [
      { id: "gpt-4o-mini", label: "GPT-4o mini（便宜快）" },
      { id: "gpt-4o", label: "GPT-4o" },
      { id: "o3-mini", label: "o3-mini" },
    ],
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    keyHint: "open.bigmodel.cn",
    models: [
      { id: "glm-4-flash", label: "GLM-4 Flash（免费额度）" },
      { id: "glm-4-plus", label: "GLM-4 Plus" },
      { id: "glm-4-air", label: "GLM-4 Air" },
    ],
  },
  {
    id: "dashscope",
    label: "阿里云百炼（通义）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    keyHint: "bailian.console.aliyun.com",
    models: [
      { id: "qwen-plus", label: "Qwen Plus" },
      { id: "qwen-turbo", label: "Qwen Turbo" },
      { id: "qwen-max", label: "Qwen Max" },
    ],
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    baseUrl: "https://api.moonshot.cn/v1",
    keyHint: "platform.moonshot.cn",
    models: [
      { id: "kimi-k2-0905-preview", label: "Kimi K2" },
      { id: "moonshot-v1-128k", label: "Moonshot v1 128k" },
      { id: "moonshot-v1-32k", label: "Moonshot v1 32k" },
    ],
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    keyHint: "cloud.siliconflow.cn",
    models: [
      { id: "deepseek-ai/DeepSeek-V3", label: "DeepSeek V3" },
      { id: "Qwen/Qwen2.5-72B-Instruct", label: "Qwen2.5 72B" },
      { id: "THUDM/glm-4-9b-chat", label: "GLM-4 9B" },
    ],
  },
  {
    id: "ollama",
    label: "本机 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    keyHint: "",
    models: [
      { id: "qwen3:8b", label: "Qwen3 8B" },
      { id: "llama3.1:8b", label: "Llama 3.1 8B" },
      { id: "deepseek-r1:7b", label: "DeepSeek R1 7B" },
    ],
  },
];

export const DEFAULT_PROVIDER_ID = "deepseek";

export function providerById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

/** 供应商的默认模型；未知供应商返回空串，交给界面提示手填。 */
export function defaultModelFor(providerId: string): string {
  return providerById(providerId)?.models[0]?.id ?? "";
}

export function defaultBaseUrlFor(providerId: string): string {
  return providerById(providerId)?.baseUrl ?? "";
}

export interface ProviderConfig {
  id: string;
  base_url: string;
  model: string;
  auth: "byok";
}

/**
 * 把界面上的「供应商 + 模型名 + 地址」整理成写进 settings 的配置。
 * 自定义模型与自定义地址都允许，但会去掉首尾空白。
 */
export function resolveProviderConfig(input: {
  providerId: string;
  model: string;
  baseUrl: string;
}): ProviderConfig {
  const preset = providerById(input.providerId);
  const model = input.model.trim() || defaultModelFor(input.providerId);
  const baseUrl = input.baseUrl.trim() || preset?.baseUrl || "";
  return {
    id: preset?.id ?? input.providerId,
    base_url: baseUrl,
    model,
    auth: "byok",
  };
}

/** 判断一个模型名是否属于该供应商的预设列表。 */
export function isPresetModel(providerId: string, model: string): boolean {
  return providerById(providerId)?.models.some((m) => m.id === model) ?? false;
}
