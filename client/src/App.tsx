import { useEffect, useRef, useState } from "react";
import { PetScene } from "./pet/PetScene";
import { ControlBar } from "./ui/ControlBar";
import { CommandPanel } from "./ui/CommandPanel";
import { SystemPanel } from "./ui/SystemPanel";
import { LanguageAdapter } from "./i18n/LanguageAdapter";
import { VoicePipeline, type VoiceStatus, type VoiceErrorCode } from "./voice/VoicePipeline";
import { LocalSearch } from "./system/LocalSearch";
import { SecurityMonitor } from "./system/SecurityMonitor";
import { ConfigSystem } from "./system/ConfigSystem";
import { useTranslation } from "react-i18next";
import { usePetStore } from "./store/petStore";
import { useStudioStore } from "./store/studioStore";
import { useStorePanelStore } from "./store/storePanelStore";
import { usePetCollection } from "./store/petCollectionStore";
import { useAdminPanelStore } from "./store/adminPanelStore";
import { StudioPanel } from "./studio/StudioPanel";
import { StorePanel } from "./ui/StorePanel";
import { AdminPanel } from "./ui/AdminPanel";
import { PetSelector } from "./ui/PetSelector";
import { LogPanel } from "./ui/LogPanel";
import { SettingsPanel } from "./ui/SettingsPanel";
import { buildEffects, type MusicFx } from "./ui/MusicFxPanel";
import AssistantPanel from "./assistant/AssistantPanel";
import ReportPanel from "./assistant/ReportPanel";
import type { GameFactory } from "./game/runtime/GameTypes";
import { useGameStore, type GameMode } from "./store/gameStore";
import DesktopPetSettings from "./assistant/DesktopPetSettings";
import { useAssistantStore } from "./assistant/assistantStore";
import { CONSENT_ACTION_ID, PetNudgeGate, bubbleFor } from "./assistant/petBridge";
import { tAssistant } from "./assistant/i18n";
import type { PetActionLog } from "./system/PetActionLog";
import type { AppConfig } from "./system/ConfigSystem";
import { CloudSync } from "./system/CloudSync";
import type { GeneratedAction } from "./studio/StudioActionGen";
import { Lang } from "./i18n/LanguageAdapter";
import { actionsFromPack, skinFromPack, type PackPetAssets } from "./pet/packAdapter";

/** 语音状态 → i18n key 后缀（idle 不展示） */
const VOICE_STATUS_KEYS: Record<Exclude<VoiceStatus, "idle">, string> = {
  listening: "listening",
  speech: "speech",
  recognizing: "recognizing",
};

export default function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PetScene | null>(null);
  const langAdapterRef = useRef<LanguageAdapter>(new LanguageAdapter());
  const voiceRef = useRef<VoicePipeline>(new VoicePipeline());
  const searchRef = useRef<LocalSearch>(new LocalSearch());
  const securityRef = useRef<SecurityMonitor>(new SecurityMonitor());
  const configRef = useRef<ConfigSystem>(new ConfigSystem(true));
  const nudgeGateRef = useRef(new PetNudgeGate());
  const [, force] = useState(0);
  const lang = usePetStore((s) => s.lang);
  const bindMode = usePetStore((s) => s.bindMode);
  const isAdmin = useAdminPanelStore((s) => s.isAdmin);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>("idle");
  const [voiceMsg, setVoiceMsg] = useState("");
  const voiceMsgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [actionLog, setActionLog] = useState<PetActionLog | null>(null);
  const [desktopOpen, setDesktopOpen] = useState(false);
  // 必须用 hook 订阅：之前写成 `usePetCollection.getState().open`，
  // 那是在 render 里读一次快照，store 变了组件不会重渲染，
  // 于是「关闭」按钮点了没反应、面板一直挂着。
  const petPickerOpen = usePetCollection((s) => s.open);
  const setPetPickerOpen = usePetCollection((s) => s.setOpen);
  const cloudSyncRef = useRef<CloudSync>(new CloudSync());

  useEffect(() => {
    const scene = new PetScene();
    sceneRef.current = scene;
    setActionLog(scene.actionLog);
    if (mountRef.current) {
      scene.mount(mountRef.current);
    }
    // 管家气泡里的按钮：这里只处理「去授权」，其余气泡都是纯提示。
    scene.onBubbleAction((actionId) => {
      if (actionId === CONSENT_ACTION_ID) {
        useAssistantStore.getState().openPanel("consent");
      }
    });
    // 读一次档案与授权；浏览器环境里 refresh 内部会直接返回。
    void useAssistantStore.getState().refresh();
    const adapter = langAdapterRef.current;
    adapter.subscribe((l) => usePetStore.getState().setLang(l));
    // 初始化语言：优先已保存，否则浏览器检测
    adapter.init();
    adapter.setLanguage(lang as Lang);

    // 启动安全监控采样
    const secTimer = setInterval(() => {
      if (configRef.current.get("security").monitorEnabled) {
        securityRef.current.sample();
      }
    }, 8000);

    // 启动宠物云同步（定时上传状态；登录后生效）
    const cloud = cloudSyncRef.current;
    cloud.start();
    const syncTimer = setInterval(() => {
      const state = usePetStore.getState().petState;
      void cloud.syncState(state);
    }, 30000);

    // 应用配置到场景
    const cfg = configRef.current.config;
    scene.musicBox.reset();
    // 持久化的设置必须在启动时生效，不能等用户打开设置面板才应用
    scene.music.setVolume(cfg.musicVolume);
    scene.setVoiceEnabled(cfg.petVoice);
    scene.setPowerMode(cfg.powerMode);
    if (cfg.quietMode) usePetStore.getState().setQuietMode(true);

    // 开发期调试钩子：把场景挂到 window，方便在浏览器控制台/自动化里
    // 观察游戏状态（宠物坐标、相机位置、玩法快照）。
    // 生产构建里 import.meta.env.DEV 为 false，这段不会执行。
    if (import.meta.env.DEV) {
      (window as unknown as { __hackmagicScene?: PetScene }).__hackmagicScene = scene;
    }

    return () => {
      scene.dispose();
      sceneRef.current = null;
      clearInterval(secTimer);
      clearInterval(syncTimer);
      cloud.stop();
      if (voiceMsgTimer.current) clearTimeout(voiceMsgTimer.current);
      voiceRef.current.dispose();
      if (import.meta.env.DEV) {
        delete (window as unknown as { __hackmagicScene?: PetScene }).__hackmagicScene;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 授权提醒：已有档案但一个来源都没授权时，让宠物提一次（勿扰模式下不打扰）。
  useEffect(() => {
    const unsubscribe = useAssistantStore.subscribe((state) => {
      if (!state.ready || !state.profile || state.consents.length > 0) return;
      const quiet = usePetStore.getState().quietMode;
      if (!nudgeGateRef.current.tryShow("consent_needed", { quietMode: quiet })) return;
      const spec = bubbleFor({ kind: "consent_needed" }, lang);
      sceneRef.current?.showBubble(spec.text, {
        interactive: spec.interactive,
        actions: spec.actions,
        durationMs: spec.durationMs,
      });
    });
    return unsubscribe;
  }, [lang]);

  // 标准 react-i18next：语言切换自动触发重渲染
  const { t: i18nT } = useTranslation();
  const t = (key: string) => i18nT(key);

  const handlePlayAction = (id: string) => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.runtime.playAction(id);
    usePetStore.getState().setCurrentAction(id);
  };

  const handleToggleQuiet = () => {
    const scene = sceneRef.current;
    if (!scene) return;
    const next = !usePetStore.getState().quietMode;
    scene.behavior.setQuiet(next);
    configRef.current.set({ quietMode: next });
    usePetStore.getState().setQuietMode(next);
  };

  const handleSetLang = (l: Lang) => {
    langAdapterRef.current.setLanguage(l);
    voiceRef.current.setLanguage(l);
    configRef.current.set({ lang: l });
    usePetStore.getState().setLang(l);
    force((x) => x + 1);
  };

  const handleImportMusic = async (file: File) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const track = await scene.music.importFile(file);
    usePetStore.getState().setTrack(track);
    scene.music.play(track);
    usePetStore.getState().setMusicPlaying(true);
  };

  /** 语音错误/状态提示（4 秒后自动消失） */
  const showVoiceMsg = (code: VoiceErrorCode) => {
    setVoiceMsg(code);
    if (voiceMsgTimer.current) clearTimeout(voiceMsgTimer.current);
    voiceMsgTimer.current = setTimeout(() => setVoiceMsg(""), 4000);
  };

  /** 识别文本 → 意图 → 动作（浏览器识别与服务端 ASR 共用） */
  const handleVoiceText = (text: string) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const intent = scene.parser.parseVoice(text);
    if (!intent) return;
    if (intent.domain === "command") {
      scene.commands.execute("voice", text);
    } else if (intent.action === "dance") {
      scene.runtime.playAction("dance");
    } else if (intent.domain === "music") {
      usePetStore.getState().setMusicPlaying(true);
    } else if (intent.action === "quiet_mode") {
      handleToggleQuiet();
    }
  };

  const handleToggleVoice = async () => {
    const voice = voiceRef.current;
    if (voiceOn) {
      voice.stop();
      setVoiceOn(false);
      setVoiceStatus("idle");
      return;
    }
    // 应用最新配置（语音识别方式）与当前语言
    voice.setEngine(configRef.current.get("voiceEngine"));
    voice.setLanguage(lang);
    await voice.start({
      onText: (text) => handleVoiceText(text),
      onWake: () => setVoiceStatus("listening"),
      onStatus: (status) => setVoiceStatus(status),
      onError: (code) => showVoiceMsg(code),
    });
    setVoiceOn(voice.isRunning);
    if (!voice.isRunning) setVoiceStatus("idle");
  };

  const commands = sceneRef.current
    ? sceneRef.current.commands.list.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        triggers: c.triggers.map((x) => x.value),
      }))
    : [];

  const executeCommand = (id: string) => {
    sceneRef.current?.commands.executeById(id);
    usePetStore.getState().setMenuOpen(false);
  };

  const handlePlayGenerated = (action: GeneratedAction) => {
    sceneRef.current?.playGenerated(
      action.frames.map((f) => f.poses),
      action.name,
    );
  };

  const openStudio = () => useStudioStore.getState().setOpen(true);
  const openStore = () => useStorePanelStore.getState().setOpen(true);
  const openPets = () => usePetCollection.getState().setOpen(true);
  const openAdmin = () => useAdminPanelStore.getState().setOpen(true);

  /**
   * 进入游戏。
   *
   * 游戏与桌宠共用同一个 Three.js 场景（PetScene），所以这里只传玩法工厂，
   * 由 PetScene 负责建宿主、切相机、切输入上下文。
   */
  const handleEnterGame = (
    factory: GameFactory,
    gameId: string,
    mode: GameMode,
    levelId: string,
  ) => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.enterGame(factory, mode, levelId);
    // 进游戏后把桌面快捷键让位给游戏（PetScene 内部已切上下文），
    // 这里只做 UI 侧的提示更新
    console.info(`[App] 进入游戏：${gameId}（${mode}）`);
  };

  /** 退出游戏，回到桌宠模式 */
  const handleExitGame = () => {
    sceneRef.current?.exitGame();
  };

  /**
   * 切换游玩模式。游戏中交给 PetScene 即时切换（不重开局）；
   * 不在游戏中时只改 store，作为下一次进入的默认模式。
   */
  const handleSetGameMode = (mode: GameMode) => {
    useGameStore.getState().setMode(mode);
    sceneRef.current?.setGameMode(mode);
  };

  /** 应用设置到场景（音量/语音等） */
  const handleApplySettings = (cfg: AppConfig) => {
    sceneRef.current?.music.setVolume(cfg.musicVolume);
    sceneRef.current?.setVoiceEnabled(cfg.petVoice);
    // 省电档位立即生效，不用重开应用
    sceneRef.current?.setPowerMode(cfg.powerMode);
    // 语音识别方式（浏览器/服务端）立即生效于下一轮监听
    voiceRef.current.setEngine(cfg.voiceEngine);
  };

  /** 应用音乐效果（混响/循环/音高/速率）到 MusicEngine */
  const handleApplyMusicFx = (fx: MusicFx) => {
    const music = sceneRef.current?.music;
    if (!music) return;
    // 效果器链需要保留轨道既有 eq/compressor，因此走 buildEffects 合成
    music.setEffects(buildEffects(music.currentTrack, fx));
    music.setLoop(fx.loop ? { from: 0, to: music.getDuration() } : null);
    music.setPitch(fx.pitch);
    music.setRate(fx.rate);
  };

  const handleSelectSkin = (colors: { body: string; head: string; ear: string; tail: string; accent: string }) => {
    sceneRef.current?.setSkin(colors);
  };

  const handleLoadPack = (pack: Record<string, unknown>) => {
    // 从商店资产包加载动作到宠物 + 应用皮肤
    const manifest = (pack.manifest as Record<string, unknown>) ?? pack;
    const actions = (manifest.actions as unknown[] | undefined) ?? [];
    const action = actions[0] as
      | { name?: string; frames?: { poses?: { joint: string; rotation: [number, number, number] }[] }[] }
      | undefined;
    if (action?.frames) {
      sceneRef.current?.playGenerated(
        action.frames.map((f) => f.poses ?? []),
        action.name ?? "商店动作",
      );
    }

    // 应用商店皮肤。
    //
    // 原来这里直接解构 colors 数组给了默认值，问题在于：资产包字段缺失时
    // 会静默用默认色，用户看到的是"皮肤没生效"而不是"这个包没带颜色"。
    // 交给 `skinFromPack` 统一校验，并保留 `partial` 以便界面提示。
    const assets = manifest as unknown as PackPetAssets;
    const { skin, partial } = skinFromPack(assets);
    if (!partial) {
      sceneRef.current?.setSkin(skin);
    }

    // AI 生成的动作：同一份资产包里可能带关节关键帧，一并接上。
    // 没有就继续用内置预设动作，不会播空帧。
    const packActions = actionsFromPack(assets);
    if (packActions.length > 0) {
      const first = packActions[0];
      sceneRef.current?.playGenerated(
        first.frames.map((poses) => (poses as never[])),
        first.name,
      );
    }
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>{t("app.title")}</h1>
        <span className="badge">{t("app.badge")}</span>
        <span className="lang-mode">{bindMode}</span>
        {voiceStatus !== "idle" && (
          <span className="badge voice-on">
            🎙 {t(`voice.${VOICE_STATUS_KEYS[voiceStatus]}`)}
          </span>
        )}
        {voiceMsg && <span className="badge voice-error">⚠ {t(`voice.${voiceMsg}`)}</span>}
        <button className="cb-btn studio-btn" onClick={openStudio}>
          🎨 {t("nav.studio")}
        </button>
        <button className="cb-btn store-btn" onClick={openStore}>
          🛍 {t("nav.store")}
        </button>
        <button className="cb-btn pet-btn" onClick={openPets}>
          🐾 {t("nav.pets")}
        </button>
        <button
          className="cb-btn assistant-btn"
          onClick={() => useAssistantStore.getState().openPanel()}
        >
          🧭 {tAssistant(lang, "nav.assistant")}
        </button>
        <button
          className="cb-btn report-btn"
          onClick={() => useAssistantStore.getState().openReport()}
        >
          📊 {tAssistant(lang, "nav.report")}
        </button>
        <button
          className="cb-btn desktop-btn"
          onClick={() => setDesktopOpen(true)}
        >
          🖥 {tAssistant(lang, "nav.desktop")}
        </button>
        {isAdmin && (
          <button className="cb-btn admin-btn" onClick={openAdmin}>
            🛠 {t("admin.title")}
          </button>
        )}
      </header>
      <div className="stage" ref={mountRef} />
      <ControlBar
        onPlayAction={handlePlayAction}
        onToggleQuiet={handleToggleQuiet}
        onSetLang={handleSetLang}
        onImportMusic={handleImportMusic}
        onToggleVoice={handleToggleVoice}
        voiceOn={voiceOn}
        onApplyTweaks={(tweaks) => sceneRef.current?.setTweaks(tweaks)}
        onApplyMusicFx={handleApplyMusicFx}
        onEnterGame={handleEnterGame}
        onExitGame={handleExitGame}
        onSetGameMode={handleSetGameMode}
      />
      <CommandPanel
        lang={lang}
        commands={commands}
        onExecute={executeCommand}
      />
      <SystemPanel
        search={searchRef.current}
        security={securityRef.current}
        config={configRef.current}
      />
      <SettingsPanel config={configRef.current} onApply={handleApplySettings} />
      <AssistantPanel />
      <ReportPanel />
      {desktopOpen && (
        <div className="pet-overlay" onClick={() => setDesktopOpen(false)} role="presentation">
          <div
            className="pet-panel assist-panel"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={tAssistant(lang, "desktop.title")}
          >
            <header className="assist-head">
              <h2>{tAssistant(lang, "desktop.title")}</h2>
              <span className="assist-spacer" />
              <button className="cb-btn" onClick={() => setDesktopOpen(false)}>
                ×
              </button>
            </header>
            <div className="assist-body">
              <DesktopPetSettings showTitle={false} />
            </div>
          </div>
        </div>
      )}
      <StudioPanel onPlayAction={handlePlayGenerated} />
      <StorePanel onLoadPack={handleLoadPack} />
      <AdminPanel />
      {/* 日志目录设置需要回调才能生效：写入 PetActionLog 并落盘 */}
      {actionLog && (
        <LogPanel log={actionLog} onSetLogDir={(dir) => actionLog.setLogDir(dir)} />
      )}
      {petPickerOpen && (
        <div className="pet-overlay" onClick={() => setPetPickerOpen(false)}>
          <div className="pet-panel" onClick={(e) => e.stopPropagation()}>
            <PetSelector onSelectSkin={handleSelectSkin} />
            <button
              className="cb-btn sec-btn"
              style={{ marginTop: 12, alignSelf: "center" }}
              onClick={() => setPetPickerOpen(false)}
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
