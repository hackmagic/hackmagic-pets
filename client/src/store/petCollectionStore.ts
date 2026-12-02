import { create } from "zustand";

export interface PetEntry {
  id: string;
  name: string;
  emoji: string;
  colors: { body: string; head: string; ear: string; tail: string; accent: string };
  level: number;
  trust: number;
  interactions: number;
}

export interface PetGrowth {
  level: number;
  trust: number;
  interactions: number;
}

interface PetCollectionState {
  open: boolean;
  pets: PetEntry[];
  activeId: string;
  setOpen: (v: boolean) => void;
  addPet: (p: Omit<PetEntry, "id">) => void;
  select: (id: string) => void;
  setActive: (id: string) => void;
  /** 行为系统产生成长变化时回写（持久化到 localStorage） */
  updateGrowth: (id: string, growth: PetGrowth) => void;
}

const STORAGE_KEY = "hackmagic-pet-growth-v1";

/** 只保存成长字段，配色/名称仍由代码定义，避免旧存档锁死形象 */
function loadGrowth(): Record<string, PetGrowth> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, PetGrowth> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const g = value as Partial<PetGrowth>;
      if (typeof g.trust !== "number" || !Number.isFinite(g.trust)) continue;
      out[id] = {
        trust: Math.max(0, Math.min(100, g.trust)),
        level: typeof g.level === "number" ? Math.max(1, Math.floor(g.level)) : 1,
        interactions:
          typeof g.interactions === "number" && Number.isFinite(g.interactions)
            ? Math.max(0, Math.floor(g.interactions))
            : 0,
      };
    }
    return out;
  } catch {
    // 存储被禁用或内容损坏时静默降级为全新成长数据
    return {};
  }
}

function saveGrowth(pets: PetEntry[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    const data: Record<string, PetGrowth> = {};
    for (const p of pets) {
      data[p.id] = { level: p.level, trust: p.trust, interactions: p.interactions };
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // 配额超限/隐私模式下不阻断功能
  }
}

/**
 * 默认宠物：鲸鱼娘（社区二创形象）。
 *
 * 配色按社区整理的角色描述取：深海蓝发根 → 浅青发尾、钴蓝鳍耳、
 * 深蓝×白女仆装、白围裙、金色点缀。这是默认皮肤，另外三只是可选配色。
 *
 * **成长数据不再硬编码**：所有宠物从 Lv.1 / 信任 0 起步，
 * 真实成长由 `PetBehavior` 产生并回写（见 `updateGrowth`）。
 */
const DEFAULT_PETS: PetEntry[] = [
  {
    id: "whale_girl",
    name: "鲸鱼娘",
    emoji: "🐳",
    colors: {
      body: "#1b3a6b",
      head: "#14294d",
      ear: "#2563eb",
      tail: "#1e40af",
      accent: "#0b1220",
    },
    level: 1,
    trust: 0,
    interactions: 0,
  },
  {
    id: "pink_cat",
    name: "小粉",
    emoji: "🐱",
    colors: { body: "#ff6b9d", head: "#ff8fb3", ear: "#ff4d79", tail: "#ff4d79", accent: "#1a1a2e" },
    level: 1,
    trust: 0,
    interactions: 0,
  },
  {
    id: "blue_dog",
    name: "小蓝",
    emoji: "🐶",
    colors: { body: "#60a5fa", head: "#93c5fd", ear: "#3b82f6", tail: "#3b82f6", accent: "#1a1a2e" },
    level: 1,
    trust: 0,
    interactions: 0,
  },
  {
    id: "purple_rabbit",
    name: "小紫",
    emoji: "🐰",
    colors: { body: "#a78bfa", head: "#c4b5fd", ear: "#8b5cf6", tail: "#8b5cf6", accent: "#1a1a2e" },
    level: 1,
    trust: 0,
    interactions: 0,
  },
];

/** 启动时把已保存的成长进度合并进默认宠物列表 */
function initialPets(): PetEntry[] {
  const saved = loadGrowth();
  return DEFAULT_PETS.map((p) => (saved[p.id] ? { ...p, ...saved[p.id] } : { ...p }));
}

export const usePetCollection = create<PetCollectionState>((set) => ({
  open: false,
  pets: initialPets(),
  activeId: "whale_girl",
  setOpen: (v) => set({ open: v }),
  addPet: (p) =>
    set((s) => {
      const pets = [...s.pets, { ...p, id: `pet_${Date.now()}` }];
      saveGrowth(pets);
      return { pets };
    }),
  select: (id) => set({ activeId: id }),
  setActive: (id) => set({ activeId: id }),
  updateGrowth: (id, growth) =>
    set((s) => {
      const idx = s.pets.findIndex((p) => p.id === id);
      if (idx < 0) return s;
      const current = s.pets[idx];
      if (
        current.level === growth.level &&
        current.trust === growth.trust &&
        current.interactions === growth.interactions
      ) {
        return s;
      }
      const pets = [...s.pets];
      pets[idx] = { ...current, ...growth };
      saveGrowth(pets);
      return { pets };
    }),
}));

/** 供非 React 代码（PetScene）读取当前宠物的成长进度 */
export function getPetGrowth(id: string): PetGrowth | undefined {
  const p = usePetCollection.getState().pets.find((pet) => pet.id === id);
  return p ? { level: p.level, trust: p.trust, interactions: p.interactions } : undefined;
}
