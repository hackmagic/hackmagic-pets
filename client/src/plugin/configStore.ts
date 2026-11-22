/**
 * 插件外壳的配置状态。
 *
 * 浮窗和 DSH 设置页里的卡片是两棵互不相邻的 React 树，必须共享同一份状态，
 * 否则在设置页改缩放、浮窗不会动。用一个最小外部 store + useSyncExternalStore：
 * 不引入额外依赖，也不依赖两棵树共同的祖先 Context。
 */
import { useSyncExternalStore } from "react";

import { loadConfig, saveConfig } from "./bridge";
import { DEFAULT_CONFIG, type BackendHealth, type PetPluginConfig } from "./types";

interface State {
  /** 当前生效配置 */
  config: PetPluginConfig;
  /** 宿主是否已响应过一次（未响应前不要覆盖用户落盘值） */
  loaded: boolean;
  /** 保存中的字段锁，避免连点造成乱序 */
  saving: boolean;
  /** 最近一次保存错误 */
  error: string | null;
  /** 后端探测 */
  backend: BackendHealth;
}

let state: State = {
  config: { ...DEFAULT_CONFIG },
  loaded: false,
  saving: false,
  error: null,
  backend: { configured: false, reachable: false, base: "" },
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<State>): void {
  state = { ...state, ...patch };
  emit();
}

/**
 * 订阅入口，供 useSyncExternalStore 使用。
 * @param listener 变更回调
 * @returns 取消订阅
 */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 读取当前快照。 */
export function getSnapshot(): State {
  return state;
}

/** 配置 store 的 React 绑定。 */
export function useConfigStore(): State {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 首次加载配置（幂等）。 */
export async function hydrate(): Promise<void> {
  if (state.loaded) return;
  const config = await loadConfig();
  setState({ config, loaded: true });
}

/**
 * 提交局部改动：先乐观更新界面，再以宿主回传值为准。
 * 失败时回滚到改动前的值并记录错误，不留“看起来生效其实没落盘”的假象。
 * @param patch 局部改动
 */
export async function update(patch: Partial<PetPluginConfig>): Promise<void> {
  const previous = state.config;
  setState({ config: { ...previous, ...patch }, saving: true, error: null });
  try {
    const saved = await saveConfig({ ...previous, ...patch });
    setState({ config: saved, saving: false, error: null });
  } catch (error) {
    setState({
      config: previous,
      saving: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 更新后端探测结果。
 * @param backend 探测结果
 */
export function setBackend(backend: BackendHealth): void {
  setState({ backend });
}

/** 仅供测试：重置内部状态。 */
export function __resetForTest(): void {
  state = {
    config: { ...DEFAULT_CONFIG },
    loaded: false,
    saving: false,
    error: null,
    backend: { configured: false, reachable: false, base: "" },
  };
  emit();
}
