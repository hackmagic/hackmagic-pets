import { describe, expect, it } from "vitest";
import { InputParser } from "./InputParser";
import type { KeyEventData, PointerEventData, VoiceEventData } from "./InputTypes";

/** 构造指针事件（默认鼠标拖拽之外的字段） */
function pointer(patch: Partial<PointerEventData>): PointerEventData {
  return {
    source: "mouse",
    x: 10,
    y: 20,
    dx: 0,
    dy: 0,
    speed: 0,
    gesture: "tap",
    ...patch,
  };
}

function key(k: string): KeyEventData {
  return { key: k, ctrl: false, alt: false, shift: false, meta: false, repeated: false };
}

function voice(text: string): VoiceEventData {
  return { text, confidence: 0.9, intents: [] };
}

describe("InputParser.parsePointer", () => {
  const parser = new InputParser();

  it("tap 命中热区时映射到对应交互动作", () => {
    const r = parser.parsePointer(pointer({ gesture: "tap", targetZone: "head" }));
    expect(r).toMatchObject({ domain: "pet", action: "pat_head" });
  });

  it("tap 未命中热区时回退到 interact", () => {
    const r = parser.parsePointer(pointer({ gesture: "tap" }));
    expect(r?.action).toBe("interact");
  });

  it("doubleTap 触发 spin（与 InputManager 发出的手势名一致）", () => {
    const r = parser.parsePointer(pointer({ gesture: "doubleTap" }));
    expect(r).toMatchObject({ domain: "pet", action: "spin" });
  });

  it("longPress 打开菜单", () => {
    const r = parser.parsePointer(pointer({ gesture: "longPress" }));
    expect(r).toMatchObject({ domain: "command", action: "open_menu" });
  });

  it("flick 吐图标并携带速度参数", () => {
    const r = parser.parsePointer(pointer({ gesture: "flick", speed: 88 }));
    expect(r).toMatchObject({ domain: "pet", action: "throw_icons" });
    expect(r?.params.speed).toBe(88);
  });

  it("drag 产出 rotate 意图并携带位移（PetScene 的 rotate 分支据此驱动八音盒）", () => {
    const r = parser.parsePointer(pointer({ gesture: "drag", dx: 12, dy: -4 }));
    expect(r).toMatchObject({ domain: "pet", action: "rotate" });
    expect(r?.params).toEqual({ dx: 12, dy: -4 });
  });

  it("hover 不产生意图", () => {
    expect(parser.parsePointer(pointer({ gesture: "hover" }))).toBeNull();
  });
});

describe("InputParser.parseKey", () => {
  const parser = new InputParser();

  it("按键映射到命令动作", () => {
    expect(parser.parseKey("d")).toMatchObject({ domain: "command", action: "dance" });
    expect(parser.parseKey("s")?.action).toBe("music_toggle");
    expect(parser.parseKey("m")?.action).toBe("music_box");
    expect(parser.parseKey("q")?.action).toBe("set_quiet");
    expect(parser.parseKey("i")?.action).toBe("idle");
  });

  it("已注册命令的全部快捷键都能解析", () => {
    const expected: Record<string, string> = {
      t: "set_mischief",
      h: "greet",
      z: "sleep",
      j: "jump",
      c: "clear_icons",
      f: "feed",
      p: "pat",
    };
    for (const [key, action] of Object.entries(expected)) {
      expect(parser.parseKey(key)).toMatchObject({ domain: "command", action });
    }
  });

  it("大写按键同样识别", () => {
    expect(parser.parseKey("D")?.action).toBe("dance");
    expect(parser.parseKey("T")?.action).toBe("set_mischief");
  });

  it("未映射按键返回 null", () => {
    expect(parser.parseKey("x")).toBeNull();
  });
});

describe("InputParser.parseVoice", () => {
  const parser = new InputParser();

  it("跳舞关键词 → action/dance", () => {
    expect(parser.parseVoice("跳个舞吧")).toMatchObject({ domain: "action", action: "dance" });
  });

  it("音乐关键词 → music/play", () => {
    expect(parser.parseVoice("放音乐")).toMatchObject({ domain: "music", action: "play" });
  });

  it("安静关键词 → setting/quiet_mode", () => {
    expect(parser.parseVoice("安静一点")).toMatchObject({ domain: "setting", action: "quiet_mode" });
  });

  it("搜索关键词 → file/search", () => {
    expect(parser.parseVoice("帮我找文件")).toMatchObject({ domain: "file", action: "search" });
  });

  it("菜单关键词 → command/open_menu", () => {
    expect(parser.parseVoice("打开菜单")).toMatchObject({ domain: "command", action: "open_menu" });
  });

  it("无关键词 → chat/respond 兜底", () => {
    expect(parser.parseVoice("今天天气怎么样")).toMatchObject({ domain: "chat", action: "respond" });
  });
});

describe("InputParser.parse 统一入口", () => {
  const parser = new InputParser();

  it("按事件形状分派到指针/按键/语音解析", () => {
    expect(parser.parse(pointer({ gesture: "doubleTap" }))?.action).toBe("spin");
    expect(parser.parse(key("q"))?.action).toBe("set_quiet");
    expect(parser.parse(voice("放音乐"))?.domain).toBe("music");
  });
});
