/**
 * 运行时性能计数。
 *
 * 存在的理由：改造前后的差异（60fps 常驻 vs 分档限流）**必须以数字验收**，
 * 而浏览器里没有现成的「这个 WebGL 画布每秒画了几帧」指标：
 *
 * - 数 `requestAnimationFrame` 不行：headless / 高刷屏上 rAF 会跑到 200fps+，
 *   它反映浏览器回调频率，不是出图频率；
 * - 钩 `WebGLRenderingContext.prototype.clear` 不行：场景设了 `scene.background`
 *   时 three 用画背景平面代替清屏，`clear` 根本不调用；
 * - 钩 `drawElements` 受 three 内部状态缓存影响，不可靠。
 *
 * 所以由渲染循环自己记账——它知道「这一帧我真的调了 render()」。
 *
 * 计数是单调累加的、无 DOM 依赖、O(1)，可以直接用于长期在线的桌面宠物。
 * DEV 下挂到 `window.__petStats`，供真机实测脚本与性能面板读取。
 */

/** 单调累加的运行时计数 */
export interface PetRuntimeStats {
  /** 实际执行 `renderer.render()` 的次数 */
  frames: number;
  /** 固定步长逻辑推进的次数 */
  logicSteps: number;
  /** 向 store 推送状态的次数 */
  statePushes: number;
  /** 因渲染限流被跳过的帧数 */
  skippedRenders: number;
  /** 最近一次生效的目标帧率（0 = 暂停） */
  targetFps: number;
  /** 当前实际渲染倍率（已含自适应降档） */
  dpr: number;
  /** 最近一次渲染的 draw call 数 */
  drawCalls: number;
  /** 最近一次渲染的三角面数 */
  triangles: number;
  /** WebGL 内存计数：几何体 / 贴图 */
  geometries: number;
  textures: number;
  /** DPR 降档记录（含升档，供性能面板与日志留痕） */
  dprChanges: Array<{ at: number; from: number; to: number; avgFrameMs: number }>;
  /** 统计起点（performance.now） */
  since: number;
}

export const petStats: PetRuntimeStats = {
  frames: 0,
  logicSteps: 0,
  statePushes: 0,
  skippedRenders: 0,
  targetFps: 0,
  dpr: 1,
  drawCalls: 0,
  triangles: 0,
  geometries: 0,
  textures: 0,
  dprChanges: [],
  since: typeof performance !== "undefined" ? performance.now() : 0,
};

/** 归零（测试与性能面板「重新采样」用） */
export function resetPetStats(): void {
  petStats.frames = 0;
  petStats.logicSteps = 0;
  petStats.statePushes = 0;
  petStats.skippedRenders = 0;
  petStats.targetFps = 0;
  petStats.since = typeof performance !== "undefined" ? performance.now() : 0;
}

/** 计算窗口内的速率（每秒） */
export function petStatsRates(now = performance.now()): {
  elapsedSec: number;
  fps: number;
  logicHz: number;
  pushesPerSec: number;
} {
  const elapsedSec = Math.max((now - petStats.since) / 1000, 1e-6);
  return {
    elapsedSec,
    fps: petStats.frames / elapsedSec,
    logicHz: petStats.logicSteps / elapsedSec,
    pushesPerSec: petStats.statePushes / elapsedSec,
  };
}

/**
 * DEV 下把计数挂到 window，让真机脚本能读到。
 *
 * 用 `import.meta.env.DEV`（不能写成 `import.meta.env?.DEV`：可选链会让
 * Vite 的静态替换失效，运行时拿到 undefined，全局就永远挂不上去）。
 * 生产包里不该多一个全局，性能面板走模块内 import，不需要全局引用。
 */
if (typeof window !== "undefined" && import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__petStats = {
    petStats,
    resetPetStats,
    petStatsRates,
  };
}
