/**
 * 几何体宠物运行时：把现有的 `PetModel` + `ActionSystem` 包进 `PetRuntime`。
 *
 * **行为契约：与改造前逐字节一致。** 这一层不做任何视觉或时序上的改动，
 * 只是把「上层直接调 PetModel」换成「上层调接口，这里转调 PetModel」。
 * 换句话说，如果 PR-1 之后宠物看起来有任何变化，那就是 bug。
 *
 * 为什么把 `ActionSystem` 也包进来而不是留在 `PetScene`：
 * 动作的播放/停止是「运行时」概念（glTF 侧是 `AnimationMixer`），
 * 设备无关。留在场景里会导致 PR-2 接入 glTF 时，场景里挂着两套并行的
 * 动作播放逻辑，靠 if/else 分流——那正是这次抽象要避免的。
 */

import { JointId, PetModel, type Expression } from "../PetModel";
import type { PartBlueprint } from "../PetBlueprint";
import { ActionSystem, type ActionTweaks } from "../action/ActionSystem";
import type { ActionScript } from "../action/ActionTypes";
import type {
  PetExpression,
  PetJoint,
  PetRuntime,
  PetSkinColors,
  PlayOptions,
} from "./PetRuntime";

/**
 * 接口的 `PetJoint` 字符串 → `PetModel` 的 `JointId` 枚举。
 *
 * 两者取值完全相同（`head` / `tail` / `ear_l` …），但类型上不能直接互认，
 * 必须显式做一次映射。用查表而不是 `as JointId` 强转：将来任一侧改了取值，
 * 这里会返回 undefined 并被 `setJointRotation` 的安全检查挡掉，而不是
 * 悄悄传一个不存在的关节名下去。
 */
const JOINT_MAP: Record<PetJoint, JointId> = {
  head: JointId.Head,
  tail: JointId.Tail,
  ear_l: JointId.EarL,
  ear_r: JointId.EarR,
  arm_l: JointId.ArmL,
  arm_r: JointId.ArmR,
  body: JointId.Body,
};

/** 表情取值在两侧完全一致，但同样不直接强转，保留运行期校验点 */
const EXPRESSION_VALUES: readonly PetExpression[] = [
  "normal",
  "happy",
  "angry",
  "sleepy",
  "blink",
  "excited",
];

export interface MeshPetRuntimeOptions {
  /** 初始色板（0xRRGGBB） */
  palette?: Partial<PetSkinColors>;
  /** 部件蓝图；缺省用 `PetModel` 的默认（旧粉球形象） */
  blueprint?: readonly PartBlueprint[];
}

export class MeshPetRuntime implements PetRuntime {
  readonly kind = "mesh" as const;
  readonly model: PetModel;

  private readonly actionSystem: ActionSystem;

  constructor(options: MeshPetRuntimeOptions = {}) {
    this.model = new PetModel(options.palette, options.blueprint);
    this.actionSystem = new ActionSystem(this.model);
  }

  get root(): PetModel["root"] {
    return this.model.root;
  }

  // ── 姿态 ────────────────────────────────────────────────

  setJointRotation(joint: PetJoint, x = 0, y = 0, z = 0): void {
    const id = JOINT_MAP[joint];
    // 未知关节静默忽略：一个拼错的关节名不该让整帧动画抛错中断
    if (!id) return;
    this.model.setJointRotation(id, x, y, z);
  }

  setJointPosition(joint: PetJoint, dx = 0, dy = 0, dz = 0): void {
    const id = JOINT_MAP[joint];
    if (!id) return;
    this.model.setJointPosition(id, dx, dy, dz);
  }

  resetJoint(joint: PetJoint): void {
    const id = JOINT_MAP[joint];
    if (!id) return;
    this.model.resetJoint(id);
  }

  resetAll(): void {
    this.model.resetAll();
  }

  /**
   * 呼吸缩放。
   *
   * 与改造前 `PetModel` 上被上层直接写的那段等价：
   * `group.scale.set(s, 1/sqrt(s), s)` —— 纵向反向补偿，
   * 让宠物看起来是「压缩/舒张」而不是整体放大缩小。
   */
  setBreathScale(scale: number): void {
    this.model.group.scale.set(scale, 1 / Math.sqrt(scale), scale);
  }

  // ── 朝向 ────────────────────────────────────────────────

  getRotationY(): number {
    return this.model.group.rotation.y;
  }

  addRotationY(delta: number): void {
    this.model.group.rotation.y += delta;
  }

  // ── 垂直偏移 ────────────────────────────────────────────

  getVerticalOffset(): number {
    return this.model.root.position.y;
  }

  // ── 表情 ────────────────────────────────────────────────

  setExpression(expr: PetExpression, _weight = 1): void {
    // 几何体实现没有 morph target，无法做权重混合，直接切形态。
    // _weight 保留在签名里是为了 glTF 实现能复用同一套调用。
    if (!EXPRESSION_VALUES.includes(expr)) return;
    this.model.setExpression(expr as Expression);
  }

  getExpression(): PetExpression {
    return this.model.getExpression() as PetExpression;
  }

  // ── 皮肤 ────────────────────────────────────────────────

  setSkin(colors: PetSkinColors): void {
    this.model.setSkin(colors);
  }

  // ── 待机微动 ────────────────────────────────────────────

  setIdleMotion(on: boolean): void {
    this.model.setIdleMotion(on);
  }

  get isIdleMotionEnabled(): boolean {
    return this.model.isIdleMotionEnabled;
  }

  // ── 动作 ────────────────────────────────────────────────

  /**
   * 播放具名动作。
   *
   * 直接委托给 `ActionSystem.playById`，**不重新实现一遍查找逻辑**：
   * 那里已经有 `getPresetAction` 的查表语义（含未来可能加的别名/模糊匹配），
   * 在这里另写一份 `scripts.find()` 会在两者之间制造分叉。
   *
   * `loop` / `speed` 是给 glTF 实现预留的选项：几何体侧 `speed` 走 tweaks，
   * `loop:false` 对无限循环动作改写为单次；其余组合保持原有行为。
   */
  playAction(id: string, opts?: PlayOptions): boolean {
    if (opts?.loop === false) {
      const script = this.actionSystem.scripts.find((s) => s.id === id);
      if (!script) return false;
      let toPlay: ActionScript = script;
      if (script.loops === -1) toPlay = { ...script, loops: 1 };
      if (typeof opts.speed === "number") {
        this.actionSystem.setTweaks({ speed: opts.speed });
      }
      this.actionSystem.play(toPlay, opts.onComplete);
      return true;
    }

    if (typeof opts?.speed === "number") {
      this.actionSystem.setTweaks({ speed: opts.speed });
    }
    return this.actionSystem.playById(id, opts?.onComplete);
  }

  stopAction(fade?: number): void {
    // 几何体实现没有交叉淡出，fade 忽略
    void fade;
    this.actionSystem.stop();
  }

  /**
   * 播放内联脚本（AI / Studio 生成）。
   *
   * 运行时统一约定 `script` 是 `ActionScript` 形状；这里做一次最小校验，
   * 不合格就返回 false 而不是让 `ActionSystem` 在半截数据上崩掉。
   */
  playScript(script: unknown): boolean {
    if (!script || typeof script !== "object") return false;
    const s = script as Partial<ActionScript>;
    if (typeof s.id !== "string" || !Array.isArray(s.frames)) return false;
    this.actionSystem.play(s as ActionScript);
    return true;
  }

  stopByTypes(types: string[]): void {
    this.actionSystem.stopByTypes(types);
  }

  get currentTrigger(): string | undefined {
    return this.actionSystem.currentTrigger;
  }

  get isPlaying(): boolean {
    return this.actionSystem.playing;
  }

  /** 已注册动作 id 列表（供上层校验与性能面板展示） */
  get actionIds(): string[] {
    return this.actionSystem.scripts.map((s) => s.id);
  }

  /** 动作调节（图形化调节器用） */
  setTweaks(t: Partial<ActionTweaks>): void {
    this.actionSystem.setTweaks(t);
  }

  // ── 生命周期 ────────────────────────────────────────────

  update(dt: number): void {
    this.actionSystem.update(dt);
    this.model.update(dt);
  }

  dispose(): void {
    this.actionSystem.stop();
    this.model.dispose();
  }
}
