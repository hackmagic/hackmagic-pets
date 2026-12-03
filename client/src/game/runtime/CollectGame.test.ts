import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { CollectGame, type CollectOptions } from "./CollectGame";
import type { GameEvent } from "./GameTypes";
import { findLevel } from "../levels/presets";

/** 构造一个不依赖 WebGL 的确定性玩法实例 */
function setup(opts: CollectOptions = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const events: GameEvent[] = [];
  const finishes: ("won" | "lost")[] = [];
  const game = new CollectGame({ coins: [], hazards: [], ...opts });

  game.init({
    scene,
    camera,
    world: game.world,
    reportEvent: (e) => events.push(e),
    finish: (r) => finishes.push(r),
  });

  return { scene, game, events, finishes };
}

describe("CollectGame · L1 收集躲避", () => {
  it("init 挂场景对象，dispose 完整清理且可重复调用", () => {
    const { scene, game } = setup();
    expect(scene.children.length).toBeGreaterThan(0);

    game.dispose();
    expect(scene.children.length).toBe(0);
    expect(() => game.dispose()).not.toThrow();
  });

  it("按住方向键持续移动，idle 后停下", () => {
    const { game } = setup({ start: { x: 0, y: 0 }, speed: 2 });

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    game.update(0.5);
    expect(game.snapshot().pet?.x).toBeCloseTo(1, 5);

    game.applyInput({ type: "idle" });
    game.update(0.5);
    expect(game.snapshot().pet?.x).toBeCloseTo(1, 5);
  });

  it("斜向移动归一化，不会比正方向跑得快", () => {
    const { game } = setup({ start: { x: 0, y: 0 }, speed: 2 });

    game.applyInput({ type: "move", dx: 1, dy: 1 });
    game.update(1);
    const pet = game.snapshot().pet!;
    expect(Math.hypot(pet.x, pet.y)).toBeCloseTo(2, 5);
  });

  it("宠物不会越出场地边界", () => {
    const { game } = setup({ start: { x: 0, y: 0 }, speed: 20 });

    game.applyInput({ type: "move", dx: 1, dy: 1 });
    game.update(1);
    const pet = game.snapshot().pet!;
    expect(pet.x).toBeLessThanOrEqual(game.world.width / 2 - 0.45 + 1e-6);
    expect(pet.y).toBeLessThanOrEqual(game.world.height / 2 - 0.45 + 1e-6);
  });

  it("碰到金币自动收集并上报 pickup", () => {
    const { game, events, scene } = setup({
      start: { x: 0, y: 0 },
      coins: [{ x: 0.5, y: 0 }, { x: -4, y: -3 }],
      pickupRadius: 0.62,
    });
    const before = scene.children.length;

    game.update(0.016);

    expect(game.snapshot().score).toBe(10);
    expect(game.snapshot().targets).toHaveLength(1);
    expect(events).toContain("pickup");
    expect(scene.children.length).toBeLessThan(before);
    expect(game.status).toBe("playing");
  });

  it("空格可拾取近处金币，但拾取不到远处金币", () => {
    const near = setup({
      start: { x: 0.6, y: 0 },
      coins: [{ x: 1.2, y: 0 }],
      pickupRadius: 0.4,
    });
    near.game.applyInput({ type: "interact", targetId: "coin-0" });
    expect(near.game.snapshot().score).toBe(10);

    const far = setup({
      start: { x: -3, y: 0 },
      coins: [{ x: 3, y: 0 }],
      pickupRadius: 0.4,
    });
    far.game.applyInput({ type: "interact", targetId: "coin-0" });
    expect(far.game.snapshot().score).toBe(0);
  });

  it("收齐金币获胜，上报 clear 并结束本局", () => {
    const { game, events, finishes } = setup({
      start: { x: 0, y: 0 },
      coins: [{ x: 0.2, y: 0 }],
      pickupRadius: 0.62,
    });

    game.update(0.016);

    expect(game.status).toBe("won");
    expect(events).toContain("clear");
    expect(finishes).toEqual(["won"]);
  });

  it("碰到危险物掉命并回到起点，无敌期内不重复掉命", () => {
    const { game, events } = setup({
      start: { x: 0, y: 0 },
      hazards: [{ x: 0.5, y: 0, amp: 0, speed: 0, phase: 0 }],
      hitRadius: 0.6,
      lives: 3,
      invulnerableFor: 1,
    });

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    game.update(0.016);
    expect(game.snapshot().lives).toBe(2);
    expect(game.snapshot().pet).toEqual({ x: 0, y: 0 });
    expect(events.filter((e) => e === "hit")).toHaveLength(1);

    game.update(0.5);
    expect(game.snapshot().lives).toBe(2);

    game.update(0.6);
    expect(game.snapshot().lives).toBe(1);
  });

  it("生命耗尽判负并上报 fail", () => {
    const { game, events, finishes } = setup({
      start: { x: 0, y: 0 },
      hazards: [{ x: 0.5, y: 0, amp: 0, speed: 0, phase: 0 }],
      hitRadius: 0.6,
      lives: 1,
    });

    game.update(0.016);

    expect(game.status).toBe("lost");
    expect(game.snapshot().lives).toBe(0);
    expect(events).toContain("fail");
    expect(finishes).toEqual(["lost"]);
  });

  it("超时判负", () => {
    const { game, events } = setup({ timeLimit: 0.05 });

    game.update(0.1);

    expect(game.status).toBe("lost");
    expect(events).toContain("fail");
    expect(game.snapshot().timeLeft).toBe(0);
  });

  it("快照给 AI 提供带价值/风险的目标与宠物坐标", () => {
    const { game } = setup({
      start: { x: 1, y: 2 },
      coins: [{ x: 2, y: 3 }],
      hazards: [{ x: -1, y: 0, amp: 0, speed: 0, phase: 0 }],
    });

    const snap = game.snapshot();
    expect(snap.targets).toHaveLength(2);
    expect(snap.targets[0]).toMatchObject({ kind: "coin", value: 1, risk: 0 });
    expect(snap.targets[1]).toMatchObject({ kind: "hazard", value: 0, risk: 1 });
    expect(snap.pet).toEqual({ x: 1, y: 2 });
    expect(Number.isFinite(snap.timeLeft)).toBe(true);
  });

  it("结束后不再响应输入或推进状态", () => {
    const { game } = setup({ start: { x: 0, y: 0 }, timeLimit: 0.01 });
    game.update(0.1);
    const before = game.snapshot();

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    game.update(1);

    expect(game.snapshot().pet).toEqual(before.pet);
    expect(game.snapshot().score).toBe(before.score);
  });
});

describe("CollectGame · L3 关卡数据驱动", () => {
  it("关卡 layout 决定金币与危险物数量、world 决定场地尺寸", () => {
    const config = findLevel("collect-02")!;
    const game = new CollectGame({ level: config });
    game.init({
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });
    const targets = game.snapshot().targets;
    expect(game.world).toEqual(config.world);
    expect(targets.filter((t) => t.kind === "coin")).toHaveLength(config.spawn.coins!);
    expect(targets.filter((t) => t.kind === "hazard")).toHaveLength(config.spawn.hazards!);
    expect(game.snapshot().lives).toBe(config.spawn.lives);
    game.dispose();
  });

  it("显式 options 优先于关卡配置", () => {
    const config = findLevel("collect-01")!;
    const game = new CollectGame({ level: config, lives: 1, timeLimit: 12 });
    game.init({
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });
    expect(game.snapshot().lives).toBe(1);
    expect(game.snapshot().timeLeft).toBeLessThanOrEqual(12);
    game.dispose();
  });
});
