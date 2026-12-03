import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { SandboxGame } from "./SandboxGame";
import { GameHost } from "./GameHost";

/** 真实 Three.js 场景（不需要 WebGL 上下文） */
function makeScene() {
  return new THREE.Scene();
}

describe("SandboxGame", () => {
  it("init 会往宿主场景挂对象", () => {
    const scene = makeScene();
    const game = new SandboxGame();
    const camera = new THREE.PerspectiveCamera();

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });

    expect(scene.children.length).toBeGreaterThan(0);
    game.dispose();
  });

  it("dispose 会清掉挂在场景上的对象", () => {
    const scene = makeScene();
    const game = new SandboxGame();
    const camera = new THREE.PerspectiveCamera();

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });
    expect(scene.children.length).toBeGreaterThan(0);

    game.dispose();
    expect(scene.children.length).toBe(0);
  });

  it("移动意图改变速度并推进位置", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const game = new SandboxGame({ startX: 0, startY: 0 });

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    game.update(0.5);

    // 速度 3，0.5 秒 → x = 1.5
    const snap = game.snapshot();
    expect(snap.targets[0].x).toBeCloseTo(1.5, 3);
    game.dispose();
  });

  it("idle 意图停下移动", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const game = new SandboxGame({ startX: 0, startY: 0 });

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    game.update(0.5);
    const x1 = game.snapshot().targets[0].x;

    game.applyInput({ type: "idle" });
    game.update(0.5);
    const x2 = game.snapshot().targets[0].x;

    expect(x2).toBeCloseTo(x1, 3);
    game.dispose();
  });

  it("越界时反弹并被拉回边界内", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const game = new SandboxGame({ startX: 0, startY: 0 });

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: () => {},
      finish: () => {},
    });

    game.applyInput({ type: "move", dx: 1, dy: 0 });
    // 跑很久，必然越界
    for (let i = 0; i < 100; i += 1) game.update(0.1);

    const x = game.snapshot().targets[0].x;
    expect(Math.abs(x)).toBeLessThanOrEqual(game.world.width / 2);
    game.dispose();
  });

  it("交互意图会上报拾取事件", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const game = new SandboxGame();
    const events: string[] = [];

    game.init({
      scene,
      camera,
      world: game.world,
      reportEvent: (e) => events.push(e),
      finish: () => {},
    });

    game.applyInput({ type: "interact", targetId: "marker" });
    expect(events).toContain("pickup");
    game.dispose();
  });

  it("通过宿主驱动时，玩家意图能改变玩法状态", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const host = new GameHost({ scene, camera, perform: () => {} });

    host.start(() => new SandboxGame({ startX: 0, startY: 0 }));
    host.applyIntent({ type: "move", dx: 1, dy: 0 });
    host.update(0.5);

    expect(host.current.score).toBeGreaterThan(0);
    host.stop();
  });

  it("通过宿主驱动时，交互会触发宠物表现", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const performances: { action?: string }[] = [];
    const host = new GameHost({
      scene,
      camera,
      perform: (p) => performances.push(p),
    });

    host.start(() => new SandboxGame());
    host.applyIntent({ type: "interact", targetId: "marker" });
    host.update(0.016);

    expect(performances).toHaveLength(1);
    expect(performances[0].action).toBe("spin");
    host.stop();
  });

  it("stop 后玩法对象从场景移除", () => {
    const scene = makeScene();
    const camera = new THREE.PerspectiveCamera();
    const host = new GameHost({ scene, camera, perform: () => {} });

    host.start(() => new SandboxGame());
    expect(scene.children.length).toBeGreaterThan(0);

    host.stop();
    expect(scene.children.length).toBe(0);
  });
});
