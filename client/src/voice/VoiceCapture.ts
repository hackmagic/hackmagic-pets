/**
 * 麦克风采集：Web Audio 能量分析 + 本地 VAD 静音切分 + MediaRecorder 片段录制。
 *
 * 流程：周期性采样时域能量 → VAD 判定一句起止 → 有语音才录制 → 断句后产出音频 Blob。
 * 用途：为「服务端 ASR」模式提供「本地初筛 + 静音切分」，避免上传静音与超长音频。
 */

import { rms, VoiceActivityDetector, type VadOptions } from "./VAD";

export type VoiceCaptureErrorCode = "unsupported" | "mic-denied" | "recorder-error";
export type VoiceCaptureState = "listening" | "speech" | "idle";

export interface VoiceCaptureHandlers {
  /** 一句话结束（已扣除尾部静音），交付音频片段 */
  onUtterance: (blob: Blob, durationMs: number) => void;
  /** 状态变化：聆听中 / 检测到语音 / 空闲 */
  onState?: (state: VoiceCaptureState) => void;
  /** 采集异常（权限/兼容性/录制器） */
  onError?: (code: VoiceCaptureErrorCode) => void;
}

/** 能量采样帧长（ms） */
const FRAME_MS = 50;

/** 录制 MIME 候选（Chrome 系优先 opus/webm，Firefox 用 ogg） */
const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
];

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const m of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return undefined;
}

export class VoiceCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer: Float32Array<ArrayBuffer> | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private vad: VoiceActivityDetector;
  private active = false;
  private startedAt = 0;
  private pendingDurationMs = 0;
  private emitOnStop = true;

  constructor(
    private handlers: VoiceCaptureHandlers,
    vadOptions?: Partial<VadOptions>,
  ) {
    this.vad = new VoiceActivityDetector(vadOptions);
  }

  /** 当前环境是否支持麦克风采集 */
  static get supported(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof MediaRecorder !== "undefined" &&
      typeof navigator !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia
    );
  }


  /** 启动采集（需用户手势触发，否则浏览器会拒绝麦克风权限） */
  async start(): Promise<void> {
    if (this.active) return;
    if (!VoiceCapture.supported) {
      this.handlers.onError?.("unsupported");
      return;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      this.handlers.onError?.("mic-denied");
      return;
    }

    const w = window as unknown as {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    const Ctor = w.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) {
      this.handlers.onError?.("unsupported");
      this.releaseStream();
      return;
    }

    try {
      this.ctx = new Ctor();
      const source = this.ctx.createMediaStreamSource(this.stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      this.analyser = analyser;
      this.buffer = new Float32Array(analyser.fftSize);
    } catch {
      this.handlers.onError?.("recorder-error");
      this.stop();
      return;
    }

    this.vad.reset();
    this.startedAt = Date.now();
    this.active = true;
    this.timer = setInterval(this.tick, FRAME_MS);
    this.handlers.onState?.("listening");
  }

  /** 停止采集并释放设备（已录制的片段会被丢弃） */
  stop(): void {
    this.active = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const rec = this.recorder;
    if (rec) {
      try {
        rec.onstop = null;
        rec.stop();
      } catch {
        /* ignore */
      }
      this.recorder = null;
    }
    this.chunks = [];
    this.vad.reset();
    this.releaseStream();
    this.closeContext();
    this.handlers.onState?.("idle");
  }

  dispose(): void {
    this.stop();
  }

  /** 能量采样循环：驱动 VAD 与录制开关 */
  private tick = (): void => {
    const analyser = this.analyser;
    const buffer = this.buffer;
    if (!analyser || !buffer) return;

    analyser.getFloatTimeDomainData(buffer);
    const level = rms(buffer);
    const at = Date.now() - this.startedAt;
    const event = this.vad.push(level, at, FRAME_MS);

    if (event.type === "speech-start") {
      this.handlers.onState?.("speech");
      this.startRecorder();
    } else if (event.type === "speech-end" || event.type === "max-duration") {
      this.stopRecorder(event.durationMs, true);
    } else if (event.type === "speech-discard") {
      // 过短（噪声）：丢弃，不上传
      this.stopRecorder(event.durationMs, false);
    }
  };

  get running(): boolean {
    return this.active;
  }

  private startRecorder(): void {
    if (!this.stream || this.recorder) return;
    try {
      const mime = pickMimeType();
      const rec = mime
        ? new MediaRecorder(this.stream, { mimeType: mime })
        : new MediaRecorder(this.stream);
      this.chunks = [];
      rec.ondataavailable = (e: BlobEvent) => {
        if (e.data && e.data.size > 0) this.chunks.push(e.data);
      };
      rec.onstop = () => {
        const durationMs = this.pendingDurationMs;
        const shouldEmit = this.emitOnStop;
        const type = rec.mimeType || mime || "audio/webm";
        const parts = this.chunks;
        this.recorder = null;
        this.chunks = [];
        this.pendingDurationMs = 0;
        if (!shouldEmit || parts.length === 0) return;
        const blob = new Blob(parts, { type });
        if (blob.size > 0) this.handlers.onUtterance(blob, durationMs);
      };
      rec.onerror = () => {
        this.recorder = null;
        this.chunks = [];
        this.handlers.onError?.("recorder-error");
      };
      this.recorder = rec;
      rec.start();
    } catch {
      this.recorder = null;
      this.handlers.onError?.("recorder-error");
    }
  }

  private stopRecorder(durationMs: number, emit: boolean): void {
    this.pendingDurationMs = durationMs;
    this.emitOnStop = emit;
    if (this.active) this.handlers.onState?.("listening");
    const rec = this.recorder;
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      this.recorder = null;
    }
  }

  private releaseStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  private closeContext(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.analyser = null;
    this.buffer = null;
    if (ctx) {
      ctx.close().catch(() => {
        /* ignore */
      });
    }
  }
}

