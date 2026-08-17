import { JointId, PetModel } from "../PetModel";
import { ActionScript, KeyFrame } from "./ActionTypes";
import { getPresetAction, presetActions } from "./PresetActions";

/** 关节动画可调节参数（图形化调节器使用） */
export interface ActionTweaks {
  amplitude: number; // 幅度 0-2
  speed: number; // 速度 0.5-2
}

/**
 * 动作系统：负责播放/循环/插值动作脚本，并驱动宠物关节。
 * 通过 tweaks 支持图形化实时调节。
 */
export class ActionSystem {
  current: ActionScript | null = null;
  playing = false;
  private t = 0; // 当前帧内时间（含循环）
  private frameIndex = 0;
  private loopCount = 0;
  private tweaks: ActionTweaks = { amplitude: 1, speed: 1 };
  private onComplete: (() => void) | null = null;

  constructor(private pet: PetModel) {}

  /** 获取内置动作脚本列表 */
  get scripts(): ActionScript[] {
    return presetActions;
  }

  /** 设置图形化调节参数 */
  setTweaks(t: Partial<ActionTweaks>): void {
    this.tweaks = { ...this.tweaks, ...t };
  }

  /** 播放指定动作脚本 */
  play(script: ActionScript, onComplete?: () => void): void {
    this.stop();
    this.current = script;
    this.playing = true;
    this.t = 0;
    this.frameIndex = 0;
    this.loopCount = 0;
    this.onComplete = onComplete ?? null;
    this.applyFrame(script.frames[0] ?? { poses: [] });
  }

  /** 通过 id 播放预设动作 */
  playById(id: string, onComplete?: () => void): boolean {
    const script = getPresetAction(id);
    if (!script) return false;
    this.play(script, onComplete);
    return true;
  }

  /** 停止当前动作并复位关节 */
  stop(): void {
    this.playing = false;
    this.current = null;
    if (this.onComplete) {
      const cb = this.onComplete;
      this.onComplete = null;
      cb();
    }
    this.resetJoints();
  }

  /** 暂停 */
  pause(): void {
    this.playing = false;
  }

  /** 恢复 */
  resume(): void {
    if (this.current) this.playing = true;
  }

  /** 停止所有动作 */
  stopAll(): void {
    this.stop();
  }

  /** 按动作 id/类型停止动作 */
  stopByTypes(types: string[]): void {
    if (!this.current) return;
    if (types.includes(this.current.id) || types.includes(this.current.trigger)) {
      this.stop();
    }
  }

  /** 当前播放的动作脚本（供中断策略判断） */
  get currentTrigger(): string | undefined {
    return this.current?.trigger;
  }

  private resetJoints(): void {
    const ids = Object.values(JointId) as JointId[];
    ids.forEach((id) => this.pet.resetJoint(id));
  }

  /** 每帧更新：根据时间推进帧 */
  update(dt: number): void {
    if (!this.playing || !this.current) return;

    const script = this.current;
    const frameDuration =
      script.frames.length > 0
        ? (script.duration / script.frames.length) * (1 / this.tweaks.speed)
        : 0;

    // 速度调节：播放倍速作用于帧推进
    this.t += dt * 1000 * this.tweaks.speed;

    let next = Math.floor(this.t / frameDuration);
    if (frameDuration <= 0) {
      next = this.frameIndex + 1;
      this.t = 0;
    }

    if (next >= script.frames.length) {
      // 本段完成
      this.loopCount += 1;
      if (script.loops !== -1 && this.loopCount >= script.loops) {
        this.stop();
        return;
      }
      // 循环：回到开头
      this.t = 0;
      next = 0;
    }

    if (next !== this.frameIndex && next < script.frames.length) {
      this.frameIndex = next;
      this.applyFrame(script.frames[next]);
    }
  }

  /** 应用某一帧的姿态到关节 */
  private applyFrame(frame: KeyFrame): void {
    frame.poses.forEach((pose) => {
      const amp = this.tweaks.amplitude;
      this.pet.setJointRotation(
        pose.joint,
        pose.rotation[0] * amp,
        pose.rotation[1] * amp,
        pose.rotation[2] * amp,
      );
      if (pose.position) {
        this.pet.setJointPosition(
          pose.joint,
          pose.position[0],
          pose.position[1] * amp,
          pose.position[2],
        );
      }
    });
  }

  /** 从外部脚本数据注册/加载自定义动作（AI 生成） */
  loadCustomScript(script: ActionScript): void {
    // 自定义动作可直接播放
    // TODO: 持久化到配置
    void script;
  }
}
