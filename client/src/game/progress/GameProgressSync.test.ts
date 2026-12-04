import { describe, expect, it } from "vitest";
import {
  GameProgressSync,
  progressKey,
  type ProgressApi,
  type ProgressStorage,
} from "./GameProgressSync";
import type { GameProgress, GameRecordInput } from "../../api/client";

/** 内存版 Storage：单测不依赖 jsdom 的 localStorage 状态 */
class MemStorage implements ProgressStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  raw(): Map<string, string> {
    return this.map;
  }
}

/** 返回预置服务端进度的假 API，并记录调用次数 */
class FakeApi implements ProgressApi {
  calls: GameRecordInput[] = [];
  serverProgress: GameProgress[] = [];
  failUpload = false;
  constructor(public isLoggedIn = true) {}

  async getGameProgress(): Promise<GameProgress[]> {
    return this.serverProgress;
  }

  async saveGameRecord(input: GameRecordInput) {
    this.calls.push(input);
    if (this.failUpload) return null;
    // 模拟服务端累加：最高分取 max、次数 +1、时长累加
    const prev = this.serverProgress.find(
      (p) => p.game_id === input.game_id && p.level_id === input.level_id,
    );
    const progress: GameProgress = prev
      ? {
          ...prev,
          best_score: Math.max(prev.best_score, input.score),
          plays: prev.plays + 1,
          total_seconds: prev.total_seconds + input.duration_seconds,
          cleared: prev.cleared || input.outcome === "won",
          updated_at: 1_800_000_000,
        }
      : {
          game_id: input.game_id,
          level_id: input.level_id,
          best_score: input.score,
          plays: 1,
          total_seconds: input.duration_seconds,
          cleared: input.outcome === "won",
          updated_at: 1_800_000_000,
        };
    this.serverProgress = [
      ...this.serverProgress.filter(
        (p) => !(p.game_id === input.game_id && p.level_id === input.level_id),
      ),
      progress,
    ];
    return { record: {}, progress };
  }
}

function input(patch: Partial<GameRecordInput> = {}): GameRecordInput {
  return {
    game_id: "collect",
    level_id: "collect-01",
    mode: "player",
    outcome: "lost",
    score: 10,
    duration_seconds: 30,
    ...patch,
  };
}

describe("GameProgressSync", () => {
  it("记录一局：最高分、次数、时长、通关标记都更新", async () => {
    const sync = new GameProgressSync(new FakeApi(false), new MemStorage());
    await sync.record(input({ score: 40, duration_seconds: 45, outcome: "won" }));
    await sync.record(input({ score: 20, duration_seconds: 15 }));

    const p = sync.get("collect", "collect-01");
    expect(p).not.toBeNull();
    expect(p!.bestScore).toBe(40); // 低分不覆盖最高分
    expect(p!.plays).toBe(2);
    expect(p!.totalSeconds).toBe(60);
    expect(p!.cleared).toBe(true);
  });

  it("未登录：只写本地并进待补队列，不发请求", async () => {
    const api = new FakeApi(false);
    const sync = new GameProgressSync(api, new MemStorage());
    await sync.record(input());

    expect(api.calls).toHaveLength(0);
    expect(sync.get("collect", "collect-01")!.plays).toBe(1);
  });

  it("登录后 flushPending 把离线局补传上去并清空队列", async () => {
    const api = new FakeApi(false);
    const storage = new MemStorage();
    const sync = new GameProgressSync(api, storage);
    await sync.record(input({ score: 30 }));
    await sync.record(input({ score: 50 }));

    // 用户登录
    (api as { isLoggedIn: boolean }).isLoggedIn = true;
    await sync.flushPending();

    expect(api.calls).toHaveLength(2);
    // 队列已清空：再 flush 不会重复上传
    await sync.flushPending();
    expect(api.calls).toHaveLength(2);
    // 服务端进度已合并，且次数没有被重复计算
    expect(sync.get("collect", "collect-01")!.plays).toBe(2);
    expect(sync.get("collect", "collect-01")!.bestScore).toBe(50);
  });

  it("上传失败时保留待补队列，本地数据不丢", async () => {
    const api = new FakeApi(true);
    api.failUpload = true;
    const sync = new GameProgressSync(api, new MemStorage());
    await sync.record(input({ score: 25 }));

    const p = sync.get("collect", "collect-01")!;
    expect(p.plays).toBe(1);
    expect(p.bestScore).toBe(25);

    // 网络恢复后补传成功
    api.failUpload = false;
    await sync.flushPending();
    await sync.flushPending(); // 幂等：队列已空
    expect(api.calls).toHaveLength(2); // 一次失败 + 一次补传成功
  });

  it("服务端合并取 max 而不是相加（同一局不重复计数）", async () => {
    const api = new FakeApi(true);
    const storage = new MemStorage();
    const sync = new GameProgressSync(api, storage);
    await sync.record(input({ score: 40 })); // 本地 plays=1，服务端 plays=1

    // 另一台设备玩到 3 局、最高 80；本机再拉取
    api.serverProgress = [
      {
        game_id: "collect",
        level_id: "collect-01",
        best_score: 80,
        plays: 3,
        total_seconds: 120,
        cleared: true,
        updated_at: 1_800_000_000,
      },
    ];
    await sync.refreshFromServer();

    const p = sync.get("collect", "collect-01")!;
    expect(p.plays).toBe(3); // 不是 1+3
    expect(p.bestScore).toBe(80);
    expect(p.totalSeconds).toBe(120);
    expect(p.cleared).toBe(true);
  });

  it("未登录时 refreshFromServer 直接返回本地数据，不发请求", async () => {
    const api = new FakeApi(false);
    const sync = new GameProgressSync(api, new MemStorage());
    await sync.record(input({ score: 12 }));
    const all = await sync.refreshFromServer();
    expect(all[progressKey("collect", "collect-01")].bestScore).toBe(12);
    expect(api.calls).toHaveLength(0);
  });

  it("存储不可用（隐私模式/配额满）时不崩溃，仍能返回本局结果", async () => {
    const throwing: ProgressStorage = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      },
    };
    const sync = new GameProgressSync(new FakeApi(false), throwing);
    const p = await sync.record(input({ score: 33 }));
    expect(p.bestScore).toBe(33);
    expect(p.plays).toBe(1);
    // 读也降级为空，不抛
    expect(sync.get("collect", "collect-01")).toBeNull();
  });

  it("不同关卡的进度互相隔离", async () => {
    const sync = new GameProgressSync(new FakeApi(false), new MemStorage());
    await sync.record(input({ level_id: "collect-01", score: 10 }));
    await sync.record(input({ level_id: "collect-02", score: 99 }));

    expect(sync.get("collect", "collect-01")!.bestScore).toBe(10);
    expect(sync.get("collect", "collect-02")!.bestScore).toBe(99);
    expect(Object.keys(sync.all())).toHaveLength(2);
  });
});
