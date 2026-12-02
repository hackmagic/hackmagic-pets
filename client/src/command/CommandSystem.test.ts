import { describe, expect, it, vi } from "vitest";
import { CommandSystem } from "./CommandSystem";
import type { QuickCommand } from "./CommandTypes";

describe("CommandSystem", () => {
  it("默认注册 14 条快速命令", () => {
    expect(new CommandSystem().list).toHaveLength(14);
  });

  it("i 键回到待机已注册", () => {
    const sys = new CommandSystem();
    const executor = vi.fn(() => true);
    sys.setExecutor(executor);
    expect(sys.execute("key", "i")).toBe(true);
    expect(executor).toHaveBeenCalledWith("idle", {});
  });

  it("match 按键触发（大小写不敏感）", () => {
    const sys = new CommandSystem();
    expect(sys.match("key", "d")?.id).toBe("dance");
    expect(sys.match("key", "D")?.id).toBe("dance");
    expect(sys.match("key", "zzz")).toBeUndefined();
  });

  it("match 语音触发", () => {
    const sys = new CommandSystem();
    expect(sys.match("voice", "安静")?.id).toBe("quiet");
  });

  it("execute 命中时调用执行器并传入动作名", () => {
    const sys = new CommandSystem();
    const executor = vi.fn(() => true);
    sys.setExecutor(executor);
    expect(sys.execute("key", "d")).toBe(true);
    expect(executor).toHaveBeenCalledWith("dance", {});
  });

  it("execute 未命中时返回 false 且不调用执行器", () => {
    const sys = new CommandSystem();
    const executor = vi.fn(() => true);
    sys.setExecutor(executor);
    expect(sys.execute("key", "no-such-key")).toBe(false);
    expect(executor).not.toHaveBeenCalled();
  });

  it("executeById 按 id 执行", () => {
    const sys = new CommandSystem();
    const executor = vi.fn(() => true);
    sys.setExecutor(executor);
    expect(sys.executeById("music-box")).toBe(true);
    expect(executor).toHaveBeenCalledWith("music_box", {});
    expect(sys.executeById("no-such-id")).toBe(false);
  });

  it("interrupt 模式为 stop 时触发中断处理器", () => {
    const sys = new CommandSystem();
    const interrupt = vi.fn();
    sys.setExecutor(() => true);
    sys.setInterruptHandler(interrupt);
    sys.executeById("music-box");
    expect(interrupt).toHaveBeenCalledTimes(1);
  });

  it("interrupt 模式为 none 时不触发中断处理器（pat 命令）", () => {
    const sys = new CommandSystem();
    const interrupt = vi.fn();
    sys.setExecutor(() => true);
    sys.setInterruptHandler(interrupt);
    sys.executeById("pat");
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("register 覆盖同 id 命令而非追加", () => {
    const sys = new CommandSystem();
    const cmd: QuickCommand = {
      id: "dance",
      name: "自定义跳舞",
      description: "覆盖默认",
      priority: "highest",
      triggers: [{ type: "key", value: "x" }],
      interrupt: { mode: "none", by: "all" },
      action: "dance_custom",
    };
    sys.register(cmd);
    expect(sys.list).toHaveLength(14);
    expect(sys.match("key", "x")?.action).toBe("dance_custom");
  });

  it("register 新增 id 时追加", () => {
    const sys = new CommandSystem();
    sys.register({
      id: "custom-extra",
      name: "新增",
      description: "新增命令",
      priority: "highest",
      triggers: [{ type: "key", value: "y" }],
      interrupt: { mode: "none", by: "all" },
      action: "custom_extra",
    });
    expect(sys.list).toHaveLength(15);
    expect(sys.match("key", "y")?.id).toBe("custom-extra");
  });
});
