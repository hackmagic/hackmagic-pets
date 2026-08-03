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
  group = new THREE.Group();
  private joints = new Map<JointId, Joint>();
  private materials: THREE.Material[] = [];
  private geoms: THREE.BufferGeometry[] = [];
  private palette: PetPalette;

  constructor(palette: Partial<PetPalette> = {}) {
    this.palette = { ...DEFAULT_PALETTE, ...palette };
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

    // 眼睛
    const eyeGeo = new THREE.SphereGeometry(0.05, 12, 12);
    const eyeMat = this.mat(accent);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.1, 1.02, 0.26);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.1, 1.02, 0.26);
    this.group.add(eyeL, eyeR);

    // 嘴
    const mouth = this.mesh(new THREE.SphereGeometry(0.03, 8, 8), accent);
    mouth.position.set(0, 0.9, 0.29);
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

  /** 访问关节网格（供动作系统使用） */
  getJoint(id: JointId): THREE.Mesh | undefined {
    return this.joints.get(id)?.mesh;
  }

  /** 每帧更新 */
  update(_dt: number): void {
    // 动画由动作/行为系统驱动
  }

  dispose(): void {
    this.materials.forEach((m) => m.dispose());
    this.geoms.forEach((g) => g.dispose());
    this.group.clear();
  }
}
