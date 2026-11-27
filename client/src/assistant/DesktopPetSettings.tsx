/**
 * 桌面宠物设置卡（控制台里的入口）。
 *
 * 为什么必须有这张卡：桌面宠物窗是透明无边框的，一旦开了鼠标穿透，
 * 用户就再也点不到它。必须有一个**不在宠物窗里**的地方能把它关掉/召回，
 * 否则就是把人锁在门外。这张卡就是那扇门。
 */

import { useEffect, useState } from "react";
import { usePetStore } from "../store/petStore";
import * as api from "./api";
import { tAssistant } from "./i18n";

export default function DesktopPetSettings(
  { showTitle = true }: { showTitle?: boolean } = {},
) {
  const lang = usePetStore((s) => s.lang);
  const t = (key: string, vars?: Record<string, string | number>) =>
    tAssistant(lang, key, vars);

  const [info, setInfo] = useState<api.PetWindowInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const desktop = api.isTauriAvailable();

  const refresh = async () => {
    if (!desktop) return;
    try {
      setInfo(await api.petWindowInfo());
    } catch (err) {
      const code = api.isAssistError(err) ? err.code : "ASSIST_INTERNAL";
      setError(t(`error.${code}`));
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (action: () => Promise<api.PetWindowInfo>) => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await action());
    } catch (err) {
      const code = api.isAssistError(err) ? err.code : "ASSIST_INTERNAL";
      setError(t(`error.${code}`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="pet-desktop-card">
      {showTitle && (
        <header>
          <h3>{t("desktop.title")}</h3>
          <p className="assist-hint">{t("desktop.subtitle")}</p>
        </header>
      )}
      {!showTitle && <p className="assist-hint">{t("desktop.subtitle")}</p>}

      {!desktop && <p className="assist-warn">{t("panel.need_desktop")}</p>}
      {error && <p className="assist-error">{error}</p>}

      {desktop && (
        <>
          <div className="pet-desktop-row">
            <div>
              <strong>{t("desktop.visible")}</strong>
              <em>{info?.visible ? t("desktop.visible.on") : t("desktop.visible.off")}</em>
            </div>
            <button
              className="cb-btn"
              disabled={busy}
              onClick={() => void run(() => api.petWindowSetVisible(!(info?.visible ?? false)))}
            >
              {info?.visible ? t("desktop.hide") : t("desktop.show")}
            </button>
          </div>

          <div className="pet-desktop-row">
            <div>
              <strong>{t("desktop.alwaysOnTop")}</strong>
              <em>{t("desktop.alwaysOnTop.hint")}</em>
            </div>
            <button
              className={`cb-btn${info?.always_on_top ? " is-on" : ""}`}
              disabled={busy}
              onClick={() =>
                void run(() => api.petWindowSetAlwaysOnTop(!(info?.always_on_top ?? true)))
              }
            >
              {info?.always_on_top ? t("desktop.on") : t("desktop.off")}
            </button>
          </div>

          <div className="pet-desktop-row">
            <div>
              <strong>{t("desktop.clickThrough")}</strong>
              <em>{t("desktop.clickThrough.hint")}</em>
            </div>
            <button
              className={`cb-btn${info?.click_through ? " is-on" : ""}`}
              disabled={busy}
              onClick={() =>
                void run(() => api.petWindowSetClickThrough(!(info?.click_through ?? false)))
              }
            >
              {info?.click_through ? t("desktop.on") : t("desktop.off")}
            </button>
          </div>

          <div className="pet-desktop-row">
            <div>
              <strong>{t("desktop.scale")}</strong>
              <em>{t("desktop.scale.hint")}</em>
            </div>
            <div className="pet-desktop-scale">
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={info?.scale ?? 1}
                disabled={busy}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setInfo((cur) => (cur ? { ...cur, scale: next } : cur));
                }}
                onMouseUp={(e) =>
                  void run(() => api.petWindowSetScale(safeScale(Number(e.currentTarget.value))))
                }
                onTouchEnd={(e) =>
                  void run(() => api.petWindowSetScale(safeScale(Number(e.currentTarget.value))))
                }
              />
              <span>{(info?.scale ?? 1).toFixed(2)}×</span>
            </div>
          </div>

          <div className="pet-desktop-footer">
            <button className="cb-btn" disabled={busy} onClick={() => void run(api.petWindowResetPosition)}>
              {t("desktop.reset")}
            </button>
            <button className="cb-btn" onClick={() => void api.petWindowShowConsole()}>
              {t("desktop.showConsole")}
            </button>
          </div>

          <p className="assist-hint">{t("desktop.tip")}</p>
          {!info?.transparent_supported && (
            <p className="assist-warn">{t("desktop.unsupported")}</p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * 缩放值兜底：与 Rust 侧 `clamp_scale` 保持一致。
 *
 * 非有限值退回 1.0 而不是夹到边界——把 Infinity 变成 1.8 会让一个
 * 明显异常的值看起来像用户的正常选择。
 */
function safeScale(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  return Math.min(1.8, Math.max(0.6, Math.round(raw * 100) / 100));
}
