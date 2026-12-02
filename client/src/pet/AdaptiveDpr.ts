/**
 * DPR 自适应降档决策器（PR-4 / B4）。
 *
 * 为什么单独成模块：`PetScene` 里的三维对象没法在 jsdom 里构造，
 * 而「连续 2s 帧时间超阈值才降档、恢复要更长的低负载窗口」这种
 * 带滞回的逻辑，靠肉眼看画面根本验不准。拆成纯函数式决策器后可以
 * 用假时钟精确断言，渲染循环只负责把结果应用到 renderer。
 *
 * 策略（对齐 docs/gltf-pipeline-framerate-plan.md B4）：
 * - 帧时间用 EWMA 平滑，避免单帧 GC 抖动立刻降档；
 * - 平均 > 22ms 持续 2s → 降一档（2 → 1.5 → 1）；
 * - 平均 < 14ms 持续 5s → 升一档（滞回区间 14~22ms 不动）；
 * - 每次档位变化后清空计时，防止在新档位上立刻继续降/升。
 */

/** 允许的渲染倍率档位；1 是底线，再低会让文字与轮廓发糊。 */
export type DprLevel = 2 | 1.5 | 1;

const LEVELS: DprLevel[] = [2, 1.5, 1];

/** 超过该平均帧时间开始累计「慢」时长（ms） */
export const SLOW_FRAME_MS = 22;
/** 低于该平均帧时间开始累计「快」时长（ms） */
export const FAST_FRAME_MS = 14;
/** 连续慢多久降档（ms） */
export const DOWNGRADE_AFTER_MS = 2000;
/** 连续快多久升档（ms）——刻意比降档长 2.5 倍，形成滞回 */
export const UPGRADE_AFTER_MS = 5000;
/** EWMA 平滑系数，0.15 约等于 6~7 帧窗口 */
const SMOOTHING = 0.15;

export interface DprDecision {
  /** 本帧之后应使用的档位 */
  level: DprLevel;
  /** 是否发生了降档（供日志与性能面板留痕） */
  downgraded: boolean;
  /** 是否发生了升档 */
  restored: boolean;
  /** 平滑后的平均帧时间（ms） */
  avgFrameMs: number;
}

/**
 * 有状态的 DPR 决策器。
 *
 * `sample()` 每帧调用一次，传入**真实渲染间隔**（不是逻辑步长）。
 * 帧间隔异常大（切后台、断点）时由调用方钳制后再传入。
 */
export class AdaptiveDpr {
  private index: number;
  private avg = 16.7;
  private slowMs = 0;
  private fastMs = 0;

  /** @param initial 初始档位；设备物理 DPR 更低时由调用方在应用侧取 min */
  constructor(initial: DprLevel = 2) {
    const i = LEVELS.indexOf(initial);
    this.index = i < 0 ? 0 : i;
  }

  get level(): DprLevel {
    return LEVELS[this.index];
  }

  /** 平滑后的帧时间，供性能面板显示 */
  get averageMs(): number {
    return this.avg;
  }

  /** 档位切换后重置计时，避免新档位上立刻再次触发 */
  resetTimers(): void {
    this.slowMs = 0;
    this.fastMs = 0;
  }

  sample(frameMs: number): DprDecision {
    if (!Number.isFinite(frameMs) || frameMs <= 0) {
      return { level: this.level, downgraded: false, restored: false, avgFrameMs: this.avg };
    }
    this.avg += (frameMs - this.avg) * SMOOTHING;
    this.slowMs = this.avg > SLOW_FRAME_MS ? this.slowMs + frameMs : 0;
    this.fastMs = this.avg < FAST_FRAME_MS ? this.fastMs + frameMs : 0;

    let downgraded = false;
    let restored = false;

    if (this.slowMs >= DOWNGRADE_AFTER_MS && this.index < LEVELS.length - 1) {
      this.index += 1;
      downgraded = true;
      this.resetTimers();
    } else if (this.fastMs >= UPGRADE_AFTER_MS && this.index > 0) {
      this.index -= 1;
      restored = true;
      this.resetTimers();
    }

    return { level: this.level, downgraded, restored, avgFrameMs: this.avg };
  }
}
