import { describe, expect, it } from "vitest";
import {
  gameMoveIntent,
  isGameKey,
  isGameMoveKey,
  isPauseKey,
  translateGameKey,
} from "./GameInput";

describe("GameInput", () => {
  it("WASD 映射为移动意图", () => {
    expect(translateGameKey("w")).toEqual({ type: "move", dx: 0, dy: 1 });
    expect(translateGameKey("s")).toEqual({ type: "move", dx: 0, dy: -1 });
    expect(translateGameKey("a")).toEqual({ type: "move", dx: -1, dy: 0 });
    expect(translateGameKey("d")).toEqual({ type: "move", dx: 1, dy: 0 });
  });

  it("方向键映射为移动意图", () => {
    expect(translateGameKey("ArrowUp")).toEqual({ type: "move", dx: 0, dy: 1 });
    expect(translateGameKey("ArrowDown")).toEqual({ type: "move", dx: 0, dy: -1 });
    expect(translateGameKey("ArrowLeft")).toEqual({ type: "move", dx: -1, dy: 0 });
    expect(translateGameKey("ArrowRight")).toEqual({ type: "move", dx: 1, dy: 0 });
  });

  it("大写按键同样识别", () => {
    expect(translateGameKey("W")).toEqual({ type: "move", dx: 0, dy: 1 });
  });

  it("空格与回车映射为交互意图", () => {
    expect(translateGameKey(" ")).toEqual({ type: "interact", targetId: "" });
    expect(translateGameKey("Enter")).toEqual({ type: "interact", targetId: "" });
  });

  it("未绑定的键返回 null", () => {
    expect(translateGameKey("k")).toBeNull();
    expect(translateGameKey("F5")).toBeNull();
  });

  it("Escape 是暂停键", () => {
    expect(isPauseKey("Escape")).toBe(true);
    expect(isPauseKey("escape")).toBe(true);
    expect(isPauseKey("w")).toBe(false);
  });

  it("isGameKey 覆盖所有被游戏占用的键", () => {
    // 移动键
    expect(isGameKey("w")).toBe(true);
    expect(isGameKey("ArrowUp")).toBe(true);
    // 交互键
    expect(isGameKey(" ")).toBe(true);
    expect(isGameKey("Enter")).toBe(true);
    // 暂停键
    expect(isGameKey("Escape")).toBe(true);
    // 未占用
    expect(isGameKey("k")).toBe(false);
    expect(isGameKey("m")).toBe(false);
  });

  it("桌宠快捷键 d/s/m 在游戏里被占用（避免与游戏操作打架）", () => {
    // d 在桌宠是跳舞，在游戏是右移——必须被游戏独占
    expect(isGameKey("d")).toBe(true);
    expect(isGameKey("s")).toBe(true);
    // m 在桌宠是八音盒，游戏不占用 → 仍可透传给桌宠
    expect(isGameKey("m")).toBe(false);
  });

  it("只有移动键需要按住持续生效", () => {
    expect(isGameMoveKey("d")).toBe(true);
    expect(isGameMoveKey("ArrowUp")).toBe(true);
    expect(isGameMoveKey(" ")).toBe(false);
    expect(isGameMoveKey("m")).toBe(false);
  });

  it("按住集合合成移动意图，松开后返回 null", () => {
    expect(gameMoveIntent([])).toBeNull();
    expect(gameMoveIntent(["m"])).toBeNull();
    expect(gameMoveIntent(["d"])).toEqual({ type: "move", dx: 1, dy: 0 });
    expect(gameMoveIntent(["d", "ArrowUp"])).toEqual({
      type: "move",
      dx: 1 / Math.SQRT2,
      dy: 1 / Math.SQRT2,
    });
  });

  it("相反方向同时按下会互相抵消", () => {
    expect(gameMoveIntent(["a", "d", "w", "s"])).toBeNull();
  });
});
