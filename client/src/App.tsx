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
import type { PetActionLog } from "./system/PetActionLog";
import type { AppConfig } from "./system/ConfigSystem";
import { CloudSync } from "./system/CloudSync";
import type { GeneratedAction } from "./studio/StudioActionGen";
import { Lang } from "./i18n/LanguageAdapter";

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
  const [, force] = useState(0);
  const lang = usePetStore((s) => s.lang);
  const bindMode = usePetStore((s) => s.bindMode);
  const isAdmin = useAdminPanelStore((s) => s.isAdmin);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>("idle");
  const [voiceMsg, setVoiceMsg] = useState("");
  const voiceMsgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [actionLog, setActionLog] = useState<PetActionLog | null>(null);
  const cloudSyncRef = useRef<CloudSync>(new CloudSync());

  useEffect(() => {
    const scene = new PetScene();
    sceneRef.current = scene;
    setActionLog(scene.actionLog);
    if (mountRef.current) {
      scene.mount(mountRef.current);
    }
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
    void cfg;

    return () => {
      scene.dispose();
      sceneRef.current = null;
      clearInterval(secTimer);
      clearInterval(syncTimer);
      cloud.stop();
      if (voiceMsgTimer.current) clearTimeout(voiceMsgTimer.current);
      voiceRef.current.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 标准 react-i18next：语言切换自动触发重渲染
  const { t: i18nT } = useTranslation();
  const t = (key: string) => i18nT(key);

  const handlePlayAction = (id: string) => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.actions.playById(id);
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
      scene.actions.playById("dance");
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

  /** 应用设置到场景（音量/语音等） */
  const handleApplySettings = (cfg: AppConfig) => {
    sceneRef.current?.music.setVolume(cfg.musicVolume);
    sceneRef.current?.setVoiceEnabled(cfg.petVoice);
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

    // 应用商店皮肤（skins 结构：{ kind, name, colors: [c1, c2, ...] }）
    const skins = (manifest.skins as
      | { kind?: string; name?: string; colors?: string[] }[]
      | undefined) ?? [];
    const skin = skins[0];
    if (skin?.colors?.length) {
      const [c0 = "#ff6b9d", c1 = "#ff8fb3", c2 = "#ff4d79", c3 = "#ff4d79"] = skin.colors;
      sceneRef.current?.setSkin({
        body: c0,
        head: c1,
        ear: c2,
        tail: c3,
        accent: "#1a1a2e",
      });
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
        onApplyTweaks={(tweaks) => sceneRef.current?.actions.setTweaks(tweaks)}
        onApplyMusicFx={handleApplyMusicFx}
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
      <StudioPanel onPlayAction={handlePlayGenerated} />
      <StorePanel onLoadPack={handleLoadPack} />
      <AdminPanel />
      {/* 日志目录设置需要回调才能生效：写入 PetActionLog 并落盘 */}
      {actionLog && (
        <LogPanel log={actionLog} onSetLogDir={(dir) => actionLog.setLogDir(dir)} />
      )}
      {usePetCollection.getState().open && (
        <div className="pet-overlay" onClick={() => usePetCollection.getState().setOpen(false)}>
          <div className="pet-panel" onClick={(e) => e.stopPropagation()}>
            <PetSelector onSelectSkin={handleSelectSkin} />
            <button
              className="cb-btn sec-btn"
              style={{ marginTop: 12, alignSelf: "center" }}
              onClick={() => usePetCollection.getState().setOpen(false)}
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
