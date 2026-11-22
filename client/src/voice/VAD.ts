/**
 * VAD（Voice Activity Detection）本地静音切分。
 *
 * 纯逻辑实现：不依赖 Web Audio / DOM，便于单测与复用。
 * 调用方按固定帧长（默认 50ms）送入帧能量（RMS），本类负责判定：
 * - `speech-start`：连续有声达到 `minSpeechMs`
 * - `speech-end`：有声后静音持续达到 `endSilenceMs`（尾部静音不计入时长）
 * - `max-duration`：单句超过 `maxUtteranceMs` 强制切分（防止无限录音）
 * - `speech-discard`：一句话过短（噪声），调用方应丢弃该片段
 *
 * 作用：只在检测到有效语音后才上传音频片段到服务端 ASR，避免发送静音、
 * 节省带宽与线上模型调用成本（本地初筛）。
 */

export interface VadOptions {
  /** 语音能量阈值（RMS，0~1） */
  threshold: number;
  /** 连续超过阈值多久判定为语音开始（ms） */
  minSpeechMs: number;
  /** 语音后静音持续多久判定一句话结束（ms） */
  endSilenceMs: number;
  /** 短于该时长的片段视为噪声丢弃（ms） */
  minUtteranceMs: number;
  /** 单句最长时长，超过则强制切分（ms） */
  maxUtteranceMs: number;
}

export const defaultVadOptions: VadOptions = {
  threshold: 0.02,
  minSpeechMs: 120,
  endSilenceMs: 700,
  minUtteranceMs: 300,
  maxUtteranceMs: 12000,
};

export type VadEventType =
  | "none"
  | "speech-start"
  | "speech-end"
  | "max-duration"
  | "speech-discard";

export interface VadEvent {
  type: VadEventType;
  /** 事件时间戳（ms，使用调用方传入的时间轴） */
  at: number;
  /** 一句话时长（speech-end / max-duration 有效，已扣除尾部静音） */
  durationMs: number;
}

/** 计算时域帧的 RMS 能量（纯函数） */
export function rms(frames: Float32Array): number {
  if (!frames.length) return 0;
  let sum = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const v = frames[i];
    sum += v * v;
  }
  return Math.sqrt(sum / frames.length);
}

/** 本地语音活动检测器 */
export class VoiceActivityDetector {
  private opts: VadOptions;
  private speechStartedAt = -1;
  private voicedMs = 0;
  private silentMs = 0;

  constructor(opts: Partial<VadOptions> = {}) {
    this.opts = { ...defaultVadOptions, ...opts };
  }

  get options(): VadOptions {
    return this.opts;
  }

  /** 是否处于一句话中间 */
  get inSpeech(): boolean {
    return this.speechStartedAt >= 0;
  }

  /** 重置状态（一句话结束后调用） */
  reset(): void {
    this.speechStartedAt = -1;
    this.voicedMs = 0;
    this.silentMs = 0;
  }

  /**
   * 送入一帧能量。
   * @param level 当前帧 RMS（0~1）
   * @param at 当前时间戳（ms）
   * @param frameMs 帧时长（ms，默认 50）
   */
  push(level: number, at: number, frameMs = 50): VadEvent {
    const voiced = level >= this.opts.threshold;

    if (!this.inSpeech) {
      this.voicedMs = voiced ? this.voicedMs + frameMs : 0;
      if (this.voicedMs >= this.opts.minSpeechMs) {
        this.speechStartedAt = at - this.voicedMs;
        this.silentMs = 0;
        return { type: "speech-start", at: this.speechStartedAt, durationMs: 0 };
      }
      return { type: "none", at, durationMs: 0 };
    }

    const elapsed = at - this.speechStartedAt;
    if (elapsed >= this.opts.maxUtteranceMs) {
      this.reset();
      return { type: "max-duration", at, durationMs: elapsed };
    }

    if (voiced) {
      this.silentMs = 0;
    } else {
      this.silentMs += frameMs;
    }

    if (this.silentMs >= this.opts.endSilenceMs) {
      const durationMs = elapsed - this.silentMs;
      this.reset();
      if (durationMs < this.opts.minUtteranceMs) {
        // 太短：判为噪声，调用方应丢弃该片段（不上传）
        return { type: "speech-discard", at, durationMs };
      }
      return { type: "speech-end", at, durationMs };
    }

    return { type: "none", at, durationMs: elapsed };
  }
}
