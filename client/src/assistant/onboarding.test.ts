import { describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  defaultConsentChoices,
  fromProfile,
  k12GuardActive,
  nextStep,
  prevStep,
  toProfile,
  validateStep,
  type ProfileDraft,
} from "./onboarding";

function draft(overrides: Partial<ProfileDraft> = {}): ProfileDraft {
  return {
    ...EMPTY_DRAFT,
    purposes: [...EMPTY_DRAFT.purposes],
    interests: [...EMPTY_DRAFT.interests],
    ...overrides,
  };
}

describe("validateStep", () => {
  it("没选身份就不能进下一步", () => {
    expect(validateStep("role", draft())).toEqual({ ok: false, reason: "role_required" });
  });

  it("学生缺学段被拦住", () => {
    expect(validateStep("role", draft({ role: "student", stage: null }))).toEqual({
      ok: false,
      reason: "stage_required",
    });
  });

  it("学生选了学段即可通过", () => {
    expect(validateStep("role", draft({ role: "student", stage: "college" }))).toEqual({ ok: true });
  });

  it("非学生不需要学段", () => {
    expect(validateStep("role", draft({ role: "worker", stage: null }))).toEqual({ ok: true });
  });

  it("用途一个都没选不能过", () => {
    expect(validateStep("goals", draft({ purposes: [] }))).toEqual({
      ok: false,
      reason: "purpose_required",
    });
  });

  it("授权与模型配置允许跳过", () => {
    expect(validateStep("consent", draft())).toEqual({ ok: true });
    expect(validateStep("provider", draft())).toEqual({ ok: true });
  });
});

describe("K12 兜底", () => {
  it("小学与初中触发", () => {
    expect(k12GuardActive(draft({ role: "student", stage: "primary" }))).toBe(true);
    expect(k12GuardActive(draft({ role: "student", stage: "middle" }))).toBe(true);
  });

  it("高中、大学与其他身份不触发", () => {
    expect(k12GuardActive(draft({ role: "student", stage: "high" }))).toBe(false);
    expect(k12GuardActive(draft({ role: "student", stage: "college" }))).toBe(false);
    expect(k12GuardActive(draft({ role: "worker" }))).toBe(false);
  });

  it("兜底时默认只留软件清单", () => {
    expect(defaultConsentChoices(draft({ role: "student", stage: "middle" }))).toEqual({
      software: true,
      browser: false,
      activity: false,
      recent_files: false,
    });
  });

  it("非兜底时四项默认全开", () => {
    expect(defaultConsentChoices(draft({ role: "worker" }))).toEqual({
      software: true,
      browser: true,
      activity: true,
      recent_files: true,
    });
  });
});

describe("toProfile / fromProfile", () => {
  it("学生带上学段，非学生清空学段", () => {
    const student = toProfile(draft({ role: "student", stage: "high", purposes: ["study"] }), {
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    expect(student.stage).toBe("high");
    expect(student.purposes).toEqual(["study"]);
    expect(student.version).toBe(0);
    expect(student.updated_at).toBe("2026-01-01T00:00:00Z");

    const worker = toProfile(draft({ role: "worker", stage: "high" }), {
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
    });
    expect(worker.stage).toBeNull();
  });

  it("空白输入落成 null / 空数组，不写脏值", () => {
    const profile = toProfile(
      draft({
        role: "worker",
        roleDetail: "   ",
        purposes: ["work"],
        interests: ["  ", "rust", ""],
      }),
      { locale: "en-US", timezone: "UTC" },
    );
    expect(profile.role_detail).toBeNull();
    expect(profile.interests).toEqual(["rust"]);
  });

  it("回填后与原档案一致", () => {
    const profile = toProfile(
      draft({
        role: "freelancer",
        stage: null,
        roleDetail: "独立开发者",
        purposes: ["work", "life"],
        interests: ["design"],
      }),
      { locale: "zh-CN", timezone: "Asia/Shanghai" },
    );
    expect(fromProfile(profile)).toEqual({
      mode: profile.mode,
      role: "freelancer",
      stage: null,
      roleDetail: "独立开发者",
      purposes: ["work", "life"],
      interests: ["design"],
    });
  });
});

describe("步骤前进与后退", () => {
  it("两端不越界", () => {
    expect(prevStep("intro")).toBe("intro");
    expect(nextStep("done")).toBe("done");
  });

  it("按 6 步顺序走", () => {
    expect(nextStep("intro")).toBe("role");
    expect(nextStep("consent")).toBe("provider");
    expect(prevStep("done")).toBe("provider");
  });
});
