import { useRef } from "react";
import { useStudioStore } from "../store/studioStore";
import { LocalImageGen, GeneratedImage } from "./LocalImageGen";
import { LocalTTS } from "./LocalTTS";
import { LocalSFX } from "./LocalSFX";
import { StudioActionGen, GeneratedAction } from "./StudioActionGen";

interface StudioPanelProps {
  t: (key: string) => string;
  onPlayAction: (action: GeneratedAction) => void;
}

/**
 * Studio 工作台：输入一句话 → 本地真实生成宠物素材（生图/语音/音效/动作）→ 预览。
 * 真实生成基于浏览器原生能力（Canvas/WebSpeech/WebAudio），无需外部模型。
 */
export function StudioPanel({ t, onPlayAction }: StudioPanelProps) {
  const store = useStudioStore();
  const imgGenRef = useRef<LocalImageGen>(new LocalImageGen());
  const ttsRef = useRef<LocalTTS>(new LocalTTS());
  const sfxRef = useRef<LocalSFX>(new LocalSFX());
  const actionGenRef = useRef<StudioActionGen>(new StudioActionGen());

  if (!store.open) return null;

  const handleGenerate = async () => {
    if (!store.description.trim() || store.generating) return;
    store.setGenerating(true);

    const desc = store.description;
    const colors = desc.includes("蓝") || desc.includes("蓝")
      ? ["#60a5fa", "#93c5fd"]
      : desc.includes("粉")
        ? ["#ff8fb3", "#ff6b9d"]
        : ["#a78bfa", "#c4b5fd"];

    // 并行真实生成
    const img = imgGenRef.current.generate(desc, "skin", colors);
    const action: GeneratedAction = actionGenRef.current.generate(
      desc.includes("跳舞") ? "dance" : desc.includes("跳") ? "jump" : "idle",
    );
    const ttsSupported = ttsRef.current.supported;
    const haveEmotion = /生气|开心|难过|惊讶|哼/.test(desc);

    // 生成语音（若支持）
    let voiceAsset: { text: string; dataUrl?: string; meta: Record<string, unknown> } | null =
      null;
    if (ttsSupported && haveEmotion) {
      const text = desc.includes("生气")
        ? "哼！我生气啦！"
        : desc.includes("开心")
          ? "哈哈，我好开心！"
          : "你好呀，我是你的小宠物！";
      await ttsRef.current.speak(text);
      voiceAsset = {
        text,
        meta: { duration: ttsRef.current.estimateDuration(text) },
      };
    }

    // 生成动作 → 让宠物真正跳起来
    onPlayAction(action);

    store.setResult({
      model: {
        id: "local_model",
        kind: "model",
        name: desc,
        meta: { colors },
      },
      skins: [toSkin(img)],
      actions: [
        {
          id: action.id,
          kind: "action",
          name: action.name,
          meta: { frames: action.frames.length, duration: action.durationMs },
        },
      ],
      audio: [
        ...(voiceAsset
          ? [
              {
                id: "voice_1",
                kind: "voice",
                name: voiceAsset.text,
                meta: voiceAsset.meta,
              },
            ]
          : []),
      ],
      interact: {
        triggers: haveEmotion
          ? [
              {
                event: "emotion",
                condition: { emotion: desc.includes("生气") ? "angry" : "happy" },
                behavior: desc.includes("生气") ? "angry" : "excited",
              },
            ]
          : [],
        commands: [
          { name: "跳舞", keywords: ["跳舞", "dance"], action: "dance" },
          { name: "开心音效", keywords: ["开心"], action: "cheer_sfx" },
        ],
      },
    });

    // 播放合成音效示意
    void sfxRef.current.play("cheer");
    store.setGenerating(false);
  };

  const handlePreviewSkin = () => {
    const skin = store.result.skins[0];
    if (skin?.dataUrl) {
      window.open(skin.dataUrl, "_blank");
    }
  };

  const handlePlayVoice = async () => {
    const voice = store.result.audio[0];
    if (voice) await ttsRef.current.speak(String(voice.name));
  };

  const handlePlayAction = () => {
    const action = store.result.actions[0];
    if (action) {
      const gen = actionGenRef.current.generate(
        String(action.name).includes("跳舞") ? "dance" : "idle",
      );
      onPlayAction(gen);
    }
  };

  return (
    <div className="studio-overlay" onClick={() => store.setOpen(false)}>
      <div className="studio-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-head">
          <span>🎨 AI 宠物创作工厂</span>
          <button className="close" onClick={() => store.setOpen(false)}>
            ×
          </button>
        </div>

        {/* 输入 */}
        <div className="studio-input">
          <input
            value={store.description}
            onChange={(e) => store.setDescription(e.target.value)}
            placeholder="描述你的宠物，如：一只会跳舞的粉色猫咪，生气时会哼..."
            onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
          />
          <button className="cb-btn generate" onClick={handleGenerate} disabled={store.generating}>
            {store.generating ? "生成中..." : "✨ 一键生成"}
          </button>
        </div>

        {store.result.skins.length > 0 && (
          <div className="studio-result">
            {/* 皮肤预览 */}
            {store.result.skins[0]?.dataUrl && (
              <div className="res-card res-skin">
                <img src={store.result.skins[0].dataUrl} alt="skin" />
                <div className="res-actions">
                  <button className="cb-btn" onClick={handlePreviewSkin}>
                    查看
                  </button>
                </div>
              </div>
            )}

            {/* 动作 */}
            {store.result.actions.length > 0 && (
              <div className="res-card">
                <div className="res-title">🕺 {store.result.actions[0].name}</div>
                <div className="res-meta">
                  动作帧 {String(store.result.actions[0].meta.frames)} · 时长{" "}
                  {Math.round((store.result.actions[0].meta.duration as number) / 100) / 10}s
                </div>
                <button className="cb-btn" onClick={handlePlayAction}>
                  ▶ 播放动作
                </button>
              </div>
            )}

            {/* 语音 */}
            {store.result.audio.length > 0 && (
              <div className="res-card">
                <div className="res-title">🎙 {store.result.audio[0].name}</div>
                <button className="cb-btn" onClick={handlePlayVoice}>
                  🔊 试听语音
                </button>
              </div>
            )}

            {/* 交互规则 */}
            <div className="res-card res-interact">
              <div className="res-title">🧠 自动交互规则</div>
              {store.result.interact.triggers.map((tr, i) => (
                <div className="res-trigger" key={i}>
                  [{String(tr.event)}] → {String(tr.behavior)}
                </div>
              ))}
              {store.result.interact.commands.map((c, i) => (
                <div className="res-trigger" key={`c${i}`}>
                  "{String(c.name)}" 触发 {String(c.action)}
                </div>
              ))}
            </div>
          </div>
        )}

        {store.result.skins.length === 0 && (
          <div className="studio-empty">{t("cmd.empty") || "输入一句话，立即生成你的专属宠物素材包"}</div>
        )}
      </div>
    </div>
  );
}

function toSkin(img: GeneratedImage) {
  return {
    id: "skin_1",
    kind: "skin",
    name: img.prompt,
    dataUrl: img.dataUrl,
    meta: { colors: img.colors, kind: img.kind },
  };
}
