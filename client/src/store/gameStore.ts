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
/** 游玩模式：玩家操作 or 宠物自主游玩 */
export type GameMode = "player" | "auto";

interface GameStoreState {
  /** 是否在游戏中 */
  inGame: boolean;
  /** 当前玩法 id */
  gameId: string | null;
  /** 当前游玩模式（L2：自主游玩） */
  mode: GameMode;
  /** 自主决策形态（seek/flee/rest/stuck/idle）；玩家模式为 null */
  agentMode: string | null;
  /** 设置游玩模式 */
  setMode: (mode: GameMode) => void;
  /** 当前分数 */
  score: number;
  /** 当前生命数 */
  lives: number;
  /** 当前关卡 */
  level: number;
  /** 本关历史最高分（L4：本地缓存 + 服务端合并） */
  bestScore: number;
  /** 本关累计游玩次数（含自主游玩） */
  plays: number;
  /** 剩余时间（秒）；-1 表示无限制 */
  timeLeft: number;
  /** 玩法状态 */
  status: "playing" | "won" | "lost" | "paused";
  /** actions */
  setGameState: (s: Partial<Omit<GameStoreState, "setGameState" | "setMode">>) => void;
  /** 退出游戏时清空 */
  clearGameState: () => void;
}

export const useGameStore = create<GameStoreState>((set) => ({
  inGame: false,
  gameId: null,
  mode: "player",
  agentMode: null,
  score: 0,
  lives: 0,
  level: 1,
  bestScore: 0,
  plays: 0,
  timeLeft: 0,
  status: "playing",
  setMode: (mode) => set({ mode }),
  setGameState: (s) => set(s),
  clearGameState: () =>
    set({
      inGame: false,
      gameId: null,
      // 模式选择是用户偏好，退出游戏不重置（下次进入沿用上次选择）
      score: 0,
      lives: 0,
      level: 1,
      // 最高分/次数是历史数据，退出游戏不清零（下次进入重新读取）
      timeLeft: 0,
      status: "playing",
      agentMode: null,
    }),
}));
