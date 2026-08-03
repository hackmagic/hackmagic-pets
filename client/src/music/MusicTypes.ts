/** 效果器链节点类型 */
export type EffectType = "eq" | "compressor" | "reverb";

/** 效果器配置 */
export interface EffectConfig {
  type: EffectType;
  enabled: boolean;
  params: Record<string, number>;
}

/** 音频轨道配置 */
export interface AudioTrack {
  id: string;
  name: string;
  src: string;
  trim: { start: number; end: number }; // 剪辑区间（秒）
  loop: { from: number; to: number } | null;
  pitch: number; // 半音偏移 -12..12
  rate: number; // 播放速率 0.5..2
  volume: number; // 0..1
  effects: EffectConfig[];
}

/** 音乐播放器状态 */
export interface MusicState {
  current: AudioTrack | null;
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  tracks: AudioTrack[];
}

/** 效果器工厂参数 */
export const defaultEffects: EffectConfig[] = [
  { type: "eq", enabled: true, params: { frequency: 1000, gain: 0 } },
  { type: "compressor", enabled: false, params: { threshold: -20, ratio: 4 } },
];
