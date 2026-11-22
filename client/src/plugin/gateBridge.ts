/**
 * AgentGate 信号桥接（浏览器半边）。
 *
 * 职责很窄：轮询宿主代理拿待处理信号，去重后交给 UI；用户点击后
 * 把 `{signal_id, action_id}` 回传。**它不执行任何动作** ——
 * 静音通知之类的副作用由用户态适配器负责，引擎只记录决策。
 *
 * 三条契约约束在实现里逐条落实：
 *  1. 同一个 `signal_id` 只呈现一次 —— bridge 每次轮询都会返回未回应的信号，
 *     不做去重会把一条审批变成连环骚扰。
 *  2. `bubble_text` 与 `actions` **原样呈现** —— 文案是策略事实，
 *     改写它等于篡改审计记录。
 *  3. `action_id` 只能来自 `presentation.actions` —— 不允许自行拼造。
 */
import type { BubbleAction } from "../pet/PetScene";

/** 契约允许的三个动作，与上游 ACTION_IDS 保持一致。 */
export const GATE_ACTION_IDS = ["approve", "dismiss", "mute_1h"] as const;
export type GateActionId = (typeof GATE_ACTION_IDS)[number];

/** 契约允许的四种动画提示。 */
export const GATE_ANIMATION_HINTS = ["idle_shift", "stretch", "alert", "thinking"] as const;
export type GateAnimationHint = (typeof GATE_ANIMATION_HINTS)[number];

/** 引擎下发的信号（只取我们用到的字段，其余原样保留）。 */
export interface GateSignal {
  id: string;
  policy_id: string;
  decision: "suggest" | "require_approval" | "suppress";
  presentation: {
    animation_hint: string;
    bubble_text: string;
    actions: BubbleAction[];
  };
  expires_at: string | null;
  created_at: string;
  audit_level: string;
}

/** 轮询处理器 */
export interface GatePollHandlers {
  /** 收到一条此前未呈现过的信号 */
  onSignal: (signal: GateSignal) => void;
  /** 信号消失（已回应 / 过期）：UI 应关闭对应气泡 */
  onClear: () => void;
  /** 轮询失败（bridge 未配置、不可达）；不是致命错误，轮询会继续 */
  onError?: (reason: string) => void;
}

/** 轮询器句柄 */
export interface GatePoller {
  stop: () => void;
  /** 立即拉一次（用于用户手动刷新） */
  refresh: () => Promise<void>;
}

const BASE = "/dsh-pets";
const DEFAULT_INTERVAL_MS = 1000;
const REQUEST_TIMEOUT_MS = 4000;

/**
 * 带超时的 fetch。
 * @param path 同源路径
 * @param init 请求参数
 * @returns 响应
 */
async function request(path: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${BASE}${path}`, {
      ...init,
      signal: controller.signal,
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把上游信号裁剪成我们认识的形状。
 *
 * 不认识的动画提示保留原字符串 —— 由 PetScene 决定降级，
 * 在传输层丢弃会让「引擎加了新 hint，宠物悄悄没反应」变得难以排查。
 * @param raw 上游原始信号
 * @returns 裁剪后的信号，形状不合法时返回 null
 */
export function normalizeSignal(raw: unknown): GateSignal | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== "string" || source.id === "") return null;

  const presentation =
    source.presentation && typeof source.presentation === "object"
      ? (source.presentation as Record<string, unknown>)
      : {};

  const bubbleText = typeof presentation.bubble_text === "string" ? presentation.bubble_text : "";
  if (bubbleText === "") return null;

  const rawActions = Array.isArray(presentation.actions) ? presentation.actions : [];
  const actions: BubbleAction[] = [];
  for (const item of rawActions) {
    if (!item || typeof item !== "object") continue;
    const action = item as Record<string, unknown>;
    const label = typeof action.label === "string" ? action.label : "";
    const actionId = typeof action.action_id === "string" ? action.action_id : "";
    // 只接受契约里的三个动作：自造的动作引擎会拒，但更该在入口就挡掉
    if (label === "" || !(GATE_ACTION_IDS as readonly string[]).includes(actionId)) continue;
    actions.push({ label, actionId });
  }

  return {
    id: source.id,
    policy_id: typeof source.policy_id === "string" ? source.policy_id : "",
    decision:
      source.decision === "suggest" || source.decision === "suppress"
        ? source.decision
        : "require_approval",
    presentation: {
      animation_hint:
        typeof presentation.animation_hint === "string" ? presentation.animation_hint : "idle_shift",
      bubble_text: bubbleText,
      actions,
    },
    expires_at: typeof source.expires_at === "string" ? source.expires_at : null,
    created_at: typeof source.created_at === "string" ? source.created_at : "",
    audit_level: typeof source.audit_level === "string" ? source.audit_level : "summary",
  };
}

/**
 * 开始轮询。
 * @param handlers 回调
 * @param intervalMs 轮询间隔
 * @returns 轮询器句柄
 */
export function pollSignals(
  handlers: GatePollHandlers,
  intervalMs = DEFAULT_INTERVAL_MS,
): GatePoller {
  // 已呈现过的 signal id：这是「同一信号只弹一次」的唯一保证
  const seen = new Set<string>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 当前正在展示的信号 id；消失时通知 UI 关闭气泡 */
  let showing: string | null = null;

  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      const response = await request("/gate/signals.json");

      if (response.status === 503) {
        // 未配置 bridge：明确告知，而不是静默当作「没有信号」
        handlers.onError?.("bridge_not_configured");
        if (showing !== null) {
          showing = null;
          handlers.onClear();
        }
        return;
      }
      if (!response.ok) {
        handlers.onError?.(`HTTP ${response.status}`);
        return;
      }

      const body = (await response.json()) as { signals?: unknown };
      const list = Array.isArray(body.signals) ? body.signals : [];

      const pending: GateSignal[] = [];
      for (const raw of list) {
        const signal = normalizeSignal(raw);
        if (signal) pending.push(signal);
      }

      if (pending.length === 0) {
        // 没有待处理信号 → 说明当前展示的那条已被回应或已过期
        if (showing !== null) {
          showing = null;
          handlers.onClear();
        }
        return;
      }

      // 只呈现第一条未见过的信号：一次弹一条，避免叠气泡
      const fresh = pending.find((signal) => !seen.has(signal.id));
      if (fresh) {
        seen.add(fresh.id);
        showing = fresh.id;
        handlers.onSignal(fresh);
      } else if (showing !== null && !pending.some((s) => s.id === showing)) {
        // 当前展示的已不在待处理列表里（别处回应了 / 过期了）
        showing = null;
        handlers.onClear();
      }
    } catch (error) {
      handlers.onError?.(error instanceof Error ? error.message : String(error));
    } finally {
      if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
    }
  };

  void tick();

  return {
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
    async refresh() {
      if (stopped) return;
      if (timer !== undefined) clearTimeout(timer);
      await tick();
    },
  };
}

/**
 * 回传用户的决定。
 *
 * 只发 `{signal_id, action_id}`：不附带任何能力，也不解释动作含义。
 * 引擎据此记录决策，真正的副作用由拥有该能力的适配器执行。
 * @param signalId 信号 id
 * @param actionId 动作 id
 * @returns 是否被接受
 */
export async function respondSignal(signalId: string, actionId: string): Promise<boolean> {
  const response = await request("/gate/respond.json", {
    method: "POST",
    body: JSON.stringify({ signal_id: signalId, action_id: actionId }),
  });
  return response.ok;
}
