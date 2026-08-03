/**
 * 动作生成器：按类型生成宠物骨骼动作帧序列。
 * 输出可直接被宠物动作系统播放的关键帧。
 */
export interface ActionPose {
  joint: string;
  rotation: [number, number, number];
  position?: [number, number, number];
}

export interface ActionFrame {
  t: number; // ms
  poses: ActionPose[];
}

export interface GeneratedAction {
  id: string;
  name: string;
  frames: ActionFrame[];
  durationMs: number;
}

const JOINTS = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r"];

export class StudioActionGen {
  generate(type: "dance" | "jump" | "idle" | "wave" = "idle"): GeneratedAction {
    const durationMs = type === "idle" ? 5000 : type === "jump" ? 1500 : 3000;
    const frames = this.synthesize(type, durationMs);
    return {
      id: `action_${type}_${Date.now()}`,
      name: this.title(type),
      frames,
      durationMs,
    };
  }

  private title(type: string): string {
    return (
      { dance: "跳舞", jump: "跳跃", idle: "待机摇摆", wave: "打招呼" }[type] ?? type
    );
  }

  private synthesize(type: string, durationMs: number): ActionFrame[] {
    const n = 12;
    const frames: ActionFrame[] = [];
    for (let i = 0; i < n; i++) {
      const phase = (i / (n - 1)) * 2 * Math.PI;
      const amp = type === "idle" ? 0.15 : type === "wave" ? 0.5 : 0.8;
      const speed = type === "idle" ? 0.6 : type === "jump" ? 1.4 : 2.0;
      const headY = Math.sin(phase * speed) * amp * 0.6;
      const armL = Math.sin(phase * speed) * amp;
      const armR = -Math.sin(phase * speed) * amp;
      const tail = Math.sin(phase * speed * 1.6) * amp * 0.7;
      const jumpY = type === "jump" ? Math.abs(Math.sin(phase * speed)) * amp * 0.4 : 0;

      const poses: ActionPose[] = JOINTS.map((joint) => {
        switch (joint) {
          case "head":
            return { joint, rotation: [0, headY, 0] };
          case "arm_l":
            return { joint, rotation: [0, 0, armL] };
          case "arm_r":
            return { joint, rotation: [0, 0, armR] };
          case "tail":
            return { joint, rotation: [0, tail, 0] };
          default:
            return {
              joint,
              rotation: [0, 0, 0],
              position: [0, jumpY, 0],
            };
        }
      });
      frames.push({
        t: Math.round((i / (n - 1)) * durationMs),
        poses,
      });
    }
    return frames;
  }
}
