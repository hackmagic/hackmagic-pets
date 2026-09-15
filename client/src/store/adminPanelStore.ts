import { create } from "zustand";
import { api } from "../api/client";

interface AdminPanelState {
  open: boolean;
  /** 当前登录用户是否为管理员（决定 header 是否显示管理入口） */
  isAdmin: boolean;
  setOpen: (v: boolean) => void;
  setIsAdmin: (v: boolean) => void;
}

export const useAdminPanelStore = create<AdminPanelState>((set) => ({
  open: false,
  isAdmin: api.user?.role === "admin",
  setOpen: (v) => set({ open: v }),
  setIsAdmin: (v) => set({ isAdmin: v }),
}));
