/** 支持的语言 */
export type Lang = "zh-CN" | "en-US" | "ja-JP";

/** 绑定模式：动态运行时切换 / 唯一锁定 */
export type BindMode = "dynamic" | "locked";

/** 语言包结构 */
export type Dict = Record<string, string>;

const zhCN: Dict = {
  "app.title": "AI 宠物",
  "app.badge": "P0 MVP",
  "state.idle": "待机",
  "state.quiet": "安静模式",
  "state.active": "主动",
  "state.excited": "兴奋",
  "cmd.dance": "跳舞",
  "cmd.music": "音乐",
  "cmd.quiet": "安静",
  "cmd.menu": "命令菜单",
  "action.play": "播放",
  "action.pause": "暂停",
  "footer.hint": "拖动旋转宠物 · D跳舞 S音乐 Q安静 M八音盒",
};

const enUS: Dict = {
  "app.title": "AI Pet",
  "app.badge": "P0 MVP",
  "state.idle": "Idle",
  "state.quiet": "Quiet",
  "state.active": "Active",
  "state.excited": "Excited",
  "cmd.dance": "Dance",
  "cmd.music": "Music",
  "cmd.quiet": "Quiet",
  "cmd.menu": "Commands",
  "action.play": "Play",
  "action.pause": "Pause",
  "footer.hint": "Drag to rotate · D dance S music Q quiet M musicbox",
};

const jaJP: Dict = {
  "app.title": "AIペット",
  "app.badge": "P0 MVP",
  "state.idle": "待機",
  "state.quiet": "静音モード",
  "state.active": "アクティブ",
  "state.excited": "興奮",
  "cmd.dance": "ダンス",
  "cmd.music": "音楽",
  "cmd.quiet": "静か",
  "cmd.menu": "コマンド",
  "action.play": "再生",
  "action.pause": "一時停止",
  "footer.hint": "ドラッグで回転 · Dダンス S音楽 Q静か Mオルゴール",
};

const dictionaries: Record<Lang, Dict> = {
  "zh-CN": zhCN,
  "en-US": enUS,
  "ja-JP": jaJP,
};

export const supportedLangs: Lang[] = ["zh-CN", "en-US", "ja-JP"];

/**
 * 自动文本语言适配器：
 * - 动态绑定：运行时切换语言即时生效
 * - 唯一绑定：锁定语言不随环境变化
 * - 自动适配：对话内容根据输入语言切换
 */
export class LanguageAdapter {
  private lang: Lang = "zh-CN";
  private mode: BindMode = "dynamic";
  private listeners = new Set<(lang: Lang) => void>();

  /** 获取当前语言 */
  get current(): Lang {
    return this.lang;
  }

  get bindMode(): BindMode {
    return this.mode;
  }

  /** 切换语言 */
  setLanguage(lang: Lang): void {
    if (!(lang in dictionaries)) lang = "zh-CN";
    this.lang = lang;
    this.listeners.forEach((l) => l(lang));
  }

  /** 设置绑定模式 */
  setMode(mode: BindMode): void {
    this.mode = mode;
  }

  /** 订阅语言变化 */
  subscribe(fn: (lang: Lang) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 静态文案翻译 */
  t(key: string): string {
    return dictionaries[this.lang][key] ?? key;
  }

  /** 自动适配：根据输入文本语言返回合适回复（运行时内容） */
  adapt(text: string): string {
    // 简单语言检测：含 CJK 视为中文，含日文字符视为日文
    const cjk = /[\u4e00-\u9fff]/.test(text);
    const jp = /[\u3040-\u30ff]/.test(text);
    if (this.mode === "dynamic") {
      if (jp && !cjk) this.setLanguage("ja-JP");
      else if (cjk) this.setLanguage("zh-CN");
      else this.setLanguage("en-US");
    }
    return text;
  }
}
