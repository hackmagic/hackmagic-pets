import { describe, expect, it } from "vitest";

import {
  DEFAULT_MESH_SKIN,
  actionsFromPack,
  normalizeColor,
  normalizeRotation,
  shiftLightness,
  skinFromPack,
} from "./packAdapter";

describe("皮肤解析", () => {
  it("从 skins[0].colors 取主色与次色", () => {
    const { skin, partial } = skinFromPack({
      skins: [{ colors: ["#1b3a6b", "#67e8f9"] }],
    });
    expect(skin.body).toBe("#1b3a6b");
    expect(skin.head).toBe("#67e8f9");
    // 耳/尾自动由主色压暗推导，不是纯复用
    expect(skin.ear).not.toBe("#1b3a6b");
    expect(partial).toBe(false);
  });

  it("skins 缺失时退回 model", () => {
    const { skin } = skinFromPack({ model: { colors: ["#ff0000", "#00ff00"] } });
    expect(skin.body).toBe("#ff0000");
    expect(skin.head).toBe("#00ff00");
  });

  it("没有色值时用默认色并标记为不完整", () => {
    const { skin, partial } = skinFromPack({});
    expect(skin).toEqual(DEFAULT_MESH_SKIN);
    expect(partial).toBe(true);
  });

  it("只有一个色值时标记为不完整", () => {
    const { skin, partial } = skinFromPack({ skins: [{ colors: ["#123456"] }] });
    expect(skin.body).toBe("#123456");
    expect(skin.head).toBe("#123456");
    expect(partial).toBe(true);
  });

  it("非法色值被忽略，不会污染材质", () => {
    const { skin } = skinFromPack({
      skins: [{ colors: ["not-a-color", "#abcdef", "javascript:alert(1)"] }],
    });
    expect(skin.body).toBe("#abcdef");
    // 三个坏值里只有一个有效 → 不完整
  });

  it("多余颜色只取前四个", () => {
    const { skin } = skinFromPack({
      skins: [{ colors: ["#111111", "#222222", "#333333", "#444444", "#555555"] }],
    });
    expect(skin.body).toBe("#111111");
    expect(skin.head).toBe("#222222");
    expect(skin.ear).toBe("#333333");
    expect(skin.tail).toBe("#444444");
  });
});

describe("颜色工具", () => {
  it("接受 #rgb 与 #rrggbb，拒绝其它写法", () => {
    expect(normalizeColor("#abc")).toBe("#abc");
    expect(normalizeColor("#AABBCC")).toBe("#aabbcc");
    expect(normalizeColor("rgb(1,2,3)")).toBeNull();
    expect(normalizeColor("red")).toBeNull();
    expect(normalizeColor(123)).toBeNull();
  });

  it("明度调整对非法输入原样返回，不抛错", () => {
    expect(shiftLightness("garbage", -0.2)).toBe("garbage");
    // 纯黑压暗仍是纯黑（钳到 0，不溢出成负数色）
    expect(shiftLightness("#000000", -0.5)).toBe("#000000");
    // 纯白提亮不会溢出
    expect(shiftLightness("#ffffff", 1)).toBe("#ffffff");
  });

  it("三色简写也能正确提亮", () => {
    const out = shiftLightness("#888", -0.5);
    expect(out).toMatch(/^#[0-9a-f]{6}$/);
    expect(Number.parseInt(out.slice(1), 16)).toBeLessThan(
      Number.parseInt("888888", 16),
    );
  });
});

describe("动作解析", () => {
  it("把关节关键帧翻成动作脚本", () => {
    const out = actionsFromPack({
      actions: [
        {
          id: "act_1",
          name: "挥手",
          frames: [
            { poses: [{ joint: "arm_r", rotation: [0, 0, 1.2] }] },
            { poses: [{ joint: "arm_r", rotation: [0, 0, 0.8] }] },
          ],
        },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("act_1");
    expect(out[0].name).toBe("挥手");
    expect(out[0].frames).toHaveLength(2);
    expect(out[0].frames[0][0]).toEqual({ joint: "arm_r", rotation: [0, 0, 1.2] });
  });

  it("丢掉空帧与无关节的帧", () => {
    const out = actionsFromPack({
      actions: [
        {
          frames: [
            { poses: [] },
            { poses: [{ joint: "head", rotation: [0, 0, 0] }] },
            {},
          ],
        },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0].frames).toHaveLength(1);
  });

  it("全是空帧的动作整条丢弃", () => {
    const out = actionsFromPack({ actions: [{ id: "x", frames: [{ poses: [] }] }] });
    expect(out).toHaveLength(0);
  });

  it("缺 id/name 时生成稳定兜底值", () => {
    const out = actionsFromPack({
      actions: [{ frames: [{ poses: [{ joint: "head", rotation: [0, 0, 0] }] }] }],
    });
    expect(out[0].id).toMatch(/^pack_action_/);
    expect(out[0].name).toContain("AI 动作");
  });

  it("没有 actions 字段时返回空数组", () => {
    expect(actionsFromPack(undefined)).toEqual([]);
    expect(actionsFromPack({})).toEqual([]);
  });
});

describe("旋转值收敛", () => {
  it("非数组或长度不足退回零", () => {
    expect(normalizeRotation(undefined)).toEqual([0, 0, 0]);
    expect(normalizeRotation([1, 2])).toEqual([0, 0, 0]);
    expect(normalizeRotation("1,2,3")).toEqual([0, 0, 0]);
  });

  it("NaN / Infinity 被压成 0", () => {
    expect(normalizeRotation([Number.NaN, Infinity, 1])).toEqual([0, 0, 1]);
  });

  it("超过 ±2π 的值被钳制", () => {
    const [x] = normalizeRotation([999, 0, 0]);
    expect(x).toBeCloseTo(Math.PI * 2);
  });

  it("字符串数字也能接受", () => {
    expect(normalizeRotation(["0.5", "1", "0"])).toEqual([0.5, 1, 0]);
  });
});
