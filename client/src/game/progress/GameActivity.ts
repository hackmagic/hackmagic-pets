/**
 * 游戏时长 → 习惯挖掘（L4）。
 *
 * 只在 Tauri 桌面端生效：把本局时长写进 `activity_minutes`（app = "pet-game"），
 * 使用报告与习惯挖掘即可聚合出「每天玩多久」。浏览器预览下静默跳过。
 *
 * 失败一律吞掉：习惯数据是**附加价值**，不能因为它让结算流程报错。
 */

import { invoke } from "@tauri-apps/api/core";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * 上报一局游玩时长。
 *
 * @returns 是否真的写入（未授权采集 / 浏览器环境 / 调用失败均为 false）
 */
export async function recordGamePlay(seconds: number): Promise<boolean> {
  if (!isTauri()) return false;
  const secs = Math.floor(seconds);
  if (!Number.isFinite(secs) || secs <= 0) return false;
  try {
    return await invoke<boolean>("assistant_record_game_play", { seconds: secs });
  } catch {
    return false;
  }
}
