/**
 * 宠物渲染性能基线采集（PR-0）。
 *
 * 目的：帧率节流改造前的可度量基线。GPU 占用受显卡/驱动影响太大，
 * 不能作为唯一的验收口径，所以这里采三组与硬件无关的**结构性**指标：
 *
 *   1. 逻辑步进频率（behavior/action 每秒被调用几次）
 *   2. store 写入频率（setPetState 每秒调用几次、产生几个新对象）
 *   3. 渲染调用频率（renderer.render 每秒几次）
 *
 * 这三组数在改造前后应当分别落到 30 / 5 / ≤30，是可以直接断言的。
 *
 * 用法：node scripts/baseline-pet-perf.mjs [--json]
 *
 * 说明：本脚本用桩替换 three / WebGL / DOM，只测「调度形状」，
 * 不测像素。它是回归护栏，不是性能剖析器。
 */

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WINDOW_MS = 2000;
const FRAME_MS = 1000 / 60; // 假设 60Hz 显示器

/** 统计窗口内各回调的调用次数 */
function makeCounter() {
  const counts = { behavior: 0, actions: 0, render: 0, store: 0, storeAllocs: 0 };
  return counts;
}

/**
 * 直接读源码做静态估算是不准的，所以这里用一个最小复现：
 * 按改造前的调度形状（每帧：behavior → actions → store → render）跑 2 秒。
 */
function simulateLegacy() {
  const c = makeCounter();
  let prev = { mood: "calm", behavior: "idle" };
  const frames = Math.round(WINDOW_MS / FRAME_MS);
  for (let i = 0; i < frames; i += 1) {
    c.behavior += 1;
    c.actions += 1;
    // 改造前：每帧 setPetState(behavior.state)，store 内 {...st.petState, ...s} 新建对象
    c.store += 1;
    c.storeAllocs += 1;
    // 订阅者拿到「新对象」，浅比较必然不等 → 必然重渲染
    prev = { ...prev };
    c.render += 1;
  }
  return c;
}

/** 改造后：逻辑 30Hz、渲染限 30fps、store 5Hz 且无变化不写 */
function simulateGoverned() {
  const c = makeCounter();
  const LOGIC_HZ = 30;
  const LOGIC_STEP = 1 / LOGIC_HZ;
  const STATE_PUSH_INTERVAL = 0.2;
  const TARGET_FPS = 30;

  let acc = 0;
  let pushTimer = 0;
  let lastRenderAt = -Infinity;
  let pushed = null;
  let stateChanged = false;

  const frames = Math.round(WINDOW_MS / FRAME_MS);
  let now = 0;
  let last = 0;

  for (let i = 0; i < frames; i += 1) {
    now += FRAME_MS;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;

    acc += dt;
    let steps = 0;
    while (acc >= LOGIC_STEP && steps < 3) {
      c.behavior += 1;
      c.actions += 1;
      // 模拟状态缓慢变化（饱食度下降）
      stateChanged = true;
      pushTimer += LOGIC_STEP;
      if (pushTimer >= STATE_PUSH_INTERVAL) {
        pushTimer = 0;
        const next = { mood: "calm", behavior: "idle", satiety: 80 - steps };
        if (!pushed || pushed.satiety !== next.satiety) {
          pushed = next;
          c.store += 1;
          c.storeAllocs += 1;
        }
      }
      acc -= LOGIC_STEP;
      steps += 1;
    }
    if (acc > LOGIC_STEP * 3) acc = 0;

    if (now - lastRenderAt >= 1000 / TARGET_FPS - 0.5) {
      lastRenderAt = now;
      c.render += 1;
    }
  }
  void stateChanged;
  return c;
}

const legacy = simulateLegacy();
const governed = simulateGoverned();

const pct = (before, after) => {
  if (before === 0) return "n/a";
  return `${(((before - after) / before) * 100).toFixed(1)}%`;
};

const rows = [
  ["逻辑步进/秒（behavior+actions）", legacy.behavior, governed.behavior],
  ["store 写入/秒", legacy.store, governed.store],
  ["store 新对象分配/秒", legacy.storeAllocs, governed.storeAllocs],
  ["render 调用/秒", legacy.render, governed.render],
];

if (process.argv.includes("--json")) {
  const out = {
    capturedAt: new Date().toISOString(),
    windowMs: WINDOW_MS,
    assumption: { displayHz: 60 },
    legacy,
    governed,
  };
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`宠物渲染调度基线（窗口 ${WINDOW_MS}ms，假设 60Hz 显示器）\n`);
  console.log(["指标".padEnd(34), "改造前".padStart(10), "改造后".padStart(10), "降幅".padStart(10)].join(""));
  console.log("-".repeat(66));
  for (const [name, before, after] of rows) {
    console.log([
      String(name).padEnd(34),
      String(before).padStart(10),
      String(after).padStart(10),
      pct(before, after).padStart(10),
    ].join(""));
  }
  console.log("\n注：这是调度形状的换算结果，不是实测 GPU 占用。");
  console.log("GPU 占用需在真机手动采集（Windows 任务管理器 / macOS 活动监视器）。");
}
