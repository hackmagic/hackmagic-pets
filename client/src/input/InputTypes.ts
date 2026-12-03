/** 输入来源 */
export type InputSource = "mouse" | "click" | "touch" | "keyboard" | "voice";

/** 手势类型 */
export type Gesture = "tap" | "doubleTap" | "longPress" | "drag" | "flick" | "hover";

/** 鼠标/触摸事件 */
export interface PointerEventData {
  source: "mouse" | "touch" | "keyboard";
  x: number;
  y: number;
  dx: number;
  dy: number;
  speed: number; // 移动速度 px/frame
  gesture: Gesture;
  targetZone?: string; // 命中宠物热区
}

/** 按键事件 */
export interface KeyEventData {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  repeated: boolean;
  /** true 表示这是 keyup（游戏模式用它维护「按住持续移动」的按键集合） */
  released?: boolean;
}

/** 语音事件（本地初筛后） */
export interface VoiceEventData {
  text: string;
  confidence: number;
  intents: string[]; // 初步识别的意图关键词
}

/** 统一输入事件 */
export type InputEvent =
  | PointerEventData
  | KeyEventData
  | VoiceEventData;

/** 输入处理器签名 */
export type InputHandler = (e: InputEvent) => void;

/** 宠物热区定义 */
export interface HotZone {
  id: string;
  label: string;
}
