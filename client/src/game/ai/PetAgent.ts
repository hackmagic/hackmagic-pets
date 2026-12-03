/**
 * L2 宠物自主游玩：效用函数决策器。
 *
 * 它只做一件事：读 `GameSnapshot` + 宠物状态 → 产出 `PetIntent`。
 * 产出的意图与玩家按键走**完全同一条** `applyIntent` 通路，
 * 玩法不需要知道输入来自人还是机器（见 GameTypes.ts 约束 2）。
 *
 * 决策优先级（从高到低）：
 *   1. 避险    —— 危险物进入排斥半径时，逃离优先于一切收集
 *   2. 脱困    —— 长时间没移动（撞墙/被夹住）时强制换方向
 *   3. 休息    —— 疲惫且不在冷却中时短暂停顿，让能量回血
 *   4. 收集    —— 按效用函数选目标：价值 - 距离 - 风险 + 无聊探索奖励
 *
 * 设计约束：
 * - **纯逻辑**：不 import three、不碰 PetRuntime/DOM，单测可确定性复现。
 * - **确定性**：不用 Math.random，脱困方向按计数器交替，方便回归测试。
 * - **有锁定**：目标不会每帧重选（否则会左右抖动），但危险规避每帧实时算。
 *
 * 效用函数对应 PRD §4.2：
 *   score = value - distance*cost - risk + boredom*explore - fatigue*distance
 */

import type { GameSnapshot, GameTarget, PetIntent } from "../runtime/GameTypes";

/** 决策需要的宠物状态子集（直接传 PetBehavior.state 即可） */
export interface PetAgentPetState {
  readonly energy: number;
  readonly boredom: number;
  readonly satiety: number;
}

/** 一次决策的输入 */
export interface PetAgentInput {
  readonly snapshot: GameSnapshot;
  /** 宠物当前逻辑坐标（来自 snapshot.pet 或宿主记录） */
  readonly pet: { x: number; y: number };
  readonly petState: PetAgentPetState;
  readonly world: { width: number; height: number };
  /** 逻辑步长（秒）；用于决策冷却与卡住判定 */
  readonly dt: number;
}

/** 可调参数；测试可用它构造确定性场景 */
export interface PetAgentTuning {
  /** 目标重选间隔（秒）。间隔内锁定当前目标，避免抖动 */
  decisionInterval: number;
  /** 危险物排斥半径（世界单位） */
  hazardAvoidRadius: number;
  /** 危险物排斥权重 */
  hazardWeight: number;
  /** 目标价值权重 */
  valueWeight: number;
  /** 每世界单位的距离惩罚 */
  distancePenalty: number;
  /** 目标自身风险权重 */
  riskPenalty: number;
  /** 无聊时探索奖励权重（乘以 boredom/100 与距离） */
  exploreWeight: number;
  /** 能量低于此值开始疲惫 */
  lowEnergy: number;
  /** 饱食度低于此值加重疲惫 */
  lowSatiety: number;
  /** 疲惫到什么程度触发休息（0-1） */
  restThreshold: number;
  /** 单次休息时长（秒） */
  restSeconds: number;
  /** 两次休息之间的冷却（秒） */
  restCooldown: number;
  /** 连续多少秒几乎没位移算卡住 */
  stuckSeconds: number;
  /** 卡住时的最小位移（低于它算没动） */
  stuckEpsilon: number;
  /** 脱困方向保持时长（秒） */
  escapeSeconds: number;
}

export const DEFAULT_AGENT_TUNING: PetAgentTuning = {
  decisionInterval: 0.2,
  hazardAvoidRadius: 1.6,
  hazardWeight: 3.5,
  valueWeight: 10,
  distancePenalty: 1,
  riskPenalty: 4,
  exploreWeight: 0.9,
  lowEnergy: 40,
  lowSatiety: 30,
  restThreshold: 0.75,
  restSeconds: 0.8,
  restCooldown: 10,
  stuckSeconds: 0.8,
  stuckEpsilon: 0.02,
  escapeSeconds: 0.7,
};

/** 当前决策形态；供 UI 显示「宠物正在做什么」与调试探针断言 */
export type AgentMode = "seek" | "flee" | "rest" | "stuck" | "patrol" | "idle";

export interface AgentDecisionInfo {
  mode: AgentMode;
  targetId: string | null;
  /** 当前锁定目标的效用分；无目标时为 0 */
  score: number;
}

/** 危险物判定：契约里 risk > 0 或 kind 明确标为 hazard */
function isHazard(t: GameTarget): boolean {
  return (t.risk ?? 0) > 0 || t.kind === "hazard";
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 自主决策器。每次进入游戏 `reset()` 一次；一局内持续持有锁定/冷却状态。
 */
export class PetAgent {
  private cfg: PetAgentTuning;
  private lockedTargetId: string | null = null;
  private retargetIn = 0;
  private restFor = 0;
  private restCooldown = 0;
  private stuckFor = 0;
  private escapeFor = 0;
  private escapeSign = 1;
  private lastPet: { x: number; y: number } | null = null;
  /** 上一步是否产出了移动意图；只有「想动却没动」才算卡住 */
  private lastIntentWasMove = false;
  private info: AgentDecisionInfo = { mode: "idle", targetId: null, score: 0 };

  constructor(tuning: Partial<PetAgentTuning> = {}) {
    this.cfg = { ...DEFAULT_AGENT_TUNING, ...tuning };
  }

  /** 当前决策快照（拷贝，防止外部改内部状态） */
  get decision(): AgentDecisionInfo {
    return { ...this.info };
  }

  /** 换局/退出时清空所有锁定与计时 */
  reset(): void {
    this.lockedTargetId = null;
    this.retargetIn = 0;
    this.restFor = 0;
    this.restCooldown = 0;
    this.stuckFor = 0;
    this.escapeFor = 0;
    this.escapeSign = 1;
    this.lastPet = null;
    this.lastIntentWasMove = false;
    this.info = { mode: "idle", targetId: null, score: 0 };
  }

  /**
   * 计算单个目标的效用分。
   *
   * 公开是为了单测可以直接断言公式的方向性（近 > 远、高价值 > 低价值、
   * 无聊时远处加分、疲惫时远处减分），而不必绕整个状态机。
   */
  scoreTarget(
    target: GameTarget,
    input: PetAgentInput,
    fatigue: number,
  ): number {
    const d = distance(input.pet, target);
    const boredom = clamp(input.petState.boredom / 100, 0, 1);
    const value = (target.value ?? 1) * this.cfg.valueWeight;
    const risk = (target.risk ?? 0) * this.cfg.riskPenalty;
    // 无聊 → 愿意跑远一点探索；疲惫 → 远目标额外扣分（倾向就近/休息）
    const explore = boredom * this.cfg.exploreWeight * d;
    const tired = fatigue * this.cfg.distancePenalty * d;
    return value - d * this.cfg.distancePenalty - risk + explore - tired;
  }

  /** 疲惫程度 0-1：能量为主，饱食度为辅 */
  fatigueOf(petState: PetAgentPetState): number {
    const lowEnergy = clamp(
      (this.cfg.lowEnergy - petState.energy) / Math.max(1, this.cfg.lowEnergy),
      0,
      1,
    );
    const hungry = clamp(
      (this.cfg.lowSatiety - petState.satiety) / Math.max(1, this.cfg.lowSatiety),
      0,
      1,
    );
    return clamp(lowEnergy * 0.7 + hungry * 0.3, 0, 1);
  }

  /** 每一步调用；返回本逻辑步的宠物意图 */
  decide(input: PetAgentInput): PetIntent {
    const { snapshot, pet, petState, world, dt } = input;
    if (!Number.isFinite(dt) || dt <= 0) return this.finish({ type: "idle" }, "idle", null, 0);

    // 玩法声明的水平约束：把目标 y 投影到宠物所在高度，
    // 后续所有距离/方向计算自然只剩 x 维度。这样 AI 不会发出
    // 被玩法裁掉的 dy 意图，也就不会误判成「卡住」。
    const horizontalOnly = snapshot.constraints?.horizontalOnly === true;
    const effectiveTargets = horizontalOnly
      ? snapshot.targets.map((t) => ({ ...t, y: pet.y }))
      : snapshot.targets;

    this.retargetIn = Math.max(0, this.retargetIn - dt);
    this.restCooldown = Math.max(0, this.restCooldown - dt);
    this.restFor = Math.max(0, this.restFor - dt);
    this.escapeFor = Math.max(0, this.escapeFor - dt);

    // 结算判定不在决策器：GameSnapshot 没有 status 字段，
    // 宿主（GameHost.state.status）才是终止的权威。调用方应在非 playing 时
    // 停止调用 decide；这里只防御性处理「没命了」这一通用信号。
    if (snapshot.lives <= 0) {
      return this.finish({ type: "idle" }, "idle", null, 0);
    }

    // ── 1. 避险：每帧实时算，不受目标锁定影响 ──────────────────
    const flee = this.computeFlee(pet, effectiveTargets);
    if (flee) {
      return this.finish(normalizeIntent(flee), "flee", null, 0);
    }

    // ── 2. 脱困：撞墙/被夹住时强制换方向 ───────────────────────
    this.updateStuck(pet, dt);
    if (this.escapeFor > 0) {
      const dir = this.escapeDirection(pet, world);
      return this.finish(dir, "stuck", null, 0);
    }

    // ── 3. 休息：疲惫且不在冷却中，短暂休息后回血 ──────────────
    const fatigue = this.fatigueOf(petState);
    if (
      this.restFor <= 0 &&
      this.restCooldown <= 0 &&
      fatigue >= this.cfg.restThreshold
    ) {
      this.restFor = this.cfg.restSeconds;
      this.restCooldown = this.cfg.restCooldown + this.cfg.restSeconds;
    }
    if (this.restFor > 0) {
      return this.finish({ type: "idle" }, "rest", null, 0);
    }

    // ── 4. 收集：按效用选目标（带锁定，避免抖动） ──────────────
    const candidates = effectiveTargets.filter((t) => !isHazard(t));
    if (candidates.length === 0) {
      this.lockedTargetId = null;
      // 场上只剩危险物时**不要原地待机**：接落物这类玩法会因此白白等到超时。
      // 巡逻到「离所有危险物最远的空位」，既是安全站位，也更接近下一个
      // 生成点。L2 的收集躲避收齐金币后宿主会结算，不会走到这里。
      const patrol = this.patrolDirection(pet, effectiveTargets, world);
      if (patrol) return this.finish(patrol, "patrol", null, 0);
      return this.finish({ type: "idle" }, "idle", null, 0);
    }

    const stillThere = candidates.some((t) => t.id === this.lockedTargetId);
    if (this.retargetIn <= 0 || !stillThere) {
      let best: GameTarget | null = null;
      let bestScore = -Infinity;
      for (const t of candidates) {
        const s = this.scoreTarget(t, input, fatigue);
        if (s > bestScore) {
          bestScore = s;
          best = t;
        }
      }
      this.lockedTargetId = best?.id ?? null;
      this.retargetIn = this.cfg.decisionInterval;
    }

    const target = candidates.find((t) => t.id === this.lockedTargetId);
    if (!target) {
      return this.finish({ type: "idle" }, "idle", null, 0);
    }
    const score = this.scoreTarget(target, input, fatigue);
    this.info = { mode: "seek", targetId: target.id, score };
    const toTarget = { type: "move" as const, dx: target.x - pet.x, dy: target.y - pet.y };
    if (Math.hypot(toTarget.dx, toTarget.dy) < 1e-6) {
      return this.finish({ type: "idle" }, "seek", target.id, score);
    }
    return this.finish(normalizeIntent(toTarget), "seek", target.id, score);
  }

  // ── 内部 ──────────────────────────────────────────────────────

  /**
   * 无正价值目标时的巡逻方向：在场地内采样 3×3 网格，
   * 选「离所有危险物最远、且不在当前位置」的点。
   *
   * 确定性（固定网格 + 固定顺序），不用 Math.random，便于回归测试。
   * 场上无危险物时返回 null（调用方降级为 idle）。
   */
  private patrolDirection(
    pet: { x: number; y: number },
    targets: GameTarget[],
    world: { width: number; height: number },
  ): PetIntent | null {
    const hazards = targets.filter(isHazard);
    if (hazards.length === 0) return null;

    const halfW = world.width / 2 - 0.5;
    const halfH = world.height / 2 - 0.5;
    let best: { x: number; y: number } | null = null;
    let bestScore = -Infinity;
    for (const fx of [-1, 0, 1]) {
      for (const fy of [-1, 0, 1]) {
        const point = { x: fx * halfW, y: fy * halfH };
        const travel = distance(point, pet);
        // 排除当前位置附近的采样点：巡逻的目的是「换个位置等」，
        // 原地不动正是我们要修的 bug（接落物里站着等到超时）。
        if (travel < 0.5) continue;
        // 安全分：离最近危险物越远越好
        let safety = Infinity;
        for (const h of hazards) safety = Math.min(safety, distance(point, h));
        // 移动成本：离当前位置太远不划算（防止每次都跑到对角）
        const cost = travel * 0.25;
        const score = Math.min(safety, this.cfg.hazardAvoidRadius * 2) - cost;
        if (score > bestScore) {
          bestScore = score;
          best = point;
        }
      }
    }
    if (!best) return null;
    const dx = best.x - pet.x;
    const dy = best.y - pet.y;
    if (Math.hypot(dx, dy) < 0.1) return null;
    return normalizeIntent({ dx, dy });
  }

  /** 所有近处危险物的排斥向量之和；无危险时返回 null */
  private computeFlee(
    pet: { x: number; y: number },
    targets: GameTarget[],
  ): { dx: number; dy: number } | null {
    let dx = 0;
    let dy = 0;
    for (const t of targets) {
      if (!isHazard(t)) continue;
      const d = distance(pet, t);
      if (d >= this.cfg.hazardAvoidRadius) continue;
      const nx = d > 1e-6 ? (pet.x - t.x) / d : 1;
      const ny = d > 1e-6 ? (pet.y - t.y) / d : 0;
      // 越近推得越猛；贴脸时给足权重，避免擦碰掉命
      const strength = (1 - d / this.cfg.hazardAvoidRadius) * this.cfg.hazardWeight;
      dx += nx * strength;
      dy += ny * strength;
    }
    return Math.hypot(dx, dy) > 1e-6 ? { dx, dy } : null;
  }

  /**
   * 位移过小累计到阈值 → 进入脱困状态。
   *
   * 只有上一步产出了**移动意图**时才累计：休息/待机时宠物主动站着不动，
   * 那不是卡住（单测暴露过这个语义 bug）。
   */
  private updateStuck(pet: { x: number; y: number }, dt: number): void {
    if (
      this.lastIntentWasMove &&
      this.lastPet &&
      distance(pet, this.lastPet) < this.cfg.stuckEpsilon
    ) {
      this.stuckFor += dt;
    } else {
      this.stuckFor = 0;
    }
    this.lastPet = { x: pet.x, y: pet.y };
    if (this.stuckFor >= this.cfg.stuckSeconds) {
      this.stuckFor = 0;
      this.escapeFor = this.cfg.escapeSeconds;
      this.escapeSign = -this.escapeSign;
      this.lockedTargetId = null;
      this.retargetIn = 0;
    }
  }

  /** 脱困方向：朝场地中心 + 交替的切向分量 + 边界排斥，确定性可测 */
  private escapeDirection(
    pet: { x: number; y: number },
    world: { width: number; height: number },
  ): PetIntent {
    const cx = -pet.x;
    const cy = -pet.y;
    const len = Math.hypot(cx, cy);
    const ux = len > 1e-6 ? cx / len : 1;
    const uy = len > 1e-6 ? cy / len : 0;
    // 切向 = 中心方向旋转 90°，符号交替，避免两次脱困都往同一边撞
    let dx = ux - uy * this.escapeSign * 1.4;
    let dy = uy + ux * this.escapeSign * 1.4;

    // 边界排斥：贴边时不允许方向继续朝外，否则脱困会变成「顶着墙抖」。
    // 靠近边界 1 个单位内线性加重，直接把分量反向。
    const halfW = world.width / 2;
    const halfH = world.height / 2;
    const margin = 1;
    if (halfW - pet.x < margin) dx -= (margin - (halfW - pet.x)) * 2;
    if (halfW + pet.x < margin) dx += (margin - (halfW + pet.x)) * 2;
    if (halfH - pet.y < margin) dy -= (margin - (halfH - pet.y)) * 2;
    if (halfH + pet.y < margin) dy += (margin - (halfH + pet.y)) * 2;

    return normalizeIntent({ dx, dy });
  }

  private finish(
    intent: PetIntent,
    mode: AgentMode,
    targetId: string | null,
    score: number,
  ): PetIntent {
    this.info = { mode, targetId, score };
    this.lastIntentWasMove = intent.type === "move";
    return intent;
  }
}

/** 任意非零向量 → 单位向量意图（玩法侧还会再归一化一次，这里保证语义一致） */
function normalizeIntent(v: { dx: number; dy: number }): PetIntent {
  const len = Math.hypot(v.dx, v.dy);
  if (!Number.isFinite(len) || len < 1e-6) return { type: "idle" };
  return { type: "move", dx: v.dx / len, dy: v.dy / len };
}
