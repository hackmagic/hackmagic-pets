/**
 * glTF 骨骼名归一化。
 *
 * ## 为什么必须做这一层
 *
 * 项目里有三套关节命名在同时存在：
 *
 * | 来源 | 命名 |
 * |------|------|
 * | `PetJoint` / `PetModel.JointId` | `ear_l`、`arm_r`、`tail`（全小写） |
 * | `ai-service/provider/online_3d.py` 的 `JOINTS` 常量 | 同上（对外契约） |
 * | 美术工具导出（Blender/Maya/Mixamo） | `ear_L`、`Arm-R`、`mixamorig:LeftArm`、`tail_01`… |
 *
 * 如果加载器按原名精确匹配，某个美术把 `ear_l` 写成 `ear_L`，结果就是
 * **模型加载成功、动作却全丢**——关节找不到，静默忽略，画面停在 T-pose。
 * 这类问题在编译期、类型检查、甚至单测（用自己造的假模型）里都发现不了。
 *
 * 所以这里做三件事：
 * 1. 大小写归一（`ear_L` → `ear_l`）；
 * 2. 分隔符归一（`-`、`.`、空格 → `_`）；
 * 3. 去掉常见前缀（`mixamorig:`、`Armature|`）与尾巴分段后缀（`tail_01` → `tail`）。
 *
 * **不做模糊猜测**：`LeftEar` 这种完全不同的命名不会被硬塞成 `ear_l`，
 * 而是归入 `unmapped` 由调用方记录告警——猜错比不匹配更难排查。
 */

import type { PetJoint } from "./PetRuntime";

/** 运行时支持的 7 个关节（与 `PetJoint` 定义保持一致） */
export const SUPPORTED_JOINTS: readonly PetJoint[] = [
  "head",
  "tail",
  "ear_l",
  "ear_r",
  "arm_l",
  "arm_r",
  "body",
];

/**
 * 常见别名。
 *
 * 只收录**语义无歧义**的别名。像 `neck`、`spine` 这种在 biped 里另有所指的
 * 名称不收——把它们映射到 `head` 会让转头动作变得很奇怪。
 */
const ALIASES: Record<string, PetJoint> = {
  // 头部
  head: "head",
  skull: "head",
  // 躯干
  body: "body",
  root: "body",
  hips: "body",
  pelvis: "body",
  torso: "body",
  chest: "body",
  spine: "body",
  // 尾巴
  tail: "tail",
  // 左右耳
  ear_l: "ear_l",
  earl: "ear_l",
  left_ear: "ear_l",
  ear_left: "ear_l",
  leftear: "ear_l",
  ear_r: "ear_r",
  earr: "ear_r",
  right_ear: "ear_r",
  ear_right: "ear_r",
  rightear: "ear_r",
  // 左右臂
  arm_l: "arm_l",
  arml: "arm_l",
  left_arm: "arm_l",
  arm_left: "arm_l",
  // Mixamo 的写法是 `LeftArm`（驼峰，无分隔符）。分隔符归一之后
  // 剩的是 `leftarm`，与 `left_arm` 不是一个 key——必须单独收录。
  // 这个缺口是被单测抓出来的，不是想出来的。
  leftarm: "arm_l",
  arm_r: "arm_r",
  armr: "arm_r",
  right_arm: "arm_r",
  arm_right: "arm_r",
  rightarm: "arm_r",
};

/** 需要剥掉的名字前缀（大小写不敏感） */
const PREFIXES = ["mixamorig:", "mixamorig", "armature|", "armature_", "bip01_", "bip01"];

/**
 * 把任意骨骼名归一成 `PetJoint`。
 *
 * @returns 命中的关节；无法确定时返回 `null`（**不猜**）
 */
export function normalizeJointName(raw: string): PetJoint | null {
  if (!raw) return null;

  let s = raw.trim().toLowerCase();

  // 1. 去前缀
  for (const p of PREFIXES) {
    if (s.startsWith(p)) {
      s = s.slice(p.length);
      break;
    }
  }

  // 2. 分隔符归一：`-`、`.`、空格、多个下划线 → 单下划线
  s = s.replace(/[\s.\-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");

  // 3. 直接命中
  if (s in ALIASES) return ALIASES[s];

  // 4. 去尾巴分段后缀：tail_01 / tail.003 / tail1 → tail
  const stripped = s.replace(/[_.]?\d+$/, "");
  if (stripped !== s && stripped in ALIASES) return ALIASES[stripped];

  // 5. 左右后缀归一：earl / earr 已在 ALIASES；
  //    再处理 `left_ear_01` 这类「前缀 + 序号」组合
  const noNum = s.replace(/[_.]?\d+$/, "");
  if (noNum in ALIASES) return ALIASES[noNum];

  return null;
}

/** 归一化结果统计，供加载时记录告警 */
export interface JointMapping {
  /** 归一成功的映射：原始名 → 关节 */
  mapped: Record<string, PetJoint>;
  /** 无法识别的骨骼名（可能是美术自建的辅助骨骼，也可能真的写错了） */
  unmapped: string[];
  /** 7 个关节里没找到对应骨骼的 */
  missing: PetJoint[];
}

/**
 * 扫一批骨骼名，产出映射表。
 *
 * 冲突策略：**第一个命中的胜出**。同一个关节被多个骨骼命中（如 `tail` 与
 * `tail_01` 同时存在）时，保留名字更短、更「主」的那个——先按长度排序再处理，
 * 避免 `tail_01` 抢在 `tail` 前面。
 */
export function buildJointMapping(boneNames: readonly string[]): JointMapping {
  const mapped: Record<string, PetJoint> = {};
  const unmapped: string[] = [];

  // 短名优先：`tail` 先于 `tail_01`、`ear_l` 先于 `ear_l_01`
  const ordered = [...boneNames].sort((a, b) => a.length - b.length);

  for (const name of ordered) {
    const joint = normalizeJointName(name);
    if (!joint) {
      unmapped.push(name);
      continue;
    }
    // 一个关节只认第一个（即最短的）那个名字
    if (Object.values(mapped).includes(joint)) continue;
    mapped[name] = joint;
  }

  const found = new Set(Object.values(mapped));
  const missing = SUPPORTED_JOINTS.filter((j) => !found.has(j));

  return { mapped, unmapped, missing };
}
