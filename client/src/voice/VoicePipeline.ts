/**
 * 语音输入编排：统一管理「浏览器识别」与「服务端 ASR」两条通道。
 *
 * - `browser`：Web Speech API（实时、免上传，浏览器支持时优先）
 * - `server` ：本地 VAD 静音切分 → `POST /api/ai/voice-parse` → 线上 ASR（浏览器不支持时的兜底）
 * - `none`   ：当前环境两者皆不可用
 *
 * 错误以「code」形式抛出，由 UI 层映射到 i18n 文案，避免在逻辑层嵌入文案。
 */

import { ApiError, api } from "../api/client";
import { VoiceCapture, type VoiceCaptureErrorCode } from "./VoiceCapture";
import { VoiceRecognizer } from "./VoiceRecognizer";

/** 识别引擎配置：auto=优先浏览器、browser=仅浏览器、server=仅服务端 */
export type VoiceEngine = "auto" | "browser" | "server";
/** 实际生效的通道 */
export type VoiceMode = "browser" | "server" | "none";
export type VoiceStatus = "idle" | "listening" | "speech" | "recognizing";

/** 语音错误码（对应 i18n key `voice.<code>`） */
export type VoiceErrorCode =
  | "micDenied"
  | "unsupported"
  | "captureFailed"
  | "asrUnavailable"
  | "networkError"
  | "empty"
  | "badAudio"
  | "needLogin";

export interface VoicePipelineHandlers {
  /** 识别到文本（source 标明来源通道） */
  onText: (text: string, source: "browser" | "server") => void;
  /** 唤醒词命中 */
  onWake?: () => void;
  /** 状态变化（用于 UI 提示） */
  onStatus?: (status: VoiceStatus) => void;
  /** 异常（code → i18n） */
  onError?: (code: VoiceErrorCode) => void;
}

function mapCaptureError(code: VoiceCaptureErrorCode): VoiceErrorCode {
  if (code === "mic-denied") return "micDenied";
  if (code === "unsupported") return "unsupported";
  return "captureFailed";
}

function mapApiError(e: unknown): VoiceErrorCode {
  if (e instanceof ApiError) {
    if (e.reason === "asr_unavailable") return "asrUnavailable";
    if (e.reason === "asr_empty") return "empty";
    if (e.reason === "ai_service_down") return "networkError";
    if (e.status === 401) return "needLogin";
    if (e.status === 400) return "badAudio";
    return "networkError";
  }
  return "networkError";
}

export class VoicePipeline {
  private recognizer = new VoiceRecognizer();
  private capture: VoiceCapture | null = null;
  private engine: VoiceEngine;
  private mode: VoiceMode = "none";
  private active = false;
  private lang = "zh-CN";
  private handlers: VoicePipelineHandlers | null = null;

  constructor(engine: VoiceEngine = "auto") {
    this.engine = engine;
  }

  /** 是否正在监听 */
  get isRunning(): boolean {
    return this.active;
  }

  /** 当前实际通道 */
  get currentMode(): VoiceMode {
    return this.mode;
  }

  /** 切换引擎配置（下一轮 start 生效） */
  setEngine(engine: VoiceEngine): void {
    this.engine = engine;
  }

  setLanguage(lang: string): void {
    this.lang = lang;
    this.recognizer.setLanguage(lang);
  }

  /** 依据配置与运行环境解析实际通道 */
  resolveMode(): VoiceMode {
    const browser = this.recognizer.supported;
    const server = VoiceCapture.supported;
    if (this.engine === "browser") return browser ? "browser" : "none";
    if (this.engine === "server") return server ? "server" : "none";
    return browser ? "browser" : server ? "server" : "none";
  }

  /** 当前环境是否存在可用通道 */
  get supported(): boolean {
    return this.resolveMode() !== "none";
  }

  /** 开始监听 */
  async start(handlers: VoicePipelineHandlers): Promise<void> {
    if (this.active) return;
    const mode = this.resolveMode();
    this.mode = mode;
    this.handlers = handlers;
    if (mode === "none") {
      handlers.onError?.("unsupported");
      return;
    }
    this.active = true;
    if (mode === "browser") {
      this.startBrowser(handlers);
      return;
    }
    await this.startServer(handlers);
  }

  /** 停止监听并释放麦克风 */
  stop(): void {
    const handlers = this.handlers;
    this.active = false;
    if (this.mode === "browser") this.recognizer.stop();
    this.capture?.stop();
    this.capture = null;
    handlers?.onStatus?.("idle");
    this.handlers = null;
  }

  dispose(): void {
    this.stop();
    this.recognizer.dispose();
  }

  private startBrowser(handlers: VoicePipelineHandlers): void {
    handlers.onStatus?.("listening");
    this.recognizer.start(
      (text) => {
        if (this.active) handlers.onText(text, "browser");
      },
      () => handlers.onWake?.(),
    );
  }

  private async startServer(handlers: VoicePipelineHandlers): Promise<void> {
    const capture = new VoiceCapture({
      onUtterance: (blob) => {
        void this.recognize(blob, handlers);
      },
      onState: (state) => {
        if (!this.active) return;
        handlers.onStatus?.(state === "speech" ? "speech" : "listening");
      },
      onError: (code) => handlers.onError?.(mapCaptureError(code)),
    });
    this.capture = capture;
    await capture.start();
    if (!capture.running) {
      // 启动失败（权限/兼容性）：已通过 onError 上报，这里复位
      this.capture = null;
      this.active = false;
      this.mode = "none";
    }
  }

  /** 上传片段并识别 */
  private async recognize(blob: Blob, handlers: VoicePipelineHandlers): Promise<void> {
    if (!api.isLoggedIn) {
      handlers.onError?.("needLogin");
      return;
    }
    handlers.onStatus?.("recognizing");
    try {
      const result = await api.parseVoice(blob, {
        language: this.lang,
        filename: blob.type.includes("ogg") ? "voice.ogg" : "voice.webm",
      });
      const text = (result.text ?? "").trim();
      if (text) handlers.onText(text, "server");
      else handlers.onError?.("empty");
    } catch (e) {
      handlers.onError?.(mapApiError(e));
    } finally {
      if (this.active) handlers.onStatus?.("listening");
    }
  }
}
