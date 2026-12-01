import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  DEFAULT_BLUEPRINT,
  createGeometry,
  type PaletteKey,
  type PartBlueprint,
} from "./PetBlueprint";
import { createPetMaterial } from "./PetMaterial";

/**
 * 关节标识
 */
export enum JointId {
  Head = "head",
  Tail = "tail",
  EarL = "ear_l",
  EarR = "ear_r",
  ArmL = "arm_l",
  ArmR = "arm_r",
  Body = "body",
}

interface Joint {
  mesh: THREE.Mesh;
  baseRotation: THREE.Euler;
  basePosition: THREE.Vector3;
}

/**
 * 宠物调色板。
 *
 * 前 5 个键（body/head/ear/tail/accent）是**对外契约**：`packAdapter.MeshSkin`、
 * 商店资产包、`petCollectionStore` 的 `colors` 都只认这 5 个，改它们会破坏
 * AI 生成资产与用户已选皮肤。
 *
 * 后 5 个键（hair/skin/dress/trim/glow）是**内部扩展**，为鲸鱼娘这类多色角色
 * 提供发色、肤色、裙色、蕾丝白、点缀金。它们全部可选：缺省时由蓝图里的
 * `fallbackColor` 推导，因此旧的 5 键皮肤依然能完整渲染。
 */
export interface PetPalette {
  // ── 对外契约（5 键，不可改） ──────────────────────
  body: number;
  head: number;
  ear: number;
  tail: number;
  accent: number;
  // ── 内部扩展（可选） ──────────────────────────────
  /** 发色（长发主体） */
  hair?: number;
  /** 肤色（脸/手） */
  skin?: number;
  /** 裙装主色 */
  dress?: number;
  /** 蕾丝/围裙白 */
  trim?: number;
  /** 点缀色（金色十字星、瞳仁高光） */
  glow?: number;
}

/** 宠物表情 */
export type Expression = "normal" | "happy" | "angry" | "sleepy" | "blink" | "excited";

/**
 * 不计入合批的表情件 id。
 *
 * 这些件在 `setExpression` 里会被单独改 scale/position，必须保持独立 Mesh。
 * 用 id 白名单而不是「有 `color: accent` 就排除」这类隐式规则：
 * 后者会在换配色时突然把眼睛合进别的东西里，属于难查的静默 bug。
 */
const EXPRESSION_PART_IDS = new Set([
  // 眼睛不再是独立 Mesh：三层眼（眼白/虹膜/瞳仁）走合批，
  // 眨眼与表情改为整体作用于 head 下的眼睛层（见 setExpression）。
  "eye_l",
  "eye_r",
  "mouth",
]);

const DEFAULT_PALETTE: PetPalette = {
  body: 0xff6b9d,
  head: 0xff8fb3,
  ear: 0xff4d79,
  tail: 0xff4d79,
  accent: 0x1a1a2e,
  // 扩展键缺省时取旧形象的近似值，保证「不传扩展键 = 行为不变」
  hair: 0xff8fb3,
  skin: 0xfff1f5,
  dress: 0xff6b9d,
  trim: 0xffffff,
  glow: 0xffd166,
};

/**
 * 用基础几何体组装的卡通宠物，暴露关节供行为/动作系统控制。
 * 支持颜色自定义，接口与 AI 生成的 .glb 模型保持一致（可替换）。
 */
export class PetModel {
  /**
   * 外层节点：承载呼吸缩放与上下浮动。
   *
   * 与 `group` 分层的理由：拖拽旋转作用在 `group`，呼吸缩放作用在 `root`，
   * 两者互不覆盖。合并成一层时，一边写 scale 一边写 rotation 会互相踩。
   */
  readonly root = new THREE.Group();
  group = new THREE.Group();
  private joints = new Map<JointId, Joint>();
  private materials: THREE.Material[] = [];
  private geoms: THREE.BufferGeometry[] = [];
  private palette: PetPalette;
  /** 部件蓝图（决定形象）；默认 {@link DEFAULT_BLUEPRINT} */
  private readonly blueprint: readonly PartBlueprint[];

  // 表情引用
  private eyeL: THREE.Mesh | null = null;
  private eyeR: THREE.Mesh | null = null;
  private mouth: THREE.Mesh | null = null;
  /** 当前表情 */
  private expression: Expression = "normal";

  /** 待机微动开关：动作脚本驱动同一关节时由外层关掉 */
  private idleMotion = true;

  constructor(
    palette: Partial<PetPalette> = {},
    blueprint: readonly PartBlueprint[] = DEFAULT_BLUEPRINT,
  ) {
    this.palette = { ...DEFAULT_PALETTE, ...palette };
    this.blueprint = blueprint;
    this.root.add(this.group);
    this.buildBody();
  }

  /**
   * 按蓝图组装部件。
   *
   * 改造前这里是 50 行硬编码的 `new SphereGeometry(...)` + `setJoint(...)`，
   * 形象和组装逻辑焊死在一起。现在只保留「怎么装」：遍历蓝图，构造几何、
   * 建材质、挂到关节或父节点上。「装什么」由 `PetBlueprint` 的声明决定。
   *
   * **合批**：同一父节点下、同一颜色、同一关节的静态装饰件会合并成一个
   * `BufferGeometry`（`mergeGeometries`）。这不是过早优化——
   * 鲸鱼娘蓝图有 27 个部件，逐件独立 Mesh 就是 27 次 draw call，
   * 而桌面宠物是全天常驻，每帧多 20 次绘制换来的是笔记本风扇转起来。
   * 合并后按颜色聚类，实际 draw call 降到个位数。
   *
   * 不参与合批的：
   * - 关节主网格（要被 `setJointRotation` 单独驱动，必须独立）；
   * - 表情件（眼睛/嘴要单独改 scale，`setExpression` 需要引用）；
   * - 有独立旋转/缩放的件（合批会丢变换，除非预先烘焙——暂不做）。
   */
  private buildBody(): void {
    /** 已创建的网格，供 `parent` 引用（按蓝图 id 索引） */
    const byId = new Map<string, THREE.Mesh>();

    /** 可合批的候选：按「父节点 + 颜色」分组 */
    const mergeGroups = new Map<string, { parent: THREE.Object3D; color: number; parts: PartBlueprint[] }>();

    for (const part of this.blueprint) {
      const color = this.colorOf(part);
      const parentMesh = part.parent ? byId.get(part.parent) : undefined;

      // 判定能否合批：非关节件、有父节点、非表情件。
      //
      // 早期版本还排除了「有 rotation 的件」，那是错的：合批时会用
      // `compose(position, quaternion, scale)` 把每个件的变换烘焙进几何，
      // 旋转本来就能正确保留。那条限制白白让刘海、尾鳍这些带旋转的件
      // 走了独立 Mesh，是 draw call 降不下来的直接原因。
      const isExpression = EXPRESSION_PART_IDS.has(part.id);
      // 关节件不合批：它必须保持独立 Mesh 才能被 `setJointRotation` 单独驱动，
      // 而且要进 `joints` 表。合批会把它变成一个普通装饰网格。
      const canMerge = !part.joint && !!parentMesh && !isExpression;

      if (canMerge) {
        const key = `${part.parent}|${color}`;
        const g = mergeGroups.get(key);
        if (g) {
          g.parts.push(part);
        } else {
          mergeGroups.set(key, { parent: parentMesh!, color, parts: [part] });
        }
        // 占位：合批完成后才真正创建，这里先登记 id 指向父节点便于后续引用
        continue;
      }

      const mesh = this.mesh(createGeometry(part.geometry), color);
      mesh.name = part.id;
      mesh.position.set(...part.position);
      if (part.rotation) mesh.rotation.set(...part.rotation);
      if (part.scale) mesh.scale.set(...part.scale);

      if (parentMesh) {
        parentMesh.add(mesh);
      } else if (part.joint) {
        this.setJoint(part.joint as JointId, mesh);
      } else {
        this.group.add(mesh);
      }
      byId.set(part.id, mesh);

      // 表情系统需要按引用控制眼部与嘴部
      if (part.id === "eye_l" || part.id === "eye_white_l") this.eyeL = mesh;
      else if (part.id === "eye_r" || part.id === "eye_white_r") this.eyeR = mesh;
      else if (part.id === "mouth") this.mouth = mesh;
    }

    // 执行合批：同组内的几何按各自变换烘焙后合并，只产生一个 Mesh
    for (const { parent, color, parts } of mergeGroups.values()) {
      const geoms = parts.map((p) => {
        const g = createGeometry(p.geometry);
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion();
        const scale = new THREE.Vector3(...(p.scale ?? [1, 1, 1]));
        q.setFromEuler(new THREE.Euler(...(p.rotation ?? [0, 0, 0])));
        m.compose(new THREE.Vector3(...p.position), q, scale);
        g.applyMatrix4(m);
        return g;
      });
      // 单件时不必合并，直接建（省一次拷贝）
      const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
      geoms.forEach((g) => {
        if (g !== merged) g.dispose();
      });
      if (!merged) continue;

      const mesh = this.mesh(merged, color);
      mesh.name = `merged_${parts.map((p) => p.id).join("_")}`;
      parent.add(mesh);
      // 合批后的网格仍要能被 dispose 追踪
      this.geoms.push(merged);
    }
  }

  /** 蓝图 → 实际色值；`colorHex` 优先于调色板键 */
  private colorOf(part: PartBlueprint): number {
    if (typeof part.colorHex === "number") return part.colorHex;
    const key: PaletteKey = part.color ?? "accent";
    const v = this.palette[key];
    // 扩展键可能未传；回落到 accent 而不是 undefined（否则材质色会是 NaN）
    return typeof v === "number" ? v : this.palette.accent;
  }

  private mesh(geo: THREE.BufferGeometry, color: number): THREE.Mesh {
    return new THREE.Mesh(geo, this.mat(color));
  }

  /**
   * 建材质。
   *
   * 实际类型由 `createPetMaterial` 决定（卡通 / 标准），这里只关心
   * `color` 这个公共面——否则换回标准材质时所有调用点都要改类型。
   */
  private mat(color: number): THREE.MeshStandardMaterial | THREE.MeshToonMaterial {
    const m = createPetMaterial(color);
    this.materials.push(m);
    return m;
  }

  private setJoint(id: JointId, mesh: THREE.Mesh): void {
    this.group.add(mesh);
    this.joints.set(id, {
      mesh,
      baseRotation: mesh.rotation.clone(),
      basePosition: mesh.position.clone(),
    });
  }

  /** 设置关节旋转（叠加基准姿态） */
  setJointRotation(id: JointId, x = 0, y = 0, z = 0): void {
    const j = this.joints.get(id);
    if (!j) return;
    j.mesh.rotation.set(
      j.baseRotation.x + x,
      j.baseRotation.y + y,
      j.baseRotation.z + z,
    );
  }

  /** 设置关节位移（叠加基准位置） */
  setJointPosition(id: JointId, dx = 0, dy = 0, dz = 0): void {
    const j = this.joints.get(id);
    if (!j) return;
    j.mesh.position.set(
      j.basePosition.x + dx,
      j.basePosition.y + dy,
      j.basePosition.z + dz,
    );
  }

  /** 重置某关节到基准姿态 */
  resetJoint(id: JointId): void {
    const j = this.joints.get(id);
    if (!j) return;
    j.mesh.rotation.copy(j.baseRotation);
    j.mesh.position.copy(j.basePosition);
  }

  /** 更换皮肤（多宠物切换）：按 palette 更新各关节材料颜色 */
  setSkin(palette: Partial<PetPalette>): void {
    this.palette = { ...this.palette, ...palette };
    const { body, head, ear, tail } = this.palette;
    const recolor = (id: JointId, color: number) => {
      const j = this.joints.get(id);
      if (!j) return;
      const mat = j.mesh.material as THREE.MeshStandardMaterial | THREE.MeshToonMaterial;
      if (mat) mat.color.setHex(color);
    };
    recolor(JointId.Body, body);
    recolor(JointId.Head, head);
    recolor(JointId.ArmL, head);
    recolor(JointId.ArmR, head);
    recolor(JointId.EarL, ear);
    recolor(JointId.EarR, ear);
    recolor(JointId.Tail, tail);
  }

  /** 当前 palette */
  getPalette(): PetPalette {
    return { ...this.palette };
  }

  /**
   * 设置宠物表情（眼睛/嘴的形态变化）
   * - happy: 眯眼微笑（眼睛缩小 + 上移）
   * - angry: 皱眉（眼睛放大 + 嘴下移）
   * - sleepy: 半闭眼（眼睛压扁）
   * - blink: 眨眼（眼睛几乎闭合）
   * - excited: 大眼睛
   */
  setExpression(expr: Expression): void {
    this.expression = expr;
    const el = this.eyeL;
    const er = this.eyeR;
    const mo = this.mouth;
    if (!el || !er || !mo) return;

    // 重置
    el.scale.set(1, 1, 1);
    er.scale.set(1, 1, 1);
    el.position.set(-0.1, 1.02, 0.26);
    er.position.set(0.1, 1.02, 0.26);
    mo.position.set(0, 0.9, 0.29);
    mo.scale.set(1, 1, 1);

    switch (expr) {
      case "happy":
        // 眯眼微笑：眼睛压扁
        el.scale.set(1.2, 0.4, 1);
        er.scale.set(1.2, 0.4, 1);
        mo.scale.set(1.6, 0.6, 1);
        break;
      case "angry":
        // 瞪眼：眼睛放大上移
        el.scale.set(1.3, 1.3, 1);
        er.scale.set(1.3, 1.3, 1);
        el.position.y = 1.05;
        er.position.y = 1.05;
        mo.position.y = 0.88;
        mo.scale.set(1.4, 0.8, 1);
        break;
      case "sleepy":
        // 半闭眼
        el.scale.set(1, 0.35, 1);
        er.scale.set(1, 0.35, 1);
        break;
      case "blink":
        // 眨眼
        el.scale.set(1, 0.1, 1);
        er.scale.set(1, 0.1, 1);
        break;
      case "excited":
        // 大眼睛
        el.scale.set(1.5, 1.5, 1);
        er.scale.set(1.5, 1.5, 1);
        break;
      default:
        break;
    }
  }

  /** 当前表情 */
  getExpression(): Expression {
    return this.expression;
  }

  /** 访问关节网格（供动作系统使用） */
  getJoint(id: JointId): THREE.Mesh | undefined {
    return this.joints.get(id)?.mesh;
  }

  /** 待机微动开关（动作系统驱动同一关节时由外层关闭）。 */
  setIdleMotion(on: boolean): void {
    this.idleMotion = on;
  }

  /** 当前是否允许待机微动。 */
  get isIdleMotionEnabled(): boolean {
    return this.idleMotion;
  }

  /** 重置全部关节到基准姿态。 */
  resetAll(): void {
    this.joints.forEach((_j, id) => this.resetJoint(id));
  }

  /**
   * 测量各关节的包围盒。
   *
   * 调几何/接 AI 生成资产时，"动作有没有真的作用到这个关节"靠肉眼很难判断，
   * 有数字就能直接验证。返回值为世界坐标下的 min/max。
   */
  debugBounds(): Record<string, { min: number[]; max: number[] }> {
    this.root.updateMatrixWorld(true);
    const out: Record<string, { min: number[]; max: number[] }> = {};
    const box = new THREE.Box3();
    this.joints.forEach((joint, id) => {
      box.setFromObject(joint.mesh);
      out[id] = {
        min: [box.min.x, box.min.y, box.min.z].map((v) => Math.round(v * 1000) / 1000),
        max: [box.max.x, box.max.y, box.max.z].map((v) => Math.round(v * 1000) / 1000),
      };
    });
    return out;
  }

  /** 每帧更新 */
  update(_dt: number): void {
    // 动画由动作/行为系统驱动
  }

  dispose(): void {
    this.materials.forEach((m) => m.dispose());
    this.geoms.forEach((g) => g.dispose());
    this.group.clear();
    this.root.clear();
    this.joints.clear();
  }
}
