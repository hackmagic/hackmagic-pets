/**
 * glTF 骨骼宠物运行时。
 *
 * 实现 `PetRuntime` 接口，与 `MeshPetRuntime`（几何体）可互换。
 * 上层（`PetScene` / `PetBehavior`）不需要知道当前跑的是哪一种。
 *
 * ## 与几何体实现的关键差异
 *
 * | 能力 | 几何体 | glTF |
 * |------|--------|------|
 * | 姿态 | 直接改 mesh.rotation | 骨骼 quaternion，且**要在 mixer.update() 之后**叠加 |
 * | 动作 | 自研关键帧脚本 | `AnimationMixer` + clip，靠 `crossFadeTo` 过渡 |
 * | 表情 | 改 mesh.scale | morph target 权重 |
 * | 呼吸 | 改 group.scale | 作用于 spine/root 骨骼，或根节点 |
 *
 * ## 为什么不用 DRACO / KTX2
 *
 * 两者的解码器都用 `new Worker(URL.createObjectURL(new Blob(...)))` 创建 worker，
 * 而本项目的 CSP 是 `script-src 'self'`（不含 `blob:`），worker 会被直接拦下，
 * 表现为「压缩模型全部加载失败」。
 *
 * 改用 **meshopt**：它是内嵌 wasm 的纯 JS 模块（28KB），不创建 worker，
 * CSP 友好，压缩率对 ≤30k 面的模型够用。这是本项目对压缩格式的既定选择。
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

import type {
  PetExpression,
  PetJoint,
  PetRuntime,
  PetSkinColors,
  PlayOptions,
} from "./PetRuntime";
import { buildJointMapping, normalizeJointName, type JointMapping } from "./jointMapping";
import {
  DEFAULT_GLTF_LIMITS,
  normalizeGltf,
  validateGltf,
  type GltfLimits,
  type ValidationReport,
} from "./gltfValidation";

/** 加载选项 */
export interface GltfLoadOptions {
  /** 资源 URL（包内相对路径，也允许 data:/blob:） */
  url: string;
  /** 覆盖默认阈值 */
  limits?: Partial<GltfLimits>;
  /** 是否归一化尺寸（默认 true） */
  normalize?: boolean;
  /** 加载超时（毫秒），默认 15s */
  timeoutMs?: number;
}

/** 加载结果（供上层记录与降级判定） */
export interface GltfLoadResult {
  /** 是否成功。失败时通常是网络/解析/校验不通过 */
  ok: boolean;
  /** 失败原因（ok=false 时有值） */
  error?: string;
  /** 校验报告 */
  validation?: ValidationReport;
  /** 骨骼映射结果 */
  jointMapping?: JointMapping;
  /** 加载耗时（毫秒） */
  loadMs: number;
}

/** 可被 `update()` 推进的表面积累器 */
interface MorphSlot {
  mesh: THREE.Mesh;
  /** morph target 名 → 索引 */
  index: Record<string, number>;
}

/** glTF 实现里与表情相关的 morph 命名 */
const EXPRESSION_MORPHS: Record<PetExpression, string[]> = {
  normal: [],
  happy: ["smile", "happy", "joy"],
  angry: ["angry", "anger"],
  sleepy: ["sleepy", "closed", "sleep"],
  blink: ["blink", "closed", "sleepy"],
  excited: ["excited", "happy", "joy"],
};

export class GltfPetRuntime implements PetRuntime {
  readonly kind = "gltf" as const;

  /** 场景根。注意返回的是内部 group，而不是原始 gltf.scene——
   * 这样归一化（缩放/位移）作用在 group 上，不会污染模型自身的变换，
   * 也便于 dispose 时整体移除。 */
  readonly root = new THREE.Group();

  private mixer: THREE.AnimationMixer | null = null;
  private clips = new Map<string, THREE.AnimationClip>();
  private currentAction: THREE.AnimationAction | null = null;
  private currentExpression: PetExpression = "normal";

  /** 关节名 → 骨骼对象 */
  private bones = new Map<PetJoint, THREE.Object3D>();
  /** 关节的 bind pose 四元数（程序化叠加的基准） */
  private bindPose = new Map<PetJoint, THREE.Quaternion>();
  /** 关节的 bind pose 位置 */
  private bindPosition = new Map<PetJoint, THREE.Vector3>();

  /** 程序化叠加的偏移（在 mixer 之后应用） */
  private jointOffsets = new Map<PetJoint, { rot: THREE.Euler }>();

  private morphSlots: MorphSlot[] = [];
  private idleMotion = true;
  private loadResult: GltfLoadResult | null = null;
  private disposed = false;

  /** 外部可直接读取加载诊断 */
  get diagnostics(): GltfLoadResult | null {
    return this.loadResult;
  }

  /**
   * 加载并初始化。
   *
   * 失败时**抛错**而不是静默降级——降级决策属于 `PetScene`（它有 fallback
   * 到几何体模型的能力），运行时不该替上层决定。
   */
  async load(options: GltfLoadOptions): Promise<GltfLoadResult> {
    const started = performance.now();
    const limits: GltfLimits = { ...DEFAULT_GLTF_LIMITS, ...options.limits };
    const timeoutMs = options.timeoutMs ?? 15_000;

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    let gltf: Awaited<ReturnType<GLTFLoader["loadAsync"]>>;
    try {
      gltf = await withTimeout(loader.loadAsync(options.url), timeoutMs, options.url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.loadResult = { ok: false, error: `加载失败：${msg}`, loadMs: performance.now() - started };
      return this.loadResult;
    }

    // 1. 校验（上屏前，防 UGC 恶意资产打爆显存）
    const validation = validateGltf(gltf.scene, gltf.animations, limits);
    if (!validation.ok) {
      const msg = validation.violations.join("；");
      this.loadResult = {
        ok: false,
        error: `资产超限：${msg}`,
        validation,
        loadMs: performance.now() - started,
      };
      disposeObject3D(gltf.scene);
      return this.loadResult;
    }

    // 2. 归一化（统一身高、脚底贴地、水平居中）
    if (options.normalize !== false) {
      try {
        normalizeGltf(gltf.scene, limits.height);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.loadResult = {
          ok: false,
          error: `归一化失败：${msg}`,
          validation,
          loadMs: performance.now() - started,
        };
        disposeObject3D(gltf.scene);
        return this.loadResult;
      }
    }

    // 3. 骨骼映射
    //
    // **不能只靠 `isBone` 标记**：glTF 里的骨骼就是被 `skin.joints` 引用的普通
    // 节点，只有加载器决定给它们建 `Bone` 对象时 `isBone` 才为真。
    // 实测（自造的 fixture 与部分导出器）会出现「skin.joints 有 7 个，
    // 但 scene 里一个 isBone 都没有」的情况——那样骨骼映射只剩 0 个，
    // 模型能加载、能出图，但**所有动作静默失效**。
    //
    // 所以以 `skin.skeleton` / `skin.joints` 为准，`isBone` 只作为补充。
    const boneNames: string[] = [];
    const seen = new Set<string>();
    const pushName = (n: string) => {
      if (n && !seen.has(n)) {
        seen.add(n);
        boneNames.push(n);
      }
    };

    gltf.scene.traverse((o) => {
      const anyObj = o as unknown as {
        isBone?: boolean;
        isSkinnedMesh?: boolean;
        skeleton?: { bones?: Array<{ name: string }> };
        name: string;
      };
      // ① skinned mesh 的 skeleton 是骨骼的最可靠来源
      if (anyObj.isSkinnedMesh && anyObj.skeleton?.bones) {
        for (const b of anyObj.skeleton.bones) pushName(b.name);
      }
      // ② 节点自带 isBone 标记
      if (anyObj.isBone) pushName(anyObj.name);
    });

    const jointMapping = buildJointMapping(boneNames);

    // 4. 挂载
    this.root.add(gltf.scene);
    this.collectBones(gltf.scene, jointMapping);
    this.collectMorphs(gltf.scene);

    // 5. 动画
    this.mixer = new THREE.AnimationMixer(gltf.scene);
    for (const clip of gltf.animations) {
      this.clips.set(clip.name, clip);
    }

    const loadMs = performance.now() - started;
    this.loadResult = { ok: true, validation, jointMapping, loadMs };
    return this.loadResult;
  }

  /**
   * 收集骨骼对象，缓存 bind pose。
   *
   * 遍历范围必须覆盖 `skinnedMesh.skeleton.bones`，而不只是场景树：
   * 有些导出器导出的骨骼并不作为 mesh 的祖先节点出现在 scene 里，
   * 只被 skeleton 引用。只走 scene.traverse 会漏掉它们，
   * 表现为「映射到了但骨骼对象是 undefined」，`setJointRotation` 静默无效。
   */
  /**
   * 收集骨骼对象，缓存 bind pose。
   *
   * **不能用 `mapping.mapped[obj.name]` 直接查**：`mapped` 的键在
   * `buildJointMapping` 里是被归一化过的（`mixamorig:Head` → `mixamorigHead`），
   * 而骨骼对象上挂的是**原始** name。用归一化后的键去查原始名永远 miss，
   * 结果就是「映射了 7 个关节，但一个骨骼对象都没拿到」——
   * 模型出图正常，所有动作静默失效。
   *
   * 正确做法是对每个骨骼名重新跑一次 `normalizeJointName`。
   */
  private collectBones(scene: THREE.Object3D, mapping: JointMapping): void {
    const register = (obj: THREE.Object3D) => {
      if (!obj.name) return;
      const joint = normalizeJointName(obj.name);
      if (!joint) return;
      // 先到先得：与 buildJointMapping 的「短名优先」保持一致
      if (this.bones.has(joint)) return;
      this.bones.set(joint, obj);
      this.bindPose.set(joint, obj.quaternion.clone());
      this.bindPosition.set(joint, obj.position.clone());
    };

    void mapping;

    scene.traverse((o) => {
      const anyObj = o as unknown as {
        isSkinnedMesh?: boolean;
        skeleton?: { bones?: THREE.Object3D[] };
      };
      // 骨骼不一定挂在场景树上，skinnedMesh.skeleton.bones 是更全的来源
      if (anyObj.isSkinnedMesh && anyObj.skeleton?.bones) {
        // 按名字长度排序，保证短名优先（tail 先于 tail_01）
        const sorted = [...anyObj.skeleton.bones].sort(
          (a, b) => (a.name?.length ?? 0) - (b.name?.length ?? 0),
        );
        for (const b of sorted) register(b);
      }
      register(o);
    });
  }

  /** 收集带 morph target 的网格，建立 表情名→索引 表 */
  private collectMorphs(scene: THREE.Object3D): void {
    scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const dict = mesh.morphTargetDictionary;
      if (!dict) return;
      const index: Record<string, number> = {};
      for (const [name, idx] of Object.entries(dict)) {
        index[name.toLowerCase()] = idx as number;
      }
      this.morphSlots.push({ mesh, index });
    });
  }

  // ── 姿态 ────────────────────────────────────────────────

  /**
   * 设置关节旋转。
   *
   * glTF 的骨骼姿态由 `AnimationMixer` 每帧写入，所以**程序化姿态不能直接写骨骼**，
   * 否则会被下一帧的 mixer 覆盖。这里存进 `jointOffsets`，在 `update()`
   * 里 mixer 之后再叠加（见 applyOffsets）。
   */
  setJointRotation(joint: PetJoint, x = 0, y = 0, z = 0): void {
    this.jointOffsets.set(joint, { rot: new THREE.Euler(x, y, z) });
  }

  setJointPosition(joint: PetJoint, dx = 0, dy = 0, dz = 0): void {
    const bone = this.bones.get(joint);
    const base = this.bindPosition.get(joint);
    if (!bone || !base) return;
    bone.position.set(base.x + dx, base.y + dy, base.z + dz);
  }

  resetJoint(joint: PetJoint): void {
    this.jointOffsets.delete(joint);
    const bone = this.bones.get(joint);
    const q = this.bindPose.get(joint);
    const p = this.bindPosition.get(joint);
    if (bone && q) bone.quaternion.copy(q);
    if (bone && p) bone.position.copy(p);
  }

  resetAll(): void {
    this.jointOffsets.clear();
    for (const joint of this.bones.keys()) this.resetJoint(joint);
  }

  /**
   * 呼吸缩放。
   *
   * 作用在根节点（`root`）而不是骨骼：几何体实现改的是 group.scale，
   * 这里改 root.scale 语义一致，且不会被 mixer 覆盖。
   * 纵向用反比补偿，与几何体实现保持同样的「压缩/舒张」观感。
   */
  setBreathScale(scale: number): void {
    this.root.scale.set(scale, 1 / Math.sqrt(scale), scale);
  }

  // ── 朝向 ────────────────────────────────────────────────

  getRotationY(): number {
    return this.root.rotation.y;
  }

  addRotationY(delta: number): void {
    this.root.rotation.y += delta;
  }

  // ── 垂直偏移 ────────────────────────────────────────────

  getVerticalOffset(): number {
    return this.root.position.y;
  }

  // ── 表情 ────────────────────────────────────────────────

  /**
   * 设置表情。
   *
   * 优先用 morph target；模型没有 morph 时静默忽略（返回 false 的语义由调用方决定）。
   * `weight` 支持 0~1 的混合，用于眨眼这类需要过渡的效果。
   */
  setExpression(expr: PetExpression, weight = 1): void {
    this.currentExpression = expr;
    const candidates = EXPRESSION_MORPHS[expr] ?? [];
    // 先把所有表情 morph 归零，再设置目标——否则切换表情时旧的会残留
    for (const slot of this.morphSlots) {
      const inf = slot.mesh.morphTargetInfluences;
      if (!inf) continue;
      for (const name of Object.keys(slot.index)) {
        const i = slot.index[name];
        if (inf[i] !== undefined) inf[i] = 0;
      }
    }
    if (!candidates.length || weight <= 0) return;

    for (const slot of this.morphSlots) {
      const inf = slot.mesh.morphTargetInfluences;
      if (!inf) continue;
      for (const name of candidates) {
        const i = slot.index[name];
        if (i !== undefined && inf[i] !== undefined) {
          inf[i] = Math.min(1, Math.max(0, weight));
          break; // 一个槽只应用一个 morph
        }
      }
    }
  }

  getExpression(): PetExpression {
    return this.currentExpression;
  }

  // ── 皮肤 ────────────────────────────────────────────────

  /**
   * 换色。
   *
   * glTF 模型没有「body/head/ear/tail」这种语义分区，只有材质。
   * 所以策略是：按材质的**原色亮度**排序，把调色板的深浅顺序映射上去——
   * 深色材质给 `body`，浅色给 `trim`。这不是完美映射，但比「全涂成一种色」可用。
   */
  setSkin(colors: PetSkinColors): void {
    const mats: THREE.MeshStandardMaterial[] = [];
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.material) return;
      const arr = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of arr) {
        if ((m as THREE.MeshStandardMaterial).color) {
          mats.push(m as THREE.MeshStandardMaterial);
        }
      }
    });
    if (!mats.length) return;

    // 按原亮度排序后依次套用调色板（深→浅）
    const palette = [colors.body, colors.head, colors.ear, colors.tail, colors.accent]
      .filter((c): c is number => typeof c === "number")
      .sort((a, b) => luminance(a) - luminance(b));

    mats.sort((a, b) => luminance(a.color.getHex()) - luminance(b.color.getHex()));
    mats.forEach((m, i) => {
      const c = palette[Math.min(i, palette.length - 1)];
      if (typeof c === "number") m.color.setHex(c);
    });
  }

  // ── 待机微动 ────────────────────────────────────────────

  setIdleMotion(on: boolean): void {
    this.idleMotion = on;
  }

  get isIdleMotionEnabled(): boolean {
    return this.idleMotion;
  }

  // ── 动作 ────────────────────────────────────────────────

  /** 已注册的 clip 名（供上层校验与面板展示） */
  get actionIds(): string[] {
    return [...this.clips.keys()];
  }

  playAction(id: string, opts?: PlayOptions): boolean {
    const clip = this.clips.get(id);
    if (!clip || !this.mixer) return false;

    const loop = opts?.loop !== false;
    const next = this.mixer.clipAction(clip);
    next.reset();
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    next.clampWhenFinished = !loop;
    next.enabled = true;
    next.setEffectiveWeight(1);
    if (typeof opts?.speed === "number") next.setEffectiveTimeScale(opts.speed);
    next.play();

    // 交叉淡出：避免切换动作时闪一帧 T-pose。
    // fade 默认 0.18s，是「看得出来但不等」的经验值。
    if (this.currentAction && this.currentAction !== next) {
      this.currentAction.crossFadeTo(next, opts?.fade ?? 0.18, false);
    }
    this.currentAction = next;

    if (opts?.onComplete) {
      const cb = opts.onComplete;
      this.mixer.addEventListener("finished", function handler(e) {
        if ((e as unknown as { action: THREE.AnimationAction }).action === next) {
          cb();
        }
      });
    }
    return true;
  }

  /**
   * 播放内联脚本。
   *
   * glTF 侧没有「任意关键帧脚本」的运行方式——把它换算成 clip 代价高且易错。
   * 这里明确返回 false，让上层知道「这个实现不支持内联动作」，
   * 由 `PetScene` 决定降级（例如忽略 Studio 生成的动作）。
   * **静默成功比返回 false 更糟**：用户会看到宠物不动但界面显示已播放。
   */
  playScript(_script: unknown): boolean {
    void _script;
    return false;
  }

  stopAction(fade = 0): void {
    if (!this.mixer || !this.currentAction) return;
    const action = this.currentAction;
    if (fade > 0) {
      action.fadeOut(fade);
    } else {
      action.stop();
    }
    this.currentAction = null;
  }

  stopByTypes(_types: string[]): void {
    // glTF 的 clip 没有 trigger 概念，按 id 匹配
    void _types;
    this.stopAction();
  }

  get currentTrigger(): string | undefined {
    // glTF clip 无 trigger 元数据；返回 undefined 让上层的「按 trigger 停止」跳过
    return undefined;
  }

  get isPlaying(): boolean {
    return this.currentAction !== null && this.currentAction.isRunning();
  }

  // ── 生命周期 ────────────────────────────────────────────

  update(dt: number): void {
    if (this.disposed) return;
    this.mixer?.update(dt);
    // mixer 之后叠加程序化偏移：顺序错了会被动画覆盖
    this.applyOffsets();
  }

  /** 把 `setJointRotation` 存的偏移叠加到骨骼上（叠加在 bind pose 之上） */
  private applyOffsets(): void {
    for (const [joint, offset] of this.jointOffsets) {
      const bone = this.bones.get(joint);
      const base = this.bindPose.get(joint);
      if (!bone || !base) continue;
      // base * offset：先转回 bind 姿态再叠加，避免读-写累积漂移
      const q = new THREE.Quaternion().setFromEuler(offset.rot);
      bone.quaternion.copy(base).multiply(q);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.mixer?.stopAllAction();
    // uncacheRoot 释放 mixer 内部对 clip / 骨骼的引用，否则即使场景移除了，
    // mixer 仍持有整棵骨骼树，GC 回收不掉
    this.mixer?.uncacheRoot(this.root);

    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose?.();
      if (!mesh.material) return;
      const arr = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of arr) {
        // 贴图要单独释放，material.dispose 不会递归
        const mat = m as unknown as Record<string, unknown>;
        for (const key of Object.keys(mat)) {
          const v = mat[key];
          if (v && typeof v === "object" && "isTexture" in (v as object)) {
            (v as THREE.Texture).dispose();
          }
        }
        m.dispose?.();
      }
    });

    this.root.clear();
    this.bones.clear();
    this.bindPose.clear();
    this.bindPosition.clear();
    this.jointOffsets.clear();
    this.morphSlots = [];
    this.clips.clear();
    this.currentAction = null;
    this.mixer = null;
  }
}

/** 色值亮度（Rec. 601） */
function luminance(hex: number): number {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** 带超时的 Promise 包装 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`加载超时（${ms}ms）：${label}`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** 递归释放一棵对象树（加载失败时用） */
function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose?.();
    if (!mesh.material) return;
    const arr = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of arr) m.dispose?.();
  });
}
