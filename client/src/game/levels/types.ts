/**
 * 关卡数据格式（PRD §6.1）：关卡是**纯数据**，可 AI 生成、可 UGC 分享。
 *
 * 三条约束（改这个文件前先读完）：
 *
 * 1. **白名单字段**：只有这里声明的字段会被校验器接受，未知字段一律拒绝。
 *    复用 gltfValidation 的思路——UGC 数据必须在进入玩法前清干净。
 * 2. **有界数值**：数量/时间/坐标全部有上限，防止伪造关卡把内存打爆
 *    或把宠物卡在场地外。
 * 3. **玩法无关**：关卡层不 import 任何玩法实现。玩法通过 `game` 字段
 *    被选择，关卡本身只是 JSON 可序列化的数据。
 */

/** 支持关卡的玩法 id */
export type LevelGameId = "collect" | "catch";

/** 物品类型；每个玩法只接受自己的子集（见 KINDS_BY_GAME） */
export type LevelItemKind = "coin" | "hazard" | "drop" | "bomb";

/** 胜负条件类型 */
export type LevelWinType = "collect_all" | "catch_all" | "survive";
export type LevelLoseType = "lives_exhausted" | "time_up";

/** 生成数量配置（按玩法取用，未用的字段可省略） */
export interface LevelSpawn {
  coins?: number;
  hazards?: number;
  drops?: number;
  bombs?: number;
  lives?: number;
}

/** 规则配置 */
export interface LevelRules {
  winCondition: { type: LevelWinType; count?: number };
  loseCondition: { type: LevelLoseType };
  timeLimit: number;
}

/** 物品摆放（逻辑坐标；玩法按自己的世界尺寸解释） */
export interface LevelPlacement {
  x: number;
  y: number;
  kind: LevelItemKind;
}

/** 完整关卡配置 */
export interface LevelConfig {
  id: string;
  game: LevelGameId;
  title: string;
  difficulty: number;
  world: { width: number; height: number };
  spawn: LevelSpawn;
  rules: LevelRules;
  layout: LevelPlacement[];
}

/** 校验上限；测试可覆盖以构造边界场景 */
export interface LevelLimits {
  maxCoins: number;
  maxHazards: number;
  maxDrops: number;
  maxBombs: number;
  minLives: number;
  maxLives: number;
  minTime: number;
  maxTime: number;
  maxDifficulty: number;
  maxLayoutItems: number;
  maxWorldWidth: number;
  maxWorldHeight: number;
  maxIdLen: number;
  maxTitleLen: number;
}

export const DEFAULT_LEVEL_LIMITS: LevelLimits = {
  maxCoins: 24,
  maxHazards: 12,
  maxDrops: 40,
  maxBombs: 12,
  minLives: 1,
  maxLives: 9,
  minTime: 10,
  maxTime: 600,
  maxDifficulty: 5,
  maxLayoutItems: 64,
  maxWorldWidth: 24,
  maxWorldHeight: 16,
  maxIdLen: 64,
  maxTitleLen: 40,
};

/** 每个玩法允许的物品类型（校验器据此拒绝串场的物品） */
export const KINDS_BY_GAME: Record<LevelGameId, readonly LevelItemKind[]> = {
  collect: ["coin", "hazard"],
  catch: ["drop", "bomb"],
};

/** 允许的玩法 id */
export const LEVEL_GAMES: readonly LevelGameId[] = ["collect", "catch"];

/** winCondition.type 白名单 */
export const WIN_TYPES: readonly LevelWinType[] = ["collect_all", "catch_all", "survive"];

/** loseCondition.type 白名单 */
export const LOSE_TYPES: readonly LevelLoseType[] = ["lives_exhausted", "time_up"];
