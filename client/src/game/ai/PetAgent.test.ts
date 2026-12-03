/**
 * PetAgent 单测：验证 L2 自主决策的四个优先级与契约约束。
 *
 * 重点不是「分数算得对」，而是行为方向性：
 * 避险 > 脱困 > 休息 > 收集，且决策确定性可复现、无目标不卡死。
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_AGENT_TUNING,
  PetAgent,
  type PetAgentInput,
  type PetAgentPetState,
} from "./PetAgent";
import type { GameTarget } from "../runtime/GameTypes";

function coin(id: string, x: number, y: number, value = 1): GameTarget {
  return { id, kind: "coin", x, y, value, risk: 0 };
}

function hazard(id: string, x: number, y: number): GameTarget {
  return { id, kind: "hazard", x, y, value: 0, risk: 1 };
}

function makeInput(overrides: Partial<PetAgentInput> = {}): PetAgentInput {
  const pet = { x: 0, y: 0 };
  const base: PetAgentInput = {
    snapshot: {
      score: 0,
      lives: 3,
      level: 1,
      timeLeft: 60,
      targets: [],
      pet,
    },
    pet,
    petState: { energy: 80, boredom: 0, satiety: 80 },
    world: { width: 12, height: 8 },
    dt: 1 / 30,
  };
  return { ...base, ...overrides };
}

describe("PetAgent · 效用函数", () => {
  it("近处目标得分高于远处目标（距离惩罚）", () => {
    const agent = new PetAgent();
    const input = makeInput();
    const fatigue = agent.fatigueOf(input.petState);
    expect(agent.scoreTarget(coin("near", 1, 0), input, fatigue)).toBeGreaterThan(
      agent.scoreTarget(coin("far", 5, 0), input, fatigue),
    );
  });

  it("同距离下高价值目标得分更高", () => {
    const agent = new PetAgent();
    const input = makeInput();
    const fatigue = agent.fatigueOf(input.petState);
    expect(agent.scoreTarget(coin("rich", 2, 0, 5), input, fatigue)).toBeGreaterThan(
      agent.scoreTarget(coin("poor", 2, 0, 1), input, fatigue),
    );
  });

  it("风险目标被降权", () => {
    const agent = new PetAgent();
    const input = makeInput();
    const fatigue = agent.fatigueOf(input.petState);
    const safe = { ...coin("safe", 2, 0), risk: 0 };
    const risky = { ...coin("risky", 2, 0), risk: 2 };
    expect(agent.scoreTarget(safe, input, fatigue)).toBeGreaterThan(
      agent.scoreTarget(risky, input, fatigue),
    );
  });

  it("无聊时远处目标加分（探索奖励）", () => {
    const agent = new PetAgent();
    const far = coin("far", 5, 0);
    const bored: PetAgentPetState = { energy: 80, boredom: 100, satiety: 80 };
    const calm: PetAgentPetState = { energy: 80, boredom: 0, satiety: 80 };
    const boredScore = agent.scoreTarget(far, makeInput({ petState: bored }), 0);
    const calmScore = agent.scoreTarget(far, makeInput({ petState: calm }), 0);
    expect(boredScore).toBeGreaterThan(calmScore);
  });

  it("疲惫时远处目标被额外扣分，且疲惫度由能量与饱食度共同决定", () => {
    const agent = new PetAgent();
    const far = coin("far", 5, 0);
    const rested = agent.fatigueOf({ energy: 100, boredom: 0, satiety: 100 });
    const tired = agent.fatigueOf({ energy: 0, boredom: 0, satiety: 0 });
    expect(rested).toBe(0);
    expect(tired).toBe(1);
    expect(agent.scoreTarget(far, makeInput(), tired)).toBeLessThan(
      agent.scoreTarget(far, makeInput(), rested),
    );
  });
});

describe("PetAgent · 决策优先级", () => {
  it("危险物靠近时优先逃离，方向背离危险物", () => {
    const agent = new PetAgent();
    const intent = agent.decide(
      makeInput({
        snapshot: {
          score: 0,
          lives: 3,
          level: 1,
          timeLeft: 60,
          pet: { x: 0, y: 0 },
          targets: [coin("c", 1, 0), hazard("h", 0.5, 0)],
        },
      }),
    );
    expect(agent.decision.mode).toBe("flee");
    expect(intent.type).toBe("move");
    if (intent.type === "move") expect(intent.dx).toBeLessThan(0);
  });

  it("安全距离外的危险物不干扰收集", () => {
    const agent = new PetAgent();
    agent.decide(
      makeInput({
        snapshot: {
          score: 0,
          lives: 3,
          level: 1,
          timeLeft: 60,
          pet: { x: 0, y: 0 },
          targets: [coin("c", 1, 0), hazard("h", 5, 0)],
        },
      }),
    );
    expect(agent.decision.mode).toBe("seek");
    expect(agent.decision.targetId).toBe("c");
  });

  it("能量与饱食度都低时先休息，进入冷却后恢复收集", () => {
    const agent = new PetAgent();
    const low: PetAgentPetState = { energy: 5, boredom: 0, satiety: 5 };
    const targets = [coin("c", 1, 0)];
    const tiredInput = makeInput({
      petState: low,
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        targets,
        pet: { x: 0, y: 0 },
      },
    });
    const resting = agent.decide(tiredInput);
    expect(agent.decision.mode).toBe("rest");
    expect(resting.type).toBe("idle");

    // 休息结束后不再重复触发（冷却生效）。
    // 模拟真实玩法：每步按意图推进坐标，否则会被误判成卡住。
    for (let i = 0; i < 40; i += 1) {
      const intent = agent.decide(tiredInput);
      if (intent.type === "move") {
        tiredInput.pet.x += intent.dx * 0.1;
        tiredInput.pet.y += intent.dy * 0.1;
      }
    }
    expect(agent.decision.mode).toBe("seek");
  });

  it("长时间没位移会触发脱困，产出非零方向", () => {
    const agent = new PetAgent({ stuckSeconds: 0.3, escapeSeconds: 1 });
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("c", 5, 0)],
      },
    });
    for (let i = 0; i < 15; i += 1) agent.decide(input);
    expect(agent.decision.mode).toBe("stuck");
    const intent = agent.decide(input);
    expect(intent.type).toBe("move");
    if (intent.type === "move") expect(Math.hypot(intent.dx, intent.dy)).toBeCloseTo(1, 5);
  });

  it("没有可收集目标且场上有危险物时，巡逻到安全位置而不是原地待机", () => {
    const agent = new PetAgent();
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [hazard("h", 3, 0)], // 默认避险半径 1.6，3.0 在半径外
      },
    });
    const intent = agent.decide(input);
    expect(agent.decision.mode).toBe("patrol");
    expect(intent.type).toBe("move");
    if (intent.type === "move") expect(Math.hypot(intent.dx, intent.dy)).toBeCloseTo(1, 5);
  });

  it("水平约束下只输出水平意图（接落物玩法声明 horizontalOnly）", () => {
    const agent = new PetAgent();
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: -3 },
        targets: [coin("c", 3, 3)], // 目标在「高处」
        constraints: { horizontalOnly: true },
      },
      pet: { x: 0, y: -3 },
    });
    const intent = agent.decide(input);
    expect(intent.type).toBe("move");
    if (intent.type === "move") {
      expect(intent.dx).toBeGreaterThan(0);
      expect(intent.dy).toBe(0); // y 被投影掉
    }
  });

  it("场上完全无目标时保持待机，不生产无效意图", () => {
    const agent = new PetAgent();
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [],
      },
    });
    expect(agent.decide(input).type).toBe("idle");
    expect(agent.decision.mode).toBe("idle");
  });

  it("生命耗尽后停止决策", () => {
    const agent = new PetAgent();
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 0,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("c", 1, 0)],
      },
    });
    expect(agent.decide(input)).toEqual({ type: "idle" });
  });
});

describe("PetAgent · 目标锁定与状态", () => {
  it("决策间隔内锁定当前目标，不因新目标出现而抖动", () => {
    const agent = new PetAgent({ decisionInterval: 1 });
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("near", 1, 0)],
      },
    });
    agent.decide(input);
    expect(agent.decision.targetId).toBe("near");

    input.snapshot.targets = [coin("near", 1, 0), coin("rich", 2, 0, 10)];
    agent.decide(input);
    expect(agent.decision.targetId).toBe("near");
  });

  it("目标消失后立即重选", () => {
    const agent = new PetAgent({ decisionInterval: 10 });
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("a", 1, 0)],
      },
    });
    agent.decide(input);
    input.snapshot.targets = [coin("b", 2, 0)];
    agent.decide(input);
    expect(agent.decision.targetId).toBe("b");
  });

  it("相同输入与初始状态产出完全相同的决策（确定性）", () => {
    const run = () => {
      const agent = new PetAgent();
      const input = makeInput({
        snapshot: {
          score: 0,
          lives: 3,
          level: 1,
          timeLeft: 60,
          pet: { x: 0, y: 0 },
          targets: [coin("a", 3, 1), coin("b", -2, 2), hazard("h", 4, 0)],
        },
      });
      const intents = [];
      for (let i = 0; i < 20; i += 1) intents.push(agent.decide(input));
      return { intents, decision: agent.decision };
    };
    expect(run()).toEqual(run());
  });

  it("reset 清空锁定与冷却，换局后可立即重新决策", () => {
    const agent = new PetAgent({ decisionInterval: 10 });
    const input = makeInput({
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("a", 1, 0)],
      },
    });
    agent.decide(input);
    expect(agent.decision.targetId).toBe("a");
    agent.reset();
    expect(agent.decision).toEqual({ mode: "idle", targetId: null, score: 0 });

    input.snapshot.targets = [coin("b", 2, 0)];
    agent.decide(input);
    expect(agent.decision.targetId).toBe("b");
  });

  it("非法 dt 不推进状态，安全降级为待机", () => {
    const agent = new PetAgent();
    const input = makeInput({
      dt: 0,
      snapshot: {
        score: 0,
        lives: 3,
        level: 1,
        timeLeft: 60,
        pet: { x: 0, y: 0 },
        targets: [coin("a", 1, 0)],
      },
    });
    expect(agent.decide(input)).toEqual({ type: "idle" });
    expect(agent.decision.mode).toBe("idle");
  });

  it("默认参数在合理范围（防止调参把避险半径设成负数）", () => {
    expect(DEFAULT_AGENT_TUNING.hazardAvoidRadius).toBeGreaterThan(0);
    expect(DEFAULT_AGENT_TUNING.decisionInterval).toBeGreaterThan(0);
    expect(DEFAULT_AGENT_TUNING.restThreshold).toBeGreaterThan(0);
  });
});
