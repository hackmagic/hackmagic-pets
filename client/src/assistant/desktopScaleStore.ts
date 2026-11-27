/**
 * 桌面宠物窗的缩放状态。
 *
 * 单独成文件的原因：它和 `DesktopPet` 组件放在一起时，
 * 该文件同时导出组件与 hook，React Fast Refresh 判定为不兼容，
 * 每次改样式都会整页 reload（日志里的 "useDesktopScale export is incompatible"）。
 * 拆出来之后组件文件只剩默认导出的组件，热更新才能只换组件。
 */
import { create } from "zustand";

interface DesktopScaleState {
  scale: number;
  setScale: (scale: number) => void;
}

export const useDesktopScale = create<DesktopScaleState>((set) => ({
  scale: 1,
  setScale: (scale) => set({ scale }),
}));
