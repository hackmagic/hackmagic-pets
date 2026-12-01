/**
 * 宠物运行时抽象。
 *
 * 为什么需要这一层：
 *
 * 改造前 `PetScene` / `PetBehavior` / `ActionSystem` 三者都直接持有具体的
 * `PetModel`，并直接调用它的 `setJointRotation`、直接读写 `pet.group.scale`
 * 和 `pet.group.rotation`。这带来两个问题：
 *
 * 1. **无法替换实现**。要让带骨骼的 `.glb` 模型接进来，`PetModel` 的
 *    球体组装逻辑就必须被整个替换掉，但三个调用方都在按它的内部结构编程；
 * 2. **抽象泄漏**。`group.scale` / `group.rotation` 是 THREE 的节点细节，
 *    合并成一个节点还是分成两层，本来是模型自己的事，却被上层写死了。
 *
 * 所以这里把「上层真正需要的能力」显式列出来：**姿态、呼吸、朝向、表情、
 * 皮肤、待机微动、生命周期**。`PetModel`（几何体）与将来的 `GltfPetRuntime`
 * （骨骼动画）都实现它，上层只认这个接口。
 *
 * 设计上刻意**不暴露** `group` / `root.scale` 这类节点对象：一旦暴露，
 * 实现层就又被绑死在 THREE 的节点结构上，换 glTF 时上层照样要改。
 */

import type * as THREE from "three";

/** 关节标识。与 `PetModel.JointId` 的取值一一对应，供接口层引用而不引入实现依赖。 */
export type PetJoint =
  | "head"
  | "tail"
  | "ear_l"
  | "ear_r"
  | "arm_l"
  | "arm_r"
  | "body";

/** 宠物表情 */
export type PetExpression =
  | "normal"
  | "happy"
  | "angry"
  | "sleepy"
  | "blink"
  | "excited";

/** 皮肤色板。取值是 0xRRGGBB 数字（内部统一格式，避免上层各自解析字符串）。 */
export interface PetSkinColors {
  body: number;
  head: number;
  ear: number;
  tail: number;
  accent: number;
}

/** 播放动作的可选项（glTF 实现会用得上，几何体实现忽略） */
export interface PlayOptions {
  /** 是否循环，默认 true */
  loop?: boolean;
  /** 交叉淡入时长（秒），glTF 用 */
  fade?: number;
  /** 播放倍速 */
  speed?: number;
  /** 播放结束回调（仅当 loop=false 时有效） */
  onComplete?: () => void;
}

/**
 * 宠物运行时契约。
 *
 * 实现者：`PetModel`（几何体，当前唯一实现）、将来的 `GltfPetRuntime`（PR-2）。
 */
export interface PetRuntime {
  /** 实现类型，用于降级判定与日志 */
  readonly kind: "mesh" | "gltf";

  /**
   * 场景挂载点。
   *
   * 为什么返回 Object3D 而不是让上层调 `attach()`：场景（scene/renderer）
   * 的归属是 `PetScene`，运行时只负责「我自己这个节点树」。让运行时反过来
   * 拿 renderer 会形成双向依赖，glTF 的贴图上传反而更难控制。
   */
  readonly root: THREE.Object3D;

  // ── 姿态 ────────────────────────────────────────────────
  /** 设置关节旋转（叠加基准姿态，不是覆盖绝对值） */
  setJointRotation(joint: PetJoint, x?: number, y?: number, z?: number): void;
  /** 设置关节位移（叠加基准位置） */
  setJointPosition(joint: PetJoint, dx?: number, dy?: number, dz?: number): void;
  /** 重置某关节到基准姿态 */
  resetJoint(joint: PetJoint): void;
  /** 重置全部关节 */
  resetAll(): void;

  /**
   * 呼吸缩放。
   *
   * 单独提出来而不是让上层写 `group.scale`：几何体实现把它作用在躯干上，
   * 骨骼实现可以作用在 spine 骨骼或整个根节点——上层不该知道是哪一种。
   * 参数是均匀呼吸系数，实现内部负责转成非等比缩放。
   */
  setBreathScale(scale: number): void;

  // ── 朝向 ────────────────────────────────────────────────
  /** 当前绕 Y 轴朝向（弧度） */
  getRotationY(): number;
  /** 在现有朝向上叠加旋转量（弧度） */
  addRotationY(delta: number): void;

  // ── 垂直偏移 ────────────────────────────────────────────
  /**
   * 当前整体垂直偏移（世界单位）。
   *
   * 接触阴影要跟着宠物升降缩放，改造前上层读的是 `pet.root.position.y`。
   */
  getVerticalOffset(): number;

  // ── 表情 ────────────────────────────────────────────────
  setExpression(expr: PetExpression, weight?: number): void;
  getExpression(): PetExpression;

  // ── 皮肤 ────────────────────────────────────────────────
  setSkin(colors: PetSkinColors): void;

  // ── 待机微动 ────────────────────────────────────────────
  /** 动作播放中由外层关闭，避免微动污染动作姿态 */
  setIdleMotion(on: boolean): void;
  readonly isIdleMotionEnabled: boolean;

  // ── 动作 ────────────────────────────────────────────────
  /**
   * 播放具名动作。
   *
   * 返回 false 表示「不认识这个动作」（而不是抛错）——调用方据此降级到
   * 默认动作或直接忽略，避免一个未知 clip 名让整个宠物停摆。
   */
  playAction(id: string, opts?: PlayOptions): boolean;
  /**
   * 播放一份内联动作脚本（AI/Studio 生成的动作没有预设 id）。
   *
   * 与 `playAction` 分开是因为语义不同：`playAction` 按 id 查表，
   * 这里是把外部构造的脚本直接交给运行时。glTF 实现可以把它转成
   * 临时的 `AnimationClip`，几何体实现直接交给 `ActionSystem`。
   */
  playScript(script: unknown): boolean;
  /** 停止当前动作 */
  stopAction(fade?: number): void;
  /** 按动作 id 或触发类型停止（命令中断策略用） */
  stopByTypes(types: string[]): void;
  /** 当前动作的触发类型（`command` / `pet` / `ai` / `custom`），无则 undefined */
  readonly currentTrigger: string | undefined;
  /** 当前是否有动作在播 */
  readonly isPlaying: boolean;

  // ── 生命周期 ────────────────────────────────────────────
  /** 每逻辑步调用 */
  update(dt: number): void;
  /** 释放资源 */
  dispose(): void;
}

/** 运行时实现类型 → 人类可读名称（日志/性能面板用） */
export const RUNTIME_LABELS: Record<PetRuntime["kind"], string> = {
  mesh: "几何体模型",
  gltf: "glTF 骨骼模型",
};
