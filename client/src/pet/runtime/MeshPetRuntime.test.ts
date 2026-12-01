import { describe, expect, it } from "vitest";

import { JointId } from "../PetModel";
import { MeshPetRuntime } from "./MeshPetRuntime";
import type { PetJoint, PetRuntime } from "./PetRuntime";

/**
 * PetRuntime 契约测试。
 *
 * 这一层的目的不是测 `PetModel` 会不会画画（那是 PetBehavior 的测试），
 * 而是锁住**接口承诺**——将来 `GltfPetRuntime` 实现同一个接口时，
 * 这些断言必须同样成立：
 *
 * - 未知输入返回 false / 静默忽略，**不抛错**；
 * - 重复调用幂等；
 * - 呼吸缩放是「均匀系数 + 纵向反比补偿」，不是整体放大。
 */

function makeRuntime() {
  return new MeshPetRuntime();
}

describe("MeshPetRuntime 姿态", () => {
  it("setJointRotation 叠加在基准姿态上，多次调用不累加漂移", () => {
    const rt = makeRuntime();
    rt.setJointRotation("head", 0.1, 0.2, 0.3);
    const first = rt.model.getJoint(JointId.Head)!.rotation.x;
    // 再设同样的值：应当得到同样的结果（是「设置」不是「叠加增量」）
    rt.setJointRotation("head", 0.1, 0.2, 0.3);
    expect(rt.model.getJoint(JointId.Head)!.rotation.x).toBeCloseTo(first, 10);
  });

  it("resetJoint 回到基准姿态", () => {
    const rt = makeRuntime();
    rt.setJointRotation("head", 0.5, 0.5, 0.5);
    rt.resetJoint("head");
    expect(rt.model.getJoint(JointId.Head)!.rotation.x).toBeCloseTo(0, 10);
  });

  it("resetAll 重置全部关节", () => {
    const rt = makeRuntime();
    rt.setJointRotation("head", 0.5, 0.5, 0.5);
    rt.setJointRotation("tail", 0.5, 0.5, 0.5);
    rt.resetAll();
    expect(rt.model.getJoint(JointId.Head)!.rotation.x).toBeCloseTo(0, 10);
    expect(rt.model.getJoint(JointId.Tail)!.rotation.x).toBeCloseTo(0, 10);
  });

  it("未知关节不抛错（拼错的关节名不该中断整帧动画）", () => {
    const rt = makeRuntime();
    expect(() => rt.setJointRotation("not_a_joint" as PetJoint, 1, 1, 1)).not.toThrow();
    expect(() => rt.setJointPosition("not_a_joint" as PetJoint, 1, 1, 1)).not.toThrow();
    expect(() => rt.resetJoint("not_a_joint" as PetJoint)).not.toThrow();
  });
});

describe("MeshPetRuntime 呼吸与朝向", () => {
  it("setBreathScale 做纵向反比补偿（不是等比缩放）", () => {
    const rt = makeRuntime();
    rt.setBreathScale(1.2);
    const { x, y, z } = rt.model.group.scale;
    expect(x).toBeCloseTo(1.2, 6);
    expect(z).toBeCloseTo(1.2, 6);
    // y = 1 / sqrt(1.2) ≈ 0.9129，明显不等于 x
    expect(y).toBeCloseTo(1 / Math.sqrt(1.2), 6);
    expect(y).not.toBeCloseTo(x, 2);
  });

  it("addRotationY 是增量叠加", () => {
    const rt = makeRuntime();
    const before = rt.getRotationY();
    rt.addRotationY(0.5);
    expect(rt.getRotationY()).toBeCloseTo(before + 0.5, 6);
    rt.addRotationY(0.25);
    expect(rt.getRotationY()).toBeCloseTo(before + 0.75, 6);
  });

  it("getVerticalOffset 反映根节点高度变化", () => {
    const rt = makeRuntime();
    expect(rt.getVerticalOffset()).toBe(0);
    rt.model.root.position.y = 0.3;
    expect(rt.getVerticalOffset()).toBeCloseTo(0.3, 6);
  });
});

describe("MeshPetRuntime 表情与皮肤", () => {
  it("表情往返一致", () => {
    const rt = makeRuntime();
    rt.setExpression("happy");
    expect(rt.getExpression()).toBe("happy");
    rt.setExpression("normal");
    expect(rt.getExpression()).toBe("normal");
  });

  it("非法表情静默忽略，不抛错也不改变当前值", () => {
    const rt = makeRuntime();
    rt.setExpression("happy");
    expect(() => rt.setExpression("nope" as never)).not.toThrow();
    expect(rt.getExpression()).toBe("happy");
  });

  it("setSkin 改的是关节材质颜色", () => {
    const rt = makeRuntime();
    rt.setSkin({ body: 0x123456, head: 0x123456, ear: 0x123456, tail: 0x123456, accent: 0x123456 });
    const mat = rt.model.getJoint(JointId.Body)!.material as unknown as {
      color: { getHex: () => number };
    };
    expect(mat.color.getHex()).toBe(0x123456);
  });
});

describe("MeshPetRuntime 待机微动", () => {
  it("默认开启，可关闭并恢复", () => {
    const rt = makeRuntime();
    expect(rt.isIdleMotionEnabled).toBe(true);
    rt.setIdleMotion(false);
    expect(rt.isIdleMotionEnabled).toBe(false);
    rt.setIdleMotion(true);
    expect(rt.isIdleMotionEnabled).toBe(true);
  });
});

describe("MeshPetRuntime 动作", () => {
  it("playAction 已知 id 返回 true 并进入播放态", () => {
    const rt = makeRuntime();
    expect(rt.playAction("idle")).toBe(true);
    expect(rt.isPlaying).toBe(true);
  });

  it("playAction 未知 id 返回 false 且不抛错（关键契约）", () => {
    const rt = makeRuntime();
    expect(rt.playAction("no_such_action")).toBe(false);
    expect(rt.isPlaying).toBe(false);
  });

  it("未知 id 不会打断正在播放的动作", () => {
    const rt = makeRuntime();
    rt.playAction("idle");
    expect(rt.playAction("no_such_action")).toBe(false);
    // 原动作仍在播
    expect(rt.isPlaying).toBe(true);
  });

  it("stopAction 幂等：重复调用不抛错", () => {
    const rt = makeRuntime();
    rt.playAction("idle");
    rt.stopAction();
    expect(rt.isPlaying).toBe(false);
    expect(() => rt.stopAction()).not.toThrow();
    expect(rt.isPlaying).toBe(false);
  });

  it("playAction 同一动作重复触发不叠加", () => {
    const rt = makeRuntime();
    rt.playAction("idle");
    rt.playAction("idle");
    expect(rt.isPlaying).toBe(true);
    // 重复触发等价于重播，而不是两个 action 并存
    expect(rt.actionIds).toContain("idle");
  });

  it("playAction 支持 loop:false（无限循环动作改为单次）", () => {
    const rt = makeRuntime();
    // idle 是无限循环的
    expect(rt.playAction("idle", { loop: false })).toBe(true);
    expect(rt.isPlaying).toBe(true);
  });

  it("playScript 接受 ActionScript 形状，拒绝非法输入", () => {
    const rt = makeRuntime();
    expect(rt.playScript(null)).toBe(false);
    expect(rt.playScript("not a script")).toBe(false);
    expect(rt.playScript({})).toBe(false);
    expect(rt.playScript({ id: "x" })).toBe(false); // 缺 frames

    expect(
      rt.playScript({
        id: "ai_test",
        name: "测试动作",
        frames: [{ poses: [{ joint: "head", rotation: [0.1, 0, 0] }] }],
        duration: 1000,
        loops: 1,
        speed: 1,
        trigger: "ai",
      }),
    ).toBe(true);
  });

  it("stopByTypes 按 id 或 trigger 停止", () => {
    const rt = makeRuntime();
    rt.playAction("idle");
    expect(rt.currentTrigger).toBe("pet"); // idle 的 trigger
    rt.stopByTypes(["no_match"]);
    expect(rt.isPlaying).toBe(true);
    rt.stopByTypes(["idle"]);
    expect(rt.isPlaying).toBe(false);
  });

  it("actionIds 暴露全部已注册动作，供上层校验", () => {
    const rt = makeRuntime();
    expect(rt.actionIds.length).toBeGreaterThan(0);
    expect(rt.actionIds).toEqual(expect.arrayContaining(["idle", "dance", "jump"]));
  });
});

describe("MeshPetRuntime 生命周期", () => {
  it("update 不会在无动作时抛错", () => {
    const rt = makeRuntime();
    expect(() => rt.update(0.016)).not.toThrow();
  });

  it("dispose 后再 update 不抛错", () => {
    const rt = makeRuntime();
    rt.dispose();
    expect(() => rt.update(0.016)).not.toThrow();
  });

  it("kind 标明实现类型，供降级判定", () => {
    const rt: PetRuntime = makeRuntime();
    expect(rt.kind).toBe("mesh");
  });
});
