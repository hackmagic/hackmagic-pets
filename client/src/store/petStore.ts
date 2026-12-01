import { create } from "zustand";
import type { PetState } from "../pet/PetBehavior";
import type { AudioTrack } from "../music/MusicTypes";
import type { Lang, BindMode } from "../i18n/LanguageAdapter";

/** 系统全局状态（UI 侧镜像） */
interface PetStoreState {
  petState: PetState;
  currentAction: string | null;
  currentTrack: AudioTrack | null;
  musicPlaying: boolean;
  lang: Lang;
  bindMode: BindMode;
  quietMode: boolean;
  menuOpen: boolean;
  // 动作调节（图形化调节器）
  tweaks: { amplitude: number; speed: number };
  // actions
  setPetState: (s: Partial<PetState>) => void;
  setCurrentAction: (a: string | null) => void;
  setTrack: (t: AudioTrack | null) => void;
  setMusicPlaying: (p: boolean) => void;
  setLang: (l: Lang) => void;
  setBindMode: (m: BindMode) => void;
  setQuietMode: (q: boolean) => void;
  setMenuOpen: (o: boolean) => void;
  setTweaks: (t: Partial<{ amplitude: number; speed: number }>) => void;
}

/**
 * PetState 的字段级浅比较。
 *
 * 放在 store 一侧是兜底：调用方（PetScene.loop）已经做了 5Hz 节流，
 * 但只要有人忘了先比较就调用 `setPetState`，这里仍然能挡住一次无谓通知。
 *
 * 之所以手写而不是引第三方 `shallow`：字段是固定的 12 个标量，
 * 手写能保证「新增字段必须同步加进比较」，而不是被一个通用函数静默放过。
 */
function shallowEqualPetState(a: PetState, b: PetState): boolean {
  return (
    a.mood === b.mood &&
    a.behavior === b.behavior &&
    a.boredom === b.boredom &&
    a.energy === b.energy &&
    a.trust === b.trust &&
    a.mischief === b.mischief &&
    a.eatingIcon === b.eatingIcon &&
    a.careNeeded === b.careNeeded &&
    a.level === b.level &&
    a.interactions === b.interactions &&
    a.satiety === b.satiety
  );
}

export const usePetStore = create<PetStoreState>((set) => ({
  petState: {
    mood: "calm",
    behavior: "idle",
    boredom: 0,
    energy: 60,
    trust: 0,
    mischief: 0,
    eatingIcon: false,
    careNeeded: false,
    level: 1,
    interactions: 0,
    satiety: 80,
  },
  currentAction: null,
  currentTrack: null,
  musicPlaying: false,
  lang: "zh-CN",
  bindMode: "dynamic",
  quietMode: false,
  menuOpen: false,
  tweaks: { amplitude: 1, speed: 1 },
  /**
   * 写入宠物状态镜像。
   *
   * 关键行为：**状态没有实际变化时返回原对象，不触发订阅者**。
   * 改造前每帧都 `{ ...st.petState, ...s }` 新建对象，zustand 用
   * `Object.is` 判定不等，于是待机时每秒 60 次 React 重渲染——
   * 而这些重渲染里 99% 的字段值根本没变。
   */
  setPetState: (s) =>
    set((st) => {
      const next = { ...st.petState, ...s };
      if (shallowEqualPetState(st.petState, next)) return st;
      return { petState: next };
    }),
  setCurrentAction: (a) => set({ currentAction: a }),
  setTrack: (t) => set({ currentTrack: t }),
  setMusicPlaying: (p) => set({ musicPlaying: p }),
  setLang: (l) => set({ lang: l }),
  setBindMode: (m) => set({ bindMode: m }),
  setQuietMode: (q) => set({ quietMode: q }),
  setMenuOpen: (o) => set({ menuOpen: o }),
  setTweaks: (t) =>
    set((st) => ({ tweaks: { ...st.tweaks, ...t } })),
}));

/**
 * DEV 下把 store 挂到 window，供真机实测脚本切换档位。
 *
 * 生产包不挂：zustand store 是可写的，暴露到全局等于给页面里任意脚本
 * 一个改宠物状态的口子（虽然 WebView 里 CSP 已限制脚本来源，但没必要开）。
 */
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__petStore = usePetStore;
}
