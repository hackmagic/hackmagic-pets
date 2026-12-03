import { describe, expect, it } from "vitest";
import { BUILTIN_LEVELS, findLevel, levelsForGame } from "./presets";
import type { LevelConfig } from "./types";
import { requireValidLevel, validateLevel } from "./validate";

/** 深拷贝一份合法关卡，避免测试间共享引用 */
function validLevel(): LevelConfig {
  return JSON.parse(JSON.stringify(findLevel("collect-01"))) as LevelConfig;
}

describe("关卡校验 · 正常路径", () => {
  it("内置关卡全部通过校验（启动即校验，不允许特例）", () => {
    const report = BUILTIN_LEVELS.map((l) => validateLevel(l));
    expect(report.every((r) => r.ok)).toBe(true);
    expect(BUILTIN_LEVELS).toHaveLength(4);
  });

  it("合法关卡产出与输入等价的纯数据", () => {
    const input = validLevel();
    const result = validateLevel(input);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.level).toEqual(input);
    expect(() => JSON.stringify(result.level)).not.toThrow();
  });

  it("按玩法筛选关卡", () => {
    expect(levelsForGame("collect")).toHaveLength(2);
    expect(levelsForGame("catch")).toHaveLength(2);
    expect(findLevel("catch-02")?.game).toBe("catch");
    expect(findLevel("nope")).toBeNull();
  });

  it("可选字段缺省时补零，不引入 undefined", () => {
    const input = validLevel();
    delete input.spawn.hazards;
    delete input.rules.winCondition.count;
    const result = validateLevel(input);
    expect(result.ok).toBe(true);
    expect(result.level?.spawn.hazards).toBe(0);
    expect(result.level?.rules.winCondition.count).toBeUndefined();
  });
});

describe("关卡校验 · 白名单（防 UGC 恶意字段）", () => {
  it("拒绝顶层未知字段", () => {
    const input = { ...validLevel(), evilField: "x" } as LevelConfig;
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("未知字段");
  });

  it("拒绝原型污染输入（非普通对象直接挡掉）", () => {
    const polluted = Object.assign(Object.create({ polluted: true }), validLevel());
    expect(validateLevel(polluted).ok).toBe(false);
  });

  it("拒绝嵌套对象里的未知字段", () => {
    const input = validLevel();
    (input.rules as unknown as Record<string, unknown>).onWin = "alert(1)";
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("rules.未知字段");
  });

  it("拒绝 layout 里的未知字段", () => {
    const input = validLevel();
    (input.layout[0] as unknown as Record<string, unknown>).onClick = () => 1;
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("layout[0].未知字段");
  });

  it("拒绝非法 game / winCondition.type / loseCondition.type", () => {
    const a = validLevel();
    a.game = "hack" as LevelConfig["game"];
    const b = validLevel();
    b.rules.winCondition.type = "evil" as LevelConfig["rules"]["winCondition"]["type"];
    const c = validLevel();
    c.rules.loseCondition.type = "evil" as LevelConfig["rules"]["loseCondition"]["type"];
    for (const input of [a, b, c]) expect(validateLevel(input).ok).toBe(false);
  });

  it("拒绝玩法串场的物品类型", () => {
    const input = validLevel();
    input.layout[0].kind = "bomb";
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("无效");
  });

  it("拒绝非普通对象输入", () => {
    for (const bad of [null, [], 42, "level", () => 1]) {
      expect(validateLevel(bad).ok).toBe(false);
    }
  });
});

describe("关卡校验 · 有界数值", () => {
  it("拒绝 NaN / Infinity / 非整数", () => {
    for (const bad of [NaN, Infinity, 1.5, -1]) {
      const input = validLevel();
      input.spawn.coins = bad;
      expect(validateLevel(input).ok).toBe(false);
    }
  });

  it("拒绝超出上限的数量", () => {
    const input = validLevel();
    input.spawn.coins = 999;
    expect(validateLevel(input).ok).toBe(false);
  });

  it("拒绝超出场地边界的坐标", () => {
    const input = validLevel();
    input.layout[0].x = 100;
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("场地边界");
  });

  it("拒绝 layout 条目超限", () => {
    const input = validLevel();
    input.layout = Array.from({ length: 100 }, () => ({ x: 0, y: 0, kind: "coin" as const }));
    expect(validateLevel(input).ok).toBe(false);
  });

  it("拒绝无法通关的目标数（大于可收集数量）", () => {
    const input = validLevel();
    input.rules.winCondition.count = 999;
    const result = validateLevel(input);
    expect(result.ok).toBe(false);
    expect(result.violations.join()).toContain("无法通关");
  });

  it("拒绝 0 个可收集物", () => {
    const input = validLevel();
    input.spawn.coins = 0;
    expect(validateLevel(input).ok).toBe(false);
  });

  it("拒绝过短时限与过多生命", () => {
    const a = validLevel();
    a.rules.timeLimit = 1;
    const b = validLevel();
    b.spawn.lives = 999;
    expect(validateLevel(a).ok).toBe(false);
    expect(validateLevel(b).ok).toBe(false);
  });

  it("requireValidLevel 失败时抛可读错误", () => {
    expect(() => requireValidLevel(null)).toThrow(/关卡校验失败/);
  });
});
