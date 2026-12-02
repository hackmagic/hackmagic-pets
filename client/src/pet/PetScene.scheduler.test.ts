import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * PetScene 帧循环集成测试。
 *
 * 测的是 **真实 `frame` 实现**，不是仿写。
 *
 * 两个关键约束：
 *
 * 1. `frame` 是类字段（箭头函数属性），不是原型方法。它必须在实例上、
 *    且自带 this 绑定——否则 `requestAnimationFrame(this.frame)` 会丢 this，
 *    真机表现为「第一帧画完就冻住」。这个 bug 已在真机实测中抓到过一次，
 *    所以这里专门有一条回归用例。
 * 2. 要拿到实例就得跑构造器，而构造器会 `new THREE.WebGLRenderer()`。
 *    用 mock 把 WebGLRenderer 换成一个无 GPU 的假实现，比桩整个 WebGL
 *    上下文稳得多（WebGLRenderer 初始化链会读 glVersion、几十个扩展）。
 */

/** 假 renderer：只保留 PetScene 用到的方法 */
const fakeRenderer = {
  domElement: null as unknown as HTMLCanvasElement,
  setSize: vi.fn(),
  // PR-4 自适应 DPR 会读取当前倍率；mock 必须与真实 renderer 同形
  setPixelRatio: vi.fn(),
  getPixelRatio: vi.fn(() => 1),
  setClearColor: vi.fn(),
  render: vi.fn(),
  dispose: vi.fn(),
  forceContextLoss: vi.fn(),
  info: { memory: { geometries: 0, textures: 0 }, render: { calls: 0, triangles: 0 } },
  toneMapping: 0,
  toneMappingExposure: 0,
  outputColorSpace: "",
  shadowMap: { enabled: false },
  renderLists: { dispose: vi.fn() },
};

vi.mock("three", async () => {
  const actual = await vi.importActual<typeof import("three")>("three");
  class FakeWebGLRenderer {
    constructor() {
      fakeRenderer.domElement = document.createElement("canvas");
      return fakeRenderer as unknown as FakeWebGLRenderer;
    }
  }
  return {
    ...actual,
    WebGLRenderer: FakeWebGLRenderer,
  };
});

const { LOGIC_STEP } = await import("./Scheduler");
const { PetScene } = await import("./PetScene");
const { usePetStore } = await import("../store/petStore");

/** 内部字段视图（测试需要摆布私有状态） */
type Inner = {
  scheduler: unknown;
  rafId: number;
  disposed: boolean;
  currentFps: number;
  powerMode: string;
  visible: boolean;
  paused: boolean;
  pushTimer: number;
  lastInteractAt: number;
  interactingUntil: number;
  contactShadow: null;
  updateIcons: (dt: number) => void;
  tuneLights: () => void;
  frame: (now: number) => void;
  behavior: { state: Record<string, unknown>; update: ReturnType<typeof vi.fn> };
  actions: { playing: boolean; update: ReturnType<typeof vi.fn> };
  pet: {
    root: { position: { y: number } };
    group: { rotation: { y: number } };
    update: ReturnType<typeof vi.fn>;
    setIdleMotion: ReturnType<typeof vi.fn>;
  };
  musicBox: { drive: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  renderer: typeof fakeRenderer;
  scene: Record<string, unknown>;
  camera: Record<string, unknown>;
};

function makeScene() {
  const scene = new PetScene();
  const inner = scene as unknown as Inner;

  const deps = {
    behavior: { state: { mood: "calm", behavior: "idle", satiety: 80 }, update: vi.fn() },
    actions: { playing: false, update: vi.fn() },
    pet: {
      root: { position: { y: 0 } },
      group: { rotation: { y: 0 } },
      update: vi.fn(),
      setIdleMotion: vi.fn(),
    },
    musicBox: { drive: vi.fn(), update: vi.fn() },
  };

  // 真实构造器已完成 scheduler 等字段初始化；这里只替换会碰 GPU / DOM 的依赖
  inner.behavior = deps.behavior;
  inner.actions = deps.actions;
  inner.pet = deps.pet;
  inner.musicBox = deps.musicBox;
  inner.scene = {};
  inner.camera = {};
  inner.contactShadow = null;
  inner.updateIcons = vi.fn();
  inner.tuneLights = vi.fn();
  fakeRenderer.render.mockClear();

  // 真实 frame（箭头函数属性，自带 this）
  const frame = inner.frame;
  return { scene, deps, inner, frame, renderer: fakeRenderer };
}

describe("PetScene.frame 调度", () => {
  let rafSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    rafSpy = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", rafSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    usePetStore.getState().setQuietMode(false);
  });

  it("frame 可直接传递给 rAF 而不丢 this（真机冻屏回归）", () => {
    const { inner, frame } = makeScene();
    expect(typeof inner.frame).toBe("function");
    // 取自实例、不带 .call / .bind 也能调用——若退回原型方法这里会抛错
    expect(() => frame(0)).not.toThrow();
    expect(() => frame(16)).not.toThrow();
  });

  it("60Hz 驱动 1 秒：逻辑约 30 步、渲染约 30 次（待机档）", () => {
    const { deps, frame, renderer } = makeScene();

    frame(0);
    for (let i = 1; i <= 60; i += 1) frame(i * (1000 / 60));

    expect(deps.behavior.update.mock.calls.length).toBeGreaterThanOrEqual(29);
    expect(deps.behavior.update.mock.calls.length).toBeLessThanOrEqual(32);
    expect(renderer.render.mock.calls.length).toBeGreaterThanOrEqual(28);
    expect(renderer.render.mock.calls.length).toBeLessThanOrEqual(32);
  });

  it("逻辑步进的 dt 恒为 LOGIC_STEP（与渲染帧率无关）", () => {
    const { deps, frame } = makeScene();

    frame(0);
    for (let i = 1; i <= 30; i += 1) frame(i * (1000 / 60));

    expect(deps.behavior.update.mock.calls.length).toBeGreaterThan(0);
    for (const call of deps.behavior.update.mock.calls) {
      expect(call[0]).toBe(LOGIC_STEP);
    }
  });

  it("每帧都继续排下一帧（循环不断）", () => {
    const { frame } = makeScene();
    frame(0);
    frame(16);
    frame(32);
    expect(rafSpy).toHaveBeenCalledTimes(3);
  });

  it("dispose 后 frame 不再推进逻辑也不再排帧", () => {
    const { deps, inner, frame } = makeScene();

    frame(0);
    const updatesBefore = deps.behavior.update.mock.calls.length;
    inner.disposed = true;
    rafSpy.mockClear();
    frame(1000);

    expect(deps.behavior.update.mock.calls.length).toBe(updatesBefore);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it("暂停时仍继续排帧（否则恢复后宠物僵死），但不推进逻辑", () => {
    const { deps, inner, frame } = makeScene();

    frame(0);
    rafSpy.mockClear();
    inner.paused = true;
    const logicBefore = deps.behavior.update.mock.calls.length;
    frame(16);

    expect(rafSpy).toHaveBeenCalled();
    expect(deps.behavior.update.mock.calls.length).toBe(logicBefore);
  });

  it("state push 不超过 5Hz", () => {
    const { frame } = makeScene();

    const pushSpy = vi.fn();
    const orig = usePetStore.getState().setPetState;
    usePetStore.setState({ setPetState: pushSpy });

    frame(0);
    for (let i = 1; i <= 60; i += 1) frame(i * (1000 / 60));

    expect(pushSpy.mock.calls.length).toBeGreaterThan(0);
    expect(pushSpy.mock.calls.length).toBeLessThanOrEqual(6);

    usePetStore.setState({ setPetState: orig });
  });

  it("窗口不可见时渲染降到 4fps 档，但仍推进逻辑", () => {
    const { deps, inner, frame, renderer } = makeScene();

    frame(0);
    inner.visible = false;
    renderer.render.mockClear();
    deps.behavior.update.mockClear();

    for (let i = 1; i <= 60; i += 1) frame(i * (1000 / 60));

    expect(renderer.render.mock.calls.length).toBeLessThanOrEqual(6);
    expect(deps.behavior.update.mock.calls.length).toBeGreaterThanOrEqual(29);
  });

  it("安静模式下渲染降到 8fps 档", () => {
    const { inner, frame, renderer } = makeScene();
    usePetStore.getState().setQuietMode(true);

    frame(0);
    renderer.render.mockClear();
    for (let i = 1; i <= 60; i += 1) frame(i * (1000 / 60));

    expect(renderer.render.mock.calls.length).toBeLessThanOrEqual(10);
    expect(inner.currentFps).toBe(8);
  });
});
