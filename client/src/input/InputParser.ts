import { InputEvent, PointerEventData } from "./InputTypes";

/** 解析后的语义意图 */
export interface ParsedIntent {
  domain:
    | "chat"
    | "action"
    | "music"
    | "file"
    | "command"
    | "setting"
    | "pet";
  action: string;
  params: Record<string, unknown>;
  confidence: number;
  source: string;
}

/** 宠物热区 → 交互意图映射 */
const ZONE_ACTIONS: Record<string, string> = {
  head: "pat_head",
  body: "hug",
  arm_l: "wave",
  arm_r: "wave",
};

/**
 * 输入解析器：将原始输入解析为语义意图。
 * - 鼠标手势 → 拖拽/甩动/点击意图
 * - 键盘 → 快速命令意图
 * - 语音文本 → 关键词意图（简单本地 NLU，云端可增强）
 */
export class InputParser {
  /** 解析鼠标/触摸手势 */
  parsePointer(e: PointerEventData): ParsedIntent | null {
    const g = e.gesture;
    const zone = e.targetZone;

    switch (g) {
      case "tap":
        return {
          domain: "pet",
          action: zone ? ZONE_ACTIONS[zone] ?? "interact" : "interact",
          params: { x: e.x, y: e.y },
          confidence: 0.9,
          source: "click",
        };
      case "doubleTap":
        return {
          domain: "pet",
          action: "spin",
          params: {},
          confidence: 0.85,
          source: "click",
        };
      case "longPress":
        return {
          domain: "command",
          action: "open_menu",
          params: {},
          confidence: 0.8,
          source: "click",
        };
      case "flick":
        return {
          domain: "pet",
          action: "throw_icons",
          params: { speed: e.speed },
          confidence: 0.85,
          source: "mouse",
        };
      case "drag":
        return {
          domain: "pet",
          action: "rotate",
          params: { dx: e.dx, dy: e.dy },
          confidence: 0.8,
          source: "mouse",
        };
      default:
        return null;
    }
  }

  /** 解析键盘 → 命令意图 */
  parseKey(key: string): ParsedIntent | null {
    // 与 CommandSystem 的预设命令一一对应（action 名也保持一致）。
    // 键盘事件最终由 PetScene 交给 CommandSystem.execute("key", key) 匹配，
    // 这里返回非空 intent 是「该键属于快速命令」的门禁。
    const map: Record<string, string> = {
      d: "dance",
      s: "music_toggle",
      m: "music_box",
      q: "set_quiet",
      i: "idle",
      t: "set_mischief",
      h: "greet",
      z: "sleep",
      j: "jump",
      c: "clear_icons",
      f: "feed",
      p: "pat",
    };
    const action = map[key.toLowerCase()];
    if (!action) return null;
    return {
      domain: "command",
      action,
      params: {},
      confidence: 0.95,
      source: "click",
    };
  }

  /** 解析语音文本 → 意图（本地关键词 NLU） */
  parseVoice(text: string): ParsedIntent {
    const t = text.toLowerCase();
    if (/跳|舞|dance/.test(t)) {
      return { domain: "action", action: "dance", params: {}, confidence: 0.8, source: "voice" };
    }
    if (/音乐|放歌|play|music|歌/.test(t)) {
      return { domain: "music", action: "play", params: {}, confidence: 0.8, source: "voice" };
    }
    if (/安静|quiet|静/.test(t)) {
      return { domain: "setting", action: "quiet_mode", params: {}, confidence: 0.8, source: "voice" };
    }
    if (/找|搜索|文件|search|file/.test(t)) {
      return { domain: "file", action: "search", params: { query: t }, confidence: 0.7, source: "voice" };
    }
    if (/菜单|命令|command|menu/.test(t)) {
      return { domain: "command", action: "open_menu", params: {}, confidence: 0.8, source: "voice" };
    }
    return { domain: "chat", action: "respond", params: { text }, confidence: 0.5, source: "voice" };
  }

  /** 统一解析入口 */
  parse(e: InputEvent): ParsedIntent | null {
    if ("gesture" in e) return this.parsePointer(e as PointerEventData);
    if ("key" in e) return this.parseKey(e.key);
    if ("text" in e) return this.parseVoice(e.text);
    return null;
  }
}
