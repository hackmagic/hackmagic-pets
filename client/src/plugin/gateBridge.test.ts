import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeSignal, pollSignals, respondSignal } from "./gateBridge";

/**
 * AgentGate 信号桥接的契约测试。
 *
 * 这里守的是三条「写死在接口规范里」的约束，任何一条破了，
 * 宠物就会从「引导」退化成「骚扰器」：
 *  1. 同一 signal_id 只呈现一次
 *  2. presentation 原样透传，不改写文案
 *  3. action_id 只能来自契约里的三个
 */

/** 构造一条上游信号 */
function rawSignal(overrides: Record<string, unknown> = {}) {
  return {
    id: "sig-1",
    policy_id: "morning-focus-protection",
    decision: "require_approval",
    presentation: {
      animation_hint: "alert",
      bubble_text: "进入 50 分钟专注？",
      actions: [
        { label: "批准", action_id: "approve" },
        { label: "忽略", action_id: "dismiss" },
      ],
    },
    expires_at: null,
    created_at: "2026-11-20T01:00:00Z",
    audit_level: "summary",
    ...overrides,
  };
}

describe("normalizeSignal", () => {
  it("保留 presentation 的每个字段，不做改写", () => {
    const signal = normalizeSignal(rawSignal());
    expect(signal).not.toBeNull();
    // 文案必须与上游逐字相同 —— 这是可审计性的基础
    expect(signal!.presentation.bubble_text).toBe("进入 50 分钟专注？");
    expect(signal!.presentation.animation_hint).toBe("alert");
    expect(signal!.presentation.actions).toEqual([
      { label: "批准", actionId: "approve" },
      { label: "忽略", actionId: "dismiss" },
    ]);
  });

  it("过滤掉契约之外的动作 id", () => {
    const signal = normalizeSignal(
      rawSignal({
        presentation: {
          animation_hint: "alert",
          bubble_text: "试试",
          actions: [
            { label: "批准", action_id: "approve" },
            { label: "删库", action_id: "delete_everything" },
          ],
        },
      }),
    );
    // 自造动作在入口就被挡掉，不会流到场景层
    expect(signal!.presentation.actions).toHaveLength(1);
    expect(signal!.presentation.actions[0].actionId).toBe("approve");
  });

  it("缺少 id 或 bubble_text 的信号被丢弃", () => {
    expect(normalizeSignal({ presentation: { bubble_text: "x" } })).toBeNull();
    expect(normalizeSignal(rawSignal({ presentation: { bubble_text: "" } }))).toBeNull();
  });

  it("未知 animation_hint 原样保留，交给场景层降级", () => {
    const signal = normalizeSignal(
      rawSignal({
        presentation: {
          animation_hint: "brand_new_hint",
          bubble_text: "你好",
          actions: [],
        },
      }),
    );
    // 在传输层丢弃会让「引擎加了新 hint，宠物没反应」难以排查
    expect(signal!.presentation.animation_hint).toBe("brand_new_hint");
  });
});

describe("pollSignals", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it("同一 signal_id 只呈现一次，即使轮询重复返回", async () => {
    const onSignal = vi.fn();
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      return new Response(JSON.stringify({ signals: [rawSignal()] }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = pollSignals({ onSignal, onClear: () => {} }, 1000);
    await vi.advanceTimersByTimeAsync(50);
    // 再推几轮：bridge 每次都会返回同一条未回应的信号
    await vi.advanceTimersByTimeAsync(3000);

    expect(calls).toBeGreaterThan(2);
    // 关键：只弹一次
    expect(onSignal).toHaveBeenCalledTimes(1);
    poller.stop();
  });

  it("信号消失时通知 UI 关闭气泡", async () => {
    const onSignal = vi.fn();
    const onClear = vi.fn();
    let phase = 0;
    globalThis.fetch = vi.fn(async () => {
      phase += 1;
      const signals = phase === 1 ? [rawSignal()] : [];
      return new Response(JSON.stringify({ signals }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = pollSignals({ onSignal, onClear }, 1000);
    await vi.advanceTimersByTimeAsync(50);
    expect(onSignal).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1200);
    expect(onClear).toHaveBeenCalled();
    poller.stop();
  });

  it("未配置 bridge 时上报明确原因，而不是当作没有信号", async () => {
    const onError = vi.fn();
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "bridge_not_configured" }), { status: 503 }),
    ) as unknown as typeof fetch;

    const poller = pollSignals({ onSignal: () => {}, onClear: () => {}, onError }, 1000);
    await vi.advanceTimersByTimeAsync(50);

    expect(onError).toHaveBeenCalledWith("bridge_not_configured");
    poller.stop();
  });

  it("stop() 之后不再请求", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      return new Response(JSON.stringify({ signals: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const poller = pollSignals({ onSignal: () => {}, onClear: () => {} }, 1000);
    await vi.advanceTimersByTimeAsync(50);
    const afterStart = calls;
    poller.stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(calls).toBe(afterStart);
  });

  it("bridge 短暂不可达不会杀死轮询", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('fetch failed');
      return new Response(JSON.stringify({ signals: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const onError = vi.fn();
    const poller = pollSignals({ onSignal: () => {}, onClear: () => {}, onError }, 1000);
    await vi.advanceTimersByTimeAsync(50);
    expect(onError).toHaveBeenCalled();

    // 下一轮应该照常发出请求
    await vi.advanceTimersByTimeAsync(1200);
    expect(calls).toBeGreaterThan(1);
    poller.stop();
  });
});

describe("respondSignal", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("只发送 signal_id 与 action_id，不附带其它字段", async () => {
    let captured: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (_url: string, init: RequestInit) => {
      captured = JSON.parse(String(init.body));
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;

    const ok = await respondSignal("sig-1", "dismiss");

    expect(ok).toBe(true);
    expect(captured).toEqual({ signal_id: "sig-1", action_id: "dismiss" });
  });

  it("引擎拒绝时返回 false", async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
    expect(await respondSignal("sig-1", "approve")).toBe(false);
  });
});
