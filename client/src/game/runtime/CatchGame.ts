/**
 * L3 第二个真实玩法：接落物。
 *
 * 规则：宠物在底部左右移动，接住掉落的星星得分，接到炸弹扣命，
 * 漏掉星星也扣命；接够目标数获胜，生命耗尽或超时失败。
 *
 * 这个玩法存在的意义不只是「多一个游戏」，而是验证两条架构假设：
 *
 * 1. **玩法可插拔**：只换 `GameController` 实现，宿主/相机/输入/表现层
 *    一行不改。本文件不 import CollectGame，也不碰宿主。
 * 2. **跨玩法策略迁移**：L2 的 PetAgent 只读 `GameSnapshot.targets`，
 *    这里把星星的 `value` 按「离地面的紧迫度」加权，agent 自然优先
 *    接快落地的星星、躲开炸弹——玩法不需要知道 AI 的存在。
 *
 * 所有参数可由关卡数据（LevelConfig）驱动；测试用 options 覆盖以构造
 * 确定性的小场景。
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

/** 掉落物 */
interface FallingItem {
  id: string;
  kind: "drop" | "bomb";
  x: number;
  y: number;
  mesh: THREE.Mesh;
}

/** 玩法可调参数；测试通过它构造确定性场景 */
export interface CatchOptions {
  /** 关卡数据（提供时从 level 读取 world/spawn/rules/layout） */
  level?: LevelConfig;
  world?: { width: number; height: number };
  /** 要接住多少个星星获胜；不填则从 level.rules.winCondition.count 读 */
  targetCount?: number;
  lives?: number;
  timeLimit?: number;
  /** 宠物左右移动速度（世界单位/秒） */
  speed?: number;
  /** 掉落速度（世界单位/秒） */
  fallSpeed?: number;
  /** 生成间隔（秒） */
  spawnInterval?: number;
  /** 生成点 x 坐标；不填则从 level.layout 读 */
  spawnXs?: number[];
  /** 星星与炸弹的比例：每 N 个星星夹 1 个炸弹；0 表示无炸弹 */
  bombEvery?: number;
  /** 接住判定半径 */
  catchRadius?: number;
  /** 漏掉星星是否扣命 */
  missPenalty?: boolean;
}

const DEFAULT_WORLD = { width: 12, height: 8 };
/** 生成高度（场地顶部） */
const SPAWN_Y = 3.4;
/** 宠物所在的接物线（底部）；映射到场景 z = -y */
const CATCH_Y = -3.1;
/** 漏掉判定线：越过它视为漏接 */
const MISS_Y = -3.9;

/** 固定机位：接落物要看全场，不用跟随机位 */
const CAMERA = {
  mode: "overview" as const,
  lookAtY: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 从关卡 layout 抽出生成点 x（按 kind 分组，去重） */
function spawnXsFromLevel(level: LevelConfig, kind: "drop" | "bomb"): number[] {
  const xs = level.layout
    .filter((p) => p.kind === kind)
    .map((p) => p.x)
    .filter((x, i, arr) => arr.indexOf(x) === i);
  return xs.length > 0 ? xs : [-4, -2, 0, 2, 4];
}

/**
 * 接落物玩法。每次进游戏由工厂新建实例，`init` 从干净状态开始。
 */
export class CatchGame implements GameController {
  readonly id = "catch";
  readonly title = "接落物";
  readonly world: { width: number; height: number };
  readonly camera = CAMERA;

  private ctx: GameContext | null = null;
  private readonly targetCount: number;
  private readonly livesMax: number;
  private readonly timeLimit: number;
  private readonly speed: number;
  private readonly fallSpeed: number;
  private readonly spawnInterval: number;
  private readonly spawnXs: number[];
  private readonly bombEvery: number;
  private readonly catchRadius: number;
  private readonly missPenalty: boolean;

  private x = 0;
  private vx = 0;
  private lives = 3;
  private score = 0;
  private caught = 0;
  private elapsed = 0;
  private spawnTimer = 0;
  private spawnedDrops = 0;
  private spawnedBombs = 0;
  private lastEvent: GameEvent | undefined;
  /** 不能叫 status：会遮蔽契约 getter（L0 踩过这个坑） */
  private runState: GameStatus = "playing";

  private items: FallingItem[] = [];
  private owned: THREE.Object3D[] = [];
  private dropGeo: THREE.OctahedronGeometry | null = null;
  private bombGeo: THREE.IcosahedronGeometry | null = null;
  private dropMat: THREE.MeshStandardMaterial | null = null;
  private bombMat: THREE.MeshStandardMaterial | null = null;

  constructor(opts: CatchOptions = {}) {
    const level = opts.level;
    this.world = opts.world ?? level?.world ?? DEFAULT_WORLD;
    this.targetCount = opts.targetCount ?? level?.rules.winCondition.count ?? 10;
    this.livesMax = opts.lives ?? level?.spawn.lives ?? 3;
    this.timeLimit = opts.timeLimit ?? level?.rules.timeLimit ?? 60;
    this.speed = opts.speed ?? 5;
    this.fallSpeed = opts.fallSpeed ?? 2;
    this.spawnInterval = opts.spawnInterval ?? 1.6;
    this.spawnXs = opts.spawnXs ?? (level ? spawnXsFromLevel(level, "drop") : [-4, -2, 0, 2, 4]);
    const bombCount = level?.spawn.bombs ?? 0;
    // 有炸弹关卡按「每 N 个星星夹一个炸弹」穿插；没有炸弹时 bombEvery=0
    this.bombEvery = opts.bombEvery ?? (bombCount > 0 ? Math.max(1, Math.floor((level?.spawn.drops ?? 10) / bombCount)) : 0);
    this.catchRadius = opts.catchRadius ?? 0.85;
    this.missPenalty = opts.missPenalty ?? true;
  }

  init(ctx: GameContext): void {
    this.ctx = ctx;
    this.x = 0;
    this.vx = 0;
    this.lives = this.livesMax;
    this.score = 0;
    this.caught = 0;
    this.elapsed = 0;
    this.spawnTimer = 0;
    this.spawnedDrops = 0;
    this.spawnedBombs = 0;
    this.lastEvent = undefined;
    this.runState = "playing";
    this.buildWorld();
    // 开跑前先 systemic 生成第一个，避免开局空等
    this.spawnNext();
  }

  update(dt: number): void {
    if (this.runState !== "playing" || !Number.isFinite(dt) || dt <= 0) return;
    this.elapsed += dt;

    const halfW = this.world.width / 2 - 0.5;
    this.x = clamp(this.x + this.vx * this.speed * dt, -halfW, halfW);

    // 定时生成；按固定间隔而不是随机，保证测试可复现
    this.spawnTimer += dt;
    if (this.spawnTimer >= this.spawnInterval) {
      this.spawnTimer -= this.spawnInterval;
      this.spawnNext();
    }

    // 倒序遍历：命中会从数组移除
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      item.y -= this.fallSpeed * dt;
      item.mesh.position.set(item.x, 0.3, -item.y);
      item.mesh.rotation.y += dt * 2;

      // 接住判定：到达接物线且水平距离足够近
      if (item.y <= CATCH_Y && Math.abs(item.x - this.x) <= this.catchRadius) {
        this.removeItem(i);
        if (item.kind === "drop") this.collectDrop();
        else this.hit();
        if (this.runState !== "playing") return;
        continue;
      }
      // 漏掉判定：越过底线
      if (item.y < MISS_Y) {
        this.removeItem(i);
        if (item.kind === "drop" && this.missPenalty) this.hit();
        if (this.runState !== "playing") return;
      }
    }

    if (this.timeLeft <= 0) this.lose();
  }

  applyInput(intent: PetIntent): void {
    if (this.runState !== "playing") return;
    switch (intent.type) {
      case "move": {
        // 接落物只允许左右移动：忽略 dy。
        // PetAgent 会照常产出二维意图，玩法侧裁掉不需要的维度即可——
        // 这正是「玩家与 AI 同一通路」的好处，AI 不需要知道玩法约束。
        this.vx = Number.isFinite(intent.dx) ? clamp(intent.dx, -1, 1) : 0;
        break;
      }
      case "idle":
        this.vx = 0;
        break;
      case "interact":
        // 空格接住最近的物品（给玩家一个「主动捞一下」的选项）
        this.grabNearest();
        break;
    }
  }

  snapshot(): GameSnapshot {
    // 下落中的物品即为可交互目标。value 按「离接物线的紧迫度」加权：
    // 越接近地面越值钱，PetAgent 的效用函数自然优先接快落地的星星。
    const targets: GameTarget[] = this.items.map((item) => {
      const urgency = clamp((SPAWN_Y - item.y) / (SPAWN_Y - CATCH_Y), 0, 1);
      return item.kind === "drop"
        ? { id: item.id, kind: "drop", x: item.x, y: item.y, value: 1 + urgency * 1.5, risk: 0 }
        // 炸弹只有**接近接物线**才是真危险：高空炸弹 risk=0，
        // 否则 AI 会躲一个还远在天上、砸不到自己的东西，甚至被逼到墙角。
        : { id: item.id, kind: "bomb", x: item.x, y: item.y, value: 0,
            risk: urgency > 0.62 ? 1 + (urgency - 0.62) * 4 : 0 };
    });
    return {
      score: this.score,
      lives: this.lives,
      level: 1,
      timeLeft: this.timeLeft,
      targets,
      lastEvent: this.lastEvent,
      pet: { x: this.x, y: CATCH_Y },
      // 只允许左右移动。声明后 PetAgent 会忽略 y 维度，
      // 不再把「dy 意图被玩法裁掉」误判成卡住。
      constraints: { horizontalOnly: true },
    };
  }

  get status(): GameStatus {
    return this.runState;
  }

  finish(result: "won" | "lost"): void {
    if (this.runState === "playing") this.runState = result;
  }

  dispose(): void {
    for (const obj of this.owned) {
      obj.parent?.remove(obj);
    }
    this.owned = [];
    this.items = [];
    // 共享几何体/材质统一在这里释放：掉落时被接住的物品只从场景摘除，
    // 不提前 dispose，否则场上其余同类物品会变空白（L1 踩过这个坑）
    this.dropGeo?.dispose();
    this.bombGeo?.dispose();
    this.dropMat?.dispose();
    this.bombMat?.dispose();
    this.dropGeo = null;
    this.bombGeo = null;
    this.dropMat = null;
    this.bombMat = null;
    this.ctx = null;
  }

  /** 剩余时间 */
  private get timeLeft(): number {
    return Math.max(0, this.timeLimit - this.elapsed);
  }

  // ── 场景 ────────────────────────────────────────────────────

  private add(obj: THREE.Object3D): void {
    this.ctx?.scene.add(obj);
    this.owned.push(obj);
  }

  private buildWorld(): void {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(this.world.width, this.world.height),
      new THREE.MeshStandardMaterial({ color: 0x102b3a, roughness: 0.92, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    this.add(ground);

    // 接物线：底部一条醒目的带子，告诉玩家「在这里接」
    const lineMat = new THREE.MeshStandardMaterial({
      color: 0x6de0ff,
      emissive: 0x134c63,
      roughness: 0.5,
    });
    const line = new THREE.Mesh(new THREE.BoxGeometry(this.world.width, 0.12, 0.16), lineMat);
    line.position.set(0, 0.06, -CATCH_Y);
    this.add(line);

    this.dropGeo = new THREE.OctahedronGeometry(0.3, 0);
    this.bombGeo = new THREE.IcosahedronGeometry(0.32, 0);
    this.dropMat = new THREE.MeshStandardMaterial({
      color: 0xffe07a,
      emissive: 0x8a5b00,
      emissiveIntensity: 0.5,
      roughness: 0.35,
      metalness: 0.3,
    });
    this.bombMat = new THREE.MeshStandardMaterial({
      color: 0xff5470,
      emissive: 0x8a0b22,
      emissiveIntensity: 0.55,
      roughness: 0.5,
    });
  }

  // ── 生成与判定 ──────────────────────────────────────────────

  /** 按「每 N 个星星夹一个炸弹」的节奏生成下一个物品 */
  private spawnNext(): void {
    const isBomb = this.bombEvery > 0 &&
      (this.spawnedDrops + 1) % this.bombEvery === 0;
    if (isBomb) this.spawnedBombs += 1;
    else this.spawnedDrops += 1;

    const kind = isBomb ? "bomb" : "drop";
    const pool = this.spawnXs.length > 0 ? this.spawnXs : [0];
    // 用累计序号取模选生成点：确定性、分布均匀、无随机依赖
    const x = pool[(this.spawnedDrops + this.spawnedBombs - 1) % pool.length];
    const mesh = new THREE.Mesh(
      kind === "drop" ? (this.dropGeo as THREE.OctahedronGeometry) : (this.bombGeo as THREE.IcosahedronGeometry),
      kind === "drop" ? (this.dropMat as THREE.MeshStandardMaterial) : (this.bombMat as THREE.MeshStandardMaterial),
    );
    mesh.position.set(x, 0.3, -SPAWN_Y);
    this.add(mesh);
    this.items.push({ id: `${kind}-${this.spawnedDrops + this.spawnedBombs}`, kind, x, y: SPAWN_Y, mesh });
  }

  private removeItem(index: number): void {
    const item = this.items[index];
    item.mesh.parent?.remove(item.mesh);
    // 从 owned 里也摘掉，避免 dispose 时重复 remove（共享几何体不在这里释放）
    const ownedIndex = this.owned.indexOf(item.mesh);
    if (ownedIndex >= 0) this.owned.splice(ownedIndex, 1);
    this.items.splice(index, 1);
  }

  private collectDrop(): void {
    this.caught += 1;
    this.score += 10;
    this.report("pickup");
    this.ctx?.reportEvent("pickup");
    if (this.caught >= this.targetCount) {
      this.report("clear");
      this.ctx?.reportEvent("clear");
      this.runState = "won";
      this.ctx?.finish("won");
    }
  }

  private hit(): void {
    this.lives -= 1;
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

  /** 空格捞取接物线附近最近的物品 */
  private grabNearest(): void {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.items.length; i += 1) {
      const item = this.items[i];
      if (item.y > CATCH_Y + 1) continue; // 太高捞不到
      const d = Math.abs(item.x - this.x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > this.catchRadius * 2) return;
    const item = this.items[best];
    this.removeItem(best);
    if (item.kind === "drop") this.collectDrop();
    else this.hit();
  }

  private report(event: GameEvent): void {
    this.lastEvent = event;
  }
}
