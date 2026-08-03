/** 搜索结果项 */
export interface SearchResult {
  name: string;
  path: string;
  type: string;
  size: number;
  modified: number;
  score: number;
}

/**
 * 快速本地文件搜索：
 * 浏览器环境用 File System Access API / 目录句柄扫描；
 * Tauri 环境可通过 invoke 调用 Rust 侧文件系统。
 */
export class LocalSearch {
  private fileCache: SearchResult[] = [];
  private scanBusy = false;

  /** 扫描目录（浏览器环境：目录句柄；Tauri：路径） */
  async scanDirectory(dir: unknown): Promise<void> {
    if (this.scanBusy) return;
    this.scanBusy = true;
    try {
      this.fileCache = [];
      const root = dir as { values(): AsyncIterable<unknown> };
      if (root && typeof root.values === "function") {
        for await (const entry of root.values()) {
          this.walk(entry as { kind: string; name: string; value: unknown });
        }
      }
    } finally {
      this.scanBusy = false;
    }
  }

  private async walk(entry: {
    kind: string;
    name: string;
    value: unknown;
  }): Promise<void> {
    if (entry.kind === "file") {
      const file = entry.value as { size: number; lastModified: number };
      this.fileCache.push({
        name: entry.name,
        path: entry.name,
        type: entry.name.split(".").pop() ?? "",
        size: file?.size ?? 0,
        modified: file?.lastModified ?? Date.now(),
        score: 0,
      });
    } else if (entry.kind === "directory" && this.fileCache.length < 2000) {
      const dir = entry.value as { values(): AsyncIterable<unknown> };
      if (dir && typeof dir.values === "function") {
        for await (const sub of dir.values()) {
          await this.walk(sub as never);
        }
      }
    }
  }

  /** 添加索引项（供 Tauri 等外部注入） */
  addIndexed(items: SearchResult[]): void {
    this.fileCache.push(...items);
  }

  /** 语义/关键词搜索 */
  search(query: string, limit = 10): SearchResult[] {
    const q = query.toLowerCase().trim();
    if (!q) return [];
    const scored = this.fileCache
      .map((f) => {
        const name = f.name.toLowerCase();
        const ext = f.type.toLowerCase();
        let score = 0;
        if (name.includes(q)) score += 10;
        if (name.startsWith(q)) score += 5;
        if (ext === q) score += 3;
        if (f.path.toLowerCase().includes(q)) score += 2;
        return { ...f, score };
      })
      .filter((f) => f.score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }

  clear(): void {
    this.fileCache = [];
  }
}
