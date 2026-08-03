import { JointId } from "../PetModel";

/** 单帧关节姿态 */
export interface BonePose {
  joint: JointId;
  rotation: [number, number, number];
  position?: [number, number, number];
}

/** 关键帧：在某个时间点的姿态集合 */
export interface KeyFrame {
  /** 帧内包含的所有关节姿态 */
  poses: BonePose[];
}

/** 动作脚本：一系列关键帧 + 动画参数 */
export interface ActionScript {
  id: string;
  name: string;
  frames: KeyFrame[];
  duration: number; // 总时长 ms
  loops: number; // 循环次数（-1 = 无限）
  speed: number; // 播放倍速
  music?: {
    trackId: string;
    beatSync?: boolean;
  };
  fx?: {
    sound: string;
    at: number; // 触发时刻 ms
  };
  trigger: "command" | "pet" | "ai" | "custom";
}

/** 动作系统状态 */
export interface ActionState {
  current: ActionScript | null;
  time: number; // 当前时间 ms
  playing: boolean;
  scriptList: ActionScript[];
}

export type { JointId };
