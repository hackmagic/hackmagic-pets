/**
 * 宠物浮窗。
 *
 * 这是整个插件唯一的「看得见的东西」：一个固定尺寸的浮窗，里面挂 PetScene。
 *
 * 三条硬约束（都踩过坑）：
 *   1. 挂载前容器必须有非零尺寸 —— WebGL 初始化时 0×0 会让相机 aspect 变 Infinity。
 *      所以用 requestAnimationFrame 轮询到有尺寸再 new PetScene()。
 *   2. 折叠 = 卸载场景。隐藏一个 0 尺寸容器等于把画布冻在坏尺寸上，
 *      不如彻底 dispose 再重建（PetScene.dispose 已归还 WebGL 上下文）。
 *   3. 键盘监听已在 InputManager 内部加「编辑中不消费」的闸门；
 *      这里不额外挂全局快捷键，避免和 DSH 自身快捷键打架。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import i18n from "../i18n";
import { PetScene } from "../pet/PetScene";
import { usePetStore } from "../store/petStore";
import { VoicePipeline, type VoiceStatus } from "../voice/VoicePipeline";

import { update, useConfigStore } from "./configStore";
import { pollSignals, respondSignal, type GateSignal } from "./gateBridge";
import { useText } from "./i18n";

/** 缩放 1.0 时的窗口像素尺寸。 */
const BASE_WIDTH = 296;
const BASE_HEIGHT = 336;
const MIN_SCALE = 0.5;
const MAX_SCALE = 2;
/** 距视口边缘的默认留白。 */
const EDGE = 16;
/** 拖动/缩放时至少要留在视口内的像素。 */
const KEEP_VISIBLE = 72;

interface Point {
  x: number;
  y: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * 把窗口位置夹回可视区，保证标题栏始终能抓回来。
 * @param point 目标位置
 * @param width 窗口宽（用于计算左侧最多能滑出多少）
 * @returns 夹取后的位置
 */
function clampToViewport(point: Point, width: number): Point {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return {
    x: clamp(point.x, -width + KEEP_VISIBLE, vw - KEEP_VISIBLE),
    y: clamp(point.y, 0, vh - KEEP_VISIBLE),
  };
}

export function PetWindow() {
  const { config } = useConfigStore();
  const t = useText();
  const enabled = config.enabled;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<PetScene | null>(null);
  const voiceRef = useRef<VoicePipeline | null>(null);
  const dragRef = useRef<Point | null>(null);
  const scaleRef = useRef<number | null>(null);

  const [sceneError, setSceneError] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>("idle");
  const [drag, setDrag] = useState<Point | null>(null);
  const [liveScale, setLiveScale] = useState<number | null>(null);

  const scale = liveScale ?? config.scale;
  const width = Math.round(BASE_WIDTH * scale);
  const height = Math.round(BASE_HEIGHT * scale);
  const mounted = enabled && !config.collapsed;

  // ---- 场景生命周期 -------------------------------------------------------
  useEffect(() => {
    if (!mounted) return;
    const host = hostRef.current;
    if (!host) return;

    let frame = 0;
    let disposed = false;
    let scene: PetScene | null = null;

    const boot = () => {
      if (disposed) return;
      // 尺寸还没算出来（首帧、父容器动画中）就继续等，绝不拿 0 尺寸初始化
      if (host.clientWidth === 0 || host.clientHeight === 0) {
        frame = requestAnimationFrame(boot);
        return;
      }
      try {
        scene = new PetScene();
        scene.mount(host);
        sceneRef.current = scene;
        setSceneError(null);
      } catch (error) {
        // WebGL 不可用（远程桌面、被禁用、上下文耗尽）不该白屏，给出可读原因
        setSceneError(error instanceof Error ? error.message : String(error));
      }
    };

    frame = requestAnimationFrame(boot);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      scene?.dispose();
      if (sceneRef.current === scene) sceneRef.current = null;
    };
  }, [mounted]);

  // ---- 尺寸变化：容器改了尺寸不会触发 window.resize，必须主动重算 ----------
  useEffect(() => {
    sceneRef.current?.resize();
  }, [scale, mounted]);

  // ---- 开关量同步 --------------------------------------------------------
  useEffect(() => {
    sceneRef.current?.setVoiceEnabled(config.voice && !config.quiet);
  }, [config.voice, config.quiet, mounted]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const muted = config.quiet || !config.musicEnabled;
    scene.music.setVolume(muted ? 0 : 0.8);
  }, [config.quiet, config.musicEnabled, mounted]);

  useEffect(() => {
    const next = config.lang;
    if (next) void i18n.changeLanguage(next);
    voiceRef.current?.setLanguage(next ?? i18n.language);
  }, [config.lang, mounted]);

  // ---- 语音命令 ---------------------------------------------------------
  useEffect(() => {
    // 不支持语音 → 什么都不做，避免无谓的麦克风权限弹窗
    if (!config.voice || config.quiet || !mounted) return;

    // 纯本地模式强制走浏览器识别：server 模式会打 api/client 的默认后端地址，
    // 而那个后端在本地模式下根本不存在。
    const pipeline = new VoicePipeline(config.backendBase ? "auto" : "browser");
    pipeline.setEngine(config.backendBase ? "auto" : "browser");
    pipeline.setLanguage(config.lang ?? i18n.language);
    voiceRef.current = pipeline;

    void pipeline.start({
      onText: (text) => {
        const scene = sceneRef.current;
        if (!scene) return;
        const intent = scene.parser.parseVoice(text);
        if (!intent) return;
        if (intent.domain === "command") scene.commands.execute("voice", text);
        else if (intent.action === "dance") scene.runtime.playAction("dance");
        else if (intent.domain === "music") usePetStore.getState().setMusicPlaying(true);
        else if (intent.action === "quiet_mode") void update({ quiet: true });
      },
      onStatus: setVoiceStatus,
      onError: () => setVoiceStatus("idle"),
    });

    return () => {
      pipeline.stop();
      pipeline.dispose();
      if (voiceRef.current === pipeline) voiceRef.current = null;
      setVoiceStatus("idle");
    };
  }, [config.voice, config.quiet, config.backendBase, config.lang, mounted]);

  // ---- AgentGate 信号 ---------------------------------------------------
  //
  // 只有配了 bridge 才轮询：没配就完全不动，避免每秒打一次必然 503 的请求。
  // 依赖里带 gateBridgeBase，改配置后轮询器会重建（新基址立即生效）。
  useEffect(() => {
    if (!mounted || !config.enabled) return;
    if (!config.gateBridgeBase) return;

    let pending: GateSignal | null = null;

    const poller = pollSignals(
      {
        onSignal: (signal) => {
          const scene = sceneRef.current;
          if (!scene) return;
          pending = signal;
          // 动画提示原样交给场景，由它决定降级
          scene.playHint(signal.presentation.animation_hint);
          // 文案与按钮原样呈现：这是策略事实，不做改写
          scene.showBubble(signal.presentation.bubble_text, {
            interactive: true,
            actions: signal.presentation.actions,
          });
        },
        onClear: () => {
          pending = null;
          sceneRef.current?.dismissBubble();
        },
        onError: () => {
          // bridge 不可达不是致命错误：轮询会继续重试。
          // 这里刻意不清空气泡 —— 用户可能正在看，闪一下反而更乱。
        },
      },
      config.gatePollIntervalMs,
    );

    // 用户点击气泡按钮 → 回传 action_id
    sceneRef.current?.onBubbleAction((actionId) => {
      const target = pending;
      pending = null;
      if (!target) return;
      void respondSignal(target.id, actionId);
    });

    return () => {
      poller.stop();
      sceneRef.current?.onBubbleAction(() => {});
    };
  }, [
    mounted,
    config.enabled,
    config.gateBridgeBase,
    config.gatePollIntervalMs,
  ]);

  // ---- 拖动 -------------------------------------------------------------
  const handleDragStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();

    const startX = event.clientX;
    const startY = event.clientY;
    const originX = rect.left;
    const originY = rect.top;
    dragRef.current = { x: originX, y: originY };
    setDrag({ x: originX, y: originY });

    const onMove = (move: PointerEvent) => {
      const next = { x: originX + (move.clientX - startX), y: originY + (move.clientY - startY) };
      dragRef.current = next;
      setDrag(next);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const dropped = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!dropped) return;
      const clamped = clampToViewport(dropped, width);
      void update({ x: clamped.x, y: clamped.y });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [width, height]);

  // ---- 拖角缩放 ---------------------------------------------------------
  const handleResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const startY = event.clientY;
    const startScale = config.scale;
    scaleRef.current = startScale;

    const onMove = (move: PointerEvent) => {
      // 竖直拖动 200px 走完整个缩放区间，手感接近窗口右下角拖拽
      const next = clamp(startScale + (move.clientY - startY) / 200, MIN_SCALE, MAX_SCALE);
      scaleRef.current = Math.round(next * 100) / 100;
      setLiveScale(scaleRef.current);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const finalScale = scaleRef.current;
      scaleRef.current = null;
      setLiveScale(null);
      if (finalScale !== null && finalScale !== config.scale) void update({ scale: finalScale });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [config.scale]);

  if (!enabled) return null;

  // ---- 折叠态：只留一个可点开的徽标 --------------------------------------
  if (config.collapsed) {
    const badge: React.CSSProperties =
      drag ?? (config.x === null || config.y === null)
        ? {}
        : { left: config.x, top: config.y };
    const positioned: React.CSSProperties =
      config.x === null || config.y === null
        ? { right: EDGE, bottom: EDGE }
        : { left: drag?.x ?? badge.left, top: drag?.y ?? badge.top };
    return (
      <div className="hmp-root" style={{ opacity: config.opacity }}>
        <button
          type="button"
          className="hmp-badge"
          style={positioned}
          title={t("expand")}
          aria-label={t("expand")}
          onClick={() => void update({ collapsed: false })}
        >
          <span aria-hidden="true">🐾</span>
        </button>
      </div>
    );
  }

  const positionStyle: React.CSSProperties =
    drag !== null
      ? { left: drag.x, top: drag.y }
      : config.x === null || config.y === null
        ? { right: EDGE, bottom: EDGE }
        : { left: config.x, top: config.y };

  return (
    <div
      className="hmp-root"
      ref={rootRef}
      style={{ ...positionStyle, width, height, opacity: config.opacity }}
    >
      <header className="hmp-titlebar" onPointerDown={handleDragStart}>
        <span className="hmp-title">{t("title")}</span>
        <span className={`hmp-dot hmp-dot--${voiceStatus}`} title={voiceStatus} />
        <div className="hmp-actions">
          <button
            type="button"
            className={`hmp-btn${config.voice ? " is-on" : ""}`}
            title={config.voice ? t("voiceOn") : t("voiceOff")}
            aria-pressed={config.voice}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void update({ voice: !config.voice })}
          >
            🎤
          </button>
          <button
            type="button"
            className={`hmp-btn${config.quiet ? " is-on" : ""}`}
            title={config.quiet ? t("quietOn") : t("quietOff")}
            aria-pressed={config.quiet}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void update({ quiet: !config.quiet })}
          >
            {config.quiet ? "🔇" : "🔊"}
          </button>
          <button
            type="button"
            className="hmp-btn"
            title={t("collapse")}
            aria-label={t("collapse")}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => void update({ collapsed: true })}
          >
            ▾
          </button>
        </div>
      </header>

      <div className="hmp-stage" ref={hostRef}>
        {sceneError ? (
          <div className="hmp-error" role="alert">
            {sceneError}
          </div>
        ) : null}
      </div>

      <div
        className="hmp-resize"
        title={t("scale")}
        onPointerDown={handleResizeStart}
        aria-hidden="true"
      />
    </div>
  );
}
