/**
 * 本地音效合成：基于 Web Audio API 在浏览器内真实合成音效。
 * 无需外部资源，程序化生成脚步/欢呼/惊吓等声音。
 */
export class LocalSFX {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext)();
    }
    return this.ctx;
  }

  /** 合成一段音效并返回 AudioBuffer */
  synth(kind: "footstep" | "cheer" | "scare" | "happy"): Promise<AudioBuffer> {
    const ctx = this.getContext();
    const dur =
      kind === "footstep" ? 0.12 : kind === "cheer" ? 1.2 : kind === "scare" ? 0.5 : 0.8;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (kind === "footstep") {
      this.synthFootstep(data, ctx.sampleRate);
    } else if (kind === "cheer") {
      this.synthCheer(data, ctx.sampleRate);
    } else if (kind === "scare") {
      this.synthScare(data, ctx.sampleRate);
    } else {
      this.synthHappy(data, ctx.sampleRate);
    }
    return Promise.resolve(buffer);
  }

  /** 播放一段已合成的音效 */
  async play(kind: "footstep" | "cheer" | "scare" | "happy"): Promise<void> {
    const ctx = this.getContext();
    if (ctx.state === "suspended") await ctx.resume();
    const buffer = await this.synth(kind);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = 0.5;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  }

  private synthFootstep(data: Float32Array, sr: number): void {
    // 短促低频脚步
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 40);
      data[i] = Math.sin(2 * Math.PI * 90 * t) * env;
    }
  }

  private synthCheer(data: Float32Array, sr: number): void {
    // 上扬欢呼
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const f = 500 + t * 400;
      data[i] = (Math.sin(2 * Math.PI * f * t) + Math.sin(2 * Math.PI * f * 1.5 * t) * 0.5) *
        0.4 *
        Math.min(1, t * 5) *
        Math.max(0, 1 - t * 0.8);
    }
  }

  private synthScare(data: Float32Array, sr: number): void {
    // 低频惊吓
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      data[i] = Math.sin(2 * Math.PI * (120 + t * 60) * t) * 0.8 * Math.max(0, 1 - t * 2);
    }
  }

  private synthHappy(data: Float32Array, sr: number): void {
    // 双音跳动
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const note = Math.sin(2 * Math.PI * 523 * t) + Math.sin(2 * Math.PI * 784 * t) * 0.6;
      data[i] = note * 0.3 * Math.max(0, 1 - t * 1.2);
    }
  }

  dispose(): void {
    if (this.ctx) this.ctx.close();
    this.ctx = null;
  }
}
