/**
 * 关卡校验：UGC/AI 生成的关卡在进入玩法**之前**必须过这一关。
 *
 * 与 `pet/runtime/gltfValidation.ts` 同一套思路：
 * - 白名单字段：未知 key 一律 violations（防原型污染、防塞入函数）
 * - 有界数值：数量/时间/坐标全部有限且在阈值内
 * - 只产出纯数据：返回值是可 JSON.stringify 的干净关卡，玩法拿到即可用
 *
 * 校验是**拒绝式**而非静默清洗：任何违规都让 `ok=false`，
 * 避免「用户以为关卡生效了，其实被悄悄改掉」这种无声失败。
 */

import {
  DEFAULT_LEVEL_LIMITS,
  KINDS_BY_GAME,
  LEVEL_GAMES,
  LOSE_TYPES,
  WIN_TYPES,
  type LevelConfig,
  type LevelGameId,
  type LevelItemKind,
  type LevelLimits,
  type LevelPlacement,
} from "./types";

/** 校验结果 */
export interface LevelValidationReport {
  ok: boolean;
  /** 违规项；ok 时为空 */
  violations: string[];
  /** 清洗后的关卡；有违规时为 null */
  level: LevelConfig | null;
  /** 统计值，便于 UI 与验收断言 */
  stats: {
    coins: number;
    hazards: number;
    drops: number;
    bombs: number;
    layoutItems: number;
  };
}

const EMPTY_STATS = { coins: 0, hazards: 0, drops: 0, bombs: 0, layoutItems: 0 };

function fail(msg: string): LevelValidationReport {
  return { ok: false, violations: [msg], level: null, stats: { ...EMPTY_STATS } };
}

/** 只接受普通对象（拒绝 null/数组/函数/Date 等） */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** 白名单检查：列出所有未声明字段 */
function unknownKeys(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

function checkInteger(
  v: unknown,
  path: string,
  min: number,
  max: number,
  violations: string[],
): number {
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) {
    violations.push(`${path} 必须是整数，收到 ${String(v)}`);
    return min;
  }
  if (v < min || v > max) {
    violations.push(`${path} 超出范围 [${min}, ${max}]：${v}`);
    return Math.max(min, Math.min(max, v));
  }
  return v;
}

function checkOptionalCount(
  spawn: Record<string, unknown>,
  key: string,
  max: number,
  violations: string[],
): number {
  const v = spawn[key];
  if (v === undefined) return 0;
  return checkInteger(v, `spawn.${key}`, 0, max, violations);
}

/**
 * 校验任意输入并产出干净关卡。
 *
 * @param input 通常来自 JSON.parse，也可能是 UI 表单对象
 * @param limits 阈值（可覆盖，测试用）
 */
export function validateLevel(
  input: unknown,
  limits: LevelLimits = DEFAULT_LEVEL_LIMITS,
): LevelValidationReport {
  if (!isPlainObject(input)) return fail("关卡必须是普通对象");
  const violations: string[] = [];

  // ── 顶层白名单 ──────────────────────────────────────────────
  const topAllowed = ["id", "game", "title", "difficulty", "world", "spawn", "rules", "layout"];
  for (const k of unknownKeys(input, topAllowed)) violations.push(`未知字段：${k}`);

  const { id, game, title, difficulty, world, spawn, rules, layout } = input;

  if (typeof id !== "string" || id.length === 0 || id.length > limits.maxIdLen) {
    violations.push(`id 必须是 1-${limits.maxIdLen} 字符的字符串`);
  } else if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
    violations.push("id 只允许字母/数字/下划线/连字符");
  }

  if (typeof game !== "string" || !LEVEL_GAMES.includes(game as LevelGameId)) {
    violations.push(`game 必须是 ${LEVEL_GAMES.join(" / ")} 之一`);
  }
  const safeGame = (LEVEL_GAMES.includes(game as LevelGameId) ? game : "collect") as LevelGameId;

  if (typeof title !== "string" || title.length === 0 || title.length > limits.maxTitleLen) {
    violations.push(`title 必须是 1-${limits.maxTitleLen} 字符的字符串`);
  }

  const safeDifficulty = checkInteger(difficulty, "difficulty", 1, limits.maxDifficulty, violations);

  // ── world ───────────────────────────────────────────────────
  if (!isPlainObject(world)) {
    violations.push("world 必须是对象");
  }
  for (const k of unknownKeys(isPlainObject(world) ? world : {}, ["width", "height"])) {
    violations.push(`world.未知字段：${k}`);
  }
  const wObj = (isPlainObject(world) ? world : {}) as Record<string, unknown>;
  const width = checkInteger(wObj.width, "world.width", 4, limits.maxWorldWidth, violations);
  const height = checkInteger(wObj.height, "world.height", 4, limits.maxWorldHeight, violations);

  // ── spawn ───────────────────────────────────────────────────
  if (!isPlainObject(spawn)) {
    violations.push("spawn 必须是对象");
  }
  const sObj = (isPlainObject(spawn) ? spawn : {}) as Record<string, unknown>;
  for (const k of unknownKeys(sObj, ["coins", "hazards", "drops", "bombs", "lives"])) {
    violations.push(`spawn.未知字段：${k}`);
  }
  const coins = checkOptionalCount(sObj, "coins", limits.maxCoins, violations);
  const hazards = checkOptionalCount(sObj, "hazards", limits.maxHazards, violations);
  const drops = checkOptionalCount(sObj, "drops", limits.maxDrops, violations);
  const bombs = checkOptionalCount(sObj, "bombs", limits.maxBombs, violations);
  const lives = checkInteger(
    sObj.lives ?? 3,
    "spawn.lives",
    limits.minLives,
    limits.maxLives,
    violations,
  );

  // 玩法与生成数量的一致性：collect 必须有 coin，catch 必须有 drop
  if (safeGame === "collect" && coins === 0) {
    violations.push("collect 关卡至少要有 1 个 coins");
  }
  if (safeGame === "catch" && drops === 0) {
    violations.push("catch 关卡至少要有 1 个 drops");
  }
  if (safeGame === "collect" && (drops > 0 || bombs > 0)) {
    violations.push("collect 关卡不能配置 drops/bombs");
  }
  if (safeGame === "catch" && (coins > 0 || hazards > 0)) {
    violations.push("catch 关卡不能配置 coins/hazards");
  }

  // ── rules ───────────────────────────────────────────────────
  if (!isPlainObject(rules)) {
    violations.push("rules 必须是对象");
  }
  const rObj = (isPlainObject(rules) ? rules : {}) as Record<string, unknown>;
  for (const k of unknownKeys(rObj, ["winCondition", "loseCondition", "timeLimit"])) {
    violations.push(`rules.未知字段：${k}`);
  }
  const win = rObj.winCondition;
  const lose = rObj.loseCondition;
  if (!isPlainObject(win)) {
    violations.push("rules.winCondition 必须是对象");
  } else {
    for (const k of unknownKeys(win, ["type", "count"])) {
      violations.push(`rules.winCondition.未知字段：${k}`);
    }
    if (typeof win.type !== "string" || !WIN_TYPES.includes(win.type as never)) {
      violations.push(`rules.winCondition.type 必须是 ${WIN_TYPES.join(" / ")} 之一`);
    }
  }
  if (!isPlainObject(lose)) {
    violations.push("rules.loseCondition 必须是对象");
  } else {
    for (const k of unknownKeys(lose, ["type"])) {
      violations.push(`rules.loseCondition.未知字段：${k}`);
    }
    if (typeof lose.type !== "string" || !LOSE_TYPES.includes(lose.type as never)) {
      violations.push(`rules.loseCondition.type 必须是 ${LOSE_TYPES.join(" / ")} 之一`);
    }
  }
  const timeLimit = checkInteger(
    rObj.timeLimit,
    "rules.timeLimit",
    limits.minTime,
    limits.maxTime,
    violations,
  );
  const winObj = (isPlainObject(win) ? win : {}) as Record<string, unknown>;
  const loseObj = (isPlainObject(lose) ? lose : {}) as Record<string, unknown>;
  // 这里只查「数量本身的合法范围」；「是否超过场上可收集数」留给下面的
  // 语义检查，才能给出「关卡无法通关」这种可操作的报错。
  const winCount = winObj.count === undefined
    ? undefined
    : checkInteger(winObj.count, "rules.winCondition.count", 1, Math.max(limits.maxCoins, limits.maxDrops), violations);
  const winType = (typeof winObj.type === "string" && WIN_TYPES.includes(winObj.type as never)
    ? winObj.type
    : "collect_all") as LevelConfig["rules"]["winCondition"]["type"];
  const loseType = (typeof loseObj.type === "string" && LOSE_TYPES.includes(loseObj.type as never)
    ? loseObj.type
    : "lives_exhausted") as LevelConfig["rules"]["loseCondition"]["type"];

  // 胜利目标数不能超过实际产出数（否则永远赢不了）
  const winTarget = winType === "survive" ? undefined : winCount ?? (safeGame === "collect" ? coins : drops);
  if (winTarget !== undefined && winTarget > (safeGame === "collect" ? coins : drops)) {
    violations.push("胜利目标数超过可收集数量，关卡无法通关");
  }

  // ── layout ──────────────────────────────────────────────────
  if (!Array.isArray(layout)) {
    violations.push("layout 必须是数组");
  }
  const rawLayout: unknown[] = Array.isArray(layout) ? layout : [];
  if (rawLayout.length > limits.maxLayoutItems) {
    violations.push(`layout 条目数 ${rawLayout.length} 超过上限 ${limits.maxLayoutItems}`);
  }
  const allowedKinds = KINDS_BY_GAME[safeGame];
  const cleanLayout: LevelPlacement[] = [];
  const halfW = width / 2;
  const halfH = height / 2;
  rawLayout.slice(0, limits.maxLayoutItems).forEach((item, i) => {
    if (!isPlainObject(item)) {
      violations.push(`layout[${i}] 必须是对象`);
      return;
    }
    for (const k of unknownKeys(item, ["x", "y", "kind"])) {
      violations.push(`layout[${i}].未知字段：${k}`);
    }
    const { x, y, kind } = item;
    for (const [axis, value] of [["x", x], ["y", y]] as const) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        violations.push(`layout[${i}].${axis} 必须是有限数字`);
      } else if (Math.abs(value) > (axis === "x" ? halfW : halfH)) {
        violations.push(`layout[${i}].${axis} 超出场地边界`);
      }
    }
    if (typeof kind !== "string" || !allowedKinds.includes(kind as LevelItemKind)) {
      violations.push(`layout[${i}].kind 对 ${safeGame} 玩法无效：${String(kind)}`);
      return;
    }
    if (typeof x === "number" && Number.isFinite(x) &&
        typeof y === "number" && Number.isFinite(y)) {
      cleanLayout.push({ x, y, kind: kind as LevelItemKind });
    }
  });

  const stats = { coins, hazards, drops, bombs, layoutItems: cleanLayout.length };
  if (violations.length > 0) {
    return { ok: false, violations, level: null, stats };
  }

  const level: LevelConfig = {
    id: id as string,
    game: safeGame,
    title: title as string,
    difficulty: safeDifficulty,
    world: { width, height },
    spawn: { coins, hazards, drops, bombs, lives },
    rules: { winCondition: { type: winType, ...(winCount !== undefined ? { count: winCount } : {}) }, loseCondition: { type: loseType }, timeLimit },
    layout: cleanLayout,
  };
  return { ok: true, violations: [], level, stats };
}

/**
 * 校验并在失败时抛错。用于「配置已信任、失败即程序错误」的场景
 * （如内置关卡加载）；UGC 输入请直接用 `validateLevel` 处理报告。
 */
export function requireValidLevel(
  input: unknown,
  limits: LevelLimits = DEFAULT_LEVEL_LIMITS,
): LevelConfig {
  const report = validateLevel(input, limits);
  if (!report.ok || !report.level) {
    throw new Error(`关卡校验失败：${report.violations.join("；")}`);
  }
  return report.level;
}
