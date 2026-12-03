import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { GameCamera, type ShowcaseCameraState } from "./GameCamera";

/** 构造一台假相机（不依赖 WebGL 上下文） */
function makeCamera(fov = 36) {
  return new THREE.PerspectiveCamera(fov, 16 / 9, 0.1, 100);
}

describe("GameCamera", () => {
  it("follow 模式把相机放在目标后方并抬高", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(0, 0);
    gc.snapToTarget();

    expect(cam.position.z).toBeGreaterThan(0);
    expect(cam.position.y).toBeGreaterThan(0);
  });

  it("follow 模式跟随目标移动", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(0, 0);
    gc.snapToTarget();
    const z0 = cam.position.z;

    gc.setTarget(5, 0);
    gc.update(0.1);

    // 阻尼过渡：应该朝新目标移动，但没一步到位
    expect(cam.position.x).toBeGreaterThan(0);
    expect(cam.position.z).toBeCloseTo(z0, 5);
  });

  it("follow 模式跟随 Z 轴（游戏纵深方向）", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(0, 0);
    gc.snapToTarget();
    const z0 = cam.position.z;

    // 目标往场景深处移动 → 相机 Z 应该跟着动
    gc.setTarget(0, -6);
    gc.update(0.2);

    expect(cam.position.z).toBeLessThan(z0);
  });

  it("follow 模式的相机 X 与目标 X 保持一致（正后方跟随）", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(8, 0);
    gc.snapToTarget();

    // 相机应当落在目标正后方（+Z 方向），因此 X 与目标相同
    expect(cam.position.x).toBeCloseTo(8, 5);
    expect(cam.position.z).toBeGreaterThan(0);
  });

  it("follow 模式带阻尼：单帧不会跳到目标", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(0, 0);
    gc.snapToTarget();

    gc.setTarget(10, 0);
    gc.update(1 / 60);

    // 阻尼系数 6，单帧（1/60s）只走约 1-e^(-0.1) ≈ 9.5%
    expect(cam.position.x).toBeGreaterThan(0);
    expect(cam.position.x).toBeLessThan(2);
  });

  it("follow 模式连续 update 会收敛到目标", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(0, 0);
    gc.snapToTarget();

    gc.setTarget(10, 0);
    for (let i = 0; i < 120; i += 1) gc.update(1 / 60);

    expect(cam.position.x).toBeCloseTo(10, 1);
  });

  it("overview 模式拉远到能装下整个世界", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "overview", world: { width: 40, height: 20 } });

    // 世界长边 40 → 相机必须在远处
    expect(cam.position.z).toBeGreaterThan(15);
  });

  it("overview 模式按长边计算距离（窄世界也不出画）", () => {
    const camA = makeCamera();
    const camB = makeCamera();
    const gcA = new GameCamera(camA);
    const gcB = new GameCamera(camB);
    gcA.configure({ mode: "overview", world: { width: 40, height: 20 } });
    gcB.configure({ mode: "overview", world: { width: 20, height: 40 } });

    // 长宽互换（都是长边 40）→ 距离应相同
    expect(camA.position.z).toBeCloseTo(camB.position.z, 5);
  });

  it("fixed 模式相机居中看向世界原点", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "fixed", world: { width: 20, height: 12 } });

    expect(cam.position.x).toBe(0);
    expect(cam.position.z).toBeGreaterThan(0);
  });

  it("restoreShowcase 还原桌宠机位", () => {
    const cam = makeCamera(36);
    const gc = new GameCamera(cam);
    gc.configure({ mode: "follow", world: { width: 20, height: 12 } });
    gc.setTarget(5, 5);
    gc.snapToTarget();

    const state: ShowcaseCameraState = {
      position: new THREE.Vector3(0, 0.74, 2.68),
      lookAt: new THREE.Vector3(0, 0.69, 0),
      fov: 36,
    };
    gc.restoreShowcase(state);

    expect(cam.position.x).toBeCloseTo(0, 5);
    expect(cam.position.y).toBeCloseTo(0.74, 5);
    expect(cam.position.z).toBeCloseTo(2.68, 5);
    expect(cam.fov).toBe(36);
  });

  it("currentMode 反映当前策略", () => {
    const gc = new GameCamera(makeCamera());
    expect(gc.currentMode).toBe("follow");
    gc.configure({ mode: "overview", world: { width: 10, height: 10 } });
    expect(gc.currentMode).toBe("overview");
  });

  it("非 follow 模式下 update 不改变相机位置", () => {
    const cam = makeCamera();
    const gc = new GameCamera(cam);
    gc.configure({ mode: "fixed", world: { width: 20, height: 12 } });
    const z = cam.position.z;

    gc.setTarget(100, 100);
    gc.update(0.5);

    expect(cam.position.z).toBeCloseTo(z, 5);
  });
});
