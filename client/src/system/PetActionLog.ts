/**
 * 宠物动作日志系统：记录宠物各种动作日志，写入指定本地目录，供用户查询。
 *
 * 特性：
 * - 记录动作类型/时间/详情/来源（用户触发 or 宠物主动）
 * - 可配置日志目录（默认 ./logs/pet/，可用 ConfigSystem 覆盖）
 * - 支持导出 JSON / 文本，浏览器端通过下载保存到本地目录
 * - 提供内存缓冲区供 UI 实时查询
 * - Tauri 桌面端真实落盘到应用数据目录 `pet-logs/actions.json`；
 *   浏览器预览环境用 localStorage 兜底
 */

import { invoke } from "@tauri-apps/api/core";

/** 是否运行在 Tauri 容器内（浏览器预览时不能调用 invoke） */
function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export type ActionSource = "user" | "pet" | "system";

export interface PetActionEntry {
  id: string;
  timestamp: number; // ms
  action: string; // dance / mischief / eat_icon / throw_icons / care / level_up / ...
  source: ActionSource;
  detail: string;
  meta?: Record<string, unknown>;
}

export class PetActionLog {
  /** 本地持久化用的存储键（浏览器环境无真实文件系统写权限，用 localStorage 承载） */
  private static readonly STORAGE_KEY = "hackmagic-pets-action-log";
  /** 批量落盘阈值：累计条数 */
  private static readonly FLUSH_SIZE = 20;
  /** 批量落盘阈值：距上次落盘的毫秒数（1 分钟） */
  private static readonly FLUSH_INTERVAL = 60_000;

  private entries: PetActionEntry[] = [];
  private maxEntries = 500;
  private logDir = "logs/pet";
  private listeners: Array<(entry: PetActionEntry) => void> = [];
  /** 待落盘缓冲区 */
  private pending: PetActionEntry[] = [];
  /** 上次落盘时间戳 */
  private lastFlush = 0;

  constructor(logDir?: string) {
    if (logDir) this.logDir = logDir;
    this.loadPersisted();
  }

  /** 设置日志目录（用户可配置） */
  setLogDir(dir: string): void {
    const next = dir.trim();
    if (!next || next === this.logDir) return;
    this.logDir = next;
    // 目录变更立即落盘一次，避免用户设置丢失
    this.flush();
  }

  getLogDir(): string {
    return this.logDir;
  }

  /** 记录一条宠物动作日志 */
  log(action: string, source: ActionSource, detail: string, meta?: Record<string, unknown>): PetActionEntry {
    const entry: PetActionEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      action,
      source,
      detail,
      meta,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    this.persist(entry);
    this.listeners.forEach((l) => l(entry));
    return entry;
  }

  /** 全部日志（最新在前） */
  all(): PetActionEntry[] {
    return [...this.entries].reverse();
  }

  /** 按动作/来源过滤查询 */
  query(filter?: { action?: string; source?: ActionSource; since?: number }): PetActionEntry[] {
    return this.all().filter((e) => {
      if (filter?.action && e.action !== filter.action) return false;
      if (filter?.source && e.source !== filter.source) return false;
      if (filter?.since && e.timestamp < filter.since) return false;
      return true;
    });
  }

  /** 订阅新日志 */
  subscribe(fn: (entry: PetActionEntry) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  /** 持久化到本地目录（浏览器环境通过 localStorage 落盘；Tauri/Node 可扩展为真实 fs） */
  private persist(entry: PetActionEntry): void {
    this.pending.push(entry);
    // 批量落盘：累计 20 条或距上次落盘超过 1 分钟写一次
    if (
      this.pending.length >= PetActionLog.FLUSH_SIZE ||
      Date.now() - this.lastFlush >= PetActionLog.FLUSH_INTERVAL
    ) {
      this.flush();
    }
  }

  /** 把缓冲区合并写入存储（供内部与页面卸载时调用） */
  flush(): void {
    const stored = this.readStored();
    // 已存日志 + 本次缓冲，按 id 去重后裁剪到上限
    const merged = [...stored, ...this.pending];
    const seen = new Set<string>();
    const deduped = merged.filter((e) => {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });
    const trimmed = deduped.slice(-this.maxEntries);
    this.pending = [];
    this.lastFlush = Date.now();

    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(
          PetActionLog.STORAGE_KEY,
          JSON.stringify({ logDir: this.logDir, entries: trimmed }),
        );
      } catch {
        // 浏览器存储不可用（隐私模式/超额）时继续尝试桌面端文件系统
      }
    }
    if (isTauri()) void this.writeToFs(trimmed);
  }

  /** Tauri 桌面端：写入应用数据目录下的真实文件 */
  private async writeToFs(entries: PetActionEntry[]): Promise<void> {
    try {
      await invoke("pet_log_write", { entries });
    } catch (err) {
      console.warn("[PetActionLog] 文件系统落盘失败，保留本地存储兜底", err);
    }
  }

  /** Tauri 桌面端：启动时从文件恢复，与浏览器存储按 id 合并 */
  private async loadFromFs(): Promise<void> {
    try {
      const remote = await invoke<PetActionEntry[]>("pet_log_read");
      if (!Array.isArray(remote) || remote.length === 0) return;
      const merged = [...this.entries, ...remote];
      const seen = new Set<string>();
      const deduped = merged
        .filter((e) => {
          if (!e || typeof e.id !== "string" || seen.has(e.id)) return false;
          seen.add(e.id);
          return true;
        })
        .sort((a, b) => a.timestamp - b.timestamp);
      this.entries = deduped.slice(-this.maxEntries);
    } catch (err) {
      console.warn("[PetActionLog] 读取文件系统日志失败，使用本地存储", err);
    }
  }

  /** 读取已落盘的日志体 */
  private readStored(): PetActionEntry[] {
    if (typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(PetActionLog.STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as { logDir?: string; entries?: PetActionEntry[] };
      return Array.isArray(parsed.entries) ? parsed.entries : [];
    } catch {
      return [];
    }
  }

  /** 启动时恢复上次的日志与目录 */
  private loadPersisted(): void {
    if (typeof localStorage === "undefined") return;
    try {
      const raw = localStorage.getItem(PetActionLog.STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { logDir?: string; entries?: PetActionEntry[] };
      if (typeof parsed.logDir === "string" && parsed.logDir.trim()) {
        this.logDir = parsed.logDir;
      }
      if (Array.isArray(parsed.entries)) {
        this.entries = parsed.entries.slice(-this.maxEntries);
      }
      this.lastFlush = Date.now();
    } catch {
      // 数据损坏时忽略，保持空日志
    }
    if (isTauri()) void this.loadFromFs();
  }

  /** 立即把所有日志导出为 JSON 文件到本地目录 */
  exportJson(filename = `pet-actions-${Date.now()}.json`): string {
    const data = JSON.stringify(this.all(), null, 2);
    this.downloadToFile(`${this.logDir}/${filename}`, data, "application/json");
    return `${this.logDir}/${filename}`;
  }

  /** 导出为可读文本 */
  exportText(): string {
    return this.all()
      .map(
        (e) =>
          `[${new Date(e.timestamp).toLocaleString()}] [${e.source}] ${e.action}: ${e.detail}`,
      )
      .join("\n");
  }

  /** 导出文本文件 */
  exportTextFile(filename = `pet-actions-${Date.now()}.log`): string {
    this.downloadToFile(`${this.logDir}/${filename}`, this.exportText(), "text/plain");
    return `${this.logDir}/${filename}`;
  }

  /** 触发批量写入（Tauri/Node 环境可实现真实 fs 写入） */
  private downloadToFile(path: string, content: string, type: string): void {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    // 浏览器安全限制：不能指定目录，用户选择保存位置（日志文件名保持）
    const fileName = path.split("/").pop() ?? "pet-actions.log";
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  /** 清空日志 */
  clear(): void {
    this.entries = [];
    this.pending = [];
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(PetActionLog.STORAGE_KEY);
      } catch {
        // 忽略存储异常
      }
    }
    if (isTauri()) void this.writeToFs([]);
  }
}
