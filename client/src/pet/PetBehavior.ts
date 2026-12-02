import type { PetRuntime } from "./runtime/PetRuntime";

export type Mood = "playful" | "calm" | "bored" | "excited" | "sleepy";

export interface PetState {
  mood: Mood;
  behavior: "idle" | "quiet" | "mischief" | "active";
  boredom: number; // 0-100
  energy: number; // 0-100
  trust: number; // 0-100（成长：互动提升）
  mischief: number; // 恶作剧值 0-100
  eatingIcon: boolean; // 是否正在偷吃图标
  careNeeded: boolean; // 是否触发主动关怀
  level: number; // 成长等级（基于信任度）
  interactions: number; // 累计互动次数
  satiety: number; // 饱食度 0-100（喂食提升，随时间下降）
}

/** 成长数据快照（与 petCollectionStore 的 PetGrowth 保持一致） */
export interface GrowthSnapshot {
  level: number;
  trust: number;
  interactions: number;
}

/** 行为事件回调 */
export interface BehaviorEvents {
  onEatIcon?: (count: number) => void;
  onCareReminder?: (text: string) => void;
  onLevelUp?: (level: number) => void;
  /** 信任/等级/互动次数变化时触发，供上层持久化 */
  onGrowth?: (growth: GrowthSnapshot) => void;
}

/** 成长等级阈值 */
const LEVEL_THRESHOLDS = [
  { level: 1, trust: 0 },
  { level: 2, trust: 20 },
  { level: 3, trust: 40 },
  { level: 4, trust: 60 },
  { level: 5, trust: 80 },
];

/**
 * 宠物行为状态机：驱动关节动画，管理待机/主动/调皮/安静等状态。
 */
export class PetBehavior {
  state: PetState = {
    mood: "calm",
    behavior: "idle",
    boredom: 0,
    energy: 60,
    trust: 0,
    mischief: 0,
    eatingIcon: false,
    careNeeded: false,
    level: 1,
    interactions: 0,
    satiety: 80,
  };

  private t = 0;
  private dragSpeed = 0;
  private eatCooldown = 0;
  private careCooldown = 0;
  private events: BehaviorEvents = {};

  constructor(private pet: PetRuntime) {}

  onEvent(evt: BehaviorEvents): void {
    this.events = { ...this.events, ...evt };
  }

  /** 鼠标拖拽时调用 */
  onDrag(speed: number): void {
    this.dragSpeed = speed;
    this.state.energy = Math.min(100, this.state.energy + speed * 0.5);
    if (speed > 8) this.state.mood = "excited";
    // 高频甩动提升恶作剧
    if (speed > 30) this.state.mischief = Math.min(100, this.state.mischief + 2);
    // 互动 → 提升信任度与互动计数（成长）
    if (speed > 3) {
      this.gainTrust(0.3);
    }
  }

  /** 记录一次良性互动，提升信任度（成长核心） */
  gainTrust(delta: number): void {
    if (this.state.behavior === "quiet") return;
    const oldLevel = this.state.level;
    this.state.trust = Math.min(100, this.state.trust + delta);
    this.state.interactions += 1;
    // 等级更新
    this.state.level = this.computeLevel();
    if (this.state.level > oldLevel) {
      this.state.careNeeded = true;
      this.events.onLevelUp?.(this.state.level);
    }
    this.events.onGrowth?.(this.snapshotGrowth());
  }

  /** 当前成长快照 */
  snapshotGrowth(): GrowthSnapshot {
    return {
      level: this.state.level,
      trust: this.state.trust,
      interactions: this.state.interactions,
    };
  }

  /** 恢复某只宠物的成长进度（切换宠物 / glTF 运行时替换后调用） */
  restoreGrowth(growth: GrowthSnapshot): void {
    this.state.trust = Math.max(0, Math.min(100, growth.trust));
    this.state.interactions = Math.max(0, Math.floor(growth.interactions));
    this.state.level = this.computeLevel();
  }

  /** 基于信任度计算成长等级 */
  computeLevel(): number {
    let lv = 1;
    for (const t of LEVEL_THRESHOLDS) {
      if (this.state.trust >= t.trust) lv = t.level;
    }
    return lv;
  }

  /** 喂食：提升饱食度 + 提升信任 */
  feed(amount = 20): void {
    this.state.satiety = Math.min(100, this.state.satiety + amount);
    this.gainTrust(1.5);
    this.state.mood = "playful";
  }

  /** 抚摸：提升信任 + 好感（饱食度不足时抚摸安抚） */
  pat(): void {
    this.gainTrust(1.0);
    this.state.mood = "playful";
  }

  /** 触发一次主动关怀（如提醒休息） */
  triggerCare(text: string): void {
    if (this.careCooldown > 0) return;
    this.state.careNeeded = true;
    this.state.behavior = "active";
    this.events.onCareReminder?.(text);
    this.careCooldown = 60; // 60 秒内不重复关怀
  }

  /** 拖拽结束时调用 */
  onDragRelease(_speed: number): void {
    this.dragSpeed = 0;
  }

  /** 切换到安静模式 */
  setQuiet(quiet: boolean): void {
    this.state.behavior = quiet ? "quiet" : "idle";
    if (quiet) {
      this.state.mood = "calm";
      this.state.mischief = 0;
      this.state.eatingIcon = false;
    }
  }

  /** 设置行为模式 */
  setBehavior(b: PetState["behavior"]): void {
    this.state.behavior = b;
  }

  /** 每帧更新行为 */
  update(dt: number): void {
    this.t += dt;
    this.careCooldown = Math.max(0, this.careCooldown - dt);
    // 饱食度随时间缓慢下降（约 1 点/分钟）
    this.state.satiety = Math.max(0, this.state.satiety - dt / 60);
    // 被动作系统播放中则不覆盖关节动画
    if (this.state.behavior !== "quiet") {
      this.updateBoredom(dt);
      this.updateMischief(dt);
      this.updateCare(dt);
    }
    this.animate();
  }

  /** 主动关怀：长时间无交互时触发提醒休息 */
  private updateCare(_dt: number): void {
    if (this.careCooldown > 0) return;
    // 长时间待机（无拖拽）+ 信任度足够 → 触发关怀
    if (this.dragSpeed === 0 && this.state.boredom > 85 && this.state.trust >= 20) {
      this.careCooldown = 60;
      this.events.onCareReminder?.("你忙了好久啦，休息一下吧～");
    }
  }

  private updateBoredom(dt: number): void {
    const noInteraction = this.dragSpeed === 0;
    this.state.boredom = Math.min(
      100,
      Math.max(0, this.state.boredom + (noInteraction ? dt * 2 : -dt * 20)),
    );
    // 非安静/非调皮时按无聊度切换
    if (this.state.behavior !== "quiet") {
      if (this.state.boredom > 80) this.state.behavior = "active";
      else if (this.state.boredom < 40) this.state.behavior = "idle";
    }
  }

  private updateMischief(dt: number): void {
    // 恶作剧值随时间衰减
    this.state.mischief = Math.max(0, this.state.mischief - dt * 0.5);

    // 恶作剧值高 → 进入调皮捣蛋模式 → 偷吃图标
    if (this.state.mischief > 60 && this.state.behavior !== "quiet") {
      this.state.behavior = "mischief";
      this.eatCooldown -= dt;
      if (this.eatCooldown <= 0) {
        this.state.eatingIcon = true;
        this.events.onEatIcon?.(1);
        this.eatCooldown = 3; // 每 3 秒偷吃一个
      }
    } else {
      this.state.eatingIcon = false;
    }
  }

  /** 关节动画：根据行为模式调整 */
  private animate(): void {
    const t = this.t;
    const mode = this.state.behavior;
    const excited = this.state.mood === "excited";
    this.updateExpression(t);

    // 安静模式：几乎不动，只有轻微呼吸
    if (mode === "quiet") {
      this.pet.setJointRotation("head", 0, 0, 0);
      this.pet.setJointRotation("tail", 0, Math.sin(t * 1.5) * 0.15, 0);
      this.pet.setJointRotation("ear_l", 0, 0, Math.sin(t * 1.5) * 0.05);
      this.pet.setJointRotation("ear_r", 0, 0, Math.sin(t * 1.5 + 1) * 0.05);
      const breathe = 1 + Math.sin(t * 1.5) * 0.008;
      this.pet.setBreathScale(breathe);
      return;
    }

    // 调皮捣蛋：左右快速张望 + 偷吃东西的动作
    if (mode === "mischief") {
      const chew = this.state.eatingIcon ? 1 : 0;
      const headSpeed = 8;
      this.pet.setJointRotation("head", Math.sin(t * 4) * 0.2 * chew, Math.sin(t * headSpeed) * 0.5, 0);
      this.pet.setJointRotation("tail", 0, Math.sin(t * 10) * 0.7, 0);
      this.pet.setJointRotation("arm_l", 0, 0, Math.sin(t * 6) * 0.5 * chew);
      this.pet.setJointRotation("arm_r", 0, 0, -Math.sin(t * 6) * 0.5 * chew);
      this.pet.setJointRotation("ear_l", 0, 0, Math.sin(t * 6) * 0.15);
      this.pet.setJointRotation("ear_r", 0, 0, Math.sin(t * 6 + 1) * 0.15);
      const breathe = 1 + Math.sin(t * 4) * 0.012;
      this.pet.setBreathScale(breathe);
      return;
    }

    // 待机/主动
    const active = mode === "active";

    if (mode === "idle") {
      // 待机是宠物停留最久的状态，单频正弦会显得机械。
      // 这里用三个不同周期的分量叠加：慢速整体起伏 + 头部微倾 + 耳尾缓动，
      // 周期互质（0.3 / 0.6 / 1.1 / 1.2 / 1.7 / 2.5），肉眼几乎看不到循环点。
      const bob = Math.sin(t * 1.1) * 0.06 + Math.sin(t * 0.3) * 0.02;
      const headTilt = Math.sin(t * 0.6) * 0.08;
      const headNod = Math.sin(t * 1.2) * 0.12;
      this.pet.setJointRotation("head", headTilt, headNod, 0);

      this.pet.setJointRotation("tail", 0, Math.sin(t * 2.5) * 0.25, 0);
      this.pet.setJointRotation("ear_l", 0, 0, Math.sin(t * 2.5) * 0.08);
      this.pet.setJointRotation("ear_r", 0, 0, Math.sin(t * 2.5 + 1) * 0.08);

      // 呼吸幅度叠加 bob，让胸腔起伏与整体位移耦合，而不是各动各的
      const breathe = 1 + Math.sin(t * 1.7) * 0.01 + bob * 0.02;
      this.pet.setBreathScale(breathe);
      return;
    }

    const headSpeed = active ? 4 : excited ? 6 : 1.2;
    const headAmpl = active ? 0.4 : excited ? 0.5 : 0.15;
    this.pet.setJointRotation("head", 0, Math.sin(t * headSpeed) * headAmpl, 0);

    const tailSpeed = excited ? 12 : active ? 6 : 3;
    this.pet.setJointRotation("tail", 0, Math.sin(t * tailSpeed) * (excited ? 0.9 : 0.4), 0);

    this.pet.setJointRotation("ear_l", 0, 0, Math.sin(t * 3) * 0.1);
    this.pet.setJointRotation("ear_r", 0, 0, Math.sin(t * 3 + 1) * 0.1);

    const breathe = 1 + Math.sin(t * 2) * 0.01;
    this.pet.setBreathScale(breathe);
  }

  /** 根据情绪设置表情 + 随机眨眼 */
  private updateExpression(t: number): void {
    // 眨眼：每 4 秒眨一次（持续 0.15s）
    const blinkCycle = (t * 1000) % 4000;
    if (blinkCycle < 150) {
      this.pet.setExpression("blink");
      return;
    }
    // 情绪 → 表情
    switch (this.state.mood) {
      case "excited":
        this.pet.setExpression("excited");
        break;
      case "playful":
        this.pet.setExpression("happy");
        break;
      case "sleepy":
        this.pet.setExpression("sleepy");
        break;
      case "bored":
        this.pet.setExpression("normal");
        break;
      default:
        this.pet.setExpression("normal");
    }
  }
}
