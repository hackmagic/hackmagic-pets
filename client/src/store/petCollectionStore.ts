import { create } from "zustand";

export interface PetEntry {
  id: string;
  name: string;
  emoji: string;
  colors: { body: string; head: string; ear: string; tail: string; accent: string };
  level: number;
  trust: number;
}

interface PetCollectionState {
  open: boolean;
  pets: PetEntry[];
  activeId: string;
  setOpen: (v: boolean) => void;
  addPet: (p: Omit<PetEntry, "id">) => void;
  select: (id: string) => void;
  setActive: (id: string) => void;
}

/**
 * 默认宠物：鲸鱼娘（社区二创形象）。
 *
 * 配色按社区整理的角色描述取：深海蓝发根 → 浅青发尾、钴蓝鳍耳、
 * 深蓝×白女仆装、白围裙、金色点缀。这是默认皮肤，另外三只是可选配色。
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
  },
  {
    id: "pink_cat",
    name: "小粉",
    emoji: "🐱",
    colors: { body: "#ff6b9d", head: "#ff8fb3", ear: "#ff4d79", tail: "#ff4d79", accent: "#1a1a2e" },
    level: 3,
    trust: 55,
  },
  {
    id: "blue_dog",
    name: "小蓝",
    emoji: "🐶",
    colors: { body: "#60a5fa", head: "#93c5fd", ear: "#3b82f6", tail: "#3b82f6", accent: "#1a1a2e" },
    level: 1,
    trust: 10,
  },
  {
    id: "purple_rabbit",
    name: "小紫",
    emoji: "🐰",
    colors: { body: "#a78bfa", head: "#c4b5fd", ear: "#8b5cf6", tail: "#8b5cf6", accent: "#1a1a2e" },
    level: 2,
    trust: 30,
  },
];

export const usePetCollection = create<PetCollectionState>((set) => ({
  open: false,
  pets: DEFAULT_PETS,
  activeId: "whale_girl",
  setOpen: (v) => set({ open: v }),
  addPet: (p) =>
    set((s) => ({
      pets: [...s.pets, { ...p, id: `pet_${Date.now()}` }],
    })),
  select: (id) => set({ activeId: id }),
  setActive: (id) => set({ activeId: id }),
}));
