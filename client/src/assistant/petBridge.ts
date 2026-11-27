/**
 * 生活管家 → 宠物气泡的桥接。
 *
 * 两个职责分离：
 * 1. `bubbleFor` 把事件翻译成气泡规格（纯函数，好测）。
 * 2. `PetNudgeGate` 决定「现在能不能打扰用户」——宠物天天冒泡会让人关掉它，
 *    所以除了「去授权」这种用户主动需要的事件，其余一律限流。
 */

import { tAssistant } from "./i18n";

export type PetEventKind =
  | "consent_needed"
  | "collect_done"
  | "collect_unsupported"
  | "profile_saved"
  | "error";

export interface PetEvent {
  kind: PetEventKind;
  /** 可选附加上下文，目前只用于调试，不进入气泡文案。 */
  detail?: string;
}

export interface BubbleActionSpec {
  label: string;
  actionId: string;
}

export interface PetBubbleSpec {
  text: string;
  /** 只有需要用户操作的气泡才拦截点击，其余自动消失。 */
  interactive: boolean;
  actions?: BubbleActionSpec[];
  durationMs?: number;
}

/** 气泡里按钮的 actionId，App 侧据此打开管家面板。 */
export const CONSENT_ACTION_ID = "assistant.consent.open";

export function bubbleFor(event: PetEvent, lang: string | null | undefined): PetBubbleSpec {
  switch (event.kind) {
    case "consent_needed":
      return {
        text: tAssistant(lang, "pet.consent_needed"),
        interactive: true,
        actions: [
          { label: tAssistant(lang, "bubble.action.open_consent"), actionId: CONSENT_ACTION_ID },
        ],
      };
    case "collect_done":
      return { text: tAssistant(lang, "pet.collect_done"), interactive: false, durationMs: 6000 };
    case "collect_unsupported":
      return {
        text: tAssistant(lang, "pet.collect_unsupported"),
        interactive: false,
        durationMs: 5000,
      };
    case "profile_saved":
      return { text: tAssistant(lang, "pet.profile_saved"), interactive: false, durationMs: 4000 };
    case "error":
    default:
      return { text: tAssistant(lang, "pet.error"), interactive: false, durationMs: 6000 };
  }
}

export interface NudgePolicy {
  /** 同一类提示的最小间隔。 */
  cooldownMs: number;
  /** 一小时内最多出现几次。 */
  maxPerHour: number;
}

const HOUR_MS = 60 * 60 * 1000;

/** 默认策略：越不重要的提示越少出现。 */
export const DEFAULT_NUDGE_POLICIES: Record<
  Exclude<PetEventKind, "consent_needed">,
  NudgePolicy
> = {
  collect_done: { cooldownMs: 10 * 60 * 1000, maxPerHour: 3 },
  collect_unsupported: { cooldownMs: 30 * 60 * 1000, maxPerHour: 1 },
  profile_saved: { cooldownMs: 2 * 60 * 1000, maxPerHour: 3 },
  error: { cooldownMs: 5 * 60 * 1000, maxPerHour: 2 },
};

export interface NudgeOptions {
  quietMode?: boolean;
  now?: number;
}

/**
 * 提示节流器。
 *
 * 规则：
 * - `consent_needed` 永远放行（它只在用户没有授权、且我们确实需要数据时出现）。
 * - 勿扰模式下除 `consent_needed` 一律不放行。
 * - 其余按 `DEFAULT_NUDGE_POLICIES` 冷却 + 每小时上限。
 */
export class PetNudgeGate {
  private readonly policies: Record<Exclude<PetEventKind, "consent_needed">, NudgePolicy>;
  private readonly history = new Map<PetEventKind, number[]>();

  constructor(
    overrides?: Partial<Record<Exclude<PetEventKind, "consent_needed">, NudgePolicy>>,
  ) {
    this.policies = { ...DEFAULT_NUDGE_POLICIES, ...(overrides ?? {}) };
  }

  /** 只判断、不记账，方便 UI 先预览。 */
  allow(kind: PetEventKind, options: NudgeOptions = {}): boolean {
    if (kind === "consent_needed") return true;
    if (options.quietMode) return false;

    const policy = this.policies[kind];
    if (!policy) return false;

    const now = options.now ?? Date.now();
    const stamps = (this.history.get(kind) ?? []).filter((t) => now - t < HOUR_MS);
    if (stamps.length >= policy.maxPerHour) return false;

    const last = stamps[stamps.length - 1];
    if (last !== undefined && now - last < policy.cooldownMs) return false;

    return true;
  }

  /** 记录一次已显示的提示。 */
  mark(kind: PetEventKind, now: number = Date.now()): void {
    if (kind === "consent_needed") return;
    const stamps = (this.history.get(kind) ?? []).filter((t) => now - t < HOUR_MS);
    stamps.push(now);
    this.history.set(kind, stamps);
  }

  /** 判断通过则记账并返回 true；调用方只在 true 时显示气泡。 */
  tryShow(kind: PetEventKind, options: NudgeOptions = {}): boolean {
    if (!this.allow(kind, options)) return false;
    this.mark(kind, options.now ?? Date.now());
    return true;
  }

  /** 撤回全部授权或测试之间需要重置。 */
  reset(): void {
    this.history.clear();
  }
}
