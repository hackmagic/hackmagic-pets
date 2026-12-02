import { describe, expect, it, vi } from "vitest";
import { PetBehavior } from "./PetBehavior";
import { JointId } from "./PetModel";
import { MeshPetRuntime } from "./runtime/MeshPetRuntime";

/**
 * 构造被测行为机。
 *
 * 用 `MeshPetRuntime` 而不是裸 `PetModel`：行为机现在依赖 `PetRuntime` 接口，
 * 测试跟着走生产路径，才能覆盖「呼吸缩放经接口下发」这条真实链路——
 * 裸几何体在那里是不合法的入参。
 * （几何体组装只用 THREE，jsdom 下无需 WebGL。）
 */
function makeBehavior() {
  const runtime = new MeshPetRuntime();
  return { runtime, pet: runtime.model, behavior: new PetBehavior(runtime) };
}

describe("PetBehavior 成长系统", () => {
  it("初始状态：等级 1、信任 0、待机", () => {
    const { behavior } = makeBehavior();
    expect(behavior.state).toMatchObject({ level: 1, trust: 0, behavior: "idle" });
  });

  it("gainTrust 提升信任并累加互动次数", () => {
    const { behavior } = makeBehavior();
    behavior.gainTrust(5);
    expect(behavior.state.trust).toBe(5);
    expect(behavior.state.interactions).toBe(1);
  });

  it("信任跨过阈值时升级并触发 onLevelUp", () => {
    const { behavior } = makeBehavior();
    const onLevelUp = vi.fn();
    behavior.onEvent({ onLevelUp });
    behavior.gainTrust(20);
    expect(behavior.state.level).toBe(2);
    expect(onLevelUp).toHaveBeenCalledWith(2);
  });

  it("gainTrust 触发 onGrowth 供上层持久化", () => {
    const { behavior } = makeBehavior();
    const onGrowth = vi.fn();
    behavior.onEvent({ onGrowth });
    behavior.gainTrust(25);
    expect(onGrowth).toHaveBeenCalledWith({ level: 2, trust: 25, interactions: 1 });
  });

  it("restoreGrowth 恢复信任并按阈值重算等级", () => {
    const { behavior } = makeBehavior();
    behavior.restoreGrowth({ level: 5, trust: 45, interactions: 30 });
    expect(behavior.state.trust).toBe(45);
    expect(behavior.state.level).toBe(3);
    expect(behavior.state.interactions).toBe(30);
  });

  it("信任封顶 100、等级封顶 5", () => {
    const { behavior } = makeBehavior();
    behavior.gainTrust(999);
    expect(behavior.state.trust).toBe(100);
    expect(behavior.state.level).toBe(5);
  });

  it("安静模式下 gainTrust 不生效（避免后台刷成长）", () => {
    const { behavior } = makeBehavior();
    behavior.setQuiet(true);
    behavior.gainTrust(10);
    expect(behavior.state.trust).toBe(0);
    expect(behavior.state.interactions).toBe(0);
  });

  it("feed 提升饱食度并加信任", () => {
    const { behavior } = makeBehavior();
    behavior.feed(10);
    expect(behavior.state.satiety).toBe(90);
    expect(behavior.state.trust).toBe(1.5);
    expect(behavior.state.mood).toBe("playful");
  });

  it("pat 提升信任并进入 playful", () => {
    const { behavior } = makeBehavior();
    behavior.pat();
    expect(behavior.state.trust).toBe(1);
    expect(behavior.state.mood).toBe("playful");
  });
});

describe("PetBehavior 状态机", () => {
  it("setQuiet(true) 清零恶作剧并进入 quiet", () => {
    const { behavior } = makeBehavior();
    behavior.state.mischief = 50;
    behavior.setQuiet(true);
    expect(behavior.state).toMatchObject({ behavior: "quiet", mischief: 0, mood: "calm" });
  });

  it("安静模式下 update 不推进无聊度", () => {
    const { behavior } = makeBehavior();
    behavior.setQuiet(true);
    const before = behavior.state.boredom;
    behavior.update(10);
    expect(behavior.state.boredom).toBe(before);
  });

  it("非安静模式下长时间不交互 → 无聊度上升并切到 active", () => {
    const { behavior } = makeBehavior();
    behavior.update(45);
    expect(behavior.state.boredom).toBeGreaterThan(80);
    expect(behavior.state.behavior).toBe("active");
  });

  it("拖拽提升能量与恶作剧值", () => {
    const { behavior } = makeBehavior();
    const energy = behavior.state.energy;
    behavior.onDrag(40);
    expect(behavior.state.energy).toBeGreaterThan(energy);
    expect(behavior.state.mischief).toBe(2);
    expect(behavior.state.mood).toBe("excited");
  });

  it("恶作剧值超阈值时偷吃图标并回调 onEatIcon", () => {
    const { behavior } = makeBehavior();
    const onEatIcon = vi.fn();
    behavior.onEvent({ onEatIcon });
    behavior.state.mischief = 70;
    behavior.update(0.5);
    expect(behavior.state.behavior).toBe("mischief");
    expect(onEatIcon).toHaveBeenCalled();
  });

  it("update 驱动关节动画（呼吸缩放发生变化）", () => {
    const { pet, behavior } = makeBehavior();
    behavior.update(1);
    // animate() 每帧按 sin(t*2) 写入呼吸缩放，未执行时应保持 1
    expect(pet.group.scale.x).not.toBe(1);
  });

  it("待机动画是叠层摆动，不是单频正弦", () => {
    const { pet, behavior } = makeBehavior();
    behavior.state.behavior = "idle";

    // 待机分支会写入头部 x 轴倾角；原实现只写 y 轴，x 恒为 0。
    // 采样多个相位，确认倾角出现过非零值，且幅度足够克制。
    const tiltSamples: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      behavior.update(0.25 * i);
      tiltSamples.push(pet.getJoint(JointId.Head)?.rotation.x ?? 0);
    }

    const nonZero = tiltSamples.filter((v) => Math.abs(v) > 1e-6);
    expect(nonZero.length).toBeGreaterThan(0);
    // 待机应比其他状态更安静
    expect(Math.max(...tiltSamples.map(Math.abs))).toBeLessThan(0.2);
  });
});
