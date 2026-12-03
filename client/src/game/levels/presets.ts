/**
 * 内置关卡。全部是纯 JSON 数据，走与 UGC 相同的校验链路——
 * 内置关卡如果写错，也要在启动时被同一个校验器抓出来，而不是特权绕过。
 *
 * 关卡数量克制：每个玩法 2 关（入门 + 进阶），足够验证
 * 「同一宿主、不同玩法、关卡数据驱动」这条架构假设。
 */

import type { LevelConfig } from "./types";
import { requireValidLevel } from "./validate";

const COLLECT_WORLD = { width: 12, height: 8 };
const CATCH_WORLD = { width: 12, height: 8 };

/** 收集躲避 · 入门：原 L1 默认布局 */
const COLLECT_01: LevelConfig = {
  id: "collect-01",
  game: "collect",
  title: "初试身手",
  difficulty: 1,
  world: COLLECT_WORLD,
  spawn: { coins: 9, hazards: 3, lives: 3 },
  rules: {
    winCondition: { type: "collect_all", count: 9 },
    loseCondition: { type: "lives_exhausted" },
    timeLimit: 60,
  },
  layout: [
    { x: -4.4, y: -2.6, kind: "coin" },
    { x: -2.2, y: -1.2, kind: "coin" },
    { x: 0, y: -3.0, kind: "coin" },
    { x: 2.4, y: -1.6, kind: "coin" },
    { x: 4.4, y: -2.4, kind: "coin" },
    { x: -3.8, y: 1.5, kind: "coin" },
    { x: -1.2, y: 2.3, kind: "coin" },
    { x: 1.8, y: 1.6, kind: "coin" },
    { x: 3.8, y: 2.7, kind: "coin" },
    { x: -2.5, y: 1.3, kind: "hazard" },
    { x: 2.5, y: -0.4, kind: "hazard" },
    { x: 0, y: -2.0, kind: "hazard" },
  ],
};

/** 收集躲避 · 进阶：更多金币、更密危险物、更短时间 */
const COLLECT_02: LevelConfig = {
  id: "collect-02",
  game: "collect",
  title: "密集突围",
  difficulty: 2,
  world: COLLECT_WORLD,
  spawn: { coins: 12, hazards: 5, lives: 3 },
  rules: {
    winCondition: { type: "collect_all", count: 12 },
    loseCondition: { type: "lives_exhausted" },
    timeLimit: 50,
  },
  layout: [
    { x: -5.0, y: -3.0, kind: "coin" },
    { x: -3.0, y: -2.0, kind: "coin" },
    { x: -1.0, y: -3.2, kind: "coin" },
    { x: 1.0, y: -2.2, kind: "coin" },
    { x: 3.0, y: -3.0, kind: "coin" },
    { x: 5.0, y: -1.8, kind: "coin" },
    { x: -5.0, y: 1.2, kind: "coin" },
    { x: -2.6, y: 2.6, kind: "coin" },
    { x: 0, y: 1.8, kind: "coin" },
    { x: 2.6, y: 2.8, kind: "coin" },
    { x: 5.0, y: 1.4, kind: "coin" },
    { x: 0, y: 3.2, kind: "coin" },
    { x: -3.4, y: 0.4, kind: "hazard" },
    { x: 3.4, y: 0.8, kind: "hazard" },
    { x: -1.6, y: -1.0, kind: "hazard" },
    { x: 1.6, y: 0.6, kind: "hazard" },
    { x: 0, y: -2.6, kind: "hazard" },
  ],
};

/** 接落物 · 入门：只有好物，学习左右移动 */
const CATCH_01: LevelConfig = {
  id: "catch-01",
  game: "catch",
  title: "接住星光",
  difficulty: 1,
  world: CATCH_WORLD,
  spawn: { drops: 10, bombs: 0, lives: 3 },
  rules: {
    winCondition: { type: "catch_all", count: 10 },
    loseCondition: { type: "lives_exhausted" },
    timeLimit: 60,
  },
  // 接落物的物品按时间从顶部落下，layout 只标注生成点
  layout: [
    { x: -4.5, y: 3.4, kind: "drop" },
    { x: -3.0, y: 3.4, kind: "drop" },
    { x: -1.5, y: 3.4, kind: "drop" },
    { x: 0, y: 3.4, kind: "drop" },
    { x: 1.5, y: 3.4, kind: "drop" },
    { x: 3.0, y: 3.4, kind: "drop" },
    { x: 4.5, y: 3.4, kind: "drop" },
  ],
};

/** 接落物 · 进阶：混入炸弹，接到扣命 */
const CATCH_02: LevelConfig = {
  id: "catch-02",
  game: "catch",
  title: "当心炸弹",
  difficulty: 2,
  world: CATCH_WORLD,
  spawn: { drops: 12, bombs: 4, lives: 3 },
  rules: {
    winCondition: { type: "catch_all", count: 12 },
    loseCondition: { type: "lives_exhausted" },
    timeLimit: 55,
  },
  layout: [
    { x: -4.5, y: 3.4, kind: "drop" },
    { x: -3.0, y: 3.4, kind: "drop" },
    { x: -1.5, y: 3.4, kind: "bomb" },
    { x: 0, y: 3.4, kind: "drop" },
    { x: 1.5, y: 3.4, kind: "drop" },
    { x: 3.0, y: 3.4, kind: "bomb" },
    { x: 4.5, y: 3.4, kind: "drop" },
  ],
};

/** 内置关卡表；导出前全部过校验，写错即启动时抛错 */
export const BUILTIN_LEVELS: readonly LevelConfig[] = [
  COLLECT_01,
  COLLECT_02,
  CATCH_01,
  CATCH_02,
].map((raw) => requireValidLevel(raw));

/** 按玩法筛选内置关卡 */
export function levelsForGame(game: LevelConfig["game"]): LevelConfig[] {
  return BUILTIN_LEVELS.filter((l) => l.game === game);
}

/** 按 id 查找内置关卡 */
export function findLevel(id: string): LevelConfig | null {
  return BUILTIN_LEVELS.find((l) => l.id === id) ?? null;
}
