/**
 * dsh-hackmagic-pets 插件的配置契约。
 *
 * 与宿主半边 `plugin/host/config.js` 的 DEFAULT_CONFIG 一一对应。
 * 两处都改了才算改完 —— 宿主负责净化不可信输入，客户端只负责展示与提交意图。
 */
export interface PetPluginConfig {
  /** 配置版本 */
  v: number;
  /** 总开关 */
  enabled: boolean;
  /** 视觉缩放 0.5 ~ 2 */
  scale: number;
  /** 窗口左上角 x；null = 默认右下角 */
  x: number | null;
  /** 窗口左上角 y；null = 默认右下角 */
  y: number | null;
  /** 折叠成徽标 */
  collapsed: boolean;
  /** 整窗不透明度 0.3 ~ 1 */
  opacity: number;
  /** 语音命令 */
  voice: boolean;
  /** 安静模式 */
  quiet: boolean;
  /** 宠物语言，null = 跟随浏览器 */
  lang: string | null;
  /** 动作日志 */
  logEnabled: boolean;
  /** 音乐联动 */
  musicEnabled: boolean;
  /** 可选后端基址，空串 = 纯本地模式 */
  backendBase: string;
  /**
   * 可选：AgentGate bridge 基址，空串 = 未接入。
   *
   * 默认为空是刻意的：bridge 会下发审批请求，猜端口等于和碰巧监听
   * 在那儿的其它进程对话。必须由用户显式填写。
   */
  gateBridgeBase: string;
  /** AgentGate 信号轮询间隔（毫秒） */
  gatePollIntervalMs: number;
  /** 宿主是否已配置后端令牌（只读，令牌本身不下发） */
  backendTokenConfigured?: boolean;
}

/** 插件默认配置：必须与 host/config.js 保持一致。 */
export const DEFAULT_CONFIG: PetPluginConfig = {
  v: 1,
  enabled: true,
  scale: 1,
  x: null,
  y: null,
  collapsed: false,
  opacity: 1,
  voice: false,
  quiet: false,
  lang: null,
  logEnabled: true,
  musicEnabled: true,
  backendBase: "",
  gateBridgeBase: "",
  gatePollIntervalMs: 1000,
  backendTokenConfigured: false,
};

/** 后端探测结果。 */
export interface BackendHealth {
  configured: boolean;
  reachable: boolean;
  base: string;
  detail?: string;
}

/** 插件身份信息。 */
export interface PluginMeta {
  name: string;
  version: string;
  configPath: string;
  configVersion: number;
}
