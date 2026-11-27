/**
 * 首次引导的状态机（PRD 4.1 / 5.2）。
 *
 * 纯逻辑，不碰 DOM、不发请求 —— 这样可以在 vitest 里直接验证「未选身份不能下一步」
 * 这类规则，而不是靠手点界面确认。
 */

import type { ConsentPurpose, Profile, ProfileMode, PurposeTag, Role, Stage } from "./types";

export type OnboardingStep = "intro" | "role" | "goals" | "consent" | "provider" | "done";

/** 五步流程的固定顺序，界面按它渲染步骤指示器。 */
export const STEP_ORDER: readonly OnboardingStep[] = [
  "intro",
  "role",
  "goals",
  "consent",
  "provider",
  "done",
] as const;

export interface ProfileDraft {
  mode: ProfileMode;
  role: Role | null;
  stage: Stage | null;
  roleDetail: string;
  purposes: PurposeTag[];
  interests: string[];
}

export const EMPTY_DRAFT: ProfileDraft = {
  mode: "balanced",
  role: null,
  stage: null,
  roleDetail: "",
  purposes: [],
  interests: [],
};

/** 校验不通过的原因，用稳定代码表达，由界面翻译。 */
export type DraftIssue = "role_required" | "stage_required" | "purpose_required";

export type StepCheck = { ok: true } | { ok: false; reason: DraftIssue };

export function nextStep(step: OnboardingStep): OnboardingStep {
  const index = STEP_ORDER.indexOf(step);
  return STEP_ORDER[Math.min(index + 1, STEP_ORDER.length - 1)];
}

export function prevStep(step: OnboardingStep): OnboardingStep {
  const index = STEP_ORDER.indexOf(step);
  return STEP_ORDER[Math.max(index - 1, 0)];
}

/** 某一步能否前进。 */
export function validateStep(step: OnboardingStep, draft: ProfileDraft): StepCheck {
  switch (step) {
    case "role": {
      if (!draft.role) return { ok: false, reason: "role_required" };
      // 学生必须选学段：兜底策略依赖它（PRD 9.5）
      if (draft.role === "student" && !draft.stage) {
        return { ok: false, reason: "stage_required" };
      }
      return { ok: true };
    }
    case "goals": {
      if (draft.purposes.length === 0) return { ok: false, reason: "purpose_required" };
      return { ok: true };
    }
    // 授权与模型配置都是「可以跳过」的步骤：不选等于不采集 / 不配置。
    case "intro":
    case "consent":
    case "provider":
    case "done":
      return { ok: true };
  }
}

/**
 * 是否触发 K12 兜底（PRD 9.5）。
 *
 * 学生 + 小学/初中：默认关闭历史与活动采集、关闭消费类推荐。
 * 这里只判断「是否适用」，开关默认值由 `defaultConsentChoices` 决定。
 */
export function k12GuardActive(draft: ProfileDraft): boolean {
  return draft.role === "student" && (draft.stage === "primary" || draft.stage === "middle");
}

/** 授权步骤的默认勾选：K12 只保留软件清单（最小必要）。 */
export function defaultConsentChoices(draft: ProfileDraft): Record<ConsentPurpose, boolean> {
  const k12 = k12GuardActive(draft);
  return {
    software: true,
    browser: !k12,
    activity: !k12,
    recent_files: !k12,
  };
}

/** 草稿 → 可提交的 Profile。 */
export function toProfile(
  draft: ProfileDraft,
  options: { locale: string; timezone: string; version?: number; updatedAt?: string },
): Profile {
  const roleDetail = draft.roleDetail.trim();
  return {
    mode: draft.mode,
    role: draft.role,
    stage: draft.role === "student" ? draft.stage : null,
    role_detail: roleDetail.length > 0 ? roleDetail : null,
    purposes: [...draft.purposes],
    interests: draft.interests.map((tag) => tag.trim()).filter((tag) => tag.length > 0),
    locale: options.locale,
    timezone: options.timezone,
    version: options.version ?? 0,
    updated_at: options.updatedAt ?? new Date().toISOString(),
  };
}

/** Profile → 草稿（再次编辑时回填）。 */
export function fromProfile(profile: Profile): ProfileDraft {
  return {
    mode: profile.mode,
    role: profile.role,
    stage: profile.stage,
    roleDetail: profile.role_detail ?? "",
    purposes: profile.purposes.filter(isPurposeTag),
    interests: [...profile.interests],
  };
}

function isPurposeTag(value: string): value is PurposeTag {
  return value === "study" || value === "work" || value === "life" || value === "entertainment";
}

/** 选择「学生」但没有学段时，界面用这个默认值提示，而不是留空。 */
export function stageOptions(role: Role | null): readonly Stage[] {
  if (role !== "student") return [];
  return ["primary", "middle", "high", "college"] as const;
}
