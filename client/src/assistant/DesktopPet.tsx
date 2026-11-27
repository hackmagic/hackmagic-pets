/**
 * 桌面宠物窗的入口分支。
 *
 * `tauri.conf.json` 里 `pet` 窗口用 `index.html?window=pet` 打开，
 * `main.tsx` 据此挂载 `DesktopPet` 而不是主控制台。
 *
 * 这个窗只做三件事：渲染宠物、响应拖拽、把右键/双击转成召回控制台的命令。
 * 它**没有**引导面板、报告面板、商店——那些留在控制台里，避免透明窗被一堆 UI 撑爆。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { PetScene } from "../pet/PetScene";
import { usePetStore } from "../store/petStore";
import { useDesktopScale } from "./desktopScaleStore";
import "./desktopPet.css";

/** 宠物窗的缩放状态以 Rust 侧为准，这里只做乐观更新。 */
export default function DesktopPet() {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PetScene | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  // 挂载宠物：只用项目原有的几何体场景（PetScene + PetModel）。
  //
  // 曾经试过并已全部移除的三条路，记在这里避免重复踩：
  //   1. 2D 精灵图：观感与项目的 3D 风格不匹配；
  //   2. Live2D：同样是 2D；
  //   3. 外部 GLB：社区那套是分段生成（女仆装/素体/部件各一个文件、无骨骼），
  //      坐标系不一致，强行拼合得到的是乱块。
  // 几何体场景与 AI 生成的皮肤（colors）和动作（关节关键帧）直接兼容，
  // 是当前唯一与项目设计一致的选择。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let scene: PetScene | null = null;
    let cancelled = false;

    // 首帧容器可能是 0×0（透明窗刚创建时），要等有尺寸再初始化。
    const boot = () => {
      if (cancelled) return;
      if (host.clientWidth === 0 || host.clientHeight === 0) {
        requestAnimationFrame(boot);
        return;
      }
      try {
        scene = new PetScene({ transparent: true });
        scene.mount(host);
        sceneRef.current = scene;
        setReady(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    };
    boot();

    const onResize = () => scene?.resize();
    window.addEventListener("resize", onResize);

    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      scene?.dispose();
      sceneRef.current = null;
    };
  }, []);

  // 气泡里的按钮：桌面宠物窗只能"召回控制台"，其他动作交给控制台处理。
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.onBubbleAction((actionId) => {
      if (actionId === "desktop.open_console") {
        void openConsole();
      }
    });
  }, [ready]);

  const openConsole = useCallback(async () => {
    // 控制台是另一个窗口：直接显示 + 置前，比发事件简单可靠。
    try {
      await api.petWindowResetPosition().catch(() => undefined);
      await api.petWindowShowConsole();
      sceneRef.current?.playHint("alert");
    } catch {
      setHint("无法打开控制台");
    }
  }, []);

  // 右键：打开控制台（透明窗没有标题栏，鼠标右键是唯一的"菜单"）。
  useEffect(() => {
    const onContext = (event: MouseEvent) => {
      event.preventDefault();
      void openConsole();
    };
    window.addEventListener("contextmenu", onContext);
    return () => window.removeEventListener("contextmenu", onContext);
  }, [openConsole]);

  // 滚轮：调整宠物大小（0.6 ~ 1.8），落盘交给 Rust 侧夹取。
  useEffect(() => {
    let pending: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const base = pending ?? useDesktopScale.getState().scale;
      const next = Math.min(1.8, Math.max(0.6, base - event.deltaY * 0.0012));
      pending = next;
      useDesktopScale.getState().setScale(next);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void api.petWindowSetScale(next).catch(() => undefined);
        pending = null;
      }, 220);
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("wheel", onWheel);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 把 config 里的环境音/安静状态同步给宠物（控制台改了这里也要跟着变）。
  useEffect(() => {
    const unsubscribe = usePetStore.subscribe((store) => {
      sceneRef.current?.behavior.setQuiet(store.quietMode);
      sceneRef.current?.setVoiceEnabled(!store.quietMode);
    });
    return unsubscribe;
  }, []);

  // 拖动整窗：按住宠物本体拖动（标题栏不存在）。
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // 点在气泡按钮上时不拖窗。
    if ((event.target as HTMLElement).closest("button")) return;
    void api.petWindowStartDrag().catch(() => undefined);
  };

  return (
    <div className="desktop-pet" onPointerDown={handlePointerDown}>
      <div className="desktop-pet__stage" ref={hostRef} data-renderer="mesh" />
      {!ready && !error && <span className="desktop-pet__loading">…</span>}
      {error && (
        <div className="desktop-pet__error" role="alert">
          宠物加载失败：{error}
        </div>
      )}
      {hint && <div className="desktop-pet__hint">{hint}</div>}
    </div>
  );
}
