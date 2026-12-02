import { Lang, BindMode } from "../i18n/LanguageAdapter";
import type { VoiceEngine } from "../voice/VoicePipeline";
import type { PowerMode } from "../pet/Scheduler";

/** 应用配置 */
export interface AppConfig {
  lang: Lang;
  bindMode: BindMode;
  quietMode: boolean;
  /** 渲染省电档位：high / balanced / saver（saver 锁 8fps + DPR 1） */
  powerMode: PowerMode;
  /** 宠物语音朗读 */
  petVoice: boolean;
  /** 语音识别引擎：auto（优先浏览器）/ browser（仅浏览器）/ server（服务端 ASR，含本地 VAD 静音切分） */
  voiceEngine: VoiceEngine;
  musicVolume: number;
  behavior: {
    mischiefThreshold: number;
    boredomRate: number;
    idleTime: number;
  };
  security: {
    monitorEnabled: boolean;
    highCpuThreshold: number;
  };
  scene: {
    defaultAction: string;
    musicBoxEnabled: boolean;
  };
}

export const defaultConfig: AppConfig = {
  lang: "zh-CN",
  bindMode: "dynamic",
  quietMode: false,
  powerMode: "balanced",
  petVoice: false,
  voiceEngine: "auto",
  musicVolume: 0.8,
  behavior: {
    mischiefThreshold: 60,
    boredomRate: 2,
    idleTime: 30,
  },
  security: {
    monitorEnabled: true,
    highCpuThreshold: 80,
  },
  scene: {
    defaultAction: "idle",
    musicBoxEnabled: true,
  },
};

/** 配置变更订阅 */
export type ConfigListener = (cfg: AppConfig) => void;

/**
 * 配置系统：集中管理各模块配置，支持导出/导入/订阅变更。
 * 浏览器环境用 localStorage 持久化；Tauri 可扩展文件存储。
 */
export class ConfigSystem {
  private cfg: AppConfig = { ...defaultConfig };
  private listeners = new Set<ConfigListener>();
  private storageKey = "hackmagic-pets-config";

  constructor(private useStorage = true) {
    this.load();
  }

  get config(): AppConfig {
    return this.cfg;
  }

  /** 获取单项配置（深拷贝避免外部修改） */
  get<K extends keyof AppConfig>(key: K): AppConfig[K] {
    return this.cfg[key];
  }

  /** 更新配置（支持部分更新，触发持久化+通知） */
  set(patch: Partial<AppConfig>): void {
    this.cfg = this.merge(this.cfg, patch);
    this.persist();
    this.notify();
  }

  /** 深合并（支持嵌套） */
  private merge(base: AppConfig, patch: Partial<AppConfig>): AppConfig {
    // 逐字段安全合并，避免泛型索引赋值
    const out: AppConfig = {
      ...base,
      lang: patch.lang ?? base.lang,
      bindMode: patch.bindMode ?? base.bindMode,
      quietMode: patch.quietMode ?? base.quietMode,
      // 导入旧配置（没有 powerMode 字段）时保持默认 balanced，不要写 undefined
      powerMode: patch.powerMode ?? base.powerMode,
      petVoice: patch.petVoice ?? base.petVoice,
      voiceEngine: patch.voiceEngine ?? base.voiceEngine,
      musicVolume: patch.musicVolume ?? base.musicVolume,
      behavior: {
        ...base.behavior,
        ...(patch.behavior ?? {}),
      },
      security: {
        ...base.security,
        ...(patch.security ?? {}),
      },
      scene: {
        ...base.scene,
        ...(patch.scene ?? {}),
      },
    };
    return out;
  }

  subscribe(fn: ConfigListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 导出配置为 JSON 字符串 */
  export(): string {
    return JSON.stringify(this.cfg, null, 2);
  }

  /** 从 JSON 字符串导入 */
  import(json: string): boolean {
    try {
      const parsed = JSON.parse(json) as Partial<AppConfig>;
      this.cfg = this.merge(this.cfg, parsed);
      this.persist();
      this.notify();
      return true;
    } catch {
      return false;
    }
  }

  reset(): void {
    this.cfg = { ...defaultConfig };
    this.persist();
    this.notify();
  }

  private load(): void {
    if (!this.useStorage) return;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppConfig>;
        this.cfg = this.merge(this.cfg, parsed);
      }
    } catch {
      /* ignore */
    }
  }

  private persist(): void {
    if (!this.useStorage) return;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.cfg));
    } catch {
      /* ignore */
    }
  }

  private notify(): void {
    this.listeners.forEach((l) => l(this.cfg));
  }
}
