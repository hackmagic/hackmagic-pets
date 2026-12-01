/**
 * glTF 资产校验。
 *
 * ## 为什么必须有
 *
 * 桌面宠物会从商店下载**用户生成（UGC）**的模型。一个恶意或粗心的 glb 可以：
 * - 用百万面模型把 GPU/内存打爆（软件直接卡死，用户只会觉得「宠物一装就崩」）；
 * - 用超大批量贴图（4K×十几张）吃光显存；
 * - 用几百个材质把 draw call 推高，帧率掉到个位数。
 *
 * 这些**都能在解析后、上屏前**廉价地检测出来——此时数据已经在内存里，
 * 统计面数只是遍历一次索引数组。所以校验放在加载后、挂场景前。
 *
 * ## 阈值依据
 *
 * 桌面宠物窗只有 300×380，角色在画面上约 200px 高。超过下表的值，
 * 带来的画质收益在这个尺寸下基本不可见，只有成本。
 */

import type * as THREE from "three";

/** 资产规格上限（与 `docs/pet-glTF-spec.md` 对齐） */
export interface GltfLimits {
  /** 三角面上限 */
  triangles: number;
  /** 骨骼数上限 */
  bones: number;
  /** 材质数上限（超过会拆 draw call、切换皮肤时重复编译 shader） */
  materials: number;
  /** 贴图数量上限 */
  textures: number;
  /** 单边贴图尺寸上限 */
  textureSize: number;
  /** 动画 clip 数量上限 */
  clips: number;
  /** 归一化后模型高度（世界单位） */
  height: number;
}

export const DEFAULT_GLTF_LIMITS: GltfLimits = {
  triangles: 30_000,
  bones: 64,
  materials: 4,
  textures: 8,
  textureSize: 2048,
  clips: 32,
  // 角色展示统一到 1.55：与几何体形象的 1.22~1.3 同一量级，
  // 这样相机参数（FOV 36、距离 2.68）对两种实现都适用
  height: 1.55,
};

/** 校验结果 */
export interface ValidationReport {
  ok: boolean;
  /** 硬性超限项（触发即拒绝加载） */
  violations: string[];
  /** 统计到的实际值，便于日志与验收 */
  stats: {
    triangles: number;
    bones: number;
    materials: number;
    textures: number;
    maxTextureSize: number;
    clips: number;
    /** 原始高度（归位前） */
    rawHeight: number;
    rawWidth: number;
    rawDepth: number;
  };
}

/**
 * 校验已解析的 glTF 场景。
 *
 * @param scene 已加载的 glTF 场景根
 * @param animations 动画 clip 列表
 * @param limits 阈值（可覆盖，测试用）
 */
export function validateGltf(
  scene: THREE.Object3D,
  animations: readonly THREE.AnimationClip[],
  limits: GltfLimits = DEFAULT_GLTF_LIMITS,
): ValidationReport {
  let triangles = 0;
  let clipsCount = animations.length;

  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  /** 骨骼用 Set 去重：一棵骨骼树会被多个 skinnedMesh 共享，
   * 逐 mesh 累加会把同一个骨架数成好几倍（实测 7 个骨骼被报成 14 个）。 */
  const boneSet = new Set<THREE.Object3D>();

  scene.traverse((obj) => {
    const anyObj = obj as unknown as {
      isMesh?: boolean;
      isBone?: boolean;
      isSkinnedMesh?: boolean;
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
      skeleton?: { bones?: THREE.Object3D[] };
    };

    if (anyObj.isBone) boneSet.add(obj);

    // 骨骼也可能只体现在 skinnedMesh.skeleton 上（isBone 标记缺失的实现）
    if (anyObj.isSkinnedMesh && anyObj.skeleton?.bones) {
      for (const b of anyObj.skeleton.bones) boneSet.add(b);
    }

    if (!anyObj.isMesh || !anyObj.geometry) return;

    // 面数：有索引时 index.count / 3，否则 position.count / 3
    const g = anyObj.geometry;
    const posCount = g.getAttribute("position")?.count ?? 0;
    const idx = g.getIndex();
    triangles += Math.floor((idx ? idx.count : posCount) / 3);

    // 材质与贴图
    const mats = Array.isArray(anyObj.material)
      ? anyObj.material
      : anyObj.material
        ? [anyObj.material]
        : [];
    for (const m of mats) {
      materials.add(m);
      collectTextures(m, textures);
    }
  });

  // 部分 clip 可能只改骨骼，不影响统计
  clipsCount = Math.max(clipsCount, animations.length);

  let maxTextureSize = 0;
  for (const t of textures) {
    const img = t.image as { width?: number; height?: number } | undefined;
    const w = img?.width ?? 0;
    const h = img?.height ?? 0;
    maxTextureSize = Math.max(maxTextureSize, w, h);
  }

  // 包围盒（判断尺寸是否离谱）
  const bbox = computeBox(scene);
  const rawHeight = bbox.maxY - bbox.minY;
  const rawWidth = bbox.maxX - bbox.minX;
  const rawDepth = bbox.maxZ - bbox.minZ;

  const violations: string[] = [];
  if (triangles > limits.triangles) {
    violations.push(`三角面 ${triangles} 超过上限 ${limits.triangles}`);
  }
  if (boneSet.size > limits.bones) {
    violations.push(`骨骼数 ${boneSet.size} 超过上限 ${limits.bones}`);
  }
  if (materials.size > limits.materials) {
    violations.push(`材质数 ${materials.size} 超过上限 ${limits.materials}`);
  }
  if (textures.size > limits.textures) {
    violations.push(`贴图数 ${textures.size} 超过上限 ${limits.textures}`);
  }
  if (maxTextureSize > limits.textureSize) {
    violations.push(`贴图尺寸 ${maxTextureSize} 超过上限 ${limits.textureSize}`);
  }
  if (clipsCount > limits.clips) {
    violations.push(`动画 clip 数 ${clipsCount} 超过上限 ${limits.clips}`);
  }
  // 防御退化模型：高度为 0 会导致归一化时除零
  if (!(rawHeight > 1e-6)) {
    violations.push(`模型高度为 ${rawHeight}，无法归一化`);
  }

  return {
    ok: violations.length === 0,
    violations,
    stats: {
      triangles,
      bones: boneSet.size,
      materials: materials.size,
      textures: textures.size,
      maxTextureSize,
      clips: clipsCount,
      rawHeight,
      rawWidth,
      rawDepth,
    },
  };
}

/** 递归收集材质上挂的所有贴图 */
function collectTextures(material: THREE.Material, sink: Set<THREE.Texture>): void {
  const m = material as unknown as Record<string, unknown>;
  for (const key of Object.keys(m)) {
    const v = m[key];
    if (v && typeof v === "object" && "isTexture" in (v as object)) {
      sink.add(v as THREE.Texture);
    }
  }
}

/**
 * 算包围盒。
 *
 * **注意 SkinnedMesh 的特殊性**：它的 `geometry.attributes.position` 是
 * **bind pose 的顶点**，而实际渲染位置由骨骼矩阵决定。对蒙皮网格直接遍历
 * 原始顶点会得到「静止状态」的盒子——归一化之后看起来正常，但一旦播放动画
 * 骨骼把顶点推出原始范围，模型就会穿出画面或悬空。
 *
 * 这里对 SkinnedMesh 用 `boundingBox`（three 在 `computeBoundingBox()` 里
 * 会考虑蒙皮），对普通网格用手动遍历（不依赖 `boundingBox` 是否已计算，
 * 某些导出器给的是 null）。
 */
function computeBox(scene: THREE.Object3D): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const include = (x: number, y: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  /**
   * 更新世界矩阵。
   *
   * **第三参数必须为 true**：`updateMatrixWorld()` 只更新自身及子孙，
   * 但如果调用时 scene 还没挂到任何父节点、且此后父节点变化过，
   * 子节点的 matrixWorld 会是陈旧的。传 `true` 强制整棵树重算。
   *
   * 这里踩过的坑：`normalizeGltf` 里先 scale 再 computeBox，但若
   * matrixWorld 未刷新，读到的仍是缩放前的位置——表现为
   * 「scale 改了、position 却没变」。
   */
  scene.updateMatrixWorld(true);
  // 某些实现（scene 未挂入渲染树时）还需要手动遍历刷新一次
  scene.traverse((o) => o.updateWorldMatrix(true, false));

  scene.traverse((obj) => {
    const mesh = obj as unknown as {
      isMesh?: boolean;
      isSkinnedMesh?: boolean;
      geometry?: THREE.BufferGeometry;
      matrixWorld?: THREE.Matrix4;
    };
    if (!mesh.isMesh || !mesh.geometry) return;
    const mw = mesh.matrixWorld;

    // 蒙皮网格：用 three 自带的（会考虑骨骼），没有就算一个
    if (mesh.isSkinnedMesh) {
      mesh.geometry.computeBoundingBox?.();
      const bb = mesh.geometry.boundingBox;
      if (bb) {
        const e = mw?.elements ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        for (let i = 0; i < 8; i += 1) {
          const px = i & 1 ? bb.max.x : bb.min.x;
          const py = i & 2 ? bb.max.y : bb.min.y;
          const pz = i & 4 ? bb.max.z : bb.min.z;
          include(
            e[0] * px + e[4] * py + e[8] * pz + e[12],
            e[1] * px + e[5] * py + e[9] * pz + e[13],
            e[2] * px + e[6] * py + e[10] * pz + e[14],
          );
        }
        return;
      }
    }

    // 普通网格：逐顶点（不依赖 precomputed boundingBox）
    const pos = mesh.geometry.getAttribute("position");
    if (!pos) return;
    const e = mw?.elements;
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      if (e) {
        include(
          e[0] * px + e[4] * py + e[8] * pz + e[12],
          e[1] * px + e[5] * py + e[9] * pz + e[13],
          e[2] * px + e[6] * py + e[10] * pz + e[14],
        );
      } else {
        include(px, py, pz);
      }
    }
  });

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/**
 * 归一化：缩放到统一身高、脚底贴 y=0、水平居中到原点。
 *
 * 必须做，否则每个美术导出的模型尺度都不一样（有的大到几十单位、
 * 有的小到 0.01），相机参数只能一个模型配一套。
 *
 * 注意**先缩放再重算包围盒**：缩放后 min.y 会变，用缩放前的值会把脚埋到地面下。
 */
export function normalizeGltf(
  scene: THREE.Object3D,
  targetHeight: number = DEFAULT_GLTF_LIMITS.height,
): { scale: number; height: number } {
  // 先把自身变换归零，避免模型自带的 position/scale 干扰测量。
  // 导出器常在根节点写一个 0.01 的缩放（Maya 单位换算），
  // 若不先归一，后面算出来的 scale 会叠加两次。
  scene.scale.setScalar(1);
  scene.position.set(0, 0, 0);
  scene.updateMatrixWorld(true);

  // 缩放前的包围盒
  const before = computeBox(scene);
  const rawHeight = before.maxY - before.minY;
  if (!(rawHeight > 1e-6)) {
    throw new Error("模型高度为 0，无法归一化");
  }

  const scale = targetHeight / rawHeight;
  scene.scale.setScalar(scale);
  scene.updateMatrixWorld(true);

  // 缩放后重算，才能正确把脚贴到 y=0
  const after = computeBox(scene);
  // 位移在**父空间**，而缩放后的 min 已经是世界坐标；因为 scene 自身没有
  // 父节点旋转，直接减去即可
  scene.position.y -= after.minY;
  scene.position.x -= (after.minX + after.maxX) / 2;
  scene.position.z -= (after.minZ + after.maxZ) / 2;
  scene.updateMatrixWorld(true);

  const final = computeBox(scene);
  return { scale, height: final.maxY - final.minY };
}
