/**
 * 服务端 API 客户端：用户/商店/购买/下载。
 * 默认指向 http://localhost:8080，可用环境变量 VITE_API_BASE 覆盖。
 */

const BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8080";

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

export class ApiClient {
  token: string | null = null;
  user: User | null = null;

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
      try {
        const j = await res.json();
        detail = j.error ?? j.message ?? detail;
      } catch {
        /* ignore */
      }
      throw new Error(detail);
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
}

export const api = new ApiClient();
