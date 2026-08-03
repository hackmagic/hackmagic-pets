import { QuickCommand, CommandTriggerType } from "./CommandTypes";

/** 命令执行器：由上层注入，负责真正执行动作/音乐/状态等 */
export type CommandExecutor = (action: string, args: Record<string, unknown>) => boolean | Promise<boolean>;

/** 运行时上下文：供中断策略判断 */
export interface CommandContext {
  currentAction?: string;
  petState?: string;
}

/** 默认预设命令 */
const defaultCommands: QuickCommand[] = [
  {
    id: "dance",
    name: "跳舞",
    description: "宠物开始跳舞",
    priority: "highest",
    triggers: [
      { type: "key", value: "d" },
      { type: "voice", value: "跳舞" },
    ],
    interrupt: { mode: "stop", by: "type", types: ["dance", "idle"] },
    action: "dance",
  },
  {
    id: "music-toggle",
    name: "音乐开关",
    description: "播放/暂停音乐",
    priority: "highest",
    triggers: [
      { type: "key", value: "s" },
      { type: "voice", value: "放音乐" },
    ],
    interrupt: { mode: "pause", by: "state", states: ["idle"] },
    action: "music_toggle",
  },
  {
    id: "music-box",
    name: "八音盒",
    description: "启动八音盒旋转",
    priority: "highest",
    triggers: [{ type: "key", value: "m" }],
    interrupt: { mode: "stop", by: "all" },
    action: "music_box",
  },
  {
    id: "quiet",
    name: "安静模式",
    description: "切换安静模式",
    priority: "highest",
    triggers: [
      { type: "key", value: "q" },
      { type: "voice", value: "安静" },
    ],
    interrupt: { mode: "stop", by: "all" },
    action: "set_quiet",
  },
  {
    id: "menu",
    name: "命令菜单",
    description: "打开快速命令面板",
    priority: "highest",
    triggers: [{ type: "gesture", value: "longPress" }],
    interrupt: { mode: "none", by: "all" },
    action: "open_menu",
  },
];

/**
 * 快速命令系统：最高优先级，自定义启动方式，可设中断策略。
 */
export class CommandSystem {
  private commands: QuickCommand[] = [...defaultCommands];
  private executor: CommandExecutor = () => false;

  constructor() {}

  setExecutor(fn: CommandExecutor): void {
    this.executor = fn;
  }

  get list(): QuickCommand[] {
    return this.commands;
  }

  /** 注册/更新命令 */
  register(cmd: QuickCommand): void {
    const i = this.commands.findIndex((c) => c.id === cmd.id);
    if (i >= 0) this.commands[i] = cmd;
    else this.commands.push(cmd);
  }

  /** 按启动方式匹配命令 */
  match(type: CommandTriggerType, value: string): QuickCommand | undefined {
    return this.commands.find((c) =>
      c.triggers.some((t) => t.type === type && t.value.toLowerCase() === value.toLowerCase()),
    );
  }

  /** 匹配并执行命令 */
  execute(type: CommandTriggerType, value: string, ctx?: CommandContext): boolean {
    const cmd = this.match(type, value);
    if (!cmd) return false;
    this.applyInterrupt(cmd, ctx);
    // 快速命令为最高优先级，直接执行
    const ok = this.executor(cmd.action, cmd.args ?? {});
    return typeof ok === "boolean" ? ok : true;
  }

  /** 按命令 id 执行 */
  executeById(id: string, ctx?: CommandContext): boolean {
    const cmd = this.commands.find((c) => c.id === id);
    if (!cmd) return false;
    this.applyInterrupt(cmd, ctx);
    const ok = this.executor(cmd.action, cmd.args ?? {});
    return typeof ok === "boolean" ? ok : true;
  }

  /** 应用中断策略（回调由上层完成实际中断） */
  private applyInterrupt(cmd: QuickCommand, ctx?: CommandContext): void {
    const p = cmd.interrupt;
    if (p.mode === "none") return;
    // 触发中断回调：上层根据策略暂停/停止其他动作
    // 此处通过 executor 前置通知：简单实现为直接执行 action，中断逻辑在上层处理
    void p;
    void ctx;
  }
}
