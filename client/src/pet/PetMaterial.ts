/**
 * 卡通渲染（二次元描边 + 分层明暗）。
 *
 * ## 为什么换材质是性价比最高的一步
 *
 * 改造前用的是 `MeshStandardMaterial` + ACES 色调映射。这套是物理渲染路线，
 * 适合写实；用在球体拼装的角色上，结果是「塑料感」——高光连续过渡、
 * 明暗边界糊成一片，看不出二次元的硬边阴影。
 *
 * 换 `MeshToonMaterial` + 一张三阶灰度渐变贴图（gradientMap）之后：
 * 漫反射被量化成「亮/中/暗」三档，边界清晰，同样的几何立刻像动画角色。
 * 成本：一个材质实例 + 一张 4×1 的贴图，**不增加 draw call**。
 *
 * ## 为什么不用后处理描边（OutlinePass）
 *
 * 传统做法是「复制模型、放大、反法线、只画背面」。它需要：
 * - 每个部件多一份 mesh（draw call 翻倍）；
 * - 或者引入 `EffectComposer` + `OutlinePass`（多一个全屏 pass 和 RT）。
 *
 * 桌面宠物窗只有 300×380、全天常驻，这两条都不可接受。这里改用
 * **几何外扩的廉价替代**：在 `PetModel` 里不做描边，靠 toon 的硬边明暗
 * 本身提供轮廓感。如果将来要真描边，应该在 PR-4 的性能预算里单独评估。
 *
 * ## 可回退
 *
 * `PET_TOON=off`（或 `createPetMaterial({ toon: false })`）退回标准材质。
 * 改材质会改变观感，给一个开关便于 A/B 对比与出问题时的快速回滚。
 */

import * as THREE from "three";

/** 卡通渐变贴图的阶数：3 档是二次元的常见选择（2 太硬、4 接近写实） */
export const TOON_STEPS = 3;

/**
 * 生成三阶灰度渐变贴图。
 *
 * `MeshToonMaterial` 用 `gradientMap` 决定明暗分档。贴图是 1D 的——
 * 只需要宽度方向的台阶，高度用 1px。
 *
 * **亮度区间是 0.55~1.0，不是 0.45~1.0**：实测 0.45 起步时，去掉 ACES
 * 之后的卡通画面整体偏暗偏紫（ACES 原本会把中间调抬亮，换掉色调映射
 * 后这份「提亮」没了）。把区间整体上移补偿这个损失，暗部仍是干净台阶。
 *
 * 用 `DataTexture` 而不是 canvas：这里只有几十个字节，没有必要走
 * canvas → 纹理上传的完整路径，也避免 jsdom 环境下 `getContext` 缺失。
 */
export function makeToonGradientMap(steps = TOON_STEPS): THREE.DataTexture {
  const data = new Uint8Array(steps * 4);
  for (let i = 0; i < steps; i += 1) {
    const level = Math.round(255 * (0.55 + (0.45 * i) / Math.max(steps - 1, 1)));
    data[i * 4] = level;
    data[i * 4 + 1] = level;
    data[i * 4 + 2] = level;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, steps, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  // 渐变贴图是查表用的标量数据，不是「颜色」。
  // 标成 sRGB 会让 three 对采样值再做一次线性化，台阶就会被压暗半档，
  // 这里保持线性，让亮度值原样参与计算。
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 渐变贴图是全局共享的。
 *
 * 每个材质各建一张会让纹理数量随部件数线性增长，而 `renderer.info.memory`
 * 是本项目盯着的指标之一（PR-0 的 B4）。共享一份即可，它们是只读的。
 */
let sharedGradient: THREE.DataTexture | null = null;

function gradient(): THREE.DataTexture {
  if (!sharedGradient) sharedGradient = makeToonGradientMap();
  return sharedGradient;
}

export interface PetMaterialOptions {
  /** 是否启用卡通材质，默认 true */
  toon?: boolean;
}

/**
 * 是否启用卡通材质。
 *
 * 注意：**不能写 `import.meta.env?.VITE_PET_TOON`**。可选链会让 Vite 的
 * 静态替换失效，运行期拿到 undefined——`?? ""` 兜底后恒为「不关闭」，
 * 于是 `PET_TOON=off` 这类回滚开关永远不会生效（同一个坑在 `PetStats`
 * 上踩过一次）。这里直接取自有属性，配合可选值判断。
 */
export function isToonEnabled(): boolean {
  // Vite 把 `import.meta.env` 整体替换为一个对象字面量，属性访问是安全的
  const env = import.meta.env as Record<string, string | undefined>;
  const flag = (env.VITE_PET_TOON ?? "").toLowerCase();
  if (flag === "off" || flag === "false" || flag === "0") return false;
  return true;
}

/**
 * 创建一个宠物部件材质。
 *
 * 返回值类型故意宽（`THREE.Material` 的公共面）：调用方只用到 `color`，
 * 不该依赖具体材质类的其他成员——否则从 toon 换回 standard 时上层又要改。
 */
export function createPetMaterial(
  color: number,
  options: PetMaterialOptions = {},
): THREE.MeshToonMaterial | THREE.MeshStandardMaterial {
  const toon = options.toon ?? isToonEnabled();

  if (!toon) {
    return new THREE.MeshStandardMaterial({ color });
  }

  // 卡通材质不做 roughness/metalness：那套参数在 toon 模型里没有意义，
  // 保留默认值即可，写死反而会让后来的人以为调它有用。
  return new THREE.MeshToonMaterial({
    color,
    gradientMap: gradient(),
  });
}

/** 释放共享资源（仅测试与热重载需要；正常卸载时留着复用） */
export function disposeSharedToonResources(): void {
  sharedGradient?.dispose();
  sharedGradient = null;
}
