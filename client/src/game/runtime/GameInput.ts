/**
 * 游戏输入：把键盘/指针事件翻译成 `PetIntent`。
 *
 * 存在的理由：**桌宠快捷键与游戏操作会打架**。
 * 桌宠的 `d` 是跳舞、`s` 是音乐开关、`m` 是八音盒；游戏里 `d`/`s`
 * 通常是移动或下移。如果两套同时响应，用户按 D 就会「一边跳舞
 * 一边往右走」，手感完全崩掉。
 *
 * 所以输入必须带**上下文**（desktop / game），由宿主切换：
 *
 * - `desktop`：桌宠快捷键生效，游戏键位不响应
 * - `game`：游戏键位生效，桌宠快捷键不响应
 *
 * 输入映射刻意做成**纯函数**——不碰 DOM、不读全局状态，
 * 这样可以脱离浏览器单测，也便于未来加手柄/语音输入。
 */

import type { PetIntent } from "./GameTypes";

/**
 * 输入上下文。
 *
 * `desktop` = 桌宠模式（默认）；`game` = 游戏模式。
 */
export type InputContext = "desktop" | "game";

/** 游戏键位映射：按键 → 意图 */
const GAME_KEYS: Record<string, PetIntent> = {
  // 移动：WASD + 方向键
  w: { type: "move", dx: 0, dy: 1 },
  s: { type: "move", dx: 0, dy: -1 },
  a: { type: "move", dx: -1, dy: 0 },
  d: { type: "move", dx: 1, dy: 0 },
  arrowup: { type: "move", dx: 0, dy: 1 },
  arrowdown: { type: "move", dx: 0, dy: -1 },
  arrowleft: { type: "move", dx: -1, dy: 0 },
  arrowright: { type: "move", dx: 1, dy: 0 },
};

/** 交互键（拾取/攻击/确认） */
const INTERACT_KEYS = new Set([" ", "enter", "space"]);

/** 暂停键 */
const PAUSE_KEYS = new Set(["escape"]);

/**
 * 把键盘事件翻译成游戏意图。
 *
 * 返回 `null` 表示这个键在游戏里没有绑定——宿主据此决定
 * 是否把事件透传给桌宠命令系统。
 *
 * 注意方向：这里只产出**移动意图**，不产出「按住持续移动」。
 * 持续移动由玩法侧按 `update` 里的按键状态处理，或由宿主
 * 用重复事件驱动——本版本采用前者（更省事件）。
 */
export function translateGameKey(key: string): PetIntent | null {
  const k = key.toLowerCase();

  if (INTERACT_KEYS.has(k)) {
    // 交互目标由玩法决定，宿主在 apply 前会补上 targetId
    return { type: "interact", targetId: "" };
  }
  const move = GAME_KEYS[k];
  if (move) return { ...move };
  return null;
}

/** 该键是否是游戏内的暂停键 */
export function isPauseKey(key: string): boolean {
  return PAUSE_KEYS.has(key.toLowerCase());
}

/**
 * 该键在游戏模式下是否被游戏占用。
 *
 * 被占用的键**不应该**再触发桌宠快捷键。
 */
export function isGameKey(key: string): boolean {
  const k = key.toLowerCase();
  return GAME_KEYS[k] !== undefined || INTERACT_KEYS.has(k) || PAUSE_KEYS.has(k);
}
