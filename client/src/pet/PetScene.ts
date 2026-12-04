import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PetBehavior } from "./PetBehavior";
import type { ActionScript } from "./action/ActionTypes";
import { MeshPetRuntime } from "./runtime/MeshPetRuntime";
import { GltfPetRuntime } from "./runtime/GltfPetRuntime";
import type { PetRuntime } from "./runtime/PetRuntime";
import { InputManager } from "../input/InputManager";
import { InputParser } from "../input/InputParser";
import { CommandSystem } from "../command/CommandSystem";
import { MusicEngine } from "../music/MusicEngine";
import { MusicBox } from "../music/MusicBox";
import { PetActionLog } from "../system/PetActionLog";
import { PetDialogue, type DialogueTrigger } from "./PetDialogue";
import {
  LOGIC_STEP,
  MAX_DELTA,
  Scheduler,
  type FpsContext,
  type PowerMode,
} from "./Scheduler";
import { petStats } from "./PetStats";
import { AdaptiveDpr, type DprLevel } from "./AdaptiveDpr";
import { isToonEnabled } from "./PetMaterial";
import {
  WHALE_GIRL_PALETTE,
  getBlueprint,
  isDefaultBlueprint,
} from "./WhaleGirlBlueprint";
import { LocalTTS } from "../studio/LocalTTS";
import { usePetStore } from "../store/petStore";
import { useGameStore, type GameMode } from "../store/gameStore";
import { PetAgent } from "../game/ai/PetAgent";
import { gameProgress } from "../game/progress/GameProgressSync";
import { recordGamePlay } from "../game/progress/GameActivity";
import { getPetGrowth, usePetCollection } from "../store/petCollectionStore";
import {
  GameHost,
  type GameState,
  type PetPerformance,
} from "../game/runtime/GameHost";
import {
  GameCamera,
  type ShowcaseCameraState,
} from "../game/runtime/GameCamera";
import {
  gameMoveIntent,
  isGameKey,
  isGameMoveKey,
  isPauseKey,
  translateGameKey,
  type InputContext,
} from "../game/runtime/GameInput";
import type { GameFactory, PetIntent } from "../game/runtime/GameTypes";

/**
 * 瞬时气泡的定时器句柄。
 *
 * 用 WeakMap 而不是在元素上挂属性：元素被移除后条目可被回收，
 * 也不会污染 DOM 自定义属性。
 */
const transientTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** 气泡上的一个动作按钮 */
export interface BubbleAction {
  /** 按钮文案，由调用方提供，原样呈现 */
  label: string;
  /** 动作标识，点击后回传给 onBubbleAction */
  actionId: string;
}

/**
 * AgentGate `animation_hint` → 预设动作 id。
 *
 * 契约里只有 4 个合法值（idle_shift / stretch / alert / thinking）。
 * 映射写死在这里而不是让上层传动作名，是为了让「新增 hint」成为一个
 * 编译期能发现的改动点，而不是运行期静默失效。
 */
const HINT_TO_ACTION: Record<string, string> = {
  idle_shift: "idle",
  stretch: "jump",
  alert: "alert",
  thinking: "thinking",
};

/** 无论状态怎么变，至少每 200ms 推一次（5Hz 上限） */
const STATE_PUSH_INTERVAL = 0.2;

/** 一次交互后维持满帧渲染的时长 */
const INTERACT_WINDOW_MS = 2000;

/**
 * 默认宠物模型。资产已随应用打包（`client/public/models/whale-girl.glb`），
 * 因此默认启用真实 3D 形象；几何体实现保留为加载失败时的降级兜底。
 */
export const DEFAULT_GLTF_URL = "/models/whale-girl.glb";

/**
 * 解析 glTF 模型地址。
 *
 * 优先级：URL 查询参数 `?gltf=`（运行期，便于不重启验证不同模型）
 * > `VITE_PET_GLTF`（构建期）> 内置默认资产。
 *
 * 显式关闭：把 `VITE_PET_GLTF` 设为 `none`/`0`，或用 `?gltf=none`；
 * 加载失败会自动降级到几何体形象。
 *
 * 注意不能写 `import.meta.env?.X`——可选链会让 Vite 的静态替换失效，
 * 拿到 undefined（同类问题在 PetStats / PetMaterial 上各踩过一次）。
 */
function resolveGltfUrl(): string | null {
  const env = import.meta.env as Record<string, string | undefined>;
  const disabled = (v: string | undefined): boolean =>
    v === "none" || v === "0" || v === "false";
  if (typeof window !== "undefined") {
    const q = new URLSearchParams(window.location.search).get("gltf")?.trim();
    if (q) return disabled(q) ? null : q;
  }
  const fromEnv = env.VITE_PET_GLTF?.trim();
  if (fromEnv) return disabled(fromEnv) ? null : fromEnv;
  return DEFAULT_GLTF_URL;
}

/**
 * 灯光阻尼系数（单位 1/秒）。
 *
 * 越大收敛越快。0.05 的常数 lerp 在 60fps 下等效 lambda ≈ 3.1，
 * 这里取 3.0 保持与改造前接近的手感，但不再随帧率漂移。
 */
const LIGHT_DAMP_LAMBDA = 3.0;

/**
 * 3D 宠物场景：整合渲染、宠物行为、动作系统、输入、命令、音乐。
 * 作为客户端核心的编排中心。
 */
export class PetScene {
  /**
   * 宠物运行时。
   *
   * 改造前这里是具体的 `PetModel` + 独立的 `ActionSystem`，两者都被上层直接调用。
   * 现在统一收口到 `PetRuntime` 接口：几何体实现是 `MeshPetRuntime`，
   * 将来的 glTF 实现是 `GltfPetRuntime`，上层代码不需要知道是哪一种。
   */
  /**
   * 宠物运行时。
   * **不是 readonly**：glTF 加载成功后会在运行时替换实现
   * （见 `tryUpgradeToGltf`），替换时必须 dispose 旧实例。
   */
  runtime: PetRuntime;
  /** 行为机。切换 runtime 时要重建（它持有 runtime 引用）。 */
  behavior: PetBehavior;
  readonly music: MusicEngine;
  readonly musicBox: MusicBox;
  readonly commands: CommandSystem;
  readonly parser: InputParser;
  readonly actionLog: PetActionLog;
  readonly dialogue: PetDialogue;
  /** 语音朗读（对话/关怀） */
  private voiceEnabled = false;
  private tts: LocalTTS | null = null;

  // ── 游戏宿主（见 game/runtime/GameHost.ts）──────────────────────
  /**
   * 游戏宿主。为 null 表示不在游戏中。
   *
   * 宿主不自己跑循环——它在 `stepLogic()` 里被推进，这样整个客户端
   * 始终只有一个 rAF（避免「一个场景两个循环」互相抢帧）。
   */
  private gameHost: GameHost | null = null;
  /** 游戏相机控制器；进游戏时接管相机，出游戏时还原 */
  private gameCamera: GameCamera | null = null;
  /** 桌宠展示机位快照；退出游戏时还原相机 */
  private showcaseCamera: ShowcaseCameraState | null = null;
  /**
   * 输入上下文：游戏模式下桌宠快捷键必须让位。
   *
   * 这不是可选优化——`d` 在桌宠是跳舞、在游戏是右移，
   * 同时响应会让操作手感完全错乱。
   */
  private inputContext: InputContext = "desktop";
  /** 当前按住的游戏按键；每个逻辑步合成一次移动意图 */
  private gameKeys = new Set<string>();
  /**
   * L2 自主游玩决策器。为 null 表示玩家模式——
   * 用「有没有实例」表达模式，避免多一个布尔字段与状态不同步。
   */
  private petAgent: PetAgent | null = null;
  /** 上一帧的游戏状态，用于检测结算（只结算一次） */
  private lastGameStatus: string | null = null;
  /** 本局关卡 id（L4：进度按「玩法 × 关卡」统计） */
  private gameLevelId = "";
  /** 本局开始时间（ms），用于计算游玩时长 */
  private gameStartedAt = 0;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private input!: InputManager;
  private mountEl: HTMLElement | null = null;
  private rafId = 0;
  private disposers: (() => void)[] = [];

  // ── 帧率调度（见 Scheduler.ts）────────────────────────────────
  /** 固定步长 + 渲染限流调度器 */
  private scheduler = new Scheduler();
  /** 当前生效的目标帧率（0 = 暂停），供设置面板与性能面板读取 */
  private currentFps = 0;
  /** 省电档位 */
  private powerMode: PowerMode = "balanced";
  /** DPR 自适应决策器；只在 balanced/high 档参与降档 */
  private adaptiveDpr = new AdaptiveDpr();
  /** 当前 DPR 上限档位（saver 强制锁 1） */
  private dprLevel: DprLevel = 2;
  /** 窗口是否可见（`document.hidden` 的镜像） */
  private visible = true;
  /** 用户是否显式暂停渲染 */
  private paused = false;
  /** 是否已 dispose：防止销毁后仍有一帧在途回调复活循环 */
  private disposed = false;
  /** 状态推送累加器（秒） */
  private pushTimer = 0;
  /** 最近一次用户交互时间戳（ms） */
  private lastInteractAt = 0;
  /** 交互满帧档的截止时间戳（ms） */
  private interactingUntil = 0;
  /** 上一次真正出图的时间戳（ms），用于算表现层 dt */
  private lastRenderAt = 0;

  /** 当前交互气泡（不自动消失，需显式 dismiss） */
  private activeBubble: HTMLElement | null = null;
  /** 气泡动作回调：用户点击按钮时把 actionId 交给上层 */
  private onBubbleActionHandler: ((actionId: string) => void) | null = null;

  /** 三点布光的引用，供情绪/夜间模式调节强度 */
  private lights: {
    key: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
  } | null = null;
  /** 接触阴影：随呼吸轻微缩放，让宠物「贴」在地面上 */
  private contactShadow: THREE.Mesh | null = null;
  /** 待加载的 glTF URL；空表示不启用 glTF */
  private pendingGltfUrl: string | null = null;
  /** 卡通光照的基准灯引用（切换运行时后要按材质类型重调强度） */
  private lightBase: { ambient: THREE.AmbientLight; key: THREE.DirectionalLight } | null = null;
  /** 环境贴图（PMREM），dispose 时要显式释放 */
  private envTexture: THREE.Texture | null = null;

  // 吐图标粒子
  private thrownIcons: THREE.Mesh[] = [];
  private throwTimer = 0;

  /**
   * @param options.transparent 是否让画布真透明（桌面宠物窗用）。
   *   为 true 时不画渐变背景与地面阴影——这两样东西都会把窗口的透明底糊住，
   *   桌面窗就变成一块深色方块了。
   */
  constructor(private options: { transparent?: boolean } = {}) {
    // 初始形象：Q 版几何体（蓝本可切换）。
    //
    // 默认模型是随包发布的鲸鱼娘 glb，走**异步加载 + 失败降级**：
    // 先同步建好几何体场景（保证立刻有画面），再在后台加载 glb，
    // 成功则替换 runtime。这样：
    // - 首次启动不会因为加载模型而白屏；
    // - 模型缺失/超限/加载失败时，用户看到的仍是可用的几何体宠物，而不是空白。
    const blueprintKind = isDefaultBlueprint() ? "default" : "whale_girl";
    this.runtime = new MeshPetRuntime({
      palette: blueprintKind === "whale_girl" ? WHALE_GIRL_PALETTE : undefined,
      blueprint: getBlueprint(blueprintKind),
    });
    this.behavior = new PetBehavior(this.runtime);
    this.pendingGltfUrl = resolveGltfUrl();
    this.music = new MusicEngine();
    this.musicBox = new MusicBox(this.music);
    this.commands = new CommandSystem();
    this.parser = new InputParser();
    this.actionLog = new PetActionLog();
    this.dialogue = new PetDialogue();
    this.tts = new LocalTTS();

    // 绑定命令执行器
    this.commands.setExecutor((action, args) => {
      this.dispatchCommand(action, args);
      return true;
    });

    // 绑定命令中断处理器：按策略暂停/停止当前动作
    this.commands.setInterruptHandler((cmd, _ctx) => {
      const p = cmd.interrupt;
      if (p.mode === "stop") {
        // 按类型或状态停止
        if (p.by === "type" && p.types) {
          this.runtime.stopByTypes(p.types);
        } else if (p.by === "state") {
          // 按状态停止：几何体实现没有「状态」维度，落回全停；
          // 保留分支是为了中断策略的取值不被静默丢弃
          this.runtime.stopAction();
        } else if (p.by === "all") {
          this.runtime.stopAction();
        }
      } else if (p.mode === "pause") {
        // 暂停等价于停止：ActionSystem.pause() 只是不推进但保留 current，
        // 而宠物站在那儿不动却有残留姿态，比直接停更难解释
        this.runtime.stopAction();
      }
    });

    // 恢复当前宠物的成长进度，并连接行为事件
    this.restoreActiveGrowth();
    this.wireBehaviorEvents();
    // 切换宠物时行为机要加载对应宠物的等级/信任，不能把上一只的成长带过去
    this.disposers.push(
      usePetCollection.subscribe((state, prev) => {
        if (state.activeId !== prev.activeId) this.restoreActiveGrowth();
      }),
    );

    this.scene = new THREE.Scene();
    this.scene.background = this.options.transparent ? null : makeGradientBackground();
    // 相机：角色展示机位。
    //
    // 改造前是 FOV 45 + 距离 4，宠物只占画面高度 **37%**（实测），
    // 在 300×380 的桌面窗里等于「人小、细节全丢」。这不是美观问题，
    // 是构图错误——角色展示的通行区间是占画面 65~75%。
    //
    // FOV 从 45 收到 36 有两个作用：
    // 1. 同样的画面占比下相机可以更远，减少广角透视拉伸（鼻子大、身体缩）；
    // 2. 36° 接近人像镜头的观感，是角色展示的标准焦段。
    // 距离 2.68 由「宠物高 1.22 / 目标占比 0.70 / FOV 36」反算得出。
    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
    this.camera.position.set(0, 0.74, 2.68);
    this.camera.lookAt(0, 0.69, 0);

    // alpha: true 是透明的前提；桌面窗里还必须清成透明色，
    // 否则 WebGL 默认的黑色 clear color 会把窗口涂黑。
    //
    // premultipliedAlpha 必须保持默认的 true：设成 false 时 WebView2 的合成器
    // 会把「RGB=0 且 A=0」理解为整块不可见，窗口在桌面上什么都不画
    // （CDP 截图正常、桌面截图空白，就是这个症状）。
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    if (this.options.transparent) {
      this.renderer.setClearColor(0x000000, 0);
    }
    this.renderer.setPixelRatio(this.pixelRatioFor(this.renderer.domElement));
    petStats.dpr = this.renderer.getPixelRatio();
    // 色调映射的选择：
    //
    // - **ACES 不适合这个项目**。它是胶片曲线，会压高光、削饱和——粉彩配色
    //   经过 ACES 会明显发灰、深蓝会发闷。改造前那套「粉色发灰」的观感
    //   有一部分就来自这里。
    // - **Neutral**（three r162+）保饱和、高光柔和，是角色/产品展示的推荐项。
    // - **NoToneMapping** 颜色最准，但需要材质自己把值控制在 0~1，
    //   卡通材质下高光容易直接过曝。
    //
    // 所以：卡通模式用 Neutral（保住粉彩饱和度），回退模式保留 ACES
    // 以兼容旧观感 A/B 对比。
    if (isToonEnabled()) {
      this.renderer.toneMapping = THREE.NeutralToneMapping;
      this.renderer.toneMappingExposure = 1;
    } else {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.15;
    }
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // root 承载呼吸缩放，group 承载拖拽旋转；场景挂 root 才能让呼吸生效。
    this.scene.add(this.runtime.root);
    this.addLights();
    if (!this.options.transparent) {
      this.addGround();
    }

    // 默认待机动作
    this.runtime.playAction("idle");
  }

  /** 行为事件接线。glTF 升级会重建 behavior，必须重新调用本方法。 */
  private wireBehaviorEvents(): void {
    this.behavior.onEvent({
      onEatIcon: () => {
        this.throwIcons();
        this.actionLog.log("eat_icon", "pet", "宠物偷吃了一个图标");
      },
      onCareReminder: (text) => {
        this.showBubble(text);
        this.actionLog.log("care", "pet", text);
      },
      onLevelUp: (level) => this.logLevelUp(level),
      onGrowth: (growth) => {
        usePetCollection.getState().updateGrowth(usePetCollection.getState().activeId, growth);
      },
    });
  }

  /** 把当前选中宠物的成长进度灌入行为机 */
  private restoreActiveGrowth(): void {
    const activeId = usePetCollection.getState().activeId;
    const growth = getPetGrowth(activeId);
    if (growth) this.behavior.restoreGrowth(growth);
  }

  /** 命令分发：统一处理 action 字符串 */
  private dispatchCommand(action: string, args: Record<string, unknown>): void {
    switch (action) {
      case "dance":
        this.runtime.playAction("dance");
        this.actionLog.log("dance", "user", "宠物开始跳舞");
        break;
      case "music_toggle":
        if (this.music.isPlaying()) {
          this.music.pause();
          this.actionLog.log("music", "user", "暂停音乐");
        } else if (this.music.currentTrack) {
          this.music.play(this.music.currentTrack);
          this.actionLog.log("music", "user", "播放音乐");
        }
        break;
      case "idle":
        this.runtime.stopAction();
        this.behavior.state.behavior = "idle";
        this.behavior.state.mood = "calm";
        this.runtime.playAction("idle");
        this.actionLog.log("play", "user", "宠物回到待机状态");
        break;
      case "music_box":
        // 八音盒模式：由输入驱动旋转
        this.behavior.state.behavior = "active";
        this.actionLog.log("music", "user", "进入八音盒模式");
        break;
      case "set_quiet":
        this.behavior.state.behavior = "quiet";
        this.behavior.state.mood = "calm";
        this.actionLog.log("quiet", "user", "宠物进入安静模式");
        break;
      case "open_menu":
        usePetStore.getState().setMenuOpen(true);
        break;
      case "throw_icons":
        this.throwIcons();
        this.actionLog.log("throw_icons", "user", "宠物吐出一串彩色图标");
        break;
      case "set_mischief":
        // 进入调皮捣蛋模式
        this.behavior.state.behavior = "mischief";
        this.behavior.state.mischief = 100;
        this.throwIcons();
        this.actionLog.log("mischief", "user", "宠物进入调皮捣蛋模式");
        break;
      case "spin":
        this.runtime.playAction("spin");
        this.actionLog.log("play", "user", "宠物转圈圈");
        break;
      case "greet":
        this.say("greeting");
        break;
      case "sleep":
        this.behavior.state.mood = "sleepy";
        this.behavior.state.behavior = "quiet";
        this.actionLog.log("speak", "pet", "宠物睡着了 Zzz...");
        this.showBubble("Zzz... 😴");
        break;
      case "jump":
        this.runtime.playAction("jump");
        this.actionLog.log("play", "user", "宠物跳了一下");
        break;
      case "clear_icons":
        this.clearIcons();
        break;
      case "feed":
        this.behavior.feed();
        this.actionLog.log("play", "user", "给宠物喂食");
        this.say("excited");
        break;
      case "pat":
        this.behavior.pat();
        this.actionLog.log("play", "user", "抚摸宠物");
        this.say("tap");
        break;
      case "rotate": {
        // 拖拽旋转：dx 为水平位移，换算成绕 Y 轴的角度增量。
        // 旋转量同时被 loop() 里的 musicBox.drive() 读取，转得越快八音盒音乐越快。
        const dx = typeof args.dx === "number" ? args.dx : 0;
        if (dx === 0) break;
        this.runtime.addRotationY(dx * 0.01);
        break;
      }
      default:
        void args;
    }
  }

  /** 记录成长升级日志 */
  logLevelUp(level: number): void {
    this.actionLog.log("level_up", "system", `宠物成长到 Lv.${level}`);
  }

  /** 更换宠物皮肤（多宠物切换） */
  setSkin(colors: { body: string; head: string; ear: string; tail: string; accent: string }): void {
    const hex = (c: string) => Number.parseInt(c.replace("#", ""), 16) || 0x1b3a6b;
    this.runtime.setSkin({
      body: hex(colors.body),
      head: hex(colors.head),
      ear: hex(colors.ear),
      tail: hex(colors.tail),
      accent: hex(colors.accent),
    });
  }

  /** 播放 Studio 生成的动作（将生成帧转换为动作脚本） */
  playGenerated(frames: { joint: string; rotation: [number, number, number] }[][], name = "AI 动作"): void {
    const validJoints = new Set(["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"]);
    const script: ActionScript = {
      id: `ai_${Date.now()}`,
      name,
      frames: frames.map((poses) => ({
        poses: poses
          .map((p) => ({
            joint: p.joint as ActionScript["frames"][number]["poses"][number]["joint"],
            rotation: p.rotation,
          }))
          .filter((p) => validJoints.has(p.joint)),
      })),
      duration: Math.max(1000, frames.length * 250),
      loops: 1,
      speed: 1,
      trigger: "ai",
    };
    this.runtime.playScript(script);
  }

  /**
   * 布光。
   *
   * **卡通与写实是两套完全相反的布光策略**，混用会让 toon 完全失效：
   *
   * - 写实（`MeshStandardMaterial`）：多灯叠加，靠灯位差塑造体积。
   *   改造前是环境 0.62 + 主光 2.0 + 补光 0.62 + 轮廓 1.0 四盏，
   *   在球体上形成连续的高光到暗部过渡。
   * - 卡通（`MeshToonMaterial`）：**每盏灯各自量化一次明暗**，四盏灯
   *   就是四套互不相关的三阶渐变叠在一起，最终又被平均回连续过渡——
   *   等于白换材质。这是本次实测抓到的真实问题：换材质后亮度直方图
   *   仍有 104 个不同亮度值，完全没出现台阶。
   *
   * 所以卡通模式下改为「单主光 + 低环境光」：一盏灯产生一套干净的三阶
   * 台阶，环境光只负责托底让暗部不死黑。
   */
  private addLights(): void {
    if (isToonEnabled()) {
      this.addToonLights();
      return;
    }
    this.addRealisticLights();
  }

  /**
   * 卡通布光：单主光 + 低环境光 + 环境贴图。
   *
   * 三个来源各司其职：
   * - **环境贴图（PMREM）**：只补间接光，让暗部不死黑、边缘有柔和反射。
   *   这是「精致感」性价比最高的一项——成本是一次 PMREM 预计算（启动时），
   *   之后每帧零开销，比加面数或后处理都值。
   * - **主光**：产生 toon 的明暗台阶，强度决定亮面接近材质本色的程度。
   * - **环境光**：兜底亮度，太高会把台阶抬平，所以保持低值。
   */
  private addToonLights(): void {
    // 环境光 0.35：太高会把所有台阶抬到同一亮度，等于抹掉对比
    const ambient = new THREE.AmbientLight(0xeaf4ff, 0.35);

    // 主光 2.2：toon 的明暗由点积 + 渐变贴图决定，单灯即可
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2.6, 4.2, 3.2);
    this.lightBase = { ambient, key };

    this.scene.add(ambient, key);
    // fill / rim 槽位保留同一形状（tuneLights 会写），但强度为 0：
    // 让情绪调节逻辑不必按模式分支，卡通模式下它们只是不起作用
    const fill = new THREE.DirectionalLight(0xa8e6ff, 0);
    const rim = new THREE.DirectionalLight(0xcfe8ff, 0);
    this.scene.add(fill, rim);
    this.lights = { key, fill, rim };

    this.addEnvironment();
  }

  /**
   * 环境贴图（间接光）。
   *
   * 用 `RoomEnvironment` 程序化生成一个小房间，经 `PMREMGenerator` 预滤波成
   * 环境贴图。选择它而不是加载 HDR 文件的原因：
   * - 不需要额外资产（桌面应用要离线可用，且 CSP 限制外部资源）；
   * - 生成成本约几十毫秒，一次性；
   * - 中性室内光，不会给角色染上奇怪的色调。
   *
   * `environmentIntensity` 压到 0.45：环境贴图只负责「补暗部」，不能抢主光，
   * 否则 toon 的台阶又会被均匀照亮抹平。
   */
  private addEnvironment(): void {
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      pmrem.compileEquirectangularShader();
      const room = new RoomEnvironment();
      const envTex = pmrem.fromScene(room, 0.04).texture;
      this.scene.environment = envTex;
      this.scene.environmentIntensity = 0.45;
      this.envTexture = envTex;

      // RoomEnvironment 内部建的网格与材质用完即弃
      room.traverse((o) => {
        const m = o as unknown as {
          geometry?: { dispose: () => void };
          material?: { dispose: () => void };
        };
        m.geometry?.dispose();
        m.material?.dispose();
      });
      pmrem.dispose();
    } catch (err) {
      // 环境贴图是增强项，失败时降级为「只有直接光」而不是让整个场景崩掉。
      // 典型失败场景：WebGL1 上下文、PMREM 着色器编译失败。
      console.warn("[PetScene] 环境贴图不可用，降级为直接光:", err);
    }
  }
  /** 写实布光：改造前的四点布光，PET_TOON=off 时还原 */
  private addRealisticLights(): void {
    // 冷色环境光：深海蓝的发色在暖光下会发灰发紫，必须用中性偏冷的环境光。
    const ambient = new THREE.AmbientLight(0xeaf4ff, 0.62);

    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(2.6, 4.2, 3.2);

    // 补光偏青：呼应发尾的浅青蓝，让渐变过渡更自然
    const fill = new THREE.DirectionalLight(0xa8e6ff, 0.62);
    fill.position.set(-3, 1.6, 1.4);

    // 轮廓光：从背后打，勾出头顶、鳍耳与裙摆的边，角色才「立」得住
    const rim = new THREE.DirectionalLight(0xcfe8ff, 1.0);
    rim.position.set(-1.2, 2.4, -3.4);

    this.scene.add(ambient, key, fill, rim);
    this.lights = { key, fill, rim };
  }

  /**
   * 地面：一张径向渐变的接触阴影，比真实阴影贴图便宜且边缘柔和。
   * 相机是固定的，做真实阴影收益不大，反而会有锯齿。
   */
  private addGround(): void {
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 2.6),
      new THREE.MeshBasicMaterial({
        map: makeShadowTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.85,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.002;
    this.scene.add(shadow);
    this.contactShadow = shadow;
  }

  /** 挂载到 DOM 并启动 */
  mount(el: HTMLElement): void {
    this.mountEl = el;
    el.appendChild(this.renderer.domElement);
    this.resize();
    this.disposers.push(this.onResize());

    // 可见性：隐藏时降帧不渲染，恢复时重置时间基准。
    // 桌面宠物窗常驻但用户经常切到别的窗口，这条能省掉绝大部分空转渲染。
    this.visible = !document.hidden;
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.disposers.push(() =>
      document.removeEventListener("visibilitychange", this.onVisibilityChange),
    );

    this.setupInput(el);
    // DEV 探针：游戏逻辑跑在固定步长里，光看 UI 很难判断「按键是否真的
    // 驱动了玩法」。这里只暴露只读快照，供真机验收脚本做客观断言。
    if (import.meta.env.DEV && typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__gameDebug = {
        active: () => this.inGame,
        state: () => this.gameState,
        pet: () => ({
          x: this.runtime.root.position.x,
          z: this.runtime.root.position.z,
        }),
        camera: () => ({
          x: this.camera.position.x,
          y: this.camera.position.y,
          z: this.camera.position.z,
          fov: this.camera.fov,
        }),
        targets: () => {
          try {
            return this.gameHost?.currentController?.snapshot().targets ?? [];
          } catch {
            return [];
          }
        },
        // L2 自主游玩探针：模式 + 当前决策形态/目标，供验收脚本断言
        mode: () => (this.petAgent ? "auto" : "player"),
        agent: () => this.petAgent?.decision ?? null,
        setMode: (mode: GameMode) => this.setGameMode(mode),
      };
    }
    this.markInteract();
    this.frame(performance.now());

    // glTF 升级放在首帧之后：先保证有画面，再在后台换更好的模型
    if (this.pendingGltfUrl) {
      void this.tryUpgradeToGltf(this.pendingGltfUrl);
    }
    // 首次挂载：宠物打招呼
    setTimeout(() => this.greet(), 800);
  }

  /**
   * 设置省电档位。
   *
   * `saver` 直接锁 8fps，是给笔记本电池场景用的；`high` 不锁帧（仍受可见性/
   * 交互判定影响）。这不是给用户看的「画质」开关，而是调度策略，
   * 所以不做渐变过渡——切换瞬间掉帧在省电语义下是可接受的。
   */
  setPowerMode(mode: PowerMode): void {
    this.powerMode = mode;
    if (mode === "saver") {
      // 省电档：DPR 锁 1 + 关接触阴影。阴影贴图是常驻 GPU 开销里最贵的一项，
      // 8fps 只在 CPU 侧省，不关阴影依然会把集显唤醒。
      this.applyDprLevel(1, true);
      if (this.contactShadow) this.contactShadow.visible = false;
    } else {
      this.applyDprLevel(mode === "high" ? 2 : this.adaptiveDpr.level, true);
      if (this.contactShadow) this.contactShadow.visible = true;
    }
    this.scheduler.reset(performance.now());
  }

  /** 当前渲染倍率（供性能面板显示） */
  getDpr(): number {
    return this.renderer.getPixelRatio();
  }

  // ── 游戏宿主对外接口 ────────────────────────────────────────────

  /**
   * 进入游戏。
   *
   * 做了四件事：建宿主 → 起玩法 → 切相机 → 切输入上下文。
   * 顺序有讲究——输入上下文最后切，避免在相机还没切好时
   * 就把按键喂给玩法，玩法拿到一个错位的世界。
   */
  enterGame(factory: GameFactory, mode: GameMode = "player", levelId = ""): void {
    this.exitGame();
    this.gameKeys.clear();
    this.gameLevelId = levelId;

    this.gameHost = new GameHost({
      scene: this.scene,
      camera: this.camera,
      perform: (p: PetPerformance) => this.applyGamePerformance(p),
      log: (msg: string) => this.actionLog.log("game", "system", msg),
    });

    // 相机：先记下桌宠机位，退出时还原
    this.showcaseCamera = {
      position: this.camera.position.clone(),
      lookAt: new THREE.Vector3(0, 0.69, 0),
      fov: this.camera.fov,
    };
    this.gameCamera = new GameCamera(this.camera);

    this.gameHost.start(factory);

    // 玩法 init 失败时宿主会自降级（gameHost 仍存在但没有 controller）
    const controller = this.gameHost.currentController;
    if (!controller) {
      this.gameCamera = null;
      this.showcaseCamera = null;
      this.gameHost = null;
      return;
    }

    this.gameCamera.configure({
      mode: controller.camera?.mode ?? "follow",
      world: controller.world,
      followOffset: controller.camera?.followOffset,
      lookAtY: controller.camera?.lookAtY,
    });
    this.gameCamera.setTarget(this.runtime.root.position.x, this.runtime.root.position.y);
    this.gameCamera.snapToTarget();

    // 输入上下文最后切
    this.inputContext = "game";
    this.setGameMode(mode);
    this.gameStartedAt = performance.now();
    // L4：先读本地进度（同步、离线可用），再异步拉服务端合并。
    // 不用 await：进游戏不能被网络拖慢，进度晚到一点只影响「最高分」显示。
    const local = gameProgress.get(controller.id, this.gameLevelId);
    useGameStore.getState().setGameState({
      inGame: true,
      gameId: controller.id,
      score: 0,
      lives: 0,
      level: 1,
      status: "playing",
      timeLeft: 0,
      bestScore: local?.bestScore ?? 0,
      plays: local?.plays ?? 0,
    });
    void gameProgress.refreshFromServer().then((all) => {
      // 期间可能已退出/换关，只在仍处于同一局时刷新 UI
      if (!this.gameHost?.active || this.gameLevelId !== levelId) return;
      const p = all[`${controller.id}::${levelId}`];
      if (p) {
        useGameStore
          .getState()
          .setGameState({ bestScore: p.bestScore, plays: p.plays });
      }
    });
    this.actionLog.log(
      "game",
      "user",
      `进入游戏：${controller.title}（${mode === "auto" ? "宠物自主游玩" : "玩家操作"}）`,
    );
  }

  /**
   * 切换游玩模式（玩家 ↔ 宠物自主）。
   *
   * 两条模式共用同一玩法实例与同一 `applyIntent` 通路——切换不重开局，
   * 分数/生命/时间全部保留，玩家可以随时接管或交还控制权。
   */
  setGameMode(mode: GameMode): void {
    if (!this.gameHost?.active) return;
    if (mode === "auto") {
      if (!this.petAgent) this.petAgent = new PetAgent();
      this.petAgent.reset();
      this.gameKeys.clear();
      this.actionLog.log("game", "system", "宠物接管操作，开始自主游玩");
    } else {
      this.petAgent = null;
      this.gameKeys.clear();
      this.actionLog.log("game", "system", "玩家接管操作");
    }
    useGameStore.getState().setMode(mode);
  }

  /**
   * 退出游戏，回到桌宠模式。
   *
   * 任何进游戏的状态都会被这里完整还原——相机、输入上下文、
   * 玩法实例。这是「游戏不能污染桌宠」的保证。
   */
  exitGame(): void {
    if (!this.gameHost) return;

    this.gameHost.stop();
    this.gameHost = null;
    this.petAgent = null;
    this.lastGameStatus = null;
    this.gameLevelId = "";
    this.gameStartedAt = 0;

    if (this.gameCamera && this.showcaseCamera) {
      this.gameCamera.restoreShowcase(this.showcaseCamera);
    }
    this.gameCamera = null;
    this.showcaseCamera = null;

    this.inputContext = "desktop";
    this.gameKeys.clear();
    useGameStore.getState().clearGameState();
    // 宠物位置复位：游戏里它被玩法驱动到了世界坐标，
    // 不复位的话退出后会站在离展示位很远的地方（表现为「宠物不见了」）。
    this.runtime.root.position.set(0, 0, 0);
    this.actionLog.log("game", "system", "退出游戏，回到桌宠模式");
  }

  /**
   * 把游戏状态镜像到 store（供 React 组件读）。
   *
   * 与桌宠状态共用 5Hz 推送窗口，不额外增加渲染轮次。
   */
  private pushGameState(): void {
    const state = this.gameHost?.current;
    if (!state || !this.gameHost?.active) return;
    useGameStore.getState().setGameState({
      inGame: true,
      gameId: state.gameId,
      score: state.score,
      lives: state.lives,
      level: state.level,
      status: state.status,
      timeLeft: state.timeLeft,
    });
  }

  /** 当前是否处于游戏中 */
  get inGame(): boolean {
    return this.gameHost !== null && this.gameHost.active;
  }

  /** 当前游戏状态快照（不在游戏中时返回 null） */
  get gameState(): GameState | null {
    return this.gameHost ? this.gameHost.current : null;
  }

  /**
   * 施加宠物意图（玩家输入或 AI 决策的统一入口）。
   *
   * 两条来源走同一条通路——玩法不区分输入来自人还是机器。
   */
  applyGameIntent(intent: PetIntent): void {
    if (!this.gameHost) return;
    this.gameHost.applyIntent(intent);
  }

  /**
   * 把游戏事件翻译成宠物表现。
   *
   * 宿主独占这个职责（玩法不碰宠物），所以表现映射只有一份。
   */
  private applyGamePerformance(p: PetPerformance): void {
    if (p.action) {
      this.runtime.playAction(p.action, { loop: p.loop ?? false });
    }
    if (p.expression) {
      this.runtime.setExpression(p.expression as never);
    }
  }

  /**
   * 补全交互意图的目标 id。
   *
   * 键鼠输入只知道「按了空格」，不知道该交互哪个目标。规则：
   * 取**离宠物最近**的那个可交互目标。这是最符合直觉的默认——
   * 玩家看到宠物面前有个金币，按空格就该捡那个。
   *
   * 没有目标时返回带空 id 的意图，由玩法自行决定「无目标时该干嘛」
   * （多数玩法会当作无效输入忽略）。
   */
  private resolveInteractTarget(intent: PetIntent): PetIntent {
    if (intent.type !== "interact" || intent.targetId) return intent;
    if (!this.gameHost) return intent;

    const targets = this.gameHost.targetsWithDistance(
      this.runtime.root.position.x,
      this.runtime.root.position.y,
    );
    if (targets.length === 0) return intent;

    let nearest = targets[0];
    for (const t of targets) {
      if ((t.distance ?? Infinity) < (nearest.distance ?? Infinity)) nearest = t;
    }
    return { type: "interact", targetId: nearest.id };
  }

  /** 应用新的 DPR 上限，并同步 renderer 与画布尺寸 */
  private applyDprLevel(level: DprLevel, logChange = false): void {
    const from = this.getDpr();
    this.dprLevel = level;
    this.renderer.setPixelRatio(this.pixelRatioFor(this.renderer.domElement));
    this.resize();
    const to = this.getDpr();
    if (logChange && Math.abs(from - to) > 0.001) {
      petStats.dprChanges.push({
        at: Date.now(),
        from,
        to,
        avgFrameMs: Math.round(this.adaptiveDpr.averageMs * 10) / 10,
      });
      if (petStats.dprChanges.length > 20) petStats.dprChanges.shift();
    }
    petStats.dpr = to;
  }

  /** 当前生效的目标帧率（0 表示暂停渲染）；供性能面板显示 */
  getFps(): number {
    return this.currentFps;
  }

  /**
   * 动作调节（图形化调节器）。
   *
   * 转调运行时而不是直接摸 `ActionSystem`：调节器的语义是「让当前动作
   * 幅度更大/更快」，这是运行时的能力，glTF 实现可以映射到 clip 的
   * timeScale 上。
   */
  setTweaks(tweaks: { amplitude: number; speed: number }): void {
    const rt = this.runtime;
    if ("setTweaks" in rt && typeof rt.setTweaks === "function") {
      (rt as unknown as { setTweaks: (t: typeof tweaks) => void }).setTweaks(tweaks);
    }
  }

  /** 显式暂停/恢复渲染（托盘隐藏等场景） */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.scheduler.reset(performance.now());
  }

  /**
   * 计算 pixel ratio，保证绘图缓冲是**整数像素**。
   *
   * 为什么不能直接用 `devicePixelRatio`：Windows 缩放下 DPR 可能是 1.25/1.5，
   * `300 × 1.5 = 450` 是整数没事，但 `303 × 1.25 = 378.75` 会落到非整数，
   * 浏览器重采样后整屏发虚。这是「看着不锐」最常见的原因，而且在高分屏上
   * 只在特定窗口宽度复现，很难归因。
   *
   * 做法：取一个接近 devicePixelRatio 的值，使 `CSS 尺寸 × ratio` 为整数。
   * 上限 2 避免 4K 屏上无谓的填充率开销。
   */
  private pixelRatioFor(canvas: HTMLCanvasElement): number {
    // 上限同时受物理 DPR 与当前档位约束：1x 屏不会被拉到 2，
    // 省电/自适应降档后即使换显示器也不会偷偷升回去。
    const dpr = Math.min(window.devicePixelRatio || 1, 2, this.dprLevel);
    const cssW = this.mountEl?.clientWidth || canvas.clientWidth || 300;
    const cssH = this.mountEl?.clientHeight || canvas.clientHeight || 380;
    // 向上取整到让两边都成为整数的比例：等价于按整数像素反推 ratio
    const ratioW = Math.round(cssW * dpr) / cssW;
    const ratioH = Math.round(cssH * dpr) / cssH;
    // 取两者中较小值，保证两边都不会出现小数像素
    const ratio = Math.max(1, Math.min(ratioW, ratioH, 2));
    return ratio;
  }

  private onResize(): () => void {
    const handle = () => this.resize();
    window.addEventListener("resize", handle);
    return () => window.removeEventListener("resize", handle);
  }

  /**
   * 按容器当前尺寸重算视口。
   *
   * 公开的原因：容器尺寸变化不一定伴随 window.resize —— 嵌入式宿主
   * （DSH 插件浮窗、面板拖拽缩放）改的是局部尺寸。这类宿主必须能主动触发重算，
   * 否则 WebGL 画布停在旧尺寸上，画面被拉伸。
   */
  resize(): void {
    if (!this.mountEl) return;
    const w = this.mountEl.clientWidth;
    const h = this.mountEl.clientHeight;
    // 容器被隐藏（宽高为 0）时直接跳过：0 尺寸会把 aspect 写成 Infinity，
    // 相机矩阵永久损坏，重新显示后画面不会恢复。
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** 输入系统接入 */
  private setupInput(el: HTMLElement): void {    this.input = new InputManager(el);
    this.input.on((evt) => {
      // keyup 只用于维护按住状态，不该触发桌宠命令，也不算「交互」升帧
      const released = "released" in evt && evt.released === true;
      if (!released) this.markInteract();
      if (released) {
        if (this.inputContext === "game" && "key" in evt && typeof evt.key === "string") {
          this.gameKeys.delete(evt.key.toLowerCase());
        }
        return;
      }

      // ── 游戏上下文：按键优先喂给玩法 ──────────────────────────
      //
      // 顺序很关键：游戏模式下，游戏键位**独占**这些键，桌宠快捷键
      // 不再响应。否则按 D 会「一边跳舞一边往右走」。
      // 未被游戏占用的键（如 Escape 之外的字母）仍然透传给桌宠，
      // 这样「游戏中按 M 静音」这类操作仍然可用。
      if (this.inputContext === "game" && "key" in evt && typeof evt.key === "string") {
        const key = evt.key;
        if (isPauseKey(key)) {
          this.exitGame();
          return;
        }
        if (isGameMoveKey(key)) {
          // 按住持续移动：只记录按键状态，实际意图在逻辑步进里合成。
          // 忽略 e.repeat——自动重复频率因系统而异，不能当游戏时钟用。
          this.gameKeys.add(key.toLowerCase());
          return;
        }
        if (isGameKey(key)) {
          const intent = translateGameKey(key);
          if (intent) {
            this.gameHost?.applyIntent(this.resolveInteractTarget(intent));
          }
          return;
        }
        // 未被游戏占用 → 继续走下面的桌宠命令链路
      }

      // 宠物对话回应：根据手势触发
      const g = (evt as { gesture?: string }).gesture;
      // 注意：InputManager 发出的手势名是 tap/doubleTap，不要用 DOM 的 click/dblclick 命名
      if (g === "tap") this.say("tap");
      else if (g === "doubleTap") {
        this.say("doubleTap");
        this.runtime.playAction("spin");
      } else if (g === "drag") this.say("drag");
      else if (g === "flick") this.say("flick");

      const intent = this.parser.parse(evt as never);
      if (!intent) return;

      // 转命令系统（最高优先级）
      if (intent.domain === "command") {
        if (intent.action === "open_menu") this.commands.execute("gesture", "longPress");
        else if ("key" in evt && typeof evt.key === "string") {
          this.commands.execute("key", evt.key);
        } else if ("text" in evt && typeof evt.text === "string") {
          this.commands.execute("voice", evt.text);
        }
        return;
      }

      // 行为/动作类
      switch (intent.domain) {
        case "action":
          if (intent.action === "dance") this.runtime.playAction("dance");
          break;
        case "music":
          if (intent.action === "play") {
            // 无轨道时静默
            usePetStore.getState().setMusicPlaying(false);
          }
          break;
        case "pet":
          this.dispatchCommand(intent.action, intent.params);
          break;
        case "file":
          // 本地文件搜索（交由系统模块）
          usePetStore.getState().setMenuOpen(true);
          break;
        default:
          break;
      }
    });
    this.input.attach();
    this.disposers.push(() => this.input.dispose());
  }

  /** 吐图标动画 */
  private throwIcons(): void {
    const count = 6;
    for (let i = 0; i < count; i++) {
      const icon = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, 0.08),
        new THREE.MeshStandardMaterial({
          color: new THREE.Color().setHSL(Math.random(), 0.8, 0.6),
        }),
      );
      icon.position.set(
        (Math.random() - 0.5) * 0.2,
        1.1,
        (Math.random() - 0.5) * 0.2,
      );
      this.scene.add(icon);
      this.thrownIcons.push(icon);
    }
  }

  /**
   * 显示宠物气泡。
   *
   * 两种情况必须区分开，混在一起会出问题：
   * - **瞬时气泡**（闲聊）：4 秒自动消失，`pointer-events: none`，不打扰操作。
   * - **交互气泡**（带动作按钮）：必须一直显示到用户选择为止，且能点。
   *   自动消失会导致「用户还没看到，审批就没了」，而审批是有时效要求的。
   *
   * @param text 气泡文案
   * @param options.interactive 交互气泡（不自动消失、可点击）
   * @param options.actions 动作按钮；点击时触发 onBubbleAction
   * @param options.durationMs 瞬时气泡的停留时长，默认 4000
   */
  showBubble(
    text: string,
    options: {
      interactive?: boolean;
      actions?: BubbleAction[];
      durationMs?: number;
    } = {},
  ): void {
    if (!this.mountEl) return;

    if (options.interactive) {
      // 交互气泡（审批）只能有一个：叠两个会让人不知道在回应哪一条。
      this.dismissBubble();
    } else {
      // 瞬时气泡（闲聊/提示）同样只能有一个。
      //
      // 原来的实现只对交互气泡去重，瞬时气泡每调用一次就 append 一个，
      // 连点宠物十下就是十个气泡堆上去——宿主面板的提示区会越撑越大，
      // 而且每个都有自己的 4 秒定时器，越点越乱。
      // 这里直接清掉所有非交互气泡，新的紧接着显示，观感上是"换了一句"。
      this.clearTransientBubbles();
    }

    const bubble = document.createElement("div");
    bubble.className = options.interactive ? "pet-bubble pet-bubble--interactive" : "pet-bubble";
    // 标记以便区分瞬时/交互，清理时不用靠 class 猜
    bubble.dataset.bubbleKind = options.interactive ? "interactive" : "transient";
    bubble.textContent = text;

    if (options.actions && options.actions.length > 0) {
      const row = document.createElement("div");
      row.className = "pet-bubble__actions";
      for (const action of options.actions) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pet-bubble__btn";
        // 文案原样呈现：文案由策略提供，改动它等于篡改可审计事实
        button.textContent = action.label;
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.dismissBubble();
          this.onBubbleActionHandler?.(action.actionId);
        });
        row.appendChild(button);
      }
      bubble.appendChild(row);
    }

    this.mountEl.appendChild(bubble);

    if (options.interactive) {
      this.activeBubble = bubble;
    } else {
      const duration = options.durationMs ?? 4000;
      const timer = setTimeout(() => bubble.remove(), duration);
      // 记下句柄：被下一次提示提前清掉时要取消它，避免堆积无用定时器。
      transientTimers.set(bubble, timer);
      bubble.addEventListener("remove", () => {
        clearTimeout(timer);
        transientTimers.delete(bubble);
      });
    }
  }

  /**
   * 清掉所有瞬时气泡（不动交互气泡）。
   *
   * 交互气泡可能正在等用户回应，清掉就等于把审批弄丢了；瞬时气泡只是提示，
   * 重复出现时应该"替换"而不是"排队"。
   */
  private clearTransientBubbles(): void {
    if (!this.mountEl) return;
    this.mountEl
      .querySelectorAll<HTMLElement>('.pet-bubble[data-bubble-kind="transient"]')
      .forEach((el) => {
        const timer = transientTimers.get(el);
        if (timer !== undefined) {
          clearTimeout(timer);
          transientTimers.delete(el);
        }
        el.remove();
      });
  }

  /**
   * 关闭当前交互气泡。
   *
   * 信号过期、用户已回应、或场景卸载时都要调用 —— 否则会留下一个
   * 永远点不动的残影，用户会以为系统卡住了。
   */
  dismissBubble(): void {
    this.activeBubble?.remove();
    this.activeBubble = null;
  }

  /**
   * 按 AgentGate 的 animation_hint 播放对应动作。
   *
   * 只接受契约里定义的 4 个值。未知值退化为待机而不是抛错 ——
   * 引擎新增 hint 时，旧版宠物应该安静降级，而不是崩掉整个场景。
   * @param hint 动画提示
   */
  playHint(hint: string): void {
    const scriptId = HINT_TO_ACTION[hint] ?? "idle";
    this.runtime.playAction(scriptId);
  }

  /**
   * 注册气泡动作回调（供插件层回传 action_id）。
   * @param handler 回调，参数为用户点击的动作 id
   */
  onBubbleAction(handler: (actionId: string) => void): void {
    this.onBubbleActionHandler = handler;
  }

  /** 开启/关闭宠物语音朗读 */
  setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
  }

  /** 宠物说话：气泡 + 可选语音朗读 */
  say(trigger: DialogueTrigger): void {
    const text = this.dialogue.respond(trigger);
    this.showBubble(text);
    // 语音朗读（若开启且浏览器支持）
    if (this.voiceEnabled && this.tts?.supported) {
      void this.tts.speak(text);
    }
    // 记录日志
    this.actionLog.log("speak", "pet", text);
  }

  /** 宠物主动打招呼（首次挂载） */
  greet(): void {
    this.say("greeting");
  }

  private updateIcons(dt: number): void {
    this.throwTimer += dt;
    this.thrownIcons.forEach((icon) => {
      icon.position.y += dt * 1.2;
      icon.rotation.x += dt * 3;
      icon.rotation.y += dt * 2;
      // 掉落
      if (this.throwTimer > 0.2 && icon.position.y > 1.6) {
        icon.position.y -= dt * 2;
      }
    });
    // 清理落地图标
    if (this.throwTimer > 3) {
      this.thrownIcons.forEach((i) => this.scene.remove(i));
      this.thrownIcons = [];
      this.throwTimer = 0;
    }
  }

  /** 清空所有吐出的图标 */
  clearIcons(): void {
    this.thrownIcons.forEach((i) => this.scene.remove(i));
    this.thrownIcons = [];
    this.throwTimer = 0;
    this.actionLog.log("throw_icons", "system", "清空了图标");
  }

  /**
   * 按情绪微调光比：困倦时压暗主光、偏冷；兴奋时提亮轮廓光。
   * 灯光是「氛围」而不是「功能」，所以只在情绪变化时小幅度调整，不做突然切换。
   */
  /**
   * 按情绪微调光比。
   *
   * **必须用帧率无关的阻尼**：改造前是 `x += (target - x) * 0.05`，
   * 这在 60fps 下约 0.8 秒收敛、30fps 下要 1.6 秒、8fps 安静档下要 6 秒多。
   * 而 PR-0 的帧率分档让同一段代码跑在 8~60fps 五档上，
   * 同一个「困倦变暗」会在不同档位呈现出完全不同的过渡速度——
   * 这正是「动作变味」的隐蔽来源。
   *
   * `damp()` 用指数衰减，收敛时间只取决于 lambda 与真实时间 dt，
   * 与帧率无关。
   */
  private tuneLights(dt: number): void {
    if (!this.lights) return;
    // 卡通模式下补光/轮廓光强度恒为 0（多灯会把 toon 的台阶平均成渐变，
    // 见 addToonLights 的说明），这里若继续按情绪调它们，
    // 「困倦压暗主光」会变成「暗部直接被补光照亮」，台阶照样消失。
    if (isToonEnabled()) {
      const mood = this.behavior.state.mood;
      const target =
        mood === "sleepy" ? 1.5 : mood === "excited" ? 2.6 : 2.2;
      this.lights.key.intensity = THREE.MathUtils.damp(
        this.lights.key.intensity,
        target,
        LIGHT_DAMP_LAMBDA,
        dt,
      );
      this.lights.fill.intensity = 0;
      this.lights.rim.intensity = 0;
      return;
    }
    const mood = this.behavior.state.mood;
    const target =
      mood === "sleepy"
        ? { key: 1.35, rim: 0.55, fill: 0.4 }
        : mood === "excited"
          ? { key: 2.35, rim: 1.25, fill: 0.7 }
          : { key: 2.1, rim: 0.9, fill: 0.55 };
    const damp = (c: number, g: number) => THREE.MathUtils.damp(c, g, LIGHT_DAMP_LAMBDA, dt);
    this.lights.key.intensity = damp(this.lights.key.intensity, target.key);
    this.lights.rim.intensity = damp(this.lights.rim.intensity, target.rim);
    this.lights.fill.intensity = damp(this.lights.fill.intensity, target.fill);
  }

  /**
   * 固定步长逻辑推进：每步 dt 恒为 `LOGIC_STEP`。
   *
   * 把逻辑从渲染帧率里拆出来有两个原因：
   * 1. 降帧渲染时行为状态机仍按真实时间推进，饱食度/无聊度不会因为省电而变慢；
   * 2. 动作插值按 dt 走（`ActionSystem` 内部就是这么算的），
   *    所以 30Hz 步进与 60Hz 步进的**播放时长完全一致**，只是采样点变少。
   */
  private stepLogic(): void {
    const dt = LOGIC_STEP;
    this.behavior.update(dt);
    this.runtime.update(dt);
    // 动作播放中不再叠加待机微动，否则耳朵/手臂的微动会污染动作姿态
    this.runtime.setIdleMotion(!this.runtime.isPlaying);
    // 八音盒联动：宠物旋转角度驱动音乐速率（转得越快音乐越快）
    this.musicBox.drive(this.runtime.getRotationY());
    this.musicBox.update(dt);
    // 图标是按 dt 积分的表现层动画，放在固定步长里保证降帧时速度不变
    this.updateIcons(dt);
    this.runtime.update(dt);

    // ── 游戏推进 ────────────────────────────────────────────────
    //
    // 游戏与桌宠共用同一个固定步长循环，不另起 rAF——这是避免
    // 「一个场景两个循环互相抢帧」的根本做法。
    //
    // 顺序有意为之：先推进玩法（更新世界），再让相机跟随新的位置，
    // 否则相机会慢一帧。
    if (this.gameHost?.active) {
      this.gameHost.applyIntent(this.resolveGameIntent(dt));
      this.gameHost.update(dt);
      // 把宠物移到玩法报告的世界坐标上
      this.syncPetToGame();
      if (this.gameCamera) {
        this.gameCamera.setTarget(
          this.runtime.root.position.x,
          this.runtime.root.position.z,
        );
      }
      this.detectGameOutcome();
    }
  }

  /**
   * 合成当前逻辑步的意图。
   *
   * 玩家模式：按住持续移动，松手/无键发 idle（避免 keyup 与逻辑步的时间差
   * 让宠物多滑一小段）。自主模式：PetAgent 读快照与宠物状态产出意图。
   * **两者走同一条 applyIntent 通路**——玩法不知道输入来自谁（设计约束 2）。
   */
  private resolveGameIntent(dt: number): PetIntent {
    if (!this.petAgent || !this.gameHost) {
      return gameMoveIntent(this.gameKeys) ?? { type: "idle" };
    }
    const controller = this.gameHost.currentController;
    if (!controller) return { type: "idle" };
    const snapshot = controller.snapshot();
    const pet = snapshot.pet ?? {
      x: this.runtime.root.position.x,
      y: -this.runtime.root.position.z,
    };
    const intent = this.petAgent.decide({
      snapshot,
      pet: { x: pet.x, y: pet.y },
      petState: this.behavior.state,
      world: controller.world,
      dt,
    });

    // 表现层反馈：把决策形态镜像给 UI（5Hz 推送窗口里一起带走）
    const agent = this.petAgent.decision;
    if (useGameStore.getState().agentMode !== agent.mode) {
      useGameStore.getState().setGameState({ agentMode: agent.mode });
    }
    return intent;
  }

  /**
   * 检测一局的结算跃迁：写战绩/进度，并把自主游玩的表现回写到成长数据。
   *
   * 只在 playing → won/lost 的那一帧处理一次。玩家与自主两种模式都会记录
   * （战绩要能区分模式，PRD §6.2），成长只奖励自主通关（PRD §4.2 第 4 点）。
   */
  private detectGameOutcome(): void {
    const current = this.gameHost?.current;
    const status = current?.status ?? null;
    if (status === this.lastGameStatus) return;
    const previous = this.lastGameStatus;
    this.lastGameStatus = status;

    // 刚进场（previous === null）不是结算；中途退出（status 变 null）也不算
    if (!current || previous === null) return;
    if (status !== "won" && status !== "lost") return;

    const score = current.score ?? 0;
    const gameId = current.gameId ?? "";
    const levelId = this.gameLevelId;
    const duration = Math.max(0, Math.round((performance.now() - this.gameStartedAt) / 1000));
    const mode = this.petAgent ? "auto" : "player";

    if (gameId) {
      // L4：本地立即写、服务端 best-effort；未登录/断网时进待补队列
      void gameProgress
        .record({
          game_id: gameId,
          level_id: levelId,
          mode,
          outcome: status,
          score,
          duration_seconds: duration,
        })
        .then((p) => {
          useGameStore.getState().setGameState({ bestScore: p.bestScore, plays: p.plays });
        });
      // 习惯挖掘：仅 Tauri 且用户授权采集时生效，失败静默
      void recordGamePlay(duration);
    }

    this.actionLog.log(
      "game",
      "system",
      `本局结算：${status === "won" ? "通关" : "失败"}（得分 ${score}，${duration}s，${
        mode === "auto" ? "宠物自主" : "玩家操作"
      }）`,
    );

    if (!this.petAgent || status !== "won") return;

    const gain = Math.min(4, 1 + Math.floor(score / 50));
    this.behavior.gainTrust(gain);
    this.actionLog.log(
      "game",
      "pet",
      `宠物自主通关，成长 +${gain}（得分 ${score}）`,
    );
    this.showBubble(`自己通关啦！信任 +${gain}`);
  }

  /**
   * 把玩法报告的宠物坐标映射到 3D 场景。
   *
   * **映射到 XZ 平面而不是 XY**：2D 游戏的上方向（y）在 3D 场景里
   * 对应「向屏幕深处」（Z），而场景的 Y 轴是垂直方向。
   * 把游戏 y 映射到场景 y 会与 `getVerticalOffset()` 抢同一个语义——
   * 那个值被接触阴影用来判断「宠物是否离地」，被游戏占用后
   * 宠物一往北走，影子就会误判成跳起来。
   */
  private syncPetToGame(): void {
    const controller = this.gameHost?.currentController;
    if (!controller) return;
    let pet: { x: number; y: number } | undefined;
    try {
      pet = controller.snapshot().pet;
    } catch {
      return;
    }
    if (!pet) return;

    this.runtime.root.position.x = pet.x;
    this.runtime.root.position.z = -pet.y;
  }

  /**
   * 构建帧率判定入参。
   *
   * `idleForMs` 用 `lastInteractAt` 而不是行为机的 boredom：
   * boredom 在调皮态会被拉低，而「多久没碰过宠物」是纯粹的输入侧事实。
   */
  private fpsContext(now: number): FpsContext {
    return {
      paused: this.paused,
      powerMode: this.powerMode,
      visible: this.visible,
      interactingUntil: this.interactingUntil,
      quietMode: usePetStore.getState().quietMode,
      behavior: this.behavior.state.behavior,
      idleForMs: now - this.lastInteractAt,
    };
  }

  /** 标记一次用户交互：抬升到 60fps 档，持续 `INTERACT_WINDOW_MS` */
  private markInteract(): void {
    this.lastInteractAt = performance.now();
    this.interactingUntil = this.lastInteractAt + INTERACT_WINDOW_MS;
  }

  /**
   * 每帧回调（`requestAnimationFrame` 的时间戳语义）。
   *
   * 改造前这里是三段一体的 60Hz 循环；现在拆成：
   * 调度器给出「跑几步逻辑 + 要不要渲染」→ 逻辑步进 → 条件渲染 → 节流推状态。
   *
   * **必须是箭头函数属性**：写成普通方法再由 `requestAnimationFrame(this.frame)`
   * 调度会丢 `this`，第二帧就抛 `Cannot read properties of undefined`，
   * 表现为「第一帧画完就冻住」。单测里直接 `.call(scene, now)` 调方法测不出这个，
   * 只有真机跑起来才会暴露。
   */
  /**
   * 尝试用 glTF 替换几何体运行时。
   *
   * 设计要点：
   * 1. **不阻塞首帧**——几何体场景已经在跑，这里在后台加载；
   * 2. **失败静默降级**——只在控制台留 warn，用户看到的仍是可用宠物；
   * 3. **替换要彻底**——旧 runtime 必须 dispose，否则 WebGL 上下文与
   *    几何/材质/贴图会泄漏（桌面宠物会反复挂载，泄漏会累积）；
   * 4. **`PetBehavior` 要重新指向**——它持有 runtime 引用，不重绑就会
   *    继续驱动已经销毁的旧模型。
   */
  private async tryUpgradeToGltf(url: string): Promise<void> {
    const gltf = new GltfPetRuntime();
    const result = await gltf.load({ url });
    if (this.disposed) {
      // 加载期间场景被销毁：直接丢弃结果，避免挂上一个没人管的运行时
      gltf.dispose();
      return;
    }
    if (!result.ok) {
      console.warn(`[PetScene] glTF 加载失败，保留几何体形象：${result.error}`);
      gltf.dispose();
      return;
    }

    const diag = gltf.diagnostics;
    if (diag?.jointMapping?.missing.length) {
      // 缺关节不阻断（能出图就能用），但必须留痕：
      // 这类问题表现为「某个部位不跟着动」，不记录的话几乎无法归因
      console.warn(
        `[PetScene] glTF 缺少关节：${diag.jointMapping.missing.join(", ")}` +
          `（这些部位将不会跟随动作系统）`,
      );
    }

    // 切换：旧 runtime 出场景 → 新 runtime 入场景
    const old = this.runtime;
    this.scene.remove(old.root);
    old.dispose();

    this.runtime = gltf;
    this.scene.add(gltf.root);
    // behavior 必须重新绑定到新 runtime，否则它还在驱动已销毁的模型
    this.behavior = new PetBehavior(gltf);
    this.restoreActiveGrowth();
    this.wireBehaviorEvents();
    // PBR 材质需要更强的环境光，否则模型整体发黑（实测）
    this.tuneLightingForRuntime();
    // **不调用 setSkin**：glTF 模型的颜色来自它自带的 baseColor 贴图，
    // 而 `setSkin` 的实现是「按材质亮度排序，把调色板色值刷上去」——
    // 那是为几何体形象设计的换肤逻辑。对带贴图的模型调用它会
    // 直接把材质 color 染成一个纯色，**贴图颜色被完全遮蔽**，
    // 表现为「模型是灰紫色、没有细节」（实测踩过一次）。
    this.runtime.playAction("idle");
    petStats.targetFps = this.currentFps;

    // DEV 探针：让真机脚本能确认「当前跑的是哪一种实现」。
    // 没有这个，验收时只能靠「看起来像 glb」来猜。
    if (import.meta.env.DEV && typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__petRuntime = {
        kind: this.runtime.kind,
        actionIds:
          "actionIds" in this.runtime
            ? (this.runtime as unknown as { actionIds: string[] }).actionIds
            : [],
        diagnostics: (this.runtime as unknown as { diagnostics?: unknown }).diagnostics,
        // 暴露 playAction 让真机脚本能逐个验证动作是否真的能播，
        // 而不只是「名字在列表里」。只暴露这一个方法，不是整个 runtime。
        playAction: (id: string) => this.runtime.playAction(id),
        isPlaying: () => this.runtime.isPlaying,
        // 当前 clip 名：验收时用来证明「同一个 d 键在桌宠/游戏里走了不同消费者」
        currentClip: () => {
          const gltf = this.runtime as unknown as {
            currentAction?: { getClip?: () => { name: string } };
          };
          return gltf.currentAction?.getClip?.()?.name ?? null;
        },
      };
    }
  }

  /**
   * 按运行时类型调整光照与色调映射。
   *
   * **卡通材质与 PBR 材质对渲染管线的要求相反**：
   *
   * - `MeshToonMaterial`（几何体形象）：明暗由「点积 × 渐变贴图」量化，
   *   环境光必须低（0.35），否则所有台阶被抬平、对比消失。
   * - `MeshStandardMaterial`（glTF 模型）：物理材质，漫反射靠环境照明的
   *   BRDF 积分。同样的配置下**整体发黑**——实测加载鲸鱼娘 glb 后模型全黑，
   *   提环境光后又整体偏灰偏冷，因为 Neutral 色调映射在曝光 1.0 下会压暗。
   *
   * 所以切换运行时后要同时调环境光、主光、环境贴图强度和曝光。
   */
  private tuneLightingForRuntime(): void {
    const isGltf = this.runtime.kind === "gltf";

    if (isGltf) {
      // PBR：需要足够环境照明 + 稍高曝光，否则固有色出不来
      this.renderer.toneMapping = THREE.NeutralToneMapping;
      this.renderer.toneMappingExposure = 1.35;
      if (this.lightBase) {
        this.lightBase.ambient.intensity = 1.6;
        this.lightBase.key.intensity = 2.4;
      }
      if (this.scene.environment) this.scene.environmentIntensity = 1.5;
    } else {
      this.renderer.toneMapping = THREE.NeutralToneMapping;
      this.renderer.toneMappingExposure = 1;
      if (this.lightBase) {
        this.lightBase.ambient.intensity = 0.35;
        this.lightBase.key.intensity = 2.2;
      }
      if (this.scene.environment) this.scene.environmentIntensity = 0.45;
    }
  }

  private frame = (now: number): void => {
    if (this.disposed) return;
    const ctx = this.fpsContext(now);
    const { steps, render, fps } = this.scheduler.tick(now, ctx);
    this.currentFps = fps;
    petStats.targetFps = fps;

    for (let i = 0; i < steps; i += 1) {
      this.stepLogic();
      petStats.logicSteps += 1;
    }

    // 暂停档：不渲染但保持状态机运行，所以什么都不做、继续排下一帧。
    // 用 rAF 而不是 setTimeout 维持：窗口重新可见时 rAF 会立刻恢复，
    // 而定时器在后台会被浏览器节流到分钟级，宠物会「僵住」。
    if (render) {
      // 表现层的 dt 用「本次渲染距上次渲染的真实间隔」，不是逻辑步长：
      // 灯光等视觉量应当在每个**画面帧**平滑，而不是在每个逻辑步跳一次。
      // 这样 8fps 省电档下过渡速度与 60fps 一致（帧率无关）。
      const renderDt = this.lastRenderAt > 0 ? (now - this.lastRenderAt) / 1000 : LOGIC_STEP;
      this.lastRenderAt = now;
      const visualDt = Math.min(renderDt, MAX_DELTA);

      // 阴影随呼吸缩放：宠物升起时阴影收一点，落下时铺开
      if (this.contactShadow) {
        const k = this.runtime.getVerticalOffset();
        const scale = 1 - k * 3;
        this.contactShadow.scale.set(scale, scale, 1);
        const mat = this.contactShadow.material as THREE.MeshBasicMaterial;
        mat.opacity = THREE.MathUtils.clamp(0.85 - k * 6, 0.45, 0.9);
      }
      this.tuneLights(visualDt);
      // 游戏相机跟随：按**渲染帧**推进（相机是视觉量，按逻辑步长推进
      // 会在降帧时出现「相机跳一步停一步」的顿挫）。
      // 用阻尼而非直接赋值，宠物一动画面才不会抖。
      this.gameCamera?.update(visualDt);
      this.renderer.render(this.scene, this.camera);
      petStats.frames += 1;

      // PR-4：用真实出图间隔采样 DPR 自适应；逻辑步长不能代替它，
      // 否则限流到 8fps 时决策器看到的仍是 30Hz 的「健康」节奏。
      if (this.powerMode !== "saver") {
        const decision = this.adaptiveDpr.sample(renderDt * 1000);
        if (decision.level !== this.dprLevel) {
          this.applyDprLevel(decision.level, decision.downgraded || decision.restored);
        }
      }
      const info = this.renderer.info;
      petStats.drawCalls = info.render.calls;
      petStats.triangles = info.render.triangles;
      petStats.geometries = info.memory.geometries;
      petStats.textures = info.memory.textures;
      petStats.dpr = this.renderer.getPixelRatio();
    } else if (fps > 0) {
      petStats.skippedRenders += 1;
    }

    // 状态推送与渲染解耦：5Hz 上限 + store 侧浅比较，双保险挡住重渲染
    this.pushTimer += steps * LOGIC_STEP;
    if (this.pushTimer >= STATE_PUSH_INTERVAL) {
      this.pushTimer = 0;
      usePetStore.getState().setPetState(this.behavior.state);
      petStats.statePushes += 1;
      // 游戏状态与桌宠状态一起推：两者共用同一个 5Hz 节流窗口，
      // 分开推会让 UI 多渲染一轮
      this.pushGameState();
    }

    this.rafId = requestAnimationFrame(this.frame);
  };

  /** 可见性变化：隐藏时停渲染，恢复时重置时间基准避免补跑巨额步进 */
  private onVisibilityChange = (): void => {
    this.visible = !document.hidden;
    if (this.visible) this.scheduler.reset(performance.now());
  };
  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.disposers.forEach((d) => d());
    // 游戏玩法必须先释放：玩法可能在场景里挂了对象（拾取物、地面、UI），
    // 不 dispose 的话这些对象会留在场景里，桌面宠物反复挂载会越积越多。
    this.exitGame();
    // 交互气泡是独立 DOM 节点，不随 renderer 一起回收，必须显式移除；
    // 否则卸载后会在宿主页面留下一个孤儿气泡。
    this.dismissBubble();
    this.onBubbleActionHandler = null;
    this.runtime.stopAction();
    this.music.dispose();
    this.runtime.dispose();
    this.scene.remove(this.runtime.root);
    this.tts?.dispose();
    this.disposeRenderer();
  }

  /**
   * 释放 WebGL 上下文。
   *
   * 只调 dispose() 不会立刻归还上下文，而浏览器同时活着的上下文有上限（通常 16 个）。
   * 嵌入式宿主反复折叠/展开会耗尽配额，之后所有 WebGL 创建直接失败 ——
   * 卸载重挂的宿主必须先强制丢失上下文。
   */
  private disposeRenderer(): void {
    const canvas = this.renderer.domElement;
    // 环境贴图是 PMREM 预滤波产物，挂在 scene 上不随 renderer.dispose 释放；
    // 嵌入式宿主反复挂载/卸载时会累积成真的显存泄漏。
    this.envTexture?.dispose();
    this.envTexture = null;
    this.scene.environment = null;
    this.renderer.forceContextLoss();
    this.renderer.dispose();
    canvas.remove();
  }
}

/**
 * 场景背景：上浅下深的冷暖渐变。
 *
 * 用 canvas 画纹理而不是 CSS：WebGL 画布会盖住 CSS 背景，
 * 而且插件浮窗里画布是透明叠在宿主页面上的，渐变必须画在 canvas 里。
 * @returns 背景纹理
 */
function makeGradientBackground(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return new THREE.Texture();
  }
  const gradient = ctx.createRadialGradient(
    size * 0.5,
    size * 0.34,
    size * 0.05,
    size * 0.5,
    size * 0.5,
    size * 0.78,
  );
  gradient.addColorStop(0, "#2b2440");
  gradient.addColorStop(0.55, "#1d1a2c");
  gradient.addColorStop(1, "#12111b");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * 接触阴影贴图：中心深、边缘透明的径向渐变。
 * @returns 阴影纹理
 */
function makeShadowTexture(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return new THREE.Texture();
  }
  const gradient = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  gradient.addColorStop(0, "rgba(10, 8, 20, 0.85)");
  gradient.addColorStop(0.45, "rgba(10, 8, 20, 0.45)");
  gradient.addColorStop(1, "rgba(10, 8, 20, 0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
