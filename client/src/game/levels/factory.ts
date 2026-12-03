/**
 * 关卡 → 玩法工厂。
 *
 * 宿主只认 `GameFactory`，关卡编辑器产出的是关卡数据。这层把两者接起来：
 * 同一份关卡能反复生成**干净**的玩法实例（每次进入都是新状态）。
 *
 * 两种玩法共用这一层，但各自从关卡里取自己需要的字段——
 * 这就是「可插拔」在关卡层的体现。
 */

import { CatchGame } from "../runtime/CatchGame";
import { CollectGame } from "../runtime/CollectGame";
import type { GameFactory } from "../runtime/GameTypes";
import type { LevelConfig } from "./types";
import { validateLevel } from "./validate";

/** 玩法元信息（UI 用；game id → i18n key） */
export const LEVEL_GAME_META: Record<LevelConfig["game"], { descKey: string; icon: string }> = {
  collect: { descKey: "game.desc.collect", icon: "🪙" },
  catch: { descKey: "game.desc.catch", icon: "⭐" },
};

/**
 * 关卡数据 → 工厂。非法关卡直接抛错（编辑器应在调用前先 validateLevel）。
 */
export function factoryFromLevel(level: LevelConfig): GameFactory {
  const check = validateLevel(level);
  if (!check.ok || !check.level) {
    throw new Error(`关卡数据非法：${check.violations.join("；")}`);
  }
  const clean = check.level;
  switch (clean.game) {
    case "collect":
      return () => new CollectGame({ level: clean });
    case "catch":
      return () => new CatchGame({ level: clean });
    default:
      throw new Error(`未支持的玩法：${String((clean as LevelConfig).game)}`);
  }
}
