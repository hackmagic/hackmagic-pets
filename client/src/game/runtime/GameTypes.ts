/**
 * 游戏玩法契约层。
 *
 * 这层定义「一个游戏玩法」与「宿主」之间的边界，是整个宠物 × 游戏方案的
 * 核心契约（见 `docs/pet-game-prd.md` §3.2）。
 *
 * 三条设计约束（改这个文件前请先读完）：
 *
 * 1. **玩法不碰宠物**。`GameController` 只能描述游戏世界与目标，
 *    不能直接调 `PetRuntime.playAction`。宠物表现一律由宿主根据
 *    `GameSnapshot.lastEvent` 走统一映射层。这样同一套动作表现能服务
 *    所有玩法，也能服务 AI 自主决策。
 *
 * 2. **玩家与 AI 走同一条通路**。玩家输入和 AI 决策都被翻译成
 *    `PetIntent`，都走 `applyInput`。玩法代码完全不需要知道输入
 *    来自人还是机器——这是「宠物自主游玩」能低成本落地的关键。
 *
 * 3. **状态快照是只读的**。`snapshot()` 返回的是当前状态的一份拷贝，
 *    玩法内部不持有它的引用。表现层与 AI 每帧读它，但不该能改它。
 */

import type * as THREE from "three";

/**
 * 宠物可发出的意图。
 *
 * 玩家输入与 AI 决策统一产出这个类型。
 * 数值语义：`move` 的 dx/dy 是**本逻辑步的位移增量**（世界单位），
 * 不是速度也不是方向——把增量语义定死，玩法侧接物理引擎时不会被
 * 「到底要不要乘 dt」这种问题反复咬。
 */
export type PetIntent =
  | { type: "move"; dx: number; dy: number }
  | { type: "interact"; targetId: string }
  | { type: "idle" };

/** 游戏中的可交互目标（供 AI 决策与玩家点击拾取） */
export interface GameTarget {
  /** 目标 id；`applyInput({type:"interact"})` 时回传 */
  id: string;
  /** 目标类型，玩法自定义（如 "coin" / "hazard" / "exit"） */
  kind: string;
  /** 目标在逻辑世界中的坐标 */
  x: number;
  y: number;
  /** 目标对玩家的价值权重；AI 用它算效用 */
  value?: number;
  /** 风险权重；AI 用它算效用（越高越该避开） */
  risk?: number;
  /** 距离玩家（宠物）的距离；由宿主计算，避免玩法重复实现 */
  distance?: number;
}

/** 游戏过程中的显著事件，驱动宠物表情与动作 */
export type GameEvent = "pickup" | "hit" | "clear" | "fail" | "victory";

/**
 * 游戏状态快照。
 *
 * 表现层与 AI 每帧读它，但不该能改它——所以是纯数据。
 */
export interface GameSnapshot {
  score: number;
  lives: number;
  level: number;
  /**
   * 剩余时间（秒）。
   *
   * 无时间限制的玩法给 `Infinity`——但**不要直接把这个值送进 JSON**，
   * `JSON.stringify(Infinity)` 会变成 `null`。跨进程/跨端传输前请换成
   * `-1` 或 `null` 表示「无限制」。
   */
  timeLeft: number;
  /** 附近的可交互物，AI 用它做决策 */
  targets: GameTarget[];
  /** 上一个显著事件；无事件时为 undefined */
  lastEvent?: GameEvent;
  /**
   * 宠物在游戏世界中的坐标。
   *
   * 宿主把它映射到 3D 场景的 XZ 地面（而不是 XY）——
   * 2D 游戏的上方向对应场景的「向屏幕深处」，而场景 Y 是垂直方向，
   * 占用它会与跳跃/接触阴影的垂直偏移语义冲突。
   *
   * 玩法不填这个字段时，宿主保持宠物原地不动。
   */
  pet?: { x: number; y: number };
  /**
   * 移动约束（L3 引入，可选）。
   *
   * 玩法用它告诉 AI「本玩法只允许哪些方向移动」。没有它时，PetAgent
   * 会按二维平面决策；接落物这类只允许左右移动的玩法若不声明，
   * AI 发出的 dy 意图会被玩法裁掉，进而被误判成「卡住」。
   *
   * 这是玩法→AI 的只读提示，不影响玩家输入通路。
   */
  constraints?: {
    /** 只允许水平移动：AI 决策时忽略 y 维度 */
    horizontalOnly?: boolean;
  };
}

/** 玩法运行状态 */
export type GameStatus = "playing" | "won" | "lost" | "paused";

/**
 * 玩法与宿主之间的上下文。
 *
 * 宿主在 `init` 时注入。玩法通过它拿到宿主提供的服务，
 * 但**不通过它拿到宠物**——宠物不属于玩法。
 */
export interface GameContext {
  /** 玩法的 Three.js 场景；玩法把自己的对象加进来 */
  readonly scene: THREE.Scene;
  /** 宿主提供的相机（游戏相机，与桌宠展示机位不同） */
  readonly camera: THREE.PerspectiveCamera;
  /** 当前逻辑步的世界尺寸，玩法据此做边界判定 */
  readonly world: { width: number; height: number };
  /**
   * 报告一个显著事件。
   *
   * 宿主据此更新 `lastEvent` 并驱动宠物表现。玩法**不应该**直接
   * 操作宠物——这条通道是玩法表达「发生了什么」的唯一出口。
   */
  reportEvent(event: GameEvent): void;
  /**
   * 玩法主动结束（通关/失败）。
   *
   * 宿主会同步 `status` 并停止推进，但仍会继续渲染最后一帧。
   */
  finish(result: "won" | "lost"): void;
}
/**
 * 游戏玩法契约。
 *
 * 一个玩法实例的生命周期：`init` → 若干次 `update`/`applyInput` → `dispose`。
 * 宿主保证 `init` 只调用一次、`dispose` 只调用一次。
 */
export interface GameController {
  /** 玩法 id，全局唯一，用于存档与统计 */
  readonly id: string;
  /** 玩法标题（i18n key 或纯文本） */
  readonly title: string;
  /** 世界尺寸（逻辑坐标），宿主据此设置相机与边界 */
  readonly world: { width: number; height: number };
  /**
   * 玩法偏好的游戏机位（可选，L1 引入）。
   *
   * 桌宠展示机位离角色很近（FOV 36 / 距离 2.68），只够看角色，
   * 看不收集躲避的场地。玩法可以声明一个更高的跟随机位；
   * 不声明时宿主沿用 L0 的默认跟随偏移。
   */
  readonly camera?: {
    mode?: "follow" | "fixed" | "overview";
    followOffset?: { x: number; y: number; z: number };
    lookAtY?: number;
  };
  /** 初始化：玩法创建自己的场景对象 */
  init(ctx: GameContext): void;
  /** 每个逻辑步推进（固定步长，与渲染解耦） */
  update(dt: number): void;
  /** 宠物输入（玩家模式）或 AI 输入（自主模式）→ 意图 */
  applyInput(intent: PetIntent): void;
  /** 当前游戏状态快照，供表现层与 AI 决策读取 */
  snapshot(): GameSnapshot;
  /** 玩法结束状态 */
  readonly status: GameStatus;
  /**
   * 玩法主动结束。
   *
   * 可选：多数玩法会在 `update` 里自行判定结束条件（收集够了 / 命用完了），
   * 不需要宿主来通知。但有些玩法（如等待外部信号的解谜类）需要被
   * 主动叫停，这时实现它即可。
   *
   * 实现后应同步把 `status` 置为 "won" / "lost"。
   */
  finish?(result: "won" | "lost"): void;
  /** 释放资源 */
  dispose(): void;
}

/**
 * 玩法工厂。
 *
 * 宿主持有工厂而非实例，这样每次进入游戏都拿到干净状态，
 * 重开一局不需要额外写 reset 逻辑（玩法自己实现即可）。
 */
export type GameFactory = () => GameController;
