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

type MoveIntent = Extract<PetIntent, { type: "move" }>;

/** 游戏键位映射：按键 → 意图 */
const GAME_KEYS: Record<string, MoveIntent> = {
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
 * 注意方向：这里只产出**单次意图**。按住持续移动由宿主维护按键集合，
 * 每个逻辑步用 `gameMoveIntent()` 重新合成（见该函数注释）。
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

/** 该键是否是移动键（需要「按住持续生效」的键） */
export function isGameMoveKey(key: string): boolean {
  return GAME_KEYS[key.toLowerCase()] !== undefined;
}

/**
 * 把当前按住的所有键合成一个移动意图。
 *
 * 为什么要有这一层：`keydown` 只在按下瞬间发一次（自动重复是操作系统行为，
 * Web/自动化环境里并不可靠）。真正的「按住持续移动」必须由宿主保存按键状态，
 * 每个逻辑步重新合成意图——这也是 L0 已知限制在 L1 的落实方案。
 *
 * 对角线归一化：同时按 W+D 不能比单按 D 跑得快 √2 倍。
 */
export function gameMoveIntent(keys: Iterable<string>): PetIntent | null {
  let dx = 0;
  let dy = 0;
  for (const key of keys) {
    const move = GAME_KEYS[key.toLowerCase()];
    if (!move) continue;
    dx += move.dx;
    dy += move.dy;
  }
  if (dx === 0 && dy === 0) return null;
  const len = Math.hypot(dx, dy);
  return { type: "move", dx: dx / len, dy: dy / len };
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
