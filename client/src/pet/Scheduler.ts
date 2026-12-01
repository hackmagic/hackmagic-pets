/**
 * 渲染调度器：把「逻辑步进」与「画面渲染」拆成两个独立频率。
 *
 * 改造前的问题（`PetScene.loop` 老实现）：
 *
 * ```
 * const dt = clock.getDelta();      // 跟显示器刷新率绑死
 * behavior.update(dt); actions.update(dt); ...
 * usePetStore.setPetState(state);   // 每帧新建对象、每帧通知订阅者
 * renderer.render(...);
 * requestAnimationFrame(loop);      // 60Hz 永不停
 * ```
 *
 * 逻辑、渲染、React 状态推送三件事共用一个 60Hz 的时钟，导致：
 * 待机时也在满帧渲染（24h 常驻的桌面宠物白白耗电），
 * 且每帧向 store 写入一个新对象，订阅者必然重渲染。
 *
 * 这个类把三件事解耦：
 *
 * - **逻辑**按固定步长推进（默认 30Hz），与刷新率无关；
 * - **渲染**按目标帧率限流，可随场景降到 30/15/8/4fps；
 * - **状态推送**由调用方按需节流。
 *
 * 设计成不碰 DOM、不碰 THREE 的纯调度器，是为了能在 jsdom 里用假时钟
 * 精确断言节奏——否则「降帧有没有生效」只能靠肉眼看。
 */

/** 逻辑步进固定频率：行为状态机 30Hz 足够，动作插值按 dt 走所以不受影响。 */
export const LOGIC_HZ = 30;
/** 固定步长（秒） */
export const LOGIC_STEP = 1 / LOGIC_HZ;
/** 单帧最多补几步：断点恢复/切回前台时不吃巨额 dt 追帧 */
export const MAX_STEPS_PER_FRAME = 3;
/** 单帧 dt 上限（秒）：切回前台时避免宠物瞬移 */
export const MAX_DELTA = 0.1;

/** 节流档位 */
export type PowerMode = "high" | "balanced" | "saver";

/**
 * 目标帧率判定输入。
 *
 * 全部用显式字段而不是去读全局状态，是因为调度器要能在测试里被摆布，
 * 且「为什么这一帧是 8fps」必须能从入参推导出来，不依赖隐藏状态。
 */
export interface FpsContext {
  /** 已暂停（窗口隐藏/托盘）—— 返回 0 表示完全不渲染 */
  paused: boolean;
  /** 省电模式 */
  powerMode: PowerMode;
  /** 窗口不可见/失焦/被遮挡 */
  visible: boolean;
  /** 交互截止时间戳（performance.now 语义）；早于 now 表示不在交互中 */
  interactingUntil: number;
  /** 安静模式（用户主动设置，比普通待机更省） */
  quietMode: boolean;
  /** 当前行为状态 */
  behavior: "idle" | "quiet" | "mischief" | "active";
  /** 连续无交互时长（毫秒） */
  idleForMs: number;
}

/**
 * 按场景选目标帧率。
 *
 * 档位与设计文档 B2 表格一致，但补了原表格漏掉的 `quiet` 分支——
 * 安静模式本应比待机更省，若落进默认 30fps，用户主动开的省电就成了摆设。
 */
export function targetFps(ctx: FpsContext, now: number): number {
  if (ctx.paused) return 0;
  if (ctx.powerMode === "saver") return 8;
  if (!ctx.visible) return 4;
  // 交互中一律满帧：降帧会让点击/拖拽手感变糊
  if (now < ctx.interactingUntil) return 60;
  if (ctx.quietMode || ctx.behavior === "quiet") return 8;
  if (ctx.behavior === "idle" && ctx.idleForMs > 90_000) return 15;
  return 30;
}

/** 一次 tick 的执行结果，供调用方与测试观察 */
export interface TickResult {
  /** 本次应当执行固定步进的次数 */
  steps: number;
  /** 本次是否应当渲染 */
  render: boolean;
  /** 本次使用的目标帧率（0 = 暂停） */
  fps: number;
}

/**
 * 固定步长 + 渲染限流的调度器。
 *
 * 用法：
 * ```ts
 * const sched = new Scheduler();
 * const frame = (nowMs: number) => {
 *   const r = sched.tick(nowMs, ctx);
 *   for (let i = 0; i < r.steps; i++) stepLogic(LOGIC_STEP);
 *   if (r.render) draw();
 * };
 * ```
 */
export class Scheduler {
  /** 累积的未消费时间（秒） */
  private acc = 0;
  /** 上一帧时间戳（毫秒） */
  private last = 0;
  /** 是否已经过第一帧。
   *
   * 不能用 `last === 0` 当哨兵：performance.now() 在页面刚加载时
   * 完全可能返回 0 或小于 1 的值，那样首帧判定会被重复触发。
   */
  private started = false;
  /** 上一次真正渲染的时间戳（毫秒） */
  private lastRender = 0;
  /** 是否已经渲染过至少一帧（首帧必须立即画，否则窗口空白） */
  private firstRenderDone = false;

  /** 重置时间基准。切回前台/恢复定时器前必须调用，否则会补一屏巨额步进。 */
  reset(now: number): void {
    this.last = now;
    this.lastRender = now;
    this.started = true;
    this.acc = 0;
  }

  /** 当前累积时间（秒），仅供测试与诊断 */
  get pending(): number {
    return this.acc;
  }

  /**
   * 推进一帧。
   *
   * @param now 当前时间戳（毫秒，`performance.now()` 语义）
   * @param ctx 目标帧率判定输入
   * @returns 本帧应执行几步逻辑、是否渲染
   */
  tick(now: number, ctx: FpsContext): TickResult {
    const fps = targetFps(ctx, now);

    // 首帧：没有可用的 delta，但必须推进一次并渲染一帧，否则挂载后窗口是空的。
    // 暂停档例外——用户显式暂停时连首帧也不画。
    if (!this.started) {
      this.started = true;
      this.last = now;
      this.acc = 0;
      if (fps === 0) {
        return { steps: 0, render: false, fps };
      }
      this.firstRenderDone = true;
      this.lastRender = now;
      return { steps: 1, render: true, fps };
    }

    const raw = (now - this.last) / 1000;
    this.last = now;
    // dt 钳制：切回前台/断点恢复时 raw 可能是几十秒，直接喂给状态机会让宠物瞬移
    const dt = Math.min(Math.max(raw, 0), MAX_DELTA);

    this.acc += dt;

    // 暂停时不推进逻辑、不渲染，但要清空累积时间，恢复后不补跑
    if (fps === 0) {
      this.acc = 0;
      return { steps: 0, render: false, fps };
    }

    let steps = 0;
    while (this.acc >= LOGIC_STEP && steps < MAX_STEPS_PER_FRAME) {
      this.acc -= LOGIC_STEP;
      steps += 1;
    }
    // 追不上就丢，不累积（否则一旦卡顿就会永久落后于真实时间）
    if (this.acc > LOGIC_STEP * MAX_STEPS_PER_FRAME) this.acc = 0;

    // 渲染限流：用 -0.5ms 的容差吸收 requestAnimationFrame 的时间抖动，
    // 否则 1000/30 = 33.33ms 的节拍会与 16.67ms 的 rAF 节拍错开，实际掉到 20fps。
    const interval = 1000 / fps;
    const due = !this.firstRenderDone || now - this.lastRender >= interval - 0.5;
    if (due) {
      this.lastRender = now;
      this.firstRenderDone = true;
    }

    return { steps, render: due, fps };
  }
}
