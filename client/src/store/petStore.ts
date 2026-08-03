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
  // actions
  setPetState: (s: Partial<PetState>) => void;
  setCurrentAction: (a: string | null) => void;
  setTrack: (t: AudioTrack | null) => void;
  setMusicPlaying: (p: boolean) => void;
  setLang: (l: Lang) => void;
  setBindMode: (m: BindMode) => void;
  setQuietMode: (q: boolean) => void;
  setMenuOpen: (o: boolean) => void;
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
  },
  currentAction: null,
  currentTrack: null,
  musicPlaying: false,
  lang: "zh-CN",
  bindMode: "dynamic",
  quietMode: false,
  menuOpen: false,
  setPetState: (s) => set((st) => ({ petState: { ...st.petState, ...s } })),
  setCurrentAction: (a) => set({ currentAction: a }),
  setTrack: (t) => set({ currentTrack: t }),
  setMusicPlaying: (p) => set({ musicPlaying: p }),
  setLang: (l) => set({ lang: l }),
  setBindMode: (m) => set({ bindMode: m }),
  setQuietMode: (q) => set({ quietMode: q }),
  setMenuOpen: (o) => set({ menuOpen: o }),
}));
