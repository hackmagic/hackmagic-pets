/**
 * 与宿主半边通信。
 *
 * 全部走同源 `/dsh-pets/*`：浏览器页在 127.0.0.1:3023，宿主把请求转给配置的后端，
 * 因此这里不出现任何跨源地址，也拿不到后端令牌。
 *
 * 失败策略：**读出默认值、写报错**。
 * 读失败时如果抛异常，宠物就整个不显示 —— 用户只想要个宠物，不该被配置读取拖垮。
 */
import {
  DEFAULT_CONFIG,
  type BackendHealth,
  type PetPluginConfig,
  type PluginMeta,
} from "./types";

const BASE = "/dsh-pets";
const TIMEOUT_MS = 4000;

/**
 * 带超时的 fetch。
 * @param path 同源路径
 * @param init 请求参数
 * @returns 响应
 */
async function request(path: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${BASE}${path}`, {
      ...init,
      signal: controller.signal,
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取配置。宿主不可用/超时/返回畸形一律回落默认值。
 * @returns 配置
 */
export async function loadConfig(): Promise<PetPluginConfig> {
  try {
    const response = await request("/config.json");
    if (!response.ok) return { ...DEFAULT_CONFIG };
    const body = (await response.json()) as Partial<PetPluginConfig>;
    return { ...DEFAULT_CONFIG, ...body };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * 提交配置补丁。宿主会做净化并回传完整配置。
 * @param patch 局部改动
 * @returns 宿主确认后的配置
 */
export async function saveConfig(patch: Partial<PetPluginConfig>): Promise<PetPluginConfig> {
  const response = await request("/config.json", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    throw new Error(`config save failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as Partial<PetPluginConfig>;
  return { ...DEFAULT_CONFIG, ...body };
}

/**
 * 探测后端与插件身份。失败不是错误 —— 纯本地模式本来就没有后端。
 * @returns 健康信息
 */
export async function loadHealth(): Promise<{
  backend: BackendHealth;
  meta: PluginMeta | null;
}> {
  const fallback: BackendHealth = { configured: false, reachable: false, base: "" };
  try {
    const [health, meta] = await Promise.all([
      request("/health.json").then((r) => (r.ok ? r.json() : null)),
      request("/meta.json").then((r) => (r.ok ? r.json() : null)),
    ]);
    const backend = (health?.backend as BackendHealth | undefined) ?? fallback;
    return { backend, meta: (meta as PluginMeta | null) ?? null };
  } catch {
    return { backend: fallback, meta: null };
  }
}
