/**
 * 游戏进度同步（L4）。
 *
 * 职责：把「本局结果」同时写进**本地缓存**与**服务端**，并保证两者可用性互补。
 *
 * 三条设计约束（改之前请先读完）：
 *
 * 1. **本地优先，登录才同步**：未登录 / 离线 / 服务端不可用都必须能继续玩。
 *    进度先落 localStorage，再 best-effort 上传；上传失败进待补队列。
 * 2. **只同步汇总**：一局一条记录（胜负/得分/时长/模式），不传逐帧事件
 *    （PRD §6.2 的体积约束）。
 * 3. **合并不做加法**：本地与多端进度合并时取 `max` 而不是相加——
 *    本地记录里已经包含已上传的局数，相加会把同一局算两遍。
 */

import { api, type GameProgress, type GameRecordInput } from "../../api/client";

const STORAGE_KEY = "hackmagic_game_progress_v1";
const PENDING_KEY = "hackmagic_game_pending_v1";
/** 待补队列上限：极端离线也不让 localStorage 无限增长 */
const MAX_PENDING = 50;

/** 本地缓存的进度条目（字段名用 camelCase，与 UI 一致） */
export interface LocalProgress {
  bestScore: number;
  plays: number;
  totalSeconds: number;
  cleared: boolean;
  updatedAt: number;
}

type ProgressMap = Record<string, LocalProgress>;

/** 可注入的存储接口，便于单测不依赖真实 localStorage */
export interface ProgressStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 可注入的 API 子集，便于单测断言「离线时不发请求」 */
export interface ProgressApi {
  readonly isLoggedIn: boolean;
  getGameProgress(): Promise<GameProgress[]>;
  saveGameRecord(
    record: GameRecordInput,
  ): Promise<{ record: unknown; progress: GameProgress } | null>;
}

export function progressKey(gameId: string, levelId: string): string {
  return `${gameId}::${levelId || ""}`;
}

function emptyProgress(): LocalProgress {
  return { bestScore: 0, plays: 0, totalSeconds: 0, cleared: false, updatedAt: 0 };
}

/** localStorage 在隐私模式/配额满时会抛异常，全部包起来降级为「不缓存」 */
function safeStorage(): ProgressStorage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const probe = "__game_probe__";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

export class GameProgressSync {
  private storage: ProgressStorage | null;
  private apiClient: ProgressApi;

  constructor(apiClient: ProgressApi = api, storage: ProgressStorage | null = safeStorage()) {
    this.apiClient = apiClient;
    this.storage = storage;
  }

  /** 读取全部本地进度 */
  all(): ProgressMap {
    return this.readMap(STORAGE_KEY);
  }

  /** 读取某关卡进度；没有记录时返回 null（而不是 0 分占位） */
  get(gameId: string, levelId: string): LocalProgress | null {
    return this.all()[progressKey(gameId, levelId)] ?? null;
  }

  /**
   * 记录一局结果。
   *
   * 先写本地（同步、必然成功），再尝试上传；上传失败进入待补队列，
   * 下次 `flushPending` 时重试。调用方不需要 await 也能保证本地已更新。
   */
  async record(input: GameRecordInput): Promise<LocalProgress> {
    const key = progressKey(input.game_id, input.level_id);
    const map = this.all();
    const current = map[key] ?? emptyProgress();
    const next: LocalProgress = {
      // 最高分只增不减，与仓储层 GREATEST 语义一致
      bestScore: Math.max(current.bestScore, Math.max(0, Math.floor(input.score))),
      plays: current.plays + 1,
      totalSeconds: current.totalSeconds + Math.max(0, Math.floor(input.duration_seconds)),
      cleared: current.cleared || input.outcome === "won",
      updatedAt: Date.now(),
    };
    map[key] = next;
    this.writeMap(STORAGE_KEY, map);

    if (this.apiClient.isLoggedIn) {
      const saved = await this.apiClient.saveGameRecord(input);
      if (saved) {
        this.mergeServer([saved.progress]);
      } else {
        this.enqueue(input);
      }
    } else {
      // 未登录也入队：登录后 flush 会把离线游玩补传上去
      this.enqueue(input);
    }
    return this.get(input.game_id, input.level_id) ?? next;
  }

  /**
   * 从服务端拉取并合并进度。未登录或请求失败时静默返回本地数据。
   *
   * 返回合并后的全量进度，方便 UI 一次性刷新。
   */
  async refreshFromServer(): Promise<ProgressMap> {
    if (!this.apiClient.isLoggedIn) return this.all();
    // 先补传离线期间的局，再拉服务端——否则刚登录时服务端还缺这些记录
    await this.flushPending();
    const server = await this.apiClient.getGameProgress();
    if (server.length) this.mergeServer(server);
    return this.all();
  }

  /** 重试待补队列（登录后 / 进入游戏时调用） */
  async flushPending(): Promise<void> {
    if (!this.apiClient.isLoggedIn) return;
    const pending = this.readPending();
    if (!pending.length) return;

    const remain: GameRecordInput[] = [];
    for (const item of pending) {
      const saved = await this.apiClient.saveGameRecord(item);
      if (saved) this.mergeServer([saved.progress]);
      else remain.push(item);
    }
    this.writePending(remain);
  }

  /**
   * 合并服务端进度。
   *
   * 每个字段取 `max`：服务端可能包含其他设备的局数，本地可能包含尚未上传的局数。
   * 用 max 而不是相加，避免同一局在本地与服务端各算一次。
   */
  private mergeServer(list: GameProgress[]): void {
    const map = this.all();
    let changed = false;
    for (const p of list) {
      const key = progressKey(p.game_id, p.level_id ?? "");
      const current = map[key] ?? emptyProgress();
      const merged: LocalProgress = {
        bestScore: Math.max(current.bestScore, p.best_score ?? 0),
        plays: Math.max(current.plays, p.plays ?? 0),
        totalSeconds: Math.max(current.totalSeconds, p.total_seconds ?? 0),
        cleared: current.cleared || Boolean(p.cleared),
        updatedAt: Math.max(current.updatedAt, (p.updated_at ?? 0) * 1000),
      };
      if (
        merged.bestScore !== current.bestScore ||
        merged.plays !== current.plays ||
        merged.totalSeconds !== current.totalSeconds ||
        merged.cleared !== current.cleared
      ) {
        map[key] = merged;
        changed = true;
      }
    }
    if (changed) this.writeMap(STORAGE_KEY, map);
  }

  private enqueue(input: GameRecordInput): void {
    const pending = this.readPending();
    pending.push(input);
    if (pending.length > MAX_PENDING) pending.splice(0, pending.length - MAX_PENDING);
    this.writePending(pending);
  }

  private readPending(): GameRecordInput[] {
    const raw = this.getItem(PENDING_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private writePending(list: GameRecordInput[]): void {
    this.setItem(PENDING_KEY, JSON.stringify(list));
  }

  private readMap(key: string): ProgressMap {
    const raw = this.getItem(key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as ProgressMap) : {};
    } catch {
      return {};
    }
  }

  private writeMap(key: string, map: ProgressMap): void {
    this.setItem(key, JSON.stringify(map));
  }

  private getItem(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private setItem(key: string, value: string): void {
    try {
      this.storage?.setItem(key, value);
    } catch {
      /* 配额满/隐私模式：放弃缓存，不影响游玩 */
    }
  }
}

/** 全局单例（UI 与场景共用同一份缓存） */
export const gameProgress = new GameProgressSync();
