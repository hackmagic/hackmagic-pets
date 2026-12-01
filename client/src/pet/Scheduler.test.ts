import { describe, expect, it } from "vitest";

import {
  LOGIC_STEP,
  MAX_DELTA,
  MAX_STEPS_PER_FRAME,
  Scheduler,
  targetFps,
  type FpsContext,
} from "./Scheduler";

/** 默认上下文：可见、待机、平衡档、无交互 */
function ctx(over: Partial<FpsContext> = {}): FpsContext {
  return {
    paused: false,
    powerMode: "balanced",
    visible: true,
    interactingUntil: 0,
    quietMode: false,
    behavior: "idle",
    idleForMs: 0,
    ...over,
  };
}

describe("targetFps 分档", () => {
  const now = 10_000;

  it("暂停 → 0", () => {
    expect(targetFps(ctx({ paused: true }), now)).toBe(0);
  });

  it("省电模式优先于可见性之外的判定 → 8", () => {
    expect(targetFps(ctx({ powerMode: "saver" }), now)).toBe(8);
    // 省电压过交互档：用户主动选了省电就不该因为点一下就回到 60
    expect(
      targetFps(ctx({ powerMode: "saver", interactingUntil: now + 1000 }), now),
    ).toBe(8);
  });

  it("不可见 → 4（不是 0，宠物仍需保留最低生命感）", () => {
    expect(targetFps(ctx({ visible: false }), now)).toBe(4);
  });

  it("交互中 → 60", () => {
    expect(targetFps(ctx({ interactingUntil: now + 500 }), now)).toBe(60);
  });

  it("交互窗口过期后回落到待机档", () => {
    expect(targetFps(ctx({ interactingUntil: now - 1 }), now)).toBe(30);
  });

  it("安静模式 → 8（这是原设计表格漏掉的分支）", () => {
    expect(targetFps(ctx({ quietMode: true }), now)).toBe(8);
    expect(targetFps(ctx({ behavior: "quiet" }), now)).toBe(8);
  });

  it("长时间无交互的待机 → 15", () => {
    expect(targetFps(ctx({ idleForMs: 90_001 }), now)).toBe(15);
  });

  it("刚交互完的待机仍保持 30", () => {
    expect(targetFps(ctx({ idleForMs: 1000 }), now)).toBe(30);
  });

  it("活跃/调皮态不降档", () => {
    expect(
      targetFps(ctx({ behavior: "active", idleForMs: 200_000 }), now),
    ).toBe(30);
    expect(
      targetFps(ctx({ behavior: "mischief", idleForMs: 200_000 }), now),
    ).toBe(30);
  });
});

describe("Scheduler 固定步长", () => {
  it("首帧立即渲染且只推进一步（否则挂载后窗口空白）", () => {
    const s = new Scheduler();
    const r = s.tick(1000, ctx());
    expect(r.render).toBe(true);
    expect(r.steps).toBe(1);
  });

  it("60Hz 下每两帧推进一次逻辑（30Hz）", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    let total = 0;
    // 模拟 60Hz：16.667ms 一帧，跑 1 秒
    for (let i = 1; i <= 60; i += 1) {
      const r = s.tick(i * (1000 / 60), ctx());
      total += r.steps;
    }
    // 1 秒 / 30Hz = 30 步（首帧那次额外 1 步不计入此循环）
    expect(total).toBeGreaterThanOrEqual(29);
    expect(total).toBeLessThanOrEqual(31);
  });

  it("渲染限流：30fps 档下 1 秒渲染约 30 次（允许 ±2 抖动）", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    let renders = 0;
    for (let i = 1; i <= 60; i += 1) {
      const r = s.tick(i * (1000 / 60), ctx());
      if (r.render) renders += 1;
    }
    expect(renders).toBeGreaterThanOrEqual(28);
    expect(renders).toBeLessThanOrEqual(32);
  });

  it("暂停档：不推进逻辑、不渲染", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    let steps = 0;
    let renders = 0;
    for (let i = 1; i <= 60; i += 1) {
      const r = s.tick(i * (1000 / 60), ctx({ paused: true }));
      steps += r.steps;
      if (r.render) renders += 1;
    }
    expect(steps).toBe(0);
    expect(renders).toBe(0);
  });

  it("暂停恢复后不补跑暂停期间的逻辑", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    // 暂停 10 秒
    s.tick(10_000, ctx({ paused: true }));
    // 恢复：第一步只按单帧 dt 推进，不应该是几百步
    const r = s.tick(10_016, ctx());
    expect(r.steps).toBeLessThanOrEqual(1);
  });

  it("dt 钳制：长时间挂起后不吃巨额 dt", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    // 模拟标签页挂起 5 分钟后恢复
    const r = s.tick(300_000, ctx());
    // 若未钳制，300 秒会补出上千步；钳到 0.1s 后最多 3 步
    expect(r.steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
  });

  it("单帧补步不超过上限（掉帧不无限追）", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    const r = s.tick(MAX_DELTA * 1000, ctx());
    expect(r.steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
  });

  it("追不上时丢弃累积，不永久落后（下一帧恢复正常节奏）", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    // 连续两次大间隔，把累积撑满
    s.tick(MAX_DELTA * 1000, ctx());
    s.tick(MAX_DELTA * 1000 * 2, ctx());
    expect(s.pending).toBeLessThanOrEqual(LOGIC_STEP * MAX_STEPS_PER_FRAME);

    // 恢复正常 16.7ms 后应立刻回到 0~1 步
    const r = s.tick(MAX_DELTA * 1000 * 2 + 1000 / 60, ctx());
    expect(r.steps).toBeLessThanOrEqual(1);
  });

  it("reset 清空累积与时间基准", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    s.tick(5000, ctx());
    s.reset(20_000);
    expect(s.pending).toBe(0);
    const r = s.tick(20_016, ctx());
    expect(r.steps).toBeLessThanOrEqual(1);
  });

  it("交互时立刻抬到 60fps 档", () => {
    const s = new Scheduler();
    s.tick(0, ctx());
    const now = 1000;
    const r = s.tick(now, ctx({ interactingUntil: now + 1000 }));
    expect(r.fps).toBe(60);
  });

  it("60fps 档下渲染次数明显高于 30fps 档（验证限流真的生效）", () => {
    const runAt = (c: FpsContext) => {
      const s = new Scheduler();
      s.tick(0, c);
      let renders = 0;
      for (let i = 1; i <= 60; i += 1) {
        if (s.tick(i * (1000 / 60), c).render) renders += 1;
      }
      return renders;
    };
    const at30 = runAt(ctx());
    const at60 = runAt(ctx({ interactingUntil: 999_999 }));
    expect(at60).toBeGreaterThan(at30);
    expect(at60).toBeGreaterThanOrEqual(55);
  });
});
