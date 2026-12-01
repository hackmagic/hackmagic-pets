/**
 * 宠物部件蓝图：把「角色长什么样」从「代码怎么组装」里分离出来。
 *
 * 为什么需要这一层：
 *
 * 改造前 `PetModel.buildBody()` 把 9 个部件的几何类型、尺寸、位置、颜色、
 * 挂哪个关节，全部硬编码在 100 行命令式代码里。想调一下头身比、换个发色、
 * 加一只鳍耳，就得改这个方法本身——没有任何「换个形象」的接口。
 *
 * 现在拆成两层：
 *
 * - **本文件**：声明式蓝图（纯数据）。改形象 = 改数据，不改代码。
 * - **`PetModel.buildBody()`**：按蓝图组装，只负责「怎么装」，不关心「装什么」。
 *
 * 这套设计直接服务于后续的形象重做（鲸鱼娘 Q 版）：新增部件只是往蓝图里
 * 加一条记录，不用碰组装逻辑。
 *
 * 约束（与运行时能力对齐，改蓝图时必须遵守）：
 *
 * 1. `joint` 只能是 `PetJoint` 的 7 个取值之一 —— 只有这些关节能被
 *    `PetBehavior` / `ActionSystem` 驱动。装饰件留空 `joint`。
 * 2. `color` 是调色板的键名，不是具体色值 —— 换肤（`setSkin`）靠改调色板生效。
 * 3. 同一关节只能有**一个**主网格（`setJoint` 是 1:1 映射），
 *    附加装饰用 `parent` 挂到已有部件下面。
 */

import * as THREE from "three";

/** 蓝图里允许引用的调色板键（与 `PetPalette` 对齐） */
export type PaletteKey =
  | "body"
  | "head"
  | "ear"
  | "tail"
  | "accent"
  | "hair"
  | "skin"
  | "dress"
  | "trim"
  | "glow";

/** 可被行为/动作系统驱动的关节名（与 `PetJoint` 同值） */
export type BlueprintJoint =
  | "head"
  | "tail"
  | "ear_l"
  | "ear_r"
  | "arm_l"
  | "arm_r"
  | "body";

/** 几何类型 → 参数。用判别联合保证「类型与参数必须匹配」。 */
export type PartGeometry =
  | { type: "sphere"; radius: number; widthSegments?: number; heightSegments?: number }
  | { type: "cone"; radius: number; height: number; radialSegments?: number }
  | { type: "box"; width: number; height: number; depth: number }
  | {
      type: "capsule";
      radius: number;
      length: number;
      capSegments?: number;
      radialSegments?: number;
    }
  | { type: "cylinder"; radiusTop: number; radiusBottom: number; height: number; radialSegments?: number };

/** 一个部件的完整声明 */
export interface PartBlueprint {
  /** 唯一标识，便于调试与测试定位（不参与渲染） */
  id: string;
  /** 挂载到的关节；留空表示纯装饰件，不被动画驱动 */
  joint?: BlueprintJoint;
  /** 若指定，则挂到该 id 的部件下（继承其变换），而不是直接挂到 group */
  parent?: string;
  geometry: PartGeometry;
  /** 调色板键；缺省则使用 `accent` */
  color?: PaletteKey;
  /**
   * 直接指定色值，覆盖调色板。
   *
   * 用途：渐变过渡的第二段（如发尾的浅青）。这类颜色不随皮肤变，
   * 也不该占用有限的调色板键位，所以在这里写死。
   */
  colorHex?: number;
  /** 位置（相对父节点） */
  position: [number, number, number];
  /** 旋转（弧度） */
  rotation?: [number, number, number];
  /** 非等比缩放（Q 版捏形用） */
  scale?: [number, number, number];
}

/**
 * 默认形象蓝图：与重构前 `buildBody()` 逐项等价的 9 个部件。
 *
 * **顺序即挂载顺序**，与改造前一致（body → head → ear_l → ear_r → tail →
 * arm_l → arm_r → eye_l → eye_r → mouth）。
 *
 * 拆解说明：
 * - 眼睛与嘴在改造前是直接 `group.add()` 的装饰件，没有关节；
 *   现在显式标注为 `joint: undefined`，语义更清楚。
 * - 嘴在蓝图中保留，但改造前它其实没被加进 group（代码创建后只存了引用）。
 *   这里按**实际渲染结果**对齐：嘴不挂载，避免重构引入视觉变化。
 */
export const DEFAULT_BLUEPRINT: readonly PartBlueprint[] = [
  {
    id: "body",
    joint: "body",
    geometry: { type: "sphere", radius: 0.42, widthSegments: 24, heightSegments: 24 },
    color: "body",
    position: [0, 0.5, 0],
  },
  {
    id: "head",
    joint: "head",
    geometry: { type: "sphere", radius: 0.3, widthSegments: 24, heightSegments: 24 },
    color: "head",
    position: [0, 0.95, 0],
  },
  {
    id: "ear_l",
    joint: "ear_l",
    geometry: { type: "cone", radius: 0.09, height: 0.2, radialSegments: 12 },
    color: "ear",
    position: [-0.18, 1.2, 0],
  },
  {
    id: "ear_r",
    joint: "ear_r",
    geometry: { type: "cone", radius: 0.09, height: 0.2, radialSegments: 12 },
    color: "ear",
    position: [0.18, 1.2, 0],
  },
  {
    id: "tail",
    joint: "tail",
    geometry: { type: "sphere", radius: 0.08, widthSegments: 12, heightSegments: 12 },
    color: "tail",
    position: [0, 0.35, -0.42],
  },
  {
    id: "arm_l",
    joint: "arm_l",
    geometry: { type: "sphere", radius: 0.1, widthSegments: 16, heightSegments: 16 },
    color: "head",
    position: [-0.5, 0.55, 0],
  },
  {
    id: "arm_r",
    joint: "arm_r",
    geometry: { type: "sphere", radius: 0.1, widthSegments: 16, heightSegments: 16 },
    color: "head",
    position: [0.5, 0.55, 0],
  },
  {
    id: "eye_l",
    geometry: { type: "sphere", radius: 0.05, widthSegments: 12, heightSegments: 12 },
    color: "accent",
    position: [-0.1, 1.02, 0.26],
  },
  {
    id: "eye_r",
    geometry: { type: "sphere", radius: 0.05, widthSegments: 12, heightSegments: 12 },
    color: "accent",
    position: [0.1, 1.02, 0.26],
  },
];

/** 按蓝图声明构造 THREE 几何体（保持与原硬编码完全相同的参数） */
export function createGeometry(spec: PartGeometry): THREE.BufferGeometry {
  switch (spec.type) {
    case "sphere":
      return new THREE.SphereGeometry(
        spec.radius,
        spec.widthSegments ?? 12,
        spec.heightSegments ?? 12,
      );
    case "cone":
      return new THREE.ConeGeometry(
        spec.radius,
        spec.height,
        spec.radialSegments ?? 12,
      );
    case "box":
      return new THREE.BoxGeometry(spec.width, spec.height, spec.depth);
    case "capsule":
      return new THREE.CapsuleGeometry(
        spec.radius,
        spec.length,
        spec.capSegments ?? 4,
        spec.radialSegments ?? 12,
      );
    case "cylinder":
      return new THREE.CylinderGeometry(
        spec.radiusTop,
        spec.radiusBottom,
        spec.height,
        spec.radialSegments ?? 12,
      );
  }
}
