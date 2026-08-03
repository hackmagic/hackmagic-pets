/** 命令启动方式 */
export type CommandTriggerType = "key" | "voice" | "gesture" | "button" | "drag";

export interface CommandTrigger {
  type: CommandTriggerType;
  value: string; // 按键名 / 语音热词 / 手势名 / 按钮id
}

/** 中断策略 */
export interface InterruptPolicy {
  mode: "pause" | "stop" | "none";
  by: "type" | "state" | "all";
  types?: string[]; // 按动作类型结束
  states?: string[]; // 按宠物状态结束
}

/** 快速命令定义 */
export interface QuickCommand {
  id: string;
  name: string;
  description: string;
  priority: "highest";
  triggers: CommandTrigger[];
  interrupt: InterruptPolicy;
  action: string; // 对应执行的动作标识
  args?: Record<string, unknown>;
}
