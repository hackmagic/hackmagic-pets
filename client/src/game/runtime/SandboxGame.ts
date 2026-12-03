/**
 * 占位玩法：L0 骨架的验证载体。
 *
 * 为什么先做一个「空转」玩法：
 *
 * L0 的目标是验证**宿主骨架**，不是做游戏。这个玩法只做三件事，
 * 但每一件都踩在宿主的关键路径上：
 *
 * 1. `init` 里往场景加对象（验证宿主把 scene/camera 正确交给玩法）
 * 2. `update` 里推进状态（验证宿主在固定步长里调用玩法）
 * 3. `applyInput` 接收意图并改变状态（验证玩家与 AI 的统一通路真的通）
 *
 * 它同时是 L1 的地基：真实玩法（收集躲避）会复用这里的移动/碰撞骨架，
 * 只是加上图形与规则。
 *
 * **它不是游戏**：没有胜负条件，没有可玩性。它是宿主冒烟测试的载体。
 */

import * as THREE from "three";
import type {
  GameContext,
  GameController,
  GameSnapshot,
  GameStatus,
  GameTarget,
  PetIntent,
} from "./GameTypes";

/** 占位玩法的可调参数 */
export interface SandboxOptions {
  /** 宠物初始位置（世界坐标） */
  startX?: number;
  startY?: number;
  /** 移动速度（世界单位/秒） */
  speed?: number;
}

/**
 * 沙盒玩法：宠物可以在一个边界里跑，碰到边界会反弹。
 *
 * 保留一个真实的「碰撞 + 反弹」逻辑而不是纯空转，
 * 是为了让 L1 接入真实玩法时能直接复用这段骨架。
 */
export class SandboxGame implements GameController {
  readonly id = "sandbox";
  readonly title = "沙盒";
  readonly world = { width: 20, height: 12 };

  private ctx: GameContext | null = null;
  private x: number;
  private y: number;
  private readonly speed: number;
  /**
   * 玩法内部状态。
   *
   * **不能叫 `status`**——契约里 `status` 是只读 getter，
   * 同名会遮蔽 getter 并造成 `this.status = this.status` 的无限递归
   * （esbuild 会警告 "Duplicate member"，但运行时才炸）。
   */
  private runState: GameStatus = "playing";
  private score = 0;
  private lastEvent: GameSnapshot["lastEvent"];

  /** 场景里的占位方块（证明玩法能挂对象到宿主场景） */
  private marker: THREE.Mesh | null = null;
  /** 玩法自持的对象，dispose 时必须清理 */
  private owned: THREE.Object3D[] = [];

  constructor(opts: SandboxOptions = {}) {
    this.x = opts.startX ?? 0;
    this.y = opts.startY ?? 0;
    this.speed = opts.speed ?? 3;
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;

    // 往宿主场景挂一个标记物：验证 scene 确实可用
    const marker = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.4, 0.4),
      new THREE.MeshStandardMaterial({ color: 0x66ccff }),
    );
    marker.position.set(0, 0.6, 0);
    ctx.scene.add(marker);
    this.marker = marker;
    this.owned.push(marker);
  }

  update(dt: number): void {
    if (this.runState !== "playing") return;

    // 边界反弹：越界就反向，并把位置拉回边界内
    const halfW = this.world.width / 2;
    const halfH = this.world.height / 2;
    if (this.x > halfW) {
      this.x = halfW;
      this.vx = -Math.abs(this.vx);
    } else if (this.x < -halfW) {
      this.x = -halfW;
      this.vx = Math.abs(this.vx);
    }
    if (this.y > halfH) {
      this.y = halfH;
      this.vy = -Math.abs(this.vy);
    } else if (this.y < -halfH) {
      this.y = -halfH;
      this.vy = Math.abs(this.vy);
    }

    this.x += this.vx * dt;
    this.y += this.vy * dt;

    if (this.marker) this.marker.position.set(this.x, 0.6, 0);

    // 跑动即得分：验证状态能通过 snapshot 同步到宿主
    this.score = Math.round(Math.abs(this.x) + Math.abs(this.y));
  }

  applyInput(intent: PetIntent): void {
    if (this.runState !== "playing") return;
    switch (intent.type) {
      case "move":
        this.vx = intent.dx * this.speed;
        this.vy = intent.dy * this.speed;
        break;
      case "interact":
        // 占位玩法：交互即上报一次拾取事件，验证事件通路
        this.ctx?.reportEvent("pickup");
        break;
      case "idle":
        this.vx = 0;
        this.vy = 0;
        break;
    }
  }

  snapshot(): GameSnapshot {
    const targets: GameTarget[] = this.marker
      ? [
          {
            id: "marker",
            kind: "marker",
            x: this.marker.position.x,
            y: this.marker.position.y,
            value: 1,
            risk: 0,
          },
        ]
      : [];
    return {
      score: this.score,
      lives: 3,
      level: 1,
      timeLeft: Infinity,
      targets,
      lastEvent: this.lastEvent,
      // 宠物在游戏世界中的位置：宿主会把它映射到 3D 场景地面
      pet: { x: this.x, y: this.y },
    };
  }

  get status(): GameStatus {
    return this.runState;
  }

  dispose(): void {
    // 玩法必须清理自己挂在宿主场景上的对象，否则桌面宠物反复挂载会积累
    for (const obj of this.owned) {
      obj.parent?.remove(obj);
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    }
    this.owned = [];
    this.marker = null;
    this.ctx = null;
  }

  // 内部速度（供 applyInput 与反弹逻辑使用）
  private vx = 0;
  private vy = 0;
}
