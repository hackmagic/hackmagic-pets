/**
 * 游戏相机策略。
 *
 * 为什么不能直接用桌宠的相机：桌宠是「角色展示机位」（FOV 36、
 * 距离 2.68、宠物占画面 70%），为看清角色细节而设计。
 * 游戏需要的是「看世界」的机位——世界比宠物大得多，要看得见场地、
 * 要跟得住移动，构图规则完全不同。
 *
 * 所以这里定义一套独立策略，由宿主在进入/退出游戏时切换。
 * 三种模式覆盖了绝大多数 2D 小游戏的需求：
 *
 * - `follow`：相机跟随宠物（默认，适合有边界的收集/躲避类）
 * - `fixed`：相机固定看整个世界（适合棋盘/回合类）
 * - `overview`：相机拉到能装下整个世界（适合大地图）
 */

import * as THREE from "three";

export type GameCameraMode = "follow" | "fixed" | "overview";

export interface GameCameraOptions {
  mode: GameCameraMode;
  /** 世界尺寸（逻辑坐标） */
  world: { width: number; height: number };
  /** 跟随模式下的相机偏移（相对宠物位置） */
  followOffset?: { x: number; y: number; z: number };
  /** 相机看向的高度（世界 Y） */
  lookAtY?: number;
}

/** 桌宠展示机位（进游戏前的机位，用于退出时还原） */
export interface ShowcaseCameraState {
  position: THREE.Vector3;
  lookAt: THREE.Vector3;
  fov: number;
}

/**
 * 默认跟随偏移：略微抬高并后撤，形成「斜俯视」视角。
 *
 * 正交俯视会让角色没有立体感，纯侧视又看不到场地纵深，
 * 这个偏移是 2.5D 小游戏常用的折中。
 */
const DEFAULT_FOLLOW_OFFSET = { x: 0, y: 1.1, z: 4.2 };

/** 跟随阻尼：越小越跟得紧，越大越有惯性 */
const FOLLOW_DAMPING = 6;

/**
 * 游戏相机控制器。
 *
 * 只负责「相机该在哪、看向哪」，不碰渲染器、不碰场景。
 * 这样它可以脱离 WebGL 单测——单测里只需构造一台假相机。
 */
export class GameCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private mode: GameCameraMode = "follow";
  private world: { width: number; height: number } = { width: 10, height: 10 };
  private followOffset = DEFAULT_FOLLOW_OFFSET;
  private lookAtY = 0.6;
  /** 当前跟随目标（宠物位置）；每帧由宿主更新 */
  private target = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  /** 应用新的相机策略（进游戏 / 切换玩法时调用） */
  configure(opts: GameCameraOptions): void {
    this.mode = opts.mode;
    this.world = opts.world;
    this.followOffset = opts.followOffset ?? DEFAULT_FOLLOW_OFFSET;
    this.lookAtY = opts.lookAtY ?? 0.6;

    switch (this.mode) {
      case "fixed":
      case "overview":
        this.applyFixed();
        break;
      case "follow":
        // 跟随模式下一帧由 update 定位，先按目标点摆一次，避免开局跳一下
        this.applyFollow();
        break;
    }
  }

  /**
   * 更新跟随目标（宠物在场景中的 XZ 坐标）。
   *
   * 用 XZ 而不是 XY：游戏是俯视的 2D 平面，跟随的是「地面上的位置」，
   * 垂直方向（Y）不参与构图。
   */
  setTarget(x: number, z: number): void {
    this.target.set(x, 0, z);
  }

  /**
   * 每渲染帧推进。
   *
   * 跟随模式用**指数阻尼**而不是直接赋值：直接赋值会让相机硬跟，
   * 宠物一动画面就抖；阻尼过渡既有跟手感又不会晕。
   */
  update(dt: number): void {
    if (this.mode !== "follow") return;
    this.applyFollow(dt);
  }

  /** 还原到桌宠展示机位 */
  restoreShowcase(state: ShowcaseCameraState): void {
    this.camera.fov = state.fov;
    this.camera.position.copy(state.position);
    this.camera.lookAt(state.lookAt);
    this.camera.updateProjectionMatrix();
  }

  /** 当前模式（测试与调试面板用） */
  get currentMode(): GameCameraMode {
    return this.mode;
  }

  private applyFollow(dt = 0): void {
    this.desired.set(
      this.target.x + this.followOffset.x,
      this.followOffset.y,
      this.target.z + this.followOffset.z,
    );
    if (dt > 0) {
      const k = 1 - Math.exp(-FOLLOW_DAMPING * dt);
      this.camera.position.lerp(this.desired, k);
      this.lookTarget.set(this.target.x, this.lookAtY, this.target.z);
      this.camera.lookAt(this.lookTarget);
    } else {
      this.camera.position.copy(this.desired);
      this.lookTarget.set(this.target.x, this.lookAtY, this.target.z);
      this.camera.lookAt(this.lookTarget);
    }
  }

  /**
   * 固定/全景机位：拉远到能装下整个世界。
   *
   * 距离由世界尺寸与 FOV 反算，保证世界边缘刚好在画面内——
   * 世界是长方形时按**较长边**算，否则窄世界会被推出画面。
   */
  private applyFixed(): void {
    const { width, height } = this.world;
    const halfExtent = Math.max(width, height) / 2;
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const distance = halfExtent / Math.tan(fovRad / 2) + 1.2;

    // 游戏世界映射到场景 XZ 平面（y → -z），所以世界中心在场景原点
    this.camera.position.set(0, this.lookAtY, distance);
    this.lookTarget.set(0, this.lookAtY, 0);
    this.camera.lookAt(this.lookTarget);
  }

  /** 供宿主在配置后立即定位一次（避免第一帧位置错误） */
  snapToTarget(): void {
    if (this.mode === "follow") this.applyFollow(0);
  }
}
