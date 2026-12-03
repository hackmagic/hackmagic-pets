/**
 * L1 首个真实玩法：收集躲避。
 *
 * 规则极简，但每一条都落在宿主契约的关键路径上：
 *
 * - 宠物在有限场地里移动（WASD / 方向键，**按住持续移动**）
 * - 碰到金币自动收集，空格也能拾取近处金币
 * - 碰到巡逻的红色危险物会掉一条命，短暂无敌后回到起点
 * - 收齐金币获胜；生命耗尽或超时失败
 *
 * 玩法**不碰宠物**：它只上报 `GameSnapshot.pet` 与 `reportEvent`，
 * 由宿主负责映射位置、动作和表情（见 GameTypes.ts 的约束 1）。
 * 视觉对象全部用基础几何体临时搭建——L0 的既定约束是「零新资产」。
 */

import * as THREE from "three";
import type {
  GameContext,
  GameController,
  GameEvent,
  GameSnapshot,
  GameStatus,
  GameTarget,
  PetIntent,
} from "./GameTypes";
import type { LevelConfig } from "../levels/types";

export interface CollectCoinOption {
  x: number;
  y: number;
}

export interface CollectHazardOption {
  x: number;
  y: number;
  /** 水平巡逻幅度（世界单位） */
  amp?: number;
  /** 巡逻角速度（弧度/秒） */
  speed?: number;
  /** 相位偏移，避免所有危险物同步移动 */
  phase?: number;
}

/** 玩法可调参数；测试通过它构造确定性的小场景 */
export interface CollectOptions {
  /** 关卡数据（提供时从 level 读 world/layout/spawn/rules，显式 options 优先） */
  level?: LevelConfig;
  /** 世界尺寸；关卡提供时优先用关卡的 */
  world?: { width: number; height: number };
  start?: { x: number; y: number };
  coins?: CollectCoinOption[];
  hazards?: CollectHazardOption[];
  lives?: number;
  timeLimit?: number;
  /** 世界单位/秒 */
  speed?: number;
  /** 自动拾取半径（世界单位） */
  pickupRadius?: number;
  /** 受击半径（世界单位） */
  hitRadius?: number;
  /** 受击后的无敌时间（秒） */
  invulnerableFor?: number;
}

interface Coin {
  id: string;
  x: number;
  y: number;
  mesh: THREE.Mesh;
  phase: number;
}

interface Hazard {
  id: string;
  baseX: number;
  baseY: number;
  amp: number;
  speed: number;
  phase: number;
  x: number;
  y: number;
  mesh: THREE.Mesh;
}

const DEFAULT_COINS: CollectCoinOption[] = [
  { x: -4.4, y: -2.6 },
  { x: -2.2, y: -1.2 },
  { x: 0, y: -3.0 },
  { x: 2.4, y: -1.6 },
  { x: 4.4, y: -2.4 },
  { x: -3.8, y: 1.5 },
  { x: -1.2, y: 2.3 },
  { x: 1.8, y: 1.6 },
  { x: 3.8, y: 2.7 },
];

const DEFAULT_HAZARDS: CollectHazardOption[] = [
  { x: -2.5, y: 1.3, amp: 1.8, speed: 1.1, phase: 0 },
  { x: 2.5, y: -0.4, amp: 2.0, speed: 0.9, phase: 1.7 },
  { x: 0, y: -2.0, amp: 3.4, speed: 0.7, phase: 3.1 },
];

/** 世界是逻辑 2D 平面；映射到 3D 时 y → -z（见 PetScene.syncPetToGame） */
const WORLD = { width: 12, height: 8 };

/** 游戏机位：比桌宠展示机位高很多，才能看见场地与金币 */
const CAMERA = {
  mode: "follow" as const,
  followOffset: { x: 0, y: 7, z: 8 },
  lookAtY: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * 收集躲避玩法。
 *
 * 每次进入游戏由工厂新建一个实例，所以 `init` 始终从干净状态开始。
 */
export class CollectGame implements GameController {
  readonly id = "collect";
  readonly title = "收集躲避";
  readonly world: { width: number; height: number };
  readonly camera = CAMERA;

  private ctx: GameContext | null = null;
  private start: { x: number; y: number };
  private readonly coinOptions: CollectCoinOption[];
  private readonly hazardOptions: CollectHazardOption[];
  private readonly livesMax: number;
  private readonly timeLimit: number;
  private readonly speed: number;
  private readonly pickupRadius: number;
  private readonly hitRadius: number;
  private readonly invulnerableFor: number;

  private coins: Coin[] = [];
  private hazards: Hazard[] = [];
  /** 挂在宿主场景上的全部对象；dispose 时统一清理 */
  private owned: THREE.Object3D[] = [];

  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private lives = 3;
  private score = 0;
  private elapsed = 0;
  private invulnerable = 0;
  private lastEvent: GameEvent | undefined;
  /** 不能叫 `status`：会遮蔽契约的 getter（L0 踩过这个坑） */
  private runState: GameStatus = "playing";

  constructor(opts: CollectOptions = {}) {
    const level = opts.level;
    // 关卡 layout 是纯数据：coin → 金币坐标，hazard → 危险物坐标。
    // 危险物的巡逻参数（amp/speed/phase）关卡不描述，用下标派生，
    // 保证同一关卡每次进入的巡逻模式一致（确定性）。
    const coinsFromLevel = level
      ? level.layout.filter((p) => p.kind === "coin").map((p) => ({ x: p.x, y: p.y }))
      : [];
    const hazardsFromLevel = level
      ? level.layout.filter((p) => p.kind === "hazard").map((p, i) => ({
          x: p.x,
          y: p.y,
          amp: 1.8 + (i % 3) * 0.6,
          speed: 0.7 + (i % 4) * 0.15,
          phase: i * 1.3,
        }))
      : [];

    this.world = opts.world ?? level?.world ?? WORLD;
    this.start = opts.start ?? { x: 0, y: this.world.height / 2 - 0.9 };
    this.coinOptions = opts.coins ?? (coinsFromLevel.length ? coinsFromLevel : DEFAULT_COINS);
    this.hazardOptions = opts.hazards ?? (hazardsFromLevel.length ? hazardsFromLevel : DEFAULT_HAZARDS);
    this.livesMax = opts.lives ?? level?.spawn.lives ?? 3;
    this.timeLimit = opts.timeLimit ?? level?.rules.timeLimit ?? 60;
    this.speed = opts.speed ?? 3.2;
    this.pickupRadius = opts.pickupRadius ?? 0.62;
    this.hitRadius = opts.hitRadius ?? 0.62;
    this.invulnerableFor = opts.invulnerableFor ?? 1.2;
    // 胜利目标数 = layout 里的金币数（收齐即胜），与关卡 count 字段一致。
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.x = this.start.x;
    this.y = this.start.y;
    this.lives = this.livesMax;
    this.score = 0;
    this.elapsed = 0;
    this.invulnerable = 0;
    this.lastEvent = undefined;
    this.runState = "playing";
    this.buildWorld();
    this.buildCoins();
    this.buildHazards();
    this.updateHazardPositions();
  }

  update(dt: number): void {
    if (this.runState !== "playing" || !Number.isFinite(dt) || dt <= 0) return;

    this.elapsed += dt;
    this.invulnerable = Math.max(0, this.invulnerable - dt);

    const margin = 0.45;
    const halfW = this.world.width / 2 - margin;
    const halfH = this.world.height / 2 - margin;
    this.x = clamp(this.x + this.vx * this.speed * dt, -halfW, halfW);
    this.y = clamp(this.y + this.vy * this.speed * dt, -halfH, halfH);

    this.updateHazardPositions();
    this.animateVisuals();
    this.checkCoinCollision();
    if (this.runState !== "playing") return;
    this.checkHazardCollision();

    if (this.runState === "playing" && this.timeLeft <= 0) {
      this.lose();
    }
  }

  applyInput(intent: PetIntent): void {
    if (this.runState !== "playing") return;
    switch (intent.type) {
      case "move": {
        // GameInput 产出的已经是单位向量；这里再归一化一次，
        // 保证直接调 applyIntent({dx:1,dy:1}) 也不会比正方向跑得快。
        const len = Math.hypot(intent.dx, intent.dy);
        if (!Number.isFinite(len) || len === 0) {
          this.vx = 0;
          this.vy = 0;
          break;
        }
        this.vx = intent.dx / len;
        this.vy = intent.dy / len;
        break;
      }
      case "idle":
        this.vx = 0;
        this.vy = 0;
        break;
      case "interact":
        this.tryInteract(intent.targetId);
        break;
    }
  }

  snapshot(): GameSnapshot {
    const targets: GameTarget[] = [
      ...this.coins.map((c) => ({
        id: c.id,
        kind: "coin",
        x: c.x,
        y: c.y,
        value: 1,
        risk: 0,
      })),
      ...this.hazards.map((h) => ({
        id: h.id,
        kind: "hazard",
        x: h.x,
        y: h.y,
        value: 0,
        risk: 1,
      })),
    ];

    return {
      score: this.score,
      lives: this.lives,
      level: 1,
      timeLeft: this.timeLeft,
      targets,
      lastEvent: this.lastEvent,
      pet: { x: this.x, y: this.y },
    };
  }

  get status(): GameStatus {
    return this.runState;
  }

  /** 宿主或外部主动结束本局 */
  finish(result: "won" | "lost"): void {
    if (this.runState === "playing") this.runState = result;
  }

  dispose(): void {
    for (const obj of this.owned) {
      obj.parent?.remove(obj);
      obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
    }
    this.owned = [];
    this.coins = [];
    this.hazards = [];
    this.ctx = null;
  }

  /** 剩余时间；玩法有明确时限，不会出现 Infinity */
  private get timeLeft(): number {
    return Math.max(0, this.timeLimit - this.elapsed);
  }

  // ── 场景搭建 ──────────────────────────────────────────────────

  private add(obj: THREE.Object3D): void {
    this.ctx?.scene.add(obj);
    this.owned.push(obj);
  }

  private buildWorld(): void {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(this.world.width, this.world.height),
      new THREE.MeshStandardMaterial({ color: 0x123043, roughness: 0.92, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    this.add(ground);

    const grid = new THREE.GridHelper(
      Math.max(this.world.width, this.world.height),
      12,
      0x4f9ec2,
      0x28546b,
    );
    grid.scale.z = this.world.height / this.world.width;
    grid.position.y = 0.002;
    const gridMat = grid.material as THREE.Material | THREE.Material[];
    const materials = Array.isArray(gridMat) ? gridMat : [gridMat];
    materials.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.35;
    });
    this.add(grid);

    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x6de0ff,
      emissive: 0x134c63,
      roughness: 0.6,
    });
    const halfW = this.world.width / 2;
    const halfH = this.world.height / 2;
    const wallY = 0.09;
    const horizontal = new THREE.BoxGeometry(this.world.width, 0.18, 0.09);
    const vertical = new THREE.BoxGeometry(0.09, 0.18, this.world.height);
    for (const z of [-halfH, halfH]) {
      const wall = new THREE.Mesh(horizontal, wallMat);
      wall.position.set(0, wallY, -z);
      this.add(wall);
    }
    for (const x of [-halfW, halfW]) {
      const wall = new THREE.Mesh(vertical, wallMat);
      wall.position.set(x, wallY, 0);
      this.add(wall);
    }
  }

  private buildCoins(): void {
    const geometry = new THREE.TorusGeometry(0.22, 0.085, 8, 20);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffd45a,
      emissive: 0x8a5b00,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.35,
    });
    this.coins = this.coinOptions.map((opt, i) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(opt.x, 0.2, -opt.y);
      this.add(mesh);
      return { id: `coin-${i}`, x: opt.x, y: opt.y, mesh, phase: i * 0.7 };
    });
  }

  private buildHazards(): void {
    const geometry = new THREE.IcosahedronGeometry(0.34, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xff5470,
      emissive: 0x8a0b22,
      emissiveIntensity: 0.55,
      roughness: 0.5,
    });
    this.hazards = this.hazardOptions.map((opt, i) => {
      const mesh = new THREE.Mesh(geometry, material);
      this.add(mesh);
      return {
        id: `hazard-${i}`,
        baseX: opt.x,
        baseY: opt.y,
        amp: opt.amp ?? 1.6,
        speed: opt.speed ?? 0.9,
        phase: opt.phase ?? i * 1.3,
        x: opt.x,
        y: opt.y,
        mesh,
      };
    });
  }

  // ── 规则判定 ──────────────────────────────────────────────────

  private updateHazardPositions(): void {
    for (const h of this.hazards) {
      h.x = h.baseX + Math.sin(this.elapsed * h.speed + h.phase) * h.amp;
      h.y = h.baseY;
    }
  }

  private animateVisuals(): void {
    for (const c of this.coins) {
      c.mesh.position.y = 0.2 + Math.sin(this.elapsed * 3 + c.phase) * 0.06;
      c.mesh.rotation.z = this.elapsed * 1.6 + c.phase;
    }
    for (const h of this.hazards) {
      h.mesh.position.set(h.x, 0.28 + Math.sin(this.elapsed * 4 + h.phase) * 0.04, -h.y);
      h.mesh.rotation.y = this.elapsed * 1.8;
      h.mesh.rotation.x = this.elapsed * 0.9;
    }
  }

  private checkCoinCollision(): void {
    // 倒序遍历：collect 会从数组里移除元素
    for (let i = this.coins.length - 1; i >= 0; i -= 1) {
      const coin = this.coins[i];
      if (this.distanceTo(coin.x, coin.y) <= this.pickupRadius) {
        this.collect(coin, i);
      }
    }
  }

  private checkHazardCollision(): void {
    if (this.invulnerable > 0) return;
    for (const h of this.hazards) {
      if (this.distanceTo(h.x, h.y) <= this.hitRadius) {
        this.hit();
        return;
      }
    }
  }

  private tryInteract(targetId: string): void {
    const index = targetId
      ? this.coins.findIndex((c) => c.id === targetId)
      : this.nearestCoinIndex();
    if (index < 0) return;
    const coin = this.coins[index];
    // 空格只拾取近处的金币，不允许隔空扫场
    if (this.distanceTo(coin.x, coin.y) > this.pickupRadius * 2.2) return;
    this.collect(coin, index);
  }

  private nearestCoinIndex(): number {
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < this.coins.length; i += 1) {
      const d = this.distanceTo(this.coins[i].x, this.coins[i].y);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  private collect(coin: Coin, index: number): void {
    // 只从场景摘除，不在这里 dispose 几何体/材质：它们是所有金币共享的，
    // 提前释放会让场上剩下的金币在 WebGL 里变空白。统一留给 dispose()。
    coin.mesh.parent?.remove(coin.mesh);
    this.coins.splice(index, 1);

    this.score += 10;
    this.report("pickup");
    this.ctx?.reportEvent("pickup");

    if (this.coins.length === 0) {
      this.report("clear");
      this.ctx?.reportEvent("clear");
      this.runState = "won";
      this.ctx?.finish("won");
    }
  }

  private hit(): void {
    this.lives -= 1;
    this.invulnerable = this.invulnerableFor;
    this.x = this.start.x;
    this.y = this.start.y;
    this.vx = 0;
    this.vy = 0;
    this.report("hit");
    this.ctx?.reportEvent("hit");

    if (this.lives <= 0) {
      this.lives = 0;
      this.lose();
    }
  }

  private lose(): void {
    if (this.runState !== "playing") return;
    this.report("fail");
    this.ctx?.reportEvent("fail");
    this.runState = "lost";
    this.ctx?.finish("lost");
  }

  private report(event: GameEvent): void {
    this.lastEvent = event;
  }

  private distanceTo(x: number, y: number): number {
    return Math.hypot(this.x - x, this.y - y);
  }
}
