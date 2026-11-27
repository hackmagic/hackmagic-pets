import * as THREE from "three";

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

export interface PetPalette {
  body: number;
  head: number;
  ear: number;
  tail: number;
  accent: number;
}

/** 宠物表情 */
export type Expression = "normal" | "happy" | "angry" | "sleepy" | "blink" | "excited";

const DEFAULT_PALETTE: PetPalette = {
  body: 0xff6b9d,
  head: 0xff8fb3,
  ear: 0xff4d79,
  tail: 0xff4d79,
  accent: 0x1a1a2e,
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

  // 表情引用
  private eyeL: THREE.Mesh | null = null;
  private eyeR: THREE.Mesh | null = null;
  private mouth: THREE.Mesh | null = null;
  /** 当前表情 */
  private expression: Expression = "normal";

  /** 待机微动开关：动作脚本驱动同一关节时由外层关掉 */
  private idleMotion = true;

  constructor(palette: Partial<PetPalette> = {}) {
    this.palette = { ...DEFAULT_PALETTE, ...palette };
    this.root.add(this.group);
    this.buildBody();
  }

  private buildBody(): void {
    const { body, head, ear, tail, accent } = this.palette;

    // 身体（body 关节用于整体躯干动画）
    const bodyMesh = this.mesh(new THREE.SphereGeometry(0.42, 24, 24), body);
    bodyMesh.position.y = 0.5;
    this.setJoint(JointId.Body, bodyMesh);

    // 头
    const headMesh = this.mesh(new THREE.SphereGeometry(0.3, 24, 24), head);
    headMesh.position.y = 0.95;
    this.setJoint(JointId.Head, headMesh);

    // 耳朵（独立几何体，分别创建）
    const earL = this.mesh(new THREE.ConeGeometry(0.09, 0.2, 12), ear);
    earL.position.set(-0.18, 1.2, 0);
    this.setJoint(JointId.EarL, earL);

    const earR = this.mesh(new THREE.ConeGeometry(0.09, 0.2, 12), ear);
    earR.position.set(0.18, 1.2, 0);
    this.setJoint(JointId.EarR, earR);

    // 尾巴
    const tailMesh = this.mesh(new THREE.SphereGeometry(0.08, 12, 12), tail);
    tailMesh.position.set(0, 0.35, -0.42);
    this.setJoint(JointId.Tail, tailMesh);

    // 手臂（挂在身体两侧）
    const armGeo = new THREE.SphereGeometry(0.1, 16, 16);
    const armL = this.mesh(armGeo, head);
    armL.position.set(-0.5, 0.55, 0);
    this.setJoint(JointId.ArmL, armL);

    const armR = this.mesh(armGeo, head);
    armR.position.set(0.5, 0.55, 0);
    this.setJoint(JointId.ArmR, armR);

    // 眼睛（保存引用供表情系统控制）
    const eyeGeo = new THREE.SphereGeometry(0.05, 12, 12);
    const eyeMat = this.mat(accent);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.1, 1.02, 0.26);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.1, 1.02, 0.26);
    this.group.add(eyeL, eyeR);
    this.eyeL = eyeL;
    this.eyeR = eyeR;

    // 嘴（保存引用供表情系统控制）
    const mouth = this.mesh(new THREE.SphereGeometry(0.03, 8, 8), accent);
    mouth.position.set(0, 0.9, 0.29);
    this.mouth = mouth;
  }

  private mesh(geo: THREE.BufferGeometry, color: number): THREE.Mesh {
    return new THREE.Mesh(geo, this.mat(color));
  }

  private mat(color: number): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ color });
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
      const mat = j.mesh.material as THREE.MeshStandardMaterial;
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
