/**
 * 服务端 API 客户端：用户/商店/购买/下载。
 * 默认指向 http://localhost:8080，可用环境变量 VITE_API_BASE 覆盖。
 */

const BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8080";

/** 带状态码与机器可读 reason 的 API 错误（服务端降级响应会带 reason，便于本地化提示） */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** 语音识别（ASR）结果 */
export interface VoiceParseResult {
  text: string;
  language: string;
  source: string;
  status: string;
}

export interface StoreItem {
  id: string;
  name: string;
  asset_type: string;
  author_id: string;
  author_name: string;
  price: number;
  description: string;
  pack_data: Record<string, unknown>;
  share_ratio: number;
  status: string;
  sales: number;
  revenue: number;
}

export interface User {
  id: string;
  email: string;
  nickname: string;
  role: string;
}

/** 管理后台看板统计 */
export interface AdminStats {
  users: number;
  assets: number;
  orders: number;
  licenses: number;
}

/** 管理后台用户条目 */
export interface AdminUser {
  id: string;
  email: string;
  nickname: string;
  role: string;
  created_at: number;
}

/** 作者分成结算条目 */
export interface Settlement {
  author_id: string;
  author_name: string;
  amount: number;
}

// ===== 游戏进度 / 战绩（L4，字段与服务端 snake_case 对齐） =====

/** 某个玩法关卡的累计进度（服务端权威，可跨端） */
export interface GameProgress {
  user_id?: string;
  game_id: string;
  level_id: string;
  best_score: number;
  plays: number;
  total_seconds: number;
  cleared: boolean;
  updated_at?: number;
}

/** 上报一局战绩所需的字段（只上报汇总，不上报逐帧事件） */
export interface GameRecordInput {
  game_id: string;
  level_id: string;
  mode: "player" | "auto";
  outcome: "won" | "lost";
  score: number;
  duration_seconds: number;
}

/** 服务端返回的战绩记录 */
export interface GameRecord extends GameRecordInput {
  id: string;
  created_at: number;
}

const TOKEN_KEY = "hackmagic_pets_token";
const USER_KEY = "hackmagic_pets_user";

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

function safeRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export class ApiClient {
  token: string | null = null;
  user: User | null = null;

  constructor() {
    // 恢复登录态（刷新不丢失）
    this.token = safeGet(TOKEN_KEY);
    const u = safeGet(USER_KEY);
    if (u) {
      try {
        this.user = JSON.parse(u) as User;
      } catch {
        this.user = null;
      }
    }
  }

  /** 是否已登录 */
  get isLoggedIn(): boolean {
    return Boolean(this.token);
  }

  /** 登出 */
  logout(): void {
    this.token = null;
    this.user = null;
    safeRemove(TOKEN_KEY);
    safeRemove(USER_KEY);
  }

  private persist(): void {
    if (this.token) safeSet(TOKEN_KEY, this.token);
    if (this.user) safeSet(USER_KEY, JSON.stringify(this.user));
  }

  private async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      let reason = "";
      try {
        const j = await res.json();
        detail = j.error ?? j.message ?? detail;
        reason = j.reason ?? "";
      } catch {
        /* ignore */
      }
      throw new ApiError(detail, res.status, reason);
    }
    return (await res.json()) as T;
  }

  /** multipart/form-data 请求（文件上传，不能设置 JSON Content-Type） */
  private async requestForm<T>(path: string, form: FormData): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers,
      body: form,
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      let reason = "";
      try {
        const j = await res.json();
        detail = j.error ?? j.message ?? detail;
        reason = j.reason ?? "";
      } catch {
        /* ignore */
      }
      throw new ApiError(detail, res.status, reason);
    }
    return (await res.json()) as T;
  }

  async register(email: string, password: string, nickname?: string): Promise<User> {
    const r = await this.request<{ token: string; user: User }>(
      "/api/auth/register",
      "POST",
      { email, password, nickname },
    );
    this.token = r.token;
    this.user = r.user;
    this.persist();
    return r.user;
  }

  async login(email: string, password: string): Promise<User> {
    const r = await this.request<{ token: string; user: User }>(
      "/api/auth/login",
      "POST",
      { email, password },
    );
    this.token = r.token;
    this.user = r.user;
    this.persist();
    return r.user;
  }

  async listStore(type?: string): Promise<StoreItem[]> {
    const q = type ? `?type=${type}` : "";
    const r = await this.request<{ items: StoreItem[] }>(`/api/store${q}`);
    return r.items;
  }

  async publish(item: {
    name: string;
    asset_type: string;
    price: number;
    description: string;
    share_ratio: number;
    pack_data: Record<string, unknown>;
  }): Promise<StoreItem> {
    const r = await this.request<{ item: StoreItem }>("/api/store", "POST", item);
    return r.item;
  }

  async purchase(id: string): Promise<void> {
    await this.request(`/api/store/${id}/purchase`, "POST");
  }

  async download(id: string): Promise<{ name: string; pack: Record<string, unknown> }> {
    return this.request(`/api/store/${id}/download`, "GET");
  }

  async myItems(): Promise<StoreItem[]> {
    const r = await this.request<{ items: StoreItem[] }>("/api/store/mine");
    return r.items;
  }

  // ===== 宠物云记忆/云同步 =====

  /** 保存宠物档案 */
  async savePetProfile(profile: Record<string, unknown>): Promise<void> {
    await this.request("/api/pet/profile", "POST", profile);
  }

  /** 读取宠物档案 */
  async getPetProfile(): Promise<Record<string, unknown> | null> {
    try {
      return await this.request("/api/pet/profile", "GET");
    } catch {
      return null;
    }
  }

  /** 同步宠物状态 */
  async syncPetState(state: Record<string, unknown>): Promise<void> {
    await this.request("/api/pet/sync", "POST", state);
  }

  /** 保存一条宠物记忆 */
  async savePetMemory(memory: {
    memory_type: string;
    content: string;
    importance?: number;
  }): Promise<void> {
    await this.request("/api/pet/memories", "POST", memory);
  }

  /** 读取宠物记忆 */
  async getPetMemories(): Promise<Record<string, unknown>[]> {
    try {
      const r = await this.request<{ memories: Record<string, unknown>[] }>(
        "/api/pet/memories",
        "GET",
      );
      return r.memories ?? [];
    } catch {
      return [];
    }
  }

  /** 创建数字遗产 */
  async createLegacy(petName?: string): Promise<Record<string, unknown> | null> {
    try {
      return await this.request("/api/pet/legacy", "POST", { pet_name: petName ?? "" });
    } catch {
      return null;
    }
  }

  // ===== 游戏进度 / 战绩（L4） =====

  /**
   * 读取全部游戏进度。
   *
   * 失败（未登录/离线/服务端不可用）返回空数组——调用方应回退到本地缓存，
   * 不能让「同步不可用」阻断游玩。
   */
  async getGameProgress(): Promise<GameProgress[]> {
    if (!this.isLoggedIn) return [];
    try {
      const r = await this.request<{ progress: GameProgress[] }>(
        "/api/pet/games/progress",
        "GET",
      );
      return r.progress ?? [];
    } catch {
      return [];
    }
  }

  /** 写入一局战绩并取回累加后的进度；失败返回 null（本地缓存仍然有效） */
  async saveGameRecord(
    record: GameRecordInput,
  ): Promise<{ record: GameRecord; progress: GameProgress } | null> {
    if (!this.isLoggedIn) return null;
    try {
      return await this.request<{ record: GameRecord; progress: GameProgress }>(
        "/api/pet/games/records",
        "POST",
        record,
      );
    } catch {
      return null;
    }
  }

  /** 读取最近战绩（时间倒序） */
  async getGameRecords(limit = 20): Promise<GameRecord[]> {
    if (!this.isLoggedIn) return [];
    try {
      const r = await this.request<{ records: GameRecord[] }>(
        `/api/pet/games/records?limit=${limit}`,
        "GET",
      );
      return r.records ?? [];
    } catch {
      return [];
    }
  }

  // ===== 商店评论/评分 =====

  /** 发表评论 */
  async createReview(assetId: string, rating: number, content: string): Promise<void> {
    await this.request(`/api/store/${assetId}/review`, "POST", { rating, content });
  }

  /** 查询评论 */
  async listReviews(assetId: string): Promise<Record<string, unknown>[]> {
    try {
      const r = await this.request<{ reviews: Record<string, unknown>[] }>(
        `/api/store/${assetId}/reviews`,
        "GET",
      );
      return r.reviews ?? [];
    } catch {
      return [];
    }
  }

  /** 查询评分 */
  async getRating(assetId: string): Promise<{ average: number; count: number }> {
    try {
      return await this.request(`/api/store/${assetId}/rating`, "GET");
    } catch {
      return { average: 0, count: 0 };
    }
  }

  // ===== 收藏 =====

  /** 收藏/取消收藏（切换），返回切换后的状态 */
  async toggleFavorite(assetId: string): Promise<boolean> {
    const r = await this.request<{ favorited: boolean }>(
      `/api/store/${assetId}/favorite`,
      "POST",
    );
    return r.favorited;
  }

  /** 我的收藏列表 */
  async myFavorites(): Promise<StoreItem[]> {
    try {
      const r = await this.request<{ items: StoreItem[] }>("/api/store/favorites");
      return r.items ?? [];
    } catch {
      return [];
    }
  }

  // ===== 管理后台（需管理员权限） =====

  /** 数据看板统计 */
  async adminStats(): Promise<AdminStats> {
    return this.request("/api/admin/stats", "GET");
  }

  /** 用户列表 */
  async adminUsers(): Promise<AdminUser[]> {
    try {
      const r = await this.request<{ users: AdminUser[] }>("/api/admin/users", "GET");
      return r.users ?? [];
    } catch {
      return [];
    }
  }

  /** 全部资源列表（含未审核） */
  async adminAssets(): Promise<Record<string, unknown>[]> {
    try {
      const r = await this.request<{ assets: Record<string, unknown>[] }>(
        "/api/admin/assets",
        "GET",
      );
      return r.assets ?? [];
    } catch {
      return [];
    }
  }

  /** 待审核商品列表 */
  async pendingItems(): Promise<StoreItem[]> {
    try {
      const r = await this.request<{ items: StoreItem[] }>(
        "/api/admin/store/pending",
        "GET",
      );
      return r.items ?? [];
    } catch {
      return [];
    }
  }

  /** 审核通过（上架） */
  async approveItem(id: string): Promise<void> {
    await this.request(`/api/admin/store/${id}/approve`, "POST");
  }

  /** 审核驳回 */
  async rejectItem(id: string): Promise<void> {
    await this.request(`/api/admin/store/${id}/reject`, "POST");
  }

  /** 作者分成结算总览 */
  async settlements(): Promise<Settlement[]> {
    try {
      const r = await this.request<{ settlements: Settlement[] }>(
        "/api/admin/settlements",
        "GET",
      );
      return r.settlements ?? [];
    } catch {
      return [];
    }
  }

  // ===== 语音识别（本地 VAD 切分后的片段 → 服务端 ASR） =====

  /**
   * 上传一段语音并识别为文本。
   * 需登录（服务端走 JWT 鉴权）；未配置 AI_API_KEY / AI 服务未启动时抛出带 reason 的 ApiError。
   */
  async parseVoice(
    audio: Blob,
    opts?: { language?: string; filename?: string },
  ): Promise<VoiceParseResult> {
    const form = new FormData();
    form.append("audio", audio, opts?.filename ?? "voice.webm");
    if (opts?.language) form.append("language", opts.language);
    return this.requestForm<VoiceParseResult>("/api/ai/voice-parse", form);
  }
}

export const api = new ApiClient();
