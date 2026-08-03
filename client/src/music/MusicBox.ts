import { MusicEngine } from "./MusicEngine";

/**
 * 八音盒：演示"动作 × 音乐 × 速度"联动。
 * 旋转角速度 → 音乐播放速率映射，转得越快音乐越快。
 */
export class MusicBox {
  private angle = 0;
  private angularVelocity = 0; // rad/s
  private lastAngle = 0;
  private targetRate = 1;

  constructor(private engine: MusicEngine) {}

  /** 由外部驱动旋转（如鼠标拖动），angle 为弧度 */
  drive(angle: number): void {
    this.lastAngle = this.angle;
    this.angle = angle;
    // 计算瞬时角速度
    this.angularVelocity = this.angle - this.lastAngle;
  }

  /** 每帧更新：根据角速度调节音乐速率 */
  update(dt: number): void {
    // 平滑角速度（衰减）
    this.angularVelocity *= 0.9;
    // 角速度 → 速率（线性映射，|ω| 越大越快）
    const absW = Math.abs(this.angularVelocity);
    const rate = 0.5 + Math.min(absW, 3) * 0.6; // 0.5 ~ 2.3
    this.targetRate += (rate - this.targetRate) * 0.2;
    this.engine.setRate(this.targetRate);
    void dt;
  }

  /** 旋转角度 */
  getAngle(): number {
    return this.angle;
  }

  /** 重置 */
  reset(): void {
    this.angle = 0;
    this.angularVelocity = 0;
    this.targetRate = 1;
    this.engine.setRate(1);
  }
}
