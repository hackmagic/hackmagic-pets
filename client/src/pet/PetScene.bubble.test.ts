import { describe, expect, it, vi } from "vitest";

import { PetScene, type BubbleAction } from "./PetScene";

/**
 * PetScene 的气泡与动画提示契约。
 *
 * 这两个能力是 AgentGate 接入的前提：引擎给出 `bubble_text` 与
 * `animation_hint`，宠物必须能把它们**原样**呈现出来，并把用户的
 * `action_id` 交回去。
 *
 * 这里只测不依赖 WebGL 的部分：直接构造 PetScene 会初始化渲染器，
 * 因此用 `Object.create` 拿到原型方法，手工塞入 mountEl —— 这样测试
 * 专注在 DOM 行为上，不需要图形栈。
 */
function makeScene(mountEl: HTMLElement) {
  // 用 Object.create 拿到原型方法而不触发构造器（构造器会初始化 WebGL）。
  // 私有字段用 any 赋值：测试需要直接摆布内部状态，而把它们改成 public
  // 会为了让测试可写而破坏封装。
  const scene = Object.create(PetScene.prototype) as PetScene;
  const internals = scene as unknown as {
    mountEl: HTMLElement | null;
    activeBubble: HTMLElement | null;
    onBubbleActionHandler: ((actionId: string) => void) | null;
  };
  internals.mountEl = mountEl;
  internals.activeBubble = null;
  internals.onBubbleActionHandler = null;
  return scene;
}

/**
 * 给「绕过构造器」的 scene 塞一个运行时桩。
 *
 * 改造前这里 defineProperty 的是 `actions.playById`；现在链路口径是
 * `runtime.playAction`，桩要跟着换，否则测的是一条已经不存在的路径。
 */
function stubRuntime(scene: PetScene, onPlay: (id: string) => void) {
  Object.defineProperty(scene, "runtime", {
    value: {
      playAction: (id: string) => {
        onPlay(id);
        return true;
      },
    },
  });
}

describe("PetScene 气泡", () => {
  it("瞬时气泡 4 秒后自动移除", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("你好");
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(1);
    // 瞬时气泡不可点，且不带交互类
    expect(host.querySelector(".pet-bubble--interactive")).toBeNull();

    vi.advanceTimersByTime(4000);
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(0);
    vi.useRealTimers();
  });

  it("连点宠物只保留一个瞬时气泡（不会越叠越多）", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    // 模拟用户狂点宠物：每点一次 say() 就冒一句
    for (let i = 0; i < 12; i += 1) {
      scene.showBubble(`第 ${i} 句`);
      vi.advanceTimersByTime(80);
    }

    // 关键：气泡数量恒为 1，不是 12
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(1);
    // 且显示的是最后一句
    expect(host.querySelector(".pet-bubble")?.textContent).toBe("第 11 句");

    vi.advanceTimersByTime(5000);
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(0);
    vi.useRealTimers();
  });

  it("新提示替换旧提示时会取消旧的定时器", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("第一句", { durationMs: 1000 });
    vi.advanceTimersByTime(600);
    scene.showBubble("第二句", { durationMs: 1000 });

    // 第一句本应在 t=1000 消失：如果旧定时器没取消，它会把……（旧节点，无害）
    // 但更重要的是第二句必须还能活到自己的 1000ms
    vi.advanceTimersByTime(600); // t=1200，第一句的期限已过
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(1);
    expect(host.querySelector(".pet-bubble")?.textContent).toBe("第二句");

    vi.advanceTimersByTime(500); // t=1700，第二句也过期
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(0);
    vi.useRealTimers();
  });

  it("瞬时提示不会清掉正在等待回应的交互气泡", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("要进入专注吗？", { interactive: true });
    // 期间来了一条普通提示
    scene.showBubble("今天已经专注 3 小时");

    const bubbles = host.querySelectorAll(".pet-bubble");
    expect(bubbles).toHaveLength(2);
    // 交互气泡必须还在
    expect(host.querySelector(".pet-bubble--interactive")).not.toBeNull();
    // 交互气泡不能因为瞬时气泡的定时器被清掉
    vi.advanceTimersByTime(60_000);
    expect(host.querySelector(".pet-bubble--interactive")).not.toBeNull();
    vi.useRealTimers();
  });

  it("交互气泡不自动消失", () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("要进入专注吗？", { interactive: true });
    vi.advanceTimersByTime(60_000);
    // 关键：审批可能要等用户很久，绝不能自己消失
    expect(host.querySelectorAll(".pet-bubble--interactive")).toHaveLength(1);
    vi.useRealTimers();
  });

  it("动作按钮文案原样呈现，点击回传 actionId", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);
    const received: string[] = [];
    scene.onBubbleAction((id) => received.push(id));

    const actions: BubbleAction[] = [
      { label: "批准", actionId: "approve" },
      { label: "忽略", actionId: "dismiss" },
    ];
    scene.showBubble("进入 50 分钟专注？", { interactive: true, actions });

    const buttons = host.querySelectorAll<HTMLButtonElement>(".pet-bubble__btn");
    expect(buttons).toHaveLength(2);
    // 文案必须与策略给出的完全一致，不做改写
    expect(buttons[0].textContent).toBe("批准");
    expect(buttons[1].textContent).toBe("忽略");

    buttons[1].click();
    expect(received).toEqual(["dismiss"]);
    // 点击后气泡应关闭，避免用户重复提交
    expect(host.querySelector(".pet-bubble--interactive")).toBeNull();
  });

  it("连续两条交互气泡时只保留最新一条", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("第一条", { interactive: true });
    scene.showBubble("第二条", { interactive: true });

    const bubbles = host.querySelectorAll(".pet-bubble--interactive");
    // 叠两个气泡会让用户不知道在回应哪一条，也点不中下面的按钮
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].textContent).toBe("第二条");
  });

  it("dismissBubble 幂等，可重复调用", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const scene = makeScene(host);

    scene.showBubble("待处理", { interactive: true });
    scene.dismissBubble();
    scene.dismissBubble();
    expect(host.querySelectorAll(".pet-bubble")).toHaveLength(0);
  });
});

describe("PetScene 动画提示映射", () => {
  it("四个契约 hint 都能映射到存在的预设动作", async () => {
    const { presetActions } = await import("./action/PresetActions");
    const ids = new Set(presetActions.map((a) => a.id));

    // 与 HINT_TO_ACTION 保持一致：契约里的 hint 不能指向不存在的动作
    const expected: Record<string, string> = {
      idle_shift: "idle",
      stretch: "jump",
      alert: "alert",
      thinking: "thinking",
    };
    for (const [hint, actionId] of Object.entries(expected)) {
      expect(ids.has(actionId), `${hint} → ${actionId} 缺失`).toBe(true);
    }
  });

  it("未知 hint 退化为 idle 而不是抛错", () => {
    const host = document.createElement("div");
    const scene = makeScene(host);
    // 引擎未来新增 hint 时，旧版宠物应安静降级
    const played: string[] = [];
    stubRuntime(scene, (id) => played.push(id));

    scene.playHint("some_future_hint");
    expect(played).toEqual(["idle"]);
  });

  it("每个契约 hint 转发到对应动作", () => {
    const host = document.createElement("div");
    const scene = makeScene(host);
    const played: string[] = [];
    stubRuntime(scene, (id) => played.push(id));

    scene.playHint("alert");
    scene.playHint("thinking");
    expect(played).toEqual(["alert", "thinking"]);
  });
});
