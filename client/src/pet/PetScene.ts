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

  // 吐图标粒子
  private thrownIcons: THREE.Mesh[] = [];
  private throwTimer = 0;

  constructor() {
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
    this.scene.background = new THREE.Color(0x10131a);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    this.camera.position.set(0, 1.2, 4);
    this.camera.lookAt(0, 0.8, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene.add(this.pet.group);
    this.addLights();
    this.addGround();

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
    const hex = (c: string) => Number.parseInt(c.replace("#", ""), 16) || 0xff6b9d;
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

  private addLights(): void {
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(2, 4, 3);
    this.scene.add(ambient, key);
  }

  private addGround(): void {
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(1.6, 32),
      new THREE.MeshStandardMaterial({
        color: 0x232838,
        transparent: true,
        opacity: 0.4,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = 0;
    this.scene.add(ground);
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

  /** 显示宠物气泡（主动关怀等文字） */
  private showBubble(text: string): void {
    if (!this.mountEl) return;
    const bubble = document.createElement("div");
    bubble.className = "pet-bubble";
    bubble.textContent = text;
    this.mountEl.appendChild(bubble);
    setTimeout(() => bubble.remove(), 4000);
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

  private loop(): void {
    const dt = this.clock.getDelta();
    this.behavior.update(dt);
    this.actions.update(dt);
    // 八音盒联动：宠物旋转角度驱动音乐速率（转得越快音乐越快）
    this.musicBox.drive(this.pet.group.rotation.y);
    this.musicBox.update(dt);
    this.updateIcons(dt);
    this.pet.update(dt);
    // 同步 store
    usePetStore.getState().setPetState(this.behavior.state);
    this.renderer.render(this.scene, this.camera);
    this.rafId = requestAnimationFrame(() => this.loop());
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.disposers.forEach((d) => d());
    this.actions.stop();
    this.music.dispose();
    this.pet.dispose();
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
