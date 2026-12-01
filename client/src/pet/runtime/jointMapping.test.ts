import { describe, expect, it } from "vitest";

import {
  SUPPORTED_JOINTS,
  buildJointMapping,
  normalizeJointName,
} from "./jointMapping";

/**
 * 骨骼名归一化。
 *
 * 这层的存在理由就是「美术导出的名字不可控」。测试重点不是「规范名能过」，
 * 而是**各种不规范写法都能被正确识别**，以及**不该猜的时候不猜**。
 */
describe("normalizeJointName", () => {
  it("规范名直接命中", () => {
    for (const j of SUPPORTED_JOINTS) {
      expect(normalizeJointName(j)).toBe(j);
    }
  });

  it("大小写不敏感（ear_L / EAR_R / Head）", () => {
    expect(normalizeJointName("ear_L")).toBe("ear_l");
    expect(normalizeJointName("EAR_R")).toBe("ear_r");
    expect(normalizeJointName("Head")).toBe("head");
    expect(normalizeJointName("Body")).toBe("body");
  });

  it("连字符与点号当分隔符（Arm-R / arm.r）", () => {
    expect(normalizeJointName("Arm-R")).toBe("arm_r");
    expect(normalizeJointName("arm.r")).toBe("arm_r");
    expect(normalizeJointName("Arm-L")).toBe("arm_l");
  });

  it("剥掉 mixamorig 前缀", () => {
    expect(normalizeJointName("mixamorig:Head")).toBe("head");
    expect(normalizeJointName("mixamorig:Hips")).toBe("body");
    expect(normalizeJointName("mixamorig:LeftArm")).toBe("arm_l");
  });

  it("剥掉 Armature 前缀", () => {
    expect(normalizeJointName("Armature|Head")).toBe("head");
    expect(normalizeJointName("Armature_Head")).toBe("head");
  });

  it("尾巴分段后缀归一到 tail（tail_01 / tail.003 / tail1）", () => {
    expect(normalizeJointName("tail_01")).toBe("tail");
    expect(normalizeJointName("tail.003")).toBe("tail");
    expect(normalizeJointName("tail1")).toBe("tail");
    expect(normalizeJointName("tail")).toBe("tail");
  });

  it("语义明确的别名", () => {
    expect(normalizeJointName("Hips")).toBe("body");
    expect(normalizeJointName("Spine")).toBe("body");
    expect(normalizeJointName("Pelvis")).toBe("body");
    expect(normalizeJointName("Skull")).toBe("head");
  });

  it("布尔命名（earl / earr / arml / armr）", () => {
    expect(normalizeJointName("earl")).toBe("ear_l");
    expect(normalizeJointName("earr")).toBe("ear_r");
    expect(normalizeJointName("arml")).toBe("arm_l");
    expect(normalizeJointName("armr")).toBe("arm_r");
  });

  it("**不该猜的时候不猜**：语义不同的名字返回 null", () => {
    // neck / spine 在 biped 里另有所指，硬映射会让转头很怪
    expect(normalizeJointName("neck")).toBeNull();
    expect(normalizeJointName("LeftUpLeg")).toBeNull();
    expect(normalizeJointName("hand_l")).toBeNull();
    expect(normalizeJointName("eye_L")).toBeNull();
    expect(normalizeJointName("")).toBeNull();
    expect(normalizeJointName("some_random_helper_bone")).toBeNull();
  });
});

describe("buildJointMapping", () => {
  it("统计 mapped / unmapped / missing", () => {
    const r = buildJointMapping(["Head", "Body", "ear_L", "unknown_bone"]);
    expect(r.mapped.Head).toBe("head");
    expect(r.mapped.Body).toBe("body");
    expect(r.mapped.ear_L).toBe("ear_l");
    expect(r.unmapped).toContain("unknown_bone");
    expect(r.missing).toContain("tail");
    expect(r.missing).toContain("arm_l");
  });

  it("同一关节多个候选时，短名优先（tail 胜过 tail_01）", () => {
    const r = buildJointMapping(["tail_01", "tail"]);
    // tail 更短，先处理；tail_01 归一后仍是 tail，但已被占用，不覆盖
    expect(Object.keys(r.mapped)).toContain("tail");
    const tailEntries = Object.entries(r.mapped).filter(([, v]) => v === "tail");
    expect(tailEntries).toHaveLength(1);
    expect(tailEntries[0][0]).toBe("tail");
  });

  it("全部 7 关节齐全时 missing 为空", () => {
    const r = buildJointMapping([
      "Head",
      "Body",
      "ear_L",
      "ear_R",
      "arm_L",
      "arm_R",
      "tail",
    ]);
    expect(r.missing).toEqual([]);
    expect(Object.keys(r.mapped)).toHaveLength(7);
  });

  it("空输入不抛错", () => {
    const r = buildJointMapping([]);
    expect(r.unmapped).toEqual([]);
    expect(r.missing).toEqual([...SUPPORTED_JOINTS]);
  });
});
