import * as THREE from "three";
import { JointId, PetModel } from "./PetModel";
import { PetBehavior } from "./PetBehavior";
import { ActionSystem } from "./action/ActionSystem";
import { ActionScript } from "./action/ActionTypes";
import { InputManager } from "../input/InputManager";
import { InputParser } from "../input/InputParser";
import { CommandSystem } from "../command/CommandSystem";
import { MusicEngine } from "../music/MusicEngine";
import { MusicBox } from "../music/MusicBox";
import { PetActionLog } from "../system/PetActionLog";
import { PetDialogue, type DialogueTrigger } from "./PetDialogue";
import { LocalTTS } from "../studio/LocalTTS";
import { usePetStore } from "../store/petStore";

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

/**
 * 3D 宠物场景：整合渲染、宠物行为、动作系统、输入、命令、音乐。
 * 作为客户端核心的编排中心。
 */
export class PetScene {
  readonly pet: PetModel;
  readonly behavior: PetBehavior;
  readonly actions: ActionSystem;
  readonly music: MusicEngine;
  readonly musicBox: MusicBox;
  readonly commands: CommandSystem;
  readonly parser: InputParser;
  readonly actionLog: PetActionLog;
  readonly dialogue: PetDialogue;
  /** 语音朗读（对话/关怀） */
  private voiceEnabled = false;
  private tts: LocalTTS | null = null;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private input!: InputManager;
  private mountEl: HTMLElement | null = null;
  private rafId = 0;
  private clock = new THREE.Clock();
  private disposers: (() => void)[] = [];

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

  // 吐图标粒子
  private thrownIcons: THREE.Mesh[] = [];
  private throwTimer = 0;

  /**
   * @param options.transparent 是否让画布真透明（桌面宠物窗用）。
   *   为 true 时不画渐变背景与地面阴影——这两样东西都会把窗口的透明底糊住，
   *   桌面窗就变成一块深色方块了。
   */
  constructor(private options: { transparent?: boolean } = {}) {
    this.pet = new PetModel();
    this.behavior = new PetBehavior(this.pet);
    this.actions = new ActionSystem(this.pet);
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
          this.actions.stopByTypes(p.types);
        } else if (p.by === "state" && p.states) {
          this.actions.stopAll();
        } else if (p.by === "all") {
          this.actions.stopAll();
        }
      } else if (p.mode === "pause") {
        this.actions.pause();
      }
    });

    // 连接行为事件：偷吃图标时吐出一串图标；主动关怀时显示气泡 + 记录日志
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
    });

    this.scene = new THREE.Scene();
    this.scene.background = this.options.transparent ? null : makeGradientBackground();
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    this.camera.position.set(0, 1.2, 4);
    this.camera.lookAt(0, 0.8, 0);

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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // 卡通质感来自两点：ACES 色调映射压住高光，sRGB 输出让粉色不发灰。
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // root 承载呼吸缩放，group 承载拖拽旋转；场景挂 root 才能让呼吸生效。
    this.scene.add(this.pet.root);
    this.addLights();
    if (!this.options.transparent) {
      this.addGround();
    }

    // 默认待机动作
    this.actions.playById("idle");
  }

  /** 命令分发：统一处理 action 字符串 */
  private dispatchCommand(action: string, args: Record<string, unknown>): void {
    switch (action) {
      case "dance":
        this.actions.playById("dance");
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
        this.actions.playById("spin");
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
        this.actions.playById("jump");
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
        this.pet.group.rotation.y += dx * 0.01;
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
    this.pet.setSkin({
      body: hex(colors.body),
      head: hex(colors.head),
      ear: hex(colors.ear),
      tail: hex(colors.tail),
      accent: hex(colors.accent),
    });
  }

  /** 播放 Studio 生成的动作（将生成帧转换为动作脚本） */
  playGenerated(frames: { joint: string; rotation: [number, number, number] }[][], name = "AI 动作"): void {
    const script: ActionScript = {
      id: `ai_${Date.now()}`,
      name,
      frames: frames.map((poses) => ({
        poses: poses
          .map((p) => ({
            joint: p.joint as JointId,
            rotation: p.rotation,
          }))
          .filter((p) => Object.values(JointId).includes(p.joint)),
      })),
      duration: Math.max(1000, frames.length * 250),
      loops: 1,
      speed: 1,
      trigger: "ai",
    };
    this.actions.play(script);
  }

  /**
   * 四点布光：整体环境 + 右前主光 + 左后补光 + 背后轮廓光。
   * 单光源会让球体一侧死黑，看起来像塑料球而不是角色。
   */
  private addLights(): void {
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
    this.setupInput(el);
    this.loop();
    // 首次挂载：宠物打招呼
    setTimeout(() => this.greet(), 800);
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
  private setupInput(el: HTMLElement): void {
    this.input = new InputManager(el);
    this.input.on((evt) => {
      // 宠物对话回应：根据手势触发
      const g = (evt as { gesture?: string }).gesture;
      // 注意：InputManager 发出的手势名是 tap/doubleTap，不要用 DOM 的 click/dblclick 命名
      if (g === "tap") this.say("tap");
      else if (g === "doubleTap") {
        this.say("doubleTap");
        this.actions.playById("spin");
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
          if (intent.action === "dance") this.actions.playById("dance");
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
    this.actions.playById(scriptId);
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
  private tuneLights(): void {
    if (!this.lights) return;
    const mood = this.behavior.state.mood;
    const target =
      mood === "sleepy"
        ? { key: 1.35, rim: 0.55, fill: 0.4 }
        : mood === "excited"
          ? { key: 2.35, rim: 1.25, fill: 0.7 }
          : { key: 2.1, rim: 0.9, fill: 0.55 };
    const lerp = (current: number, goal: number) => current + (goal - current) * 0.05;
    this.lights.key.intensity = lerp(this.lights.key.intensity, target.key);
    this.lights.rim.intensity = lerp(this.lights.rim.intensity, target.rim);
    this.lights.fill.intensity = lerp(this.lights.fill.intensity, target.fill);
  }

  private loop(): void {
    const dt = this.clock.getDelta();
    this.behavior.update(dt);
    this.actions.update(dt);
    // 动作播放中不再叠加待机微动，否则耳朵/手臂的微动会污染动作姿态
    this.pet.setIdleMotion(!this.actions.playing);
    // 阴影随呼吸轻微呼吸：宠物升起时阴影收一点，落下时铺开
    if (this.contactShadow) {
      const k = this.pet.root.position.y;
      const scale = 1 - k * 3;
      this.contactShadow.scale.set(scale, scale, 1);
      const mat = this.contactShadow.material as THREE.MeshBasicMaterial;
      mat.opacity = THREE.MathUtils.clamp(0.85 - k * 6, 0.45, 0.9);
    }
    // 八音盒联动：宠物旋转角度驱动音乐速率（转得越快音乐越快）
    this.musicBox.drive(this.pet.group.rotation.y);
    this.musicBox.update(dt);
    this.updateIcons(dt);
    this.pet.update(dt);
    this.tuneLights();
    // 同步 store
    usePetStore.getState().setPetState(this.behavior.state);
    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(() => this.loop());
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.disposers.forEach((d) => d());
    // 交互气泡是独立 DOM 节点，不随 renderer 一起回收，必须显式移除；
    // 否则卸载后会在宿主页面留下一个孤儿气泡。
    this.dismissBubble();
    this.onBubbleActionHandler = null;
    this.actions.stop();
    this.music.dispose();
    this.pet.dispose();
    this.scene.remove(this.pet.root);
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
