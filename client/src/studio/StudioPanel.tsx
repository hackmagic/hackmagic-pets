import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStudioStore } from "../store/studioStore";
import { api } from "../api/client";
import { LocalImageGen, GeneratedImage } from "./LocalImageGen";
import { LocalTTS } from "./LocalTTS";
import { LocalSFX } from "./LocalSFX";
import { StudioActionGen, GeneratedAction } from "./StudioActionGen";

interface StudioPanelProps {
  onPlayAction: (action: GeneratedAction) => void;
}

/**
 * Studio 工作台：输入一句话 → 本地真实生成宠物素材（生图/语音/音效/动作）→ 预览。
 * 真实生成基于浏览器原生能力（Canvas/WebSpeech/WebAudio），无需外部模型。
 */
export function StudioPanel({ onPlayAction }: StudioPanelProps) {
  const { t } = useTranslation();
  const store = useStudioStore();
  const imgGenRef = useRef<LocalImageGen>(new LocalImageGen());
  const ttsRef = useRef<LocalTTS>(new LocalTTS());
  const sfxRef = useRef<LocalSFX>(new LocalSFX());
  const actionGenRef = useRef<StudioActionGen>(new StudioActionGen());
  // 注意：所有 Hook 必须在任何条件 return 之前调用，否则打开/关闭面板会改变 Hook 调用顺序导致崩溃
  const [publishMsg, setPublishMsg] = useState("");
  const [publishPrice, setPublishPrice] = useState("9.9");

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

  /** 一键发布到商店 */
  const handlePublishToStore = async () => {
    try {
      // 不再自动注册「体验账号」：未登录时提示用户先登录
      if (!api.token) {
        setPublishMsg("请先登录后再发布（商店面板可登录/注册账号）");
        return;
      }
      await api.publish({
        name: (store.result.model?.name ?? store.description) || "AI 宠物",
        asset_type: "pack",
        price: parseFloat(publishPrice) || 0,
        description: "由创作工厂 AI 生成",
        share_ratio: 0.7,
        pack_data: {
          manifest: {
            name: store.description,
            version: "1.0.0",
            created_by: "studio",
            assets: {
              skins: store.result.skins.map((s) => ({
                kind: s.kind,
                name: s.name,
                colors: s.meta.colors,
              })),
              actions: store.result.actions.map((a) => ({
                kind: a.kind,
                name: a.name,
                meta: a.meta,
              })),
              audio: store.result.audio.map((a) => ({
                kind: a.kind,
                name: a.name,
              })),
              interact: store.result.interact,
            },
          },
        },
      });
      setPublishMsg("已发布到商店，等待管理员审核");
    } catch (e) {
      setPublishMsg(`发布失败：${(e as Error).message}（请确认服务端已启动）`);
    }
  };

  return (
    <div className="studio-overlay" onClick={() => store.setOpen(false)}>
      <div className="studio-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-head">
          <span>🎨 {t("studio.title")}</span>
          <button className="close" onClick={() => store.setOpen(false)}>
            ×
          </button>
        </div>

        {/* 输入 */}
        <div className="studio-input">
          <input
            value={store.description}
            onChange={(e) => store.setDescription(e.target.value)}
            placeholder={t("studio.placeholder")}
            onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
          />
          <button className="cb-btn generate" onClick={handleGenerate} disabled={store.generating}>
            {store.generating ? t("studio.generating") : `✨ ${t("studio.generate")}`}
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

            {/* 发布到商店 */}
            <div className="res-card res-publish">
              <div className="res-title">🚀 发布到商店</div>
              <div className="sec-row">
                <input
                  className="sec-input short"
                  placeholder="价格"
                  value={publishPrice}
                  onChange={(e) => setPublishPrice(e.target.value)}
                />
                <button className="cb-btn generate" onClick={handlePublishToStore}>
                  发布
                </button>
              </div>
              {publishMsg && <div className="res-msg">{publishMsg}</div>}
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
