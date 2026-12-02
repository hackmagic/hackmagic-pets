import { describe, expect, it } from "vitest";
import {
  AdaptiveDpr,
  DOWNGRADE_AFTER_MS,
  SLOW_FRAME_MS,
  UPGRADE_AFTER_MS,
  FAST_FRAME_MS,
} from "./AdaptiveDpr";

describe("DPR 自适应", () => {
  it("持续慢帧 2s 后降一档，并重置计时", () => {
    const dpr = new AdaptiveDpr();
    let downgraded = false;
    // 30ms/帧，EWMA 会稳定升到 30，约 70 帧累计 2s
    for (let i = 0; i < 80; i += 1) downgraded ||= dpr.sample(30).downgraded;
    expect(downgraded).toBe(true);
    expect(dpr.level).toBe(1.5);
    // 计时已清零，不会再立刻连锁降到 1
    expect(dpr.sample(30).downgraded).toBe(false);
  });

  it("两次独立的慢窗口可降到 1 并停住", () => {
    const dpr = new AdaptiveDpr();
    for (let i = 0; i < 80; i += 1) dpr.sample(30);
    expect(dpr.level).toBe(1.5);
    for (let i = 0; i < 80; i += 1) dpr.sample(30);
    expect(dpr.level).toBe(1);
    for (let i = 0; i < 200; i += 1) dpr.sample(30);
    expect(dpr.level).toBe(1);
  });

  it("连续快帧 5s 后升档，滞回区间不触发", () => {
    const dpr = new AdaptiveDpr(1);
    // 20ms 落在 14~22ms 滞回区，即使持续很久也不动
    for (let i = 0; i < 400; i += 1) expect(dpr.sample(20).restored).toBe(false);
    expect(dpr.level).toBe(1);
    let restored = false;
    // 8ms/帧累计 5s 需要约 625 帧（EWMA 要几帧才跌破 14ms）
    for (let i = 0; i < 700; i += 1) restored ||= dpr.sample(8).restored;
    expect(restored).toBe(true);
    expect(dpr.level).toBe(1.5);
  });

  it("单帧尖峰不会立刻降档", () => {
    const dpr = new AdaptiveDpr();
    dpr.sample(200);
    expect(dpr.level).toBe(2);
    expect(dpr.averageMs).toBeLessThan(SLOW_FRAME_MS + 30);
  });

  it("非法采样被忽略", () => {
    const dpr = new AdaptiveDpr();
    for (const v of [NaN, 0, -1, Infinity]) {
      expect(dpr.sample(v)).toMatchObject({ level: 2, downgraded: false });
    }
  });

  it("阈值常量符合设计文档", () => {
    expect(DOWNGRADE_AFTER_MS).toBe(2000);
    expect(UPGRADE_AFTER_MS).toBe(5000);
    expect(FAST_FRAME_MS).toBeLessThan(SLOW_FRAME_MS);
  });
});
