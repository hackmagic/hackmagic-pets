/**
 * 游戏宿主：玩法生命周期 + 状态管理 + 宠物表现映射。
 *
 * 宿主是「桌宠」与「游戏」之间的桥。它做四件事：
 *
 * 1. **玩法生命周期**：`start` 创建玩法实例并 init，`stop` dispose。
 *    玩法实例由工厂产出，每次进入都是干净状态。
 * 2. **状态聚合**：把玩法的 `snapshot()` 转成宿主持有的
 *    `GameState`，并处理事件驱动（拾取/受伤/过关）。
 * 3. **宠物表现映射**：把游戏事件翻译成宠物动作与表情。
 *    这是宿主独占的职责——玩法不碰宠物（见 GameTypes.ts 的约束 1）。
 * 4. **降级保护**：玩法抛异常时不能让桌宠崩掉，必须回退。
 *
 * 宿主**不负责渲染**。渲染仍由 PetScene 的主循环负责，宿主只在
 * 逻辑步进里被调用（见 `PetScene.stepLogic` 的游戏分支）。
 * 这样「一个场景两个循环」的问题从根上避免——只有一个 rAF。
 */

import {
  type GameContext,
  type GameController,
  type GameEvent,
  type GameFactory,
  type GameSnapshot,
  type GameStatus,
  type GameTarget,
  type PetIntent,
} from "./GameTypes";

/** 宿主对外暴露的游戏状态 */
export interface GameState {
  /** 当前玩法的 id；无游戏时为 null */
  gameId: string | null;
  status: GameStatus;
  score: number;
  lives: number;
  level: number;
  timeLeft: number;
  /** 上一个显著事件 */
  lastEvent?: GameEvent;
}

/** 宠物表现请求（宿主发给表现层，不直接碰 runtime） */
export interface PetPerformance {
  /** 动作 id，对应 PresetActions / glTF clip */
  action?: string;
  /** 表情，对应 PetRuntime 的 PetExpression */
  expression?: string;
  /** 是否循环播放动作 */
  loop?: boolean;
}

/** 宿主的外部依赖（由 PetScene 注入） */
export interface GameHostDeps {
  /** 玩法要用的 Three.js 场景 */
  scene: import("three").Scene;
  /** 玩法要用的相机 */
  camera: import("three").PerspectiveCamera;
  /** 触发宠物表现（动作 + 表情） */
  perform(p: PetPerformance): void;
  /** 记录一条动作日志 */
  log?(message: string): void;
}

/**
 * 事件 → 表现映射表。
 *
 * 动作 id 全部取自现有 `PresetActions` 与 glb 内嵌 clip
 * （idle/dance/jump/spin/greet/alert/thinking），第一版不需要新资源。
 */
const EVENT_PERFORMANCE: Record<GameEvent, PetPerformance> = {
  pickup: { action: "spin", expression: "excited", loop: false },
  hit: { action: "alert", expression: "angry", loop: false },
  clear: { action: "dance", expression: "happy", loop: false },
  fail: { action: "idle", expression: "normal", loop: false },
  victory: { action: "dance", expression: "excited", loop: false },
};

/**
 * 事件 → 表现冷却时间（毫秒）。
 *
 * 没有冷却的话，连续拾取 10 个金币会让宠物连续播 10 次 spin，
 * 动作互相打断，看起来像抽搐。冷却期内同一事件只表现一次。
 */
const EVENT_COOLDOWN_MS: Record<GameEvent, number> = {
  pickup: 400,
  hit: 800,
  clear: 1000,
  fail: 2000,
  victory: 2000,
};

export class GameHost {
  private controller: GameController | null = null;
  private deps: GameHostDeps;

  /** 上报的显著事件（由玩法通过 GameContext.reportEvent 调用） */
  private pendingEvent: GameEvent | null = null;
  /** 事件表现冷却计时（毫秒，宿主内累积） */
  private eventCooldown = 0;

  private state: GameState = {
    gameId: null,
    status: "playing",
    score: 0,
    lives: 0,
    level: 1,
    timeLeft: 0,
  };

  constructor(deps: GameHostDeps) {
    this.deps = deps;
  }

  /** 当前是否处于游戏中 */
  get active(): boolean {
    return this.controller !== null;
  }

  /** 当前状态快照 */
  get current(): GameState {
    return { ...this.state };
  }

  /** 当前玩法实例（只读） */
  get currentController(): GameController | null {
    return this.controller;
  }

  /**
   * 进入游戏。
   *
   * 重复调用时先 stop 旧的——避免上一个玩法泄漏（场景对象没 dispose
   * 会一直挂在场景里，占着 GPU 内存）。
   */
  start(factory: GameFactory): void {
    if (this.controller) this.stop();

    const controller = factory();
    this.controller = controller;
    this.pendingEvent = null;
    this.eventCooldown = 0;

    const ctx: GameContext = {
      scene: this.deps.scene,
      camera: this.deps.camera,
      world: controller.world,
      reportEvent: (event) => {
        this.pendingEvent = event;
      },
      finish: (result) => {
        controller.finish?.(result);
      },
    };

    try {
      controller.init(ctx);
    } catch (err) {
      // init 失败：不能让桌宠崩在这里，降级成「没在玩」
      this.deps.log?.(`游戏初始化失败，已回退到桌宠模式：${describeError(err)}`);
      this.controller = null;
      this.resetState();
      return;
    }

    this.resetState();
    this.state.gameId = controller.id;
    this.state.status = controller.status;
    this.syncFromSnapshot();
  }

  /** 退出游戏，释放玩法资源 */
  stop(): void {
    const controller = this.controller;
    this.controller = null;
    this.pendingEvent = null;
    if (!controller) return;
    try {
      controller.dispose();
    } catch (err) {
      this.deps.log?.(`游戏清理失败（不影响退出）：${describeError(err)}`);
    }
    this.resetState();
  }

  /**
   * 逻辑步进（固定步长，由 PetScene 调用）。
   *
   * 包含玩法推进、快照同步、事件表现三件事。
   * 整体包了 try/catch：玩法崩了要能降级，不能连带桌宠一起崩。
   */
  update(dt: number): void {
    const controller = this.controller;
    if (!controller) return;

    this.eventCooldown = Math.max(0, this.eventCooldown - dt * 1000);

    try {
      controller.update(dt);
    } catch (err) {
      this.deps.log?.(`玩法更新异常，已中止本局：${describeError(err)}`);
      this.stop();
      return;
    }

    this.state.status = controller.status;
    this.syncFromSnapshot();

    // 事件表现：玩法状态结束前播最后一次（胜利/失败）
    this.flushEvent();
  }

  /**
   * 施加宠物意图（玩家输入或 AI 决策）。
   *
   * 两条来源走同一条通路——这是设计约束 2 的落地点。
   */
  applyIntent(intent: PetIntent): void {
    const controller = this.controller;
    if (!controller) return;
    try {
      controller.applyInput(intent);
    } catch (err) {
      this.deps.log?.(`玩法输入处理异常：${describeError(err)}`);
    }
  }

  /**
   * 宿主持有的、可交互目标列表（带距离）。
   *
   * 距离由宿主算而不是玩法算：玩法的坐标系定义各不相同，
   * 宿主是唯一知道「宠物在世界哪里」的地方。
   */
  targetsWithDistance(petX: number, petY: number): GameTarget[] {
    const controller = this.controller;
    if (!controller) return [];
    let snapshot: GameSnapshot;
    try {
      snapshot = controller.snapshot();
    } catch {
      return [];
    }
    return snapshot.targets.map((t) => ({
      ...t,
      distance: Math.hypot(t.x - petX, t.y - petY),
    }));
  }

  private syncFromSnapshot(): void {
    const controller = this.controller;
    if (!controller) return;
    let snapshot: GameSnapshot;
    try {
      snapshot = controller.snapshot();
    } catch (err) {
      this.deps.log?.(`玩法快照读取异常：${describeError(err)}`);
      return;
    }
    this.state.score = snapshot.score;
    this.state.lives = snapshot.lives;
    this.state.level = snapshot.level;
    // Infinity 会被 JSON.stringify 变成 null，跨端同步时会失去「无限制」语义。
    // 统一换成 -1 表示「无时间限制」，让状态永远可安全序列化。
    this.state.timeLeft = Number.isFinite(snapshot.timeLeft) ? snapshot.timeLeft : -1;
    if (snapshot.lastEvent) this.state.lastEvent = snapshot.lastEvent;
  }

  /**
   * 消费待表现事件。
   *
   * 冷却期内同类型事件只表现一次；但**状态终止事件**（won/lost）
   * 必须播出来——那是本局最有表现力的一刻，不能被冷却吃掉。
   *
   * 只保留**一个**待表现事件而不是队列：玩法在同一逻辑步里连报
   * 多个事件时，取最后一个（最新的状态最贴近当前画面）。
   * 队列在这里没有收益——表现侧本来就受冷却约束，前一个事件
   * 大概率会被冷却吃掉。
   */
  private flushEvent(): void {
    const event = this.pendingEvent;
    if (!event) return;
    this.pendingEvent = null;

    const isTerminal = this.state.status === "won" || this.state.status === "lost";
    if (!isTerminal && this.eventCooldown > 0) return;

    const perf = EVENT_PERFORMANCE[event];
    if (!perf) return;

    this.deps.perform(perf);
    this.eventCooldown = EVENT_COOLDOWN_MS[event] ?? 500;
  }

  private resetState(): void {
    this.state = {
      gameId: null,
      status: "playing",
      score: 0,
      lives: 0,
      level: 1,
      timeLeft: 0,
    };
  }
}

/** 把任意异常转成可读字符串 */
function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
