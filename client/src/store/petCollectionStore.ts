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

const DEFAULT_PETS: PetEntry[] = [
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
  activeId: "pink_cat",
  setOpen: (v) => set({ open: v }),
  addPet: (p) =>
    set((s) => ({
      pets: [...s.pets, { ...p, id: `pet_${Date.now()}` }],
    })),
  select: (id) => set({ activeId: id }),
  setActive: (id) => set({ activeId: id }),
}));
