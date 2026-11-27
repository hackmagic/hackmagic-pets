/**
 * 管家面板的 UI 状态。
 *
 * 只放「打开/步骤/加载结果」这类状态，表单草稿留在面板组件内部 —— 草稿跟着
 * 输入框走，塞进全局 store 只会让每次按键都触发全局重渲染。
 */

import { create } from "zustand";
import * as api from "./api";
import type { OnboardingStep } from "./onboarding";
import { STEP_ORDER } from "./onboarding";
import type {
  AssistErrorShape,
  ConsentGrant,
  ConsentList,
  ConsentPurpose,
  PlatformInfo,
  Profile,
  PurgeReport,
  Recommendation,
  RecommendAction,
} from "./types";

export type AssistantStep = OnboardingStep;

interface AssistantState {
  open: boolean;
  /** 报告面板独立于引导面板：两者互斥，谁打开谁接管 overlay */
  reportOpen: boolean;
  step: AssistantStep;
  /** 首次加载是否完成，用于面板显示骨架而不是空表单。 */
  ready: boolean;
  busy: boolean;
  error: AssistErrorShape | null;
  profile: Profile | null;
  consents: ConsentGrant[];
  noticeVersion: number;
  platform: PlatformInfo | null;
  lastPurge: PurgeReport | null;
  recommendations: Recommendation[];
  recommendLimitations: string[];
  recommendLoading: boolean;
  catalogVersion: string;

  openPanel: (step?: AssistantStep) => void;
  openReport: () => void;
  closeReport: () => void;
  closePanel: () => void;
  setStep: (step: AssistantStep) => void;
  setError: (error: AssistErrorShape | null) => void;
  refresh: () => Promise<void>;
  persistProfile: (profile: Profile) => Promise<Profile | null>;
  grant: (purpose: ConsentPurpose, scope?: Record<string, unknown>) => Promise<boolean>;
  revoke: (purpose: ConsentPurpose) => Promise<boolean>;
  purge: () => Promise<PurgeReport | null>;
  /** 拉取推荐；已安装清单与书签域名可传，用于「未安装/未收藏」判断。 */
  loadRecommendations: (input?: {
    installed?: string[];
    bookmarkedDomains?: string[];
  }) => Promise<Recommendation[]>;
  /** 采纳 / 忽略 / 已安装。 */
  actOnRecommendation: (id: string, status: RecommendAction) => Promise<boolean>;
  /** 用已授权来源（软件清单 + 书签域名）补齐「已安装 / 已收藏」判断；失败不影响推荐。 */
  gatherRecommendSignals: () => Promise<{ installed: string[]; bookmarkedDomains: string[] }>;
  /** 首次进入时判断该从哪一步开始：已填过档案就直接看管理页。 */
  initialStep: () => AssistantStep;
}

function toError(err: unknown): AssistErrorShape {
  if (api.isAssistError(err)) return { code: err.code, message: err.message, hint: err.hint };
  return {
    code: "ASSIST_INTERNAL",
    message: err instanceof Error ? err.message : String(err),
    hint: "",
  };
}

export const useAssistantStore = create<AssistantState>((set, get) => ({
  open: false,
  reportOpen: false,
  step: "intro",
  ready: false,
  busy: false,
  error: null,
  profile: null,
  consents: [],
  noticeVersion: 0,
  platform: null,
  lastPurge: null,
  recommendations: [],
  recommendLimitations: [],
  recommendLoading: false,
  catalogVersion: "",

  openPanel: (step) => {
    const target = step ?? get().initialStep();
    set({ open: true, reportOpen: false, step: target, error: null });
    void get().refresh();
  },

  closePanel: () => set({ open: false, error: null }),

  openReport: () => set({ reportOpen: true, open: false, error: null }),
  closeReport: () => set({ reportOpen: false, error: null }),

  setStep: (step) => set({ step, error: null }),

  setError: (error) => set({ error }),

  refresh: async () => {
    // 浏览器里跑（没有 Tauri 桥）时不要反复弹错，只标记未就绪。
    if (!api.isTauriAvailable()) {
      set({ ready: true, busy: false });
      return;
    }
    set({ busy: true });
    try {
      const [profile, consentList, platform] = await Promise.all([
        api.getProfile(),
        api.listConsents(),
        api.platformInfo(),
      ]);
      set({
        profile,
        consents: (consentList as ConsentList).consents,
        noticeVersion: (consentList as ConsentList).notice_version,
        platform,
        ready: true,
        busy: false,
        error: null,
      });
    } catch (err) {
      set({ busy: false, ready: true, error: toError(err) });
    }
  },

  persistProfile: async (profile) => {
    set({ busy: true, error: null });
    try {
      const saved = await api.saveProfile(profile);
      set({ profile: saved, busy: false });
      return saved;
    } catch (err) {
      set({ busy: false, error: toError(err) });
      return null;
    }
  },

  grant: async (purpose, scope) => {
    set({ busy: true, error: null });
    try {
      await api.grantConsent(purpose, scope);
      const refreshed = await api.listConsents();
      set({ consents: refreshed.consents, noticeVersion: refreshed.notice_version, busy: false });
      return true;
    } catch (err) {
      set({ busy: false, error: toError(err) });
      return false;
    }
  },

  revoke: async (purpose) => {
    set({ busy: true, error: null });
    try {
      await api.revokeConsent(purpose);
      const refreshed = await api.listConsents();
      set({ consents: refreshed.consents, noticeVersion: refreshed.notice_version, busy: false });
      return true;
    } catch (err) {
      set({ busy: false, error: toError(err) });
      return false;
    }
  },

  purge: async () => {
    set({ busy: true, error: null });
    try {
      const report = await api.purgeAll();
      set({
        lastPurge: report,
        profile: null,
        consents: [],
        busy: false,
        step: "intro",
      });
      return report;
    } catch (err) {
      set({ busy: false, error: toError(err) });
      return null;
    }
  },

  initialStep: () => (get().profile ? "done" : STEP_ORDER[0]),

  gatherRecommendSignals: async () => {
    const installed: string[] = [];
    const bookmarkedDomains: string[] = [];
    try {
      const software = await api.collectSoftware();
      for (const item of software.items) if (item.name) installed.push(item.name);
    } catch {
      // 未授权或平台不支持：保持「未判断」，不阻断推荐。
    }
    try {
      const browsers = await api.collectBrowsers({
        windowDays: 30,
        includeHistory: false,
        includeBookmarks: true,
      });
      for (const profile of browsers.browsers) {
        for (const domain of profile.bookmarks?.top_domains ?? []) {
          if (domain.domain) bookmarkedDomains.push(domain.domain);
        }
      }
    } catch {
      // 同上。
    }
    return { installed, bookmarkedDomains };
  },

  loadRecommendations: async (input) => {
    set({ recommendLoading: true, error: null });
    try {
      const res = await api.recommend({
        limit: 6,
        installed: input?.installed,
        bookmarkedDomains: input?.bookmarkedDomains,
      });
      set({
        recommendations: res.items,
        recommendLimitations: res.limitations,
        catalogVersion: res.catalog_version,
        recommendLoading: false,
      });
      return res.items;
    } catch (err) {
      set({ recommendLoading: false, error: toError(err) });
      return [];
    }
  },

  actOnRecommendation: async (id, status) => {
    try {
      await api.recommendAct(id, status);
      set((state) => ({
        recommendations:
          status === "dismissed"
            ? state.recommendations.filter((rec) => rec.id !== id)
            : state.recommendations.map((rec) =>
                rec.id === id ? { ...rec, status } : rec,
              ),
      }));
      // 忽略一条后补一条，别让列表越用越短。
      if (status === "dismissed") void get().loadRecommendations();
      return true;
    } catch (err) {
      set({ error: toError(err) });
      return false;
    }
  },
}));
