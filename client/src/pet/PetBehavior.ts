import { JointId, PetModel } from "./PetModel";

export type Mood = "playful" | "calm" | "bored" | "excited" | "sleepy";

export interface PetState {
  mood: Mood;
  behavior: "idle" | "quiet" | "mischief" | "active";
  boredom: number; // 0-100
  energy: number; // 0-100
  trust: number; // 0-100
  mischief: number; // 恶作剧值 0-100
  eatingIcon: boolean; // 是否正在偷吃图标
}

/** 行为事件回调 */
export interface BehaviorEvents {
  onEatIcon?: (count: number) => void;
}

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
  };

  private t = 0;
  private dragSpeed = 0;
  private eatCooldown = 0;
  private events: BehaviorEvents = {};

  constructor(private pet: PetModel) {}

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
    // 被动作系统播放中则不覆盖关节动画
    if (this.state.behavior !== "quiet") {
      this.updateBoredom(dt);
      this.updateMischief(dt);
    }
    this.animate();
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

    // 安静模式：几乎不动，只有轻微呼吸
    if (mode === "quiet") {
      this.pet.setJointRotation(JointId.Head, 0, 0, 0);
      this.pet.setJointRotation(JointId.Tail, 0, Math.sin(t * 1.5) * 0.15, 0);
      this.pet.setJointRotation(JointId.EarL, 0, 0, Math.sin(t * 1.5) * 0.05);
      this.pet.setJointRotation(JointId.EarR, 0, 0, Math.sin(t * 1.5 + 1) * 0.05);
      const breathe = 1 + Math.sin(t * 1.5) * 0.008;
      this.pet.group.scale.set(breathe, 1 / Math.sqrt(breathe), breathe);
      return;
    }

    // 调皮捣蛋：左右快速张望 + 偷吃东西的动作
    if (mode === "mischief") {
      const chew = this.state.eatingIcon ? 1 : 0;
      const headSpeed = 8;
      this.pet.setJointRotation(JointId.Head, Math.sin(t * 4) * 0.2 * chew, Math.sin(t * headSpeed) * 0.5, 0);
      this.pet.setJointRotation(JointId.Tail, 0, Math.sin(t * 10) * 0.7, 0);
      this.pet.setJointRotation(JointId.ArmL, 0, 0, Math.sin(t * 6) * 0.5 * chew);
      this.pet.setJointRotation(JointId.ArmR, 0, 0, -Math.sin(t * 6) * 0.5 * chew);
      this.pet.setJointRotation(JointId.EarL, 0, 0, Math.sin(t * 6) * 0.15);
      this.pet.setJointRotation(JointId.EarR, 0, 0, Math.sin(t * 6 + 1) * 0.15);
      const breathe = 1 + Math.sin(t * 4) * 0.012;
      this.pet.group.scale.set(breathe, 1 / Math.sqrt(breathe), breathe);
      return;
    }

    // 待机/主动
    const active = mode === "active";
    const headSpeed = active ? 4 : excited ? 6 : 1.2;
    const headAmpl = active ? 0.4 : excited ? 0.5 : 0.15;
    this.pet.setJointRotation(JointId.Head, 0, Math.sin(t * headSpeed) * headAmpl, 0);

    const tailSpeed = excited ? 12 : active ? 6 : 3;
    this.pet.setJointRotation(JointId.Tail, 0, Math.sin(t * tailSpeed) * (excited ? 0.9 : 0.4), 0);

    this.pet.setJointRotation(JointId.EarL, 0, 0, Math.sin(t * 3) * 0.1);
    this.pet.setJointRotation(JointId.EarR, 0, 0, Math.sin(t * 3 + 1) * 0.1);

    const breathe = 1 + Math.sin(t * 2) * 0.01;
    this.pet.group.scale.set(breathe, 1 / Math.sqrt(breathe), breathe);
  }
}
