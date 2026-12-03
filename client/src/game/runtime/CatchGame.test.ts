/**
 * 接落物玩法单测。
 *
 * 除了常规规则，还验证两条架构假设：
 * - 关卡数据能驱动玩法（同一实现跑不同配置）
 * - 快照里的 value/risk 语义能让 L2 的 PetAgent 直接跨玩法使用
 */

import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { CatchGame } from "./CatchGame";
import type { GameContext, GameSnapshot } from "./GameTypes";
import { PetAgent } from "../ai/PetAgent";
import { findLevel } from "../levels/presets";

/** 最小上下文：玩法只用 scene/camera 搭对象，测试不关心 Three 细节 */
function ctx(): GameContext {
  return {
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    world: { width: 12, height: 8 },
    reportEvent: () => {},
    finish: () => {},
  };
}

function start(game: CatchGame): void {
  game.init(ctx());
}

/** 推进 n 步固定 1/30 秒 */
function advance(game: CatchGame, seconds: number, dt = 1 / 30): void {
  for (let i = 0; i < Math.ceil(seconds / dt); i += 1) game.update(dt);
}

function opts(overrides: Partial<ConstructorParameters<typeof CatchGame>[0]> = {}) {
  return {
    spawnInterval: 1,
    fallSpeed: 2,
    speed: 5,
    targetCount: 2,
    lives: 3,
    timeLimit: 60,
    spawnXs: [0],
    bombEvery: 0,
    missPenalty: false,
    ...overrides,
  };
}

describe("CatchGame · 基本契约", () => {
  it("初始状态正确，开局即生成第一个物品", () => {
    const game = new CatchGame(opts());
    start(game);
    expect(game.status).toBe("playing");
    const snap = game.snapshot();
    expect(snap.lives).toBe(3);
    expect(snap.score).toBe(0);
    expect(snap.targets).toHaveLength(1);
    expect(snap.pet?.y).toBeLessThan(0); // 宠物在底部
  });

  it("左右移动被限制在世界边界内，dy 被忽略", () => {
    const game = new CatchGame(opts());
    start(game);
    const y0 = game.snapshot().pet?.y;
    game.applyInput({ type: "move", dx: 1, dy: 1 });
    advance(game, 2);
    expect(game.snapshot().pet?.x).toBeLessThanOrEqual(6);
    expect(game.snapshot().pet?.y).toBe(y0);
    game.applyInput({ type: "idle" });
    const x = game.snapshot().pet?.x;
    advance(game, 0.2);
    expect(game.snapshot().pet?.x).toBe(x);
  });

  it("dispose 可重复调用不抛错", () => {
    const game = new CatchGame(opts());
    start(game);
    expect(() => {
      game.dispose();
      game.dispose();
    }).not.toThrow();
  });
});

describe("CatchGame · 收集与结算", () => {
  it("接住星星加分，接够目标数获胜", () => {
    const game = new CatchGame(opts({ targetCount: 2, spawnInterval: 10 }));
    start(game);
    // 物品在 x=0 从 y=3.4 落下，宠物也在 x=0，等待它落到接物线
    advance(game, 3.4);
    expect(game.snapshot().score).toBe(10);
    expect(game.snapshot().lastEvent).toBe("pickup");
    // 下一个要等 10 秒才生成，用空格无法捞（太高）——改等生成间隔
    advance(game, 10);
    advance(game, 3.4);
    expect(game.status).toBe("won");
    expect(game.snapshot().lastEvent).toBe("clear");
  });

  it("接到炸弹扣命，生命耗尽失败", () => {
    // bombEvery=1 即每颗都是炸弹；宠物在 x=0 必然接到
    const game = new CatchGame(opts({ lives: 2, bombEvery: 1, missPenalty: false }));
    start(game);
    advance(game, 3.5);
    expect(game.snapshot().lives).toBe(1);
    expect(game.snapshot().lastEvent).toBe("hit");
    advance(game, 1.5); // 下一颗炸弹生成后再落下
    expect(game.status).toBe("lost");
  });

  it("漏掉星星扣命（可关闭）", () => {
    const withPenalty = new CatchGame(opts({ spawnXs: [5], missPenalty: true }));
    start(withPenalty);
    advance(withPenalty, 4);
    expect(withPenalty.snapshot().lives).toBe(2);

    const without = new CatchGame(opts({ spawnXs: [5], missPenalty: false }));
    start(without);
    advance(without, 4);
    expect(without.snapshot().lives).toBe(3);
  });

  it("超时判负", () => {
    const game = new CatchGame(opts({ timeLimit: 2, spawnXs: [5] }));
    start(game);
    advance(game, 2.1);
    expect(game.status).toBe("lost");
    expect(game.snapshot().lastEvent).toBe("fail");
  });

  it("空格可主动捞取接物线附近的物品", () => {
    const game = new CatchGame(opts({ spawnInterval: 20 }));
    start(game);
    // 2.75s 后 y≤-2.1 进入可捞范围；3.25s 才会自动接住。取 3.0s 卡在中间
    advance(game, 3.0);
    const before = game.snapshot().score;
    game.applyInput({ type: "interact", targetId: "" });
    expect(game.snapshot().score).toBe(before + 10);
  });

  it("finish 后不再推进", () => {
    const game = new CatchGame(opts());
    start(game);
    game.finish("won");
    const before = game.snapshot();
    advance(game, 1);
    expect(game.snapshot()).toEqual(before);
  });
});

describe("CatchGame · 关卡数据驱动与 AI 迁移", () => {
  it("关卡配置能驱动世界尺寸、生命、时限与目标数", () => {
    const level = findLevel("catch-02");
    expect(level).not.toBeNull();
    const game = new CatchGame({ level: level!, spawnInterval: 1 });
    start(game);
    expect(game.world).toEqual(level!.world);
    expect(game.snapshot().lives).toBe(level!.spawn.lives);
    expect(game.snapshot().timeLeft).toBeLessThanOrEqual(level!.rules.timeLimit);
  });

  it("快照里临近地面的星星 value 更高（紧迫度加权）", () => {
    const game = new CatchGame(opts({ spawnInterval: 20, spawnXs: [0] }));
    start(game);
    const early: GameSnapshot = game.snapshot();
    advance(game, 2);
    const late: GameSnapshot = game.snapshot();
    expect(late.targets[0].value).toBeGreaterThan(early.targets[0].value!);
  });

  it("炸弹在快照里带风险权重，L2 的 PetAgent 能直接跨玩法决策", () => {
    const game = new CatchGame(opts({ spawnInterval: 1, bombEvery: 1, spawnXs: [5], missPenalty: false }));
    start(game);
    advance(game, 3.4); // 炸弹落到接近接物线时才有风险（x=5 不会被接住）
    const snap = game.snapshot();
    const bombs = snap.targets.filter((t) => t.kind === "bomb");
    expect(bombs.length).toBeGreaterThan(0);
    expect(bombs[0].risk).toBeGreaterThan(0);

    // PetAgent 不需要改一行代码就能读这个玩法的快照并产出合法意图
    const agent = new PetAgent();
    const intent = agent.decide({
      snapshot: snap,
      pet: { x: snap.pet!.x, y: snap.pet!.y },
      petState: { energy: 80, boredom: 0, satiety: 80 },
      world: game.world,
      dt: 1 / 30,
    });
    expect(["move", "idle"]).toContain(intent.type);

    // 当炸弹贴近宠物时，agent 应进入避险形态
    const nearBomb: GameSnapshot = {
      ...snap,
      targets: [
        { id: "bomb-near", kind: "bomb", x: snap.pet!.x + 0.2, y: snap.pet!.y + 0.2, value: 0, risk: 3 },
      ],
    };
    const fleeing = agent.decide({
      snapshot: nearBomb,
      pet: { x: snap.pet!.x, y: snap.pet!.y },
      petState: { energy: 80, boredom: 0, satiety: 80 },
      world: game.world,
      dt: 1 / 30,
    });
    expect(agent.decision.mode).toBe("flee");
    expect(fleeing.type).toBe("move");
  });
});
