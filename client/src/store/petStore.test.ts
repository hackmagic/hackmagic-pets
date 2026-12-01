import { describe, expect, it, vi } from "vitest";

import { usePetStore } from "./petStore";

/**
 * store 写入去抖。
 *
 * 改造前 `setPetState` 无条件 `{ ...st.petState, ...s }`，zustand 用
 * `Object.is` 比较，于是每帧都通知订阅者 → 待机时 60 次/秒 React 重渲染。
 * 这里锁死「无变化不通知」这个行为，防止被后续改动静默改回去。
 */
describe("petStore.setPetState 去抖", () => {
  it("字段值完全相同时不触发订阅者", () => {
    const listener = vi.fn();
    const unsub = usePetStore.subscribe(listener);

    const before = usePetStore.getState().petState;
    usePetStore.getState().setPetState({ ...before });
    // 同一份值再写一次
    usePetStore.getState().setPetState({ ...before });

    expect(listener).not.toHaveBeenCalled();
    unsub();
  });

  it("无变化时 petState 对象引用保持不变", () => {
    const before = usePetStore.getState().petState;
    usePetStore.getState().setPetState({ mood: before.mood });
    expect(usePetStore.getState().petState).toBe(before);
  });

  it("字段真变化时会通知并更新值", () => {
    const listener = vi.fn();
    const unsub = usePetStore.subscribe(listener);

    usePetStore.getState().setPetState({ satiety: 42 });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(usePetStore.getState().petState.satiety).toBe(42);
    unsub();
  });

  it("布尔字段变化也能被识别（eatingIcon / careNeeded）", () => {
    const base = usePetStore.getState().petState.eatingIcon;
    usePetStore.getState().setPetState({ eatingIcon: !base });
    expect(usePetStore.getState().petState.eatingIcon).toBe(!base);
  });

  it("部分字段更新不会丢掉其他字段", () => {
    usePetStore.getState().setPetState({ level: 3 });
    const s = usePetStore.getState().petState;
    expect(s.level).toBe(3);
    // mood 是 setup 里的初值，不应被这次局部更新清空
    expect(typeof s.mood).toBe("string");
    expect(typeof s.energy).toBe("number");
  });

  it("连续 100 次写入相同值只通知一次（模拟旧循环的空转）", () => {
    const snapshot = { ...usePetStore.getState().petState };
    usePetStore.getState().setPetState({ satiety: 77 });

    const listener = vi.fn();
    const unsub = usePetStore.subscribe(listener);
    for (let i = 0; i < 100; i += 1) {
      usePetStore.getState().setPetState({ satiety: 77 });
    }
    expect(listener).not.toHaveBeenCalled();
    unsub();
    // 复原，避免污染其他用例
    usePetStore.getState().setPetState(snapshot);
  });
});
