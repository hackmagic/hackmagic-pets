import { create } from "zustand";

interface StorePanelState {
  open: boolean;
  setOpen: (v: boolean) => void;
}

export const useStorePanelStore = create<StorePanelState>((set) => ({
  open: false,
  setOpen: (v) => set({ open: v }),
}));
