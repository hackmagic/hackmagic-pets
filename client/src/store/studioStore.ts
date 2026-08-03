import { create } from "zustand";

export interface StudioAsset {
  id: string;
  kind: string;
  name: string;
  dataUrl?: string;
  audioUrl?: string;
  meta: Record<string, unknown>;
}

export interface InteractTrigger {
  event: string;
  condition: Record<string, string>;
  behavior: string;
}

export interface InteractCommand {
  name: string;
  keywords: string[];
  action: string;
}

export interface StudioResult {
  model?: StudioAsset;
  skins: StudioAsset[];
  actions: StudioAsset[];
  audio: StudioAsset[];
  interact: { triggers: InteractTrigger[]; commands: InteractCommand[] };
}

interface StudioState {
  open: boolean;
  generating: boolean;
  description: string;
  result: StudioResult;
  setOpen: (v: boolean) => void;
  setDescription: (s: string) => void;
  setGenerating: (v: boolean) => void;
  setResult: (r: StudioResult) => void;
}

export const useStudioStore = create<StudioState>((set) => ({
  open: false,
  generating: false,
  description: "",
  result: { skins: [], actions: [], audio: [], interact: { triggers: [], commands: [] } },
  setOpen: (v) => set({ open: v }),
  setDescription: (s) => set({ description: s }),
  setGenerating: (v) => set({ generating: v }),
  setResult: (r) => set({ result: r }),
}));
