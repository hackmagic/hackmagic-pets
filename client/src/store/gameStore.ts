import { create } from "zustand";

/**
 * 游戏状态 store（UI 侧镜像）。
 *
 * 为什么单独一个 store 而不是塞进 `petStore`：
 * 桌宠状态（mood/energy/trust…）是**高频**推送的（5Hz），
 * 游戏状态是**低频**的（进出游戏、分数变化）。
 * 混在一起会让订阅游戏状态的组件被桌宠的高频更新带着重渲染。
 *
 * 真实状态源在 `GameHost` 里（由 `PetScene` 持有），
 * 这里只是把关键字段镜像出来给 React 组件读——
 * 与 `petStore.petState` 的做法一致。
 */
interface GameStoreState {
  /** 是否在游戏中 */
  inGame: boolean;
  /** 当前玩法 id */
  gameId: string | null;
  /** 当前分数 */
  score: number;
  /** 当前生命数 */
  lives: number;
  /** 当前关卡 */
  level: number;
  /** 剩余时间（秒）；-1 表示无限制 */
  timeLeft: number;
  /** 玩法状态 */
  status: "playing" | "won" | "lost" | "paused";
  /** actions */
  setGameState: (s: Partial<Omit<GameStoreState, "setGameState">>) => void;
  /** 退出游戏时清空 */
  clearGameState: () => void;
}

export const useGameStore = create<GameStoreState>((set) => ({
  inGame: false,
  gameId: null,
  score: 0,
  lives: 0,
  level: 1,
  timeLeft: 0,
  status: "playing",
  setGameState: (s) => set(s),
  clearGameState: () =>
    set({
      inGame: false,
      gameId: null,
      score: 0,
      lives: 0,
      level: 1,
      timeLeft: 0,
      status: "playing",
    }),
}));
