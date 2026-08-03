import { AudioTrack, EffectConfig } from "./MusicTypes";

/**
 * 音乐引擎：基于 Web Audio API 实现导入/播放/剪辑/音高/速度/效果器。
 * 与 3D 场景解耦，通过事件回调通知播放进度。
 */
export class MusicEngine {
  private ctx: AudioContext | null = null;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private startOffset = 0;
  private startTime = 0;
  private pausedAt = 0;
  private track: AudioTrack | null = null;
  private playing = false;

  private listeners: ((t: number, d: number) => void)[] = [];

  constructor() {}

  /** 初始化（用户手势后调用以解锁音频） */
  ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext)();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  onProgress(cb: (current: number, duration: number) => void): void {
    this.listeners.push(cb);
  }

  /** 导入音频文件 */
  async importFile(file: File, name?: string): Promise<AudioTrack> {
    const ctx = this.ensureContext();
    const arrayBuf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf);
    this.buffer = decoded;
    const track: AudioTrack = {
      id: `track_${Date.now()}`,
      name: name ?? file.name,
      src: URL.createObjectURL(file),
      trim: { start: 0, end: decoded.duration },
      loop: null,
      pitch: 0,
      rate: 1,
      volume: 0.8,
      effects: [],
    };
    this.track = track;
    return track;
  }

  /** 加载轨道数据（不播放） */
  loadBuffer(track: AudioTrack, audioBuffer: AudioBuffer): void {
    this.buffer = audioBuffer;
    this.track = track;
  }

  /** 播放 */
  play(track: AudioTrack, buffer?: AudioBuffer): void {
    const ctx = this.ensureContext();
    if (buffer) this.buffer = buffer;
    if (!this.buffer) return;
    this.stop();
    this.track = track;

    // 构建音频图：source -> pitch -> filters/compressor -> gain -> destination
    this.source = ctx.createBufferSource();
    this.source.buffer = this.buffer;

    // 音高：使用 playbackRate（简单半音映射）+ detune
    this.source.playbackRate.value = track.rate;
    this.source.detune.value = track.pitch * 100;

    let node: AudioNode = this.source;

    // 效果器链
    this.filters = [];
    for (const fx of track.effects) {
      if (!fx.enabled) continue;
      if (fx.type === "eq") {
        const f = ctx.createBiquadFilter();
        f.type = "peaking";
        f.frequency.value = fx.params.frequency ?? 1000;
        f.gain.value = fx.params.gain ?? 0;
        this.filters.push(f);
        node.connect(f);
        node = f;
      } else if (fx.type === "compressor") {
        const c = ctx.createDynamicsCompressor();
        c.threshold.value = fx.params.threshold ?? -20;
        c.ratio.value = fx.params.ratio ?? 4;
        node.connect(c);
        node = c;
      }
    }

    // 音量
    this.gainNode = ctx.createGain();
    this.gainNode.gain.value = track.volume;
    node.connect(this.gainNode);
    this.gainNode.connect(ctx.destination);

    // 播放（剪辑区间）
    const startAt = track.trim.start;
    this.startOffset = startAt + this.pausedAt;
    this.startTime = ctx.currentTime;
    this.pausedAt = 0;
    this.source.start(0, this.startOffset);
    this.playing = true;

    // 播放结束回调
    this.source.onended = () => {
      this.playing = false;
      this.notify();
    };
  }

  /** 暂停 */
  pause(): void {
    if (!this.source || !this.ctx) return;
    this.playing = false;
    this.pausedAt = this.getCurrentTime();
    this.source.stop();
    this.source.disconnect();
    this.source = null;
  }

  /** 停止 */
  stop(): void {
    this.playing = false;
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        /* already stopped */
      }
      this.source.disconnect();
      this.source = null;
    }
    this.pausedAt = 0;
  }

  /** 设置音量 */
  setVolume(v: number): void {
    if (this.gainNode) this.gainNode.gain.value = v;
    if (this.track) this.track.volume = v;
  }

  /** 设置播放速率（八音盒联动入口） */
  setRate(rate: number): void {
    if (this.source && this.track) {
      this.source.playbackRate.value = rate;
      this.track.rate = rate;
    }
  }

  /** 设置音高 */
  setPitch(semitones: number): void {
    if (this.source && this.track) {
      this.source.detune.value = semitones * 100;
      this.track.pitch = semitones;
    }
  }

  /** 应用剪辑区间 */
  setTrim(start: number, end: number): void {
    if (!this.track) return;
    this.track.trim = { start, end };
  }

  /** 应用效果器链（需重播生效） */
  setEffects(effects: EffectConfig[]): void {
    if (!this.track) return;
    this.track.effects = effects;
    if (this.source && this.track && this.playing) {
      this.play(this.track, this.buffer ?? undefined);
    }
  }

  /** 当前播放时间 */
  getCurrentTime(): number {
    if (!this.ctx || !this.source) return 0;
    return this.startOffset + (this.ctx.currentTime - this.startTime);
  }

  /** 是否正在播放 */
  isPlaying(): boolean {
    return this.playing;
  }

  get currentTrack(): AudioTrack | null {
    return this.track;
  }

  private notify(): void {
    const d = this.buffer ? this.buffer.duration : 0;
    this.listeners.forEach((l) => l(this.getCurrentTime(), d));
  }

  dispose(): void {
    this.stop();
    this.listeners = [];
    if (this.ctx) void this.ctx.close();
  }
}
