import { describe, expect, it } from "vitest";
import {
  CONSENT_ACTION_ID,
  DEFAULT_NUDGE_POLICIES,
  PetNudgeGate,
  bubbleFor,
  type PetEventKind,
} from "./petBridge";

const NOW = 1_700_000_000_000;
const MINUTE = 60 * 1000;

describe("bubbleFor", () => {
  it("只有授权提示是可交互的，且带「去授权」按钮", () => {
    const spec = bubbleFor({ kind: "consent_needed" }, "zh-CN");
    expect(spec.interactive).toBe(true);
    expect(spec.actions).toEqual([{ label: "去授权", actionId: CONSENT_ACTION_ID }]);
    expect(spec.text.length).toBeGreaterThan(0);
  });

  it("其余事件都是纯提示、有自动消失时间", () => {
    const kinds: PetEventKind[] = [
      "collect_done",
      "collect_unsupported",
      "profile_saved",
      "error",
    ];
    for (const kind of kinds) {
      const spec = bubbleFor({ kind }, "zh-CN");
      expect(spec.interactive).toBe(false);
      expect(spec.actions).toBeUndefined();
      expect(spec.durationMs).toBeGreaterThan(0);
      expect(spec.text.length).toBeGreaterThan(0);
    }
  });

  it("未知语言回退英文，缺 key 也不会给出空串", () => {
    const en = bubbleFor({ kind: "collect_done" }, "en-US").text;
    const fr = bubbleFor({ kind: "collect_done" }, "fr-FR").text;
    expect(fr).toBe(en);
    expect(fr.length).toBeGreaterThan(0);
  });
});

describe("PetNudgeGate", () => {
  it("授权提示永远放行，包括勿扰模式", () => {
    const gate = new PetNudgeGate();
    expect(gate.allow("consent_needed", { now: NOW, quietMode: true })).toBe(true);
    for (let i = 0; i < 10; i += 1) gate.mark("consent_needed", NOW + i);
    expect(gate.allow("consent_needed", { now: NOW + 10 })).toBe(true);
  });

  it("勿扰模式下其余提示一律不出现", () => {
    const gate = new PetNudgeGate();
    expect(gate.allow("collect_done", { now: NOW, quietMode: true })).toBe(false);
    expect(gate.tryShow("error", { now: NOW, quietMode: true })).toBe(false);
  });

  it("冷却期内重复提示被压住", () => {
    const gate = new PetNudgeGate();
    expect(gate.tryShow("collect_done", { now: NOW })).toBe(true);
    expect(gate.allow("collect_done", { now: NOW + MINUTE })).toBe(false);
    const cooldown = DEFAULT_NUDGE_POLICIES.collect_done.cooldownMs;
    expect(gate.allow("collect_done", { now: NOW + cooldown })).toBe(true);
  });

  it("每小时上限生效", () => {
    const gate = new PetNudgeGate();
    const cooldown = DEFAULT_NUDGE_POLICIES.collect_done.cooldownMs;
    expect(gate.tryShow("collect_done", { now: NOW })).toBe(true);
    expect(gate.tryShow("collect_done", { now: NOW + cooldown })).toBe(true);
    expect(gate.tryShow("collect_done", { now: NOW + cooldown * 2 })).toBe(true);
    // 已有 3 次，第 4 次即使过了冷却也被小时上限拦住
    expect(gate.allow("collect_done", { now: NOW + cooldown * 3 })).toBe(false);
  });

  it("窗口滑过一小时后重新可用", () => {
    const gate = new PetNudgeGate();
    const cooldown = DEFAULT_NUDGE_POLICIES.collect_done.cooldownMs;
    for (let i = 0; i < 3; i += 1) gate.mark("collect_done", NOW + i * cooldown);
    expect(gate.allow("collect_done", { now: NOW + cooldown * 3 })).toBe(false);
    expect(gate.allow("collect_done", { now: NOW + 60 * MINUTE + cooldown * 2 })).toBe(true);
  });

  it("reset 清空历史", () => {
    const gate = new PetNudgeGate();
    gate.mark("error", NOW);
    expect(gate.allow("error", { now: NOW + MINUTE })).toBe(false);
    gate.reset();
    expect(gate.allow("error", { now: NOW + MINUTE })).toBe(true);
  });
});
