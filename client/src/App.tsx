import { useEffect, useRef, useState } from "react";
import { PetScene } from "./pet/PetScene";
import { ControlBar } from "./ui/ControlBar";
import { CommandPanel } from "./ui/CommandPanel";
import { SystemPanel } from "./ui/SystemPanel";
import { LanguageAdapter } from "./i18n/LanguageAdapter";
import { VoiceRecognizer } from "./voice/VoiceRecognizer";
import { LocalSearch } from "./system/LocalSearch";
import { SecurityMonitor } from "./system/SecurityMonitor";
import { ConfigSystem } from "./system/ConfigSystem";
import { usePetStore } from "./store/petStore";
import { useStudioStore } from "./store/studioStore";
import { useStorePanelStore } from "./store/storePanelStore";
import { StudioPanel } from "./studio/StudioPanel";
import { StorePanel } from "./ui/StorePanel";
import type { GeneratedAction } from "./studio/StudioActionGen";
import { Lang } from "./i18n/LanguageAdapter";

export default function App() {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PetScene | null>(null);
  const langAdapterRef = useRef<LanguageAdapter>(new LanguageAdapter());
  const voiceRef = useRef<VoiceRecognizer>(new VoiceRecognizer());
  const searchRef = useRef<LocalSearch>(new LocalSearch());
  const securityRef = useRef<SecurityMonitor>(new SecurityMonitor());
  const configRef = useRef<ConfigSystem>(new ConfigSystem(true));
  const [, force] = useState(0);
  const lang = usePetStore((s) => s.lang);
  const bindMode = usePetStore((s) => s.bindMode);
  const [voiceOn, setVoiceOn] = useState(false);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    const scene = new PetScene();
    sceneRef.current = scene;
    if (mountRef.current) {
      scene.mount(mountRef.current);
    }
    const adapter = langAdapterRef.current;
    adapter.subscribe((l) => usePetStore.getState().setLang(l));
    adapter.setLanguage(lang as Lang);

    // 启动安全监控采样
    const secTimer = setInterval(() => {
      if (configRef.current.get("security").monitorEnabled) {
        securityRef.current.sample();
      }
    }, 8000);

    // 应用配置到场景
    const cfg = configRef.current.config;
    scene.musicBox.reset();
    void cfg;

    return () => {
      scene.dispose();
      sceneRef.current = null;
      clearInterval(secTimer);
      voiceRef.current.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const t = (key: string) => langAdapterRef.current.t(key);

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

  const handleToggleVoice = () => {
    const voice = voiceRef.current;
    if (voiceOn) {
      voice.stop();
      setVoiceOn(false);
      setListening(false);
      return;
    }
    if (!voice.supported) {
      setListening(true);
      setTimeout(() => setListening(false), 1500);
      return;
    }
    voice.start(
      (text) => {
        const scene = sceneRef.current;
        if (!scene) return;
        // 语音 → 解析 → 命令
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
      },
      () => {
        // 唤醒
        setListening(true);
      },
    );
    setVoiceOn(true);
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

  const handleLoadPack = (pack: Record<string, unknown>) => {
    // 从商店资产包加载动作到宠物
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
  };

  return (
    <div className="app">
      <header className="app-header">
        <h1>{t("app.title")}</h1>
        <span className="badge">{t("app.badge")}</span>
        <span className="lang-mode">{bindMode}</span>
        {listening && <span className="badge voice-on">🎙 聆听中</span>}
        <button className="cb-btn studio-btn" onClick={openStudio}>
          🎨 创作工厂
        </button>
        <button className="cb-btn store-btn" onClick={openStore}>
          🛍 商店
        </button>
      </header>
      <div className="stage" ref={mountRef} />
      <ControlBar
        t={t}
        onPlayAction={handlePlayAction}
        onToggleQuiet={handleToggleQuiet}
        onSetLang={handleSetLang}
        onImportMusic={handleImportMusic}
        onToggleVoice={handleToggleVoice}
        voiceOn={voiceOn}
      />
      <CommandPanel
        lang={lang}
        t={t}
        commands={commands}
        onExecute={executeCommand}
      />
      <SystemPanel
        search={searchRef.current}
        security={securityRef.current}
        config={configRef.current}
        t={t}
      />
      <StudioPanel t={t} onPlayAction={handlePlayGenerated} />
      <StorePanel t={t} onLoadPack={handleLoadPack} />
    </div>
  );
}
