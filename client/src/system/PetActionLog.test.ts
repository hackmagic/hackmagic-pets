import { beforeEach, describe, expect, it } from "vitest";
import { PetActionLog } from "./PetActionLog";

const STORAGE_KEY = "hackmagic-pets-action-log";

describe("PetActionLog 记录与查询", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("log 追加条目并返回完整字段", () => {
    const log = new PetActionLog();
    const e = log.log("dance", "user", "用户点了跳舞");
    expect(e).toMatchObject({ action: "dance", source: "user", detail: "用户点了跳舞" });
    expect(typeof e.id).toBe("string");
    expect(e.timestamp).toBeGreaterThan(0);
  });

  it("all() 最新在前", () => {
    const log = new PetActionLog();
    log.log("a", "user", "第一条");
    log.log("b", "pet", "第二条");
    expect(log.all().map((e) => e.action)).toEqual(["b", "a"]);
  });

  it("query 按动作与来源过滤", () => {
    const log = new PetActionLog();
    log.log("dance", "user", "1");
    log.log("dance", "pet", "2");
    log.log("care", "pet", "3");
    expect(log.query({ action: "dance" })).toHaveLength(2);
    expect(log.query({ source: "pet" })).toHaveLength(2);
    expect(log.query({ action: "dance", source: "user" })).toHaveLength(1);
  });

  it("subscribe 收到新条目，取消订阅后不再收到", () => {
    const log = new PetActionLog();
    const seen: string[] = [];
    const unsub = log.subscribe((e) => seen.push(e.action));
    log.log("dance", "user", "1");
    unsub();
    log.log("jump", "user", "2");
    expect(seen).toEqual(["dance"]);
  });

  it("超过 500 条时裁剪最旧的条目", () => {
    const log = new PetActionLog();
    for (let i = 0; i < 520; i++) log.log("dance", "user", `第 ${i} 条`);
    expect(log.all()).toHaveLength(500);
    // 最新在前，最后一条应为第 519 条
    expect(log.all()[0].detail).toBe("第 519 条");
  });
});

describe("PetActionLog 持久化（persist 落盘）", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("累计到批量阈值（20 条）后写入 localStorage", () => {
    const log = new PetActionLog();
    // 首条日志会因 lastFlush=0 立即落盘一次，之后攒满 FLUSH_SIZE=20 条再落盘
    for (let i = 0; i < 21; i++) log.log("dance", "user", `第 ${i} 条`);
    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as { logDir: string; entries: unknown[] };
    expect(parsed.entries).toHaveLength(21);
    expect(parsed.logDir).toBe("logs/pet");
  });

  it("未达批量阈值时不落盘（避免每条都写）", () => {
    const log = new PetActionLog();
    // 首条落盘后，pending 清空且时间差 < 60s，后续少量日志只留在内存缓冲区
    log.log("dance", "user", "首条");
    const first = localStorage.getItem(STORAGE_KEY);
    log.log("jump", "user", "第二条");
    log.log("care", "pet", "第三条");
    expect(localStorage.getItem(STORAGE_KEY)).toBe(first);
    // 内存中仍可查到全部日志
    expect(log.all()).toHaveLength(3);
  });

  it("新实例可从 localStorage 恢复历史日志与目录", () => {
    const a = new PetActionLog();
    a.setLogDir("logs/custom");
    a.log("dance", "user", "历史条目");
    a.flush();
    const b = new PetActionLog();
    expect(b.getLogDir()).toBe("logs/custom");
    expect(b.all().some((e) => e.detail === "历史条目")).toBe(true);
  });

  it("setLogDir 立即落盘并忽略空值", () => {
    const log = new PetActionLog();
    log.setLogDir("   ");
    expect(log.getLogDir()).toBe("logs/pet");
    log.setLogDir("  logs/pet2  ");
    expect(log.getLogDir()).toBe("logs/pet2");
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as { logDir: string };
    expect(parsed.logDir).toBe("logs/pet2");
  });

  it("flush 对同一 id 去重，不会重复写同一条", () => {
    const log = new PetActionLog();
    log.log("dance", "user", "唯一");
    log.flush();
    log.flush();
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as { entries: { detail: string }[] };
    expect(parsed.entries.filter((e) => e.detail === "唯一")).toHaveLength(1);
  });

  it("clear 清空内存与存储", () => {
    const log = new PetActionLog();
    log.log("dance", "user", "1");
    log.flush();
    log.clear();
    expect(log.all()).toHaveLength(0);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("存储数据损坏时静默降级为空日志", () => {
    localStorage.setItem(STORAGE_KEY, "{ 不是合法 JSON");
    const log = new PetActionLog();
    expect(log.all()).toHaveLength(0);
    expect(log.getLogDir()).toBe("logs/pet");
  });
});

describe("PetActionLog 导出", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("exportText 输出可读文本行", () => {
    const log = new PetActionLog();
    log.log("dance", "user", "用户点了跳舞");
    const text = log.exportText();
    expect(text).toContain("[user] dance: 用户点了跳舞");
  });
});
