import { QuickCommand, CommandTriggerType } from "./CommandTypes";

/** 命令执行器：由上层注入，负责真正执行动作/音乐/状态等 */
export type CommandExecutor = (action: string, args: Record<string, unknown>) => boolean | Promise<boolean>;

/** 中断回调：由上层注入，负责实际暂停/停止正在执行的动作 */
export type InterruptHandler = (cmd: QuickCommand, ctx?: CommandContext) => void;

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
    id: "idle",
    name: "回到待机",
    description: "停止当前动作，回到待机状态",
    priority: "highest",
    triggers: [{ type: "key", value: "i" }],
    interrupt: { mode: "stop", by: "all" },
    action: "idle",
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
  {
    id: "throw-icons",
    name: "吐图标",
    description: "宠物吐出彩色图标",
    priority: "highest",
    triggers: [
      { type: "gesture", value: "flick" },
      { type: "voice", value: "吐图标" },
    ],
    interrupt: { mode: "none", by: "all" },
    action: "throw_icons",
  },
  {
    id: "mischief",
    name: "调皮捣蛋",
    description: "进入调皮捣蛋模式（偷吃图标）",
    priority: "highest",
    triggers: [
      { type: "key", value: "t" },
      { type: "voice", value: "调皮" },
    ],
    interrupt: { mode: "stop", by: "state", states: ["idle"] },
    action: "set_mischief",
  },
  {
    id: "greet",
    name: "打招呼",
    description: "宠物打招呼",
    priority: "highest",
    triggers: [
      { type: "key", value: "h" },
      { type: "voice", value: "你好" },
    ],
    interrupt: { mode: "none", by: "all" },
    action: "greet",
  },
  {
    id: "sleep",
    name: "睡觉",
    description: "宠物睡觉休息",
    priority: "highest",
    triggers: [
      { type: "key", value: "z" },
      { type: "voice", value: "睡觉" },
    ],
    interrupt: { mode: "stop", by: "all" },
    action: "sleep",
  },
  {
    id: "jump",
    name: "跳跃",
    description: "宠物跳一跳",
    priority: "highest",
    triggers: [
      { type: "key", value: "j" },
      { type: "voice", value: "跳" },
    ],
    interrupt: { mode: "stop", by: "type", types: ["dance", "idle"] },
    action: "jump",
  },
  {
    id: "clear-icons",
    name: "清理图标",
    description: "清空吐出的图标",
    priority: "highest",
    triggers: [{ type: "key", value: "c" }],
    interrupt: { mode: "none", by: "all" },
    action: "clear_icons",
  },
  {
    id: "feed",
    name: "喂食",
    description: "给宠物喂食，提升饱食度和信任",
    priority: "highest",
    triggers: [
      { type: "key", value: "f" },
      { type: "voice", value: "喂食" },
    ],
    interrupt: { mode: "none", by: "all" },
    action: "feed",
  },
  {
    id: "pat",
    name: "抚摸",
    description: "抚摸宠物，提升好感",
    priority: "highest",
    triggers: [
      { type: "key", value: "p" },
      { type: "voice", value: "摸" },
    ],
    interrupt: { mode: "none", by: "all" },
    action: "pat",
  },
];

/**
 * 快速命令系统：最高优先级，自定义启动方式，可设中断策略。
 */
export class CommandSystem {
  private commands: QuickCommand[] = [...defaultCommands];
  private executor: CommandExecutor = () => false;
  private interruptHandler: InterruptHandler = () => {};

  constructor() {}

  setExecutor(fn: CommandExecutor): void {
    this.executor = fn;
  }

  /** 注入中断处理器：实际暂停/停止正在执行的动作 */
  setInterruptHandler(fn: InterruptHandler): void {
    this.interruptHandler = fn;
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

  /** 应用中断策略：交由上层实际暂停/停止其他动作 */
  private applyInterrupt(cmd: QuickCommand, ctx?: CommandContext): void {
    const p = cmd.interrupt;
    if (p.mode === "none") return;
    this.interruptHandler(cmd, ctx);
  }
}
