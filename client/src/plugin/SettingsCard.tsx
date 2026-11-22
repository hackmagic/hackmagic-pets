/**
 * DSH 设置页里的宠物设置卡片。
 *
 * 挂到 `settings.plugin.item` slot，由 DSH 在 设置 → 插件 里渲染。
 * 刻意不依赖 UI primitives（那个包的 API 跨版本漂移），只用语义化 HTML + 作用域类名，
 * 这样 DSH 换皮/改组件库时卡片不会跟着碎。
 *
 * 与浮窗共享 configStore：在这里改缩放，右下角的窗口会立刻变。
 */
import { useEffect, useMemo, useState } from "react";

import i18n, { SUPPORTED_LANGS, LANG_NAMES } from "../i18n";

import { hydrate, update, useConfigStore } from "./configStore";
import { useText } from "./i18n";
import { DEFAULT_CONFIG } from "./types";

/** DSH 传给 slot 组件的宿主属性；目前只用 view 判断是否摘要态。 */
interface SettingsCardProps {
  view?: string;
}

/**
 * 一个带说明的表单行。
 * @param props 行内容
 */
function Row(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="hmp-row">
      <div className="hmp-row__text">
        <div className="hmp-row__label">{props.label}</div>
        {props.hint ? <div className="hmp-row__hint">{props.hint}</div> : null}
      </div>
      <div className="hmp-row__control">{props.children}</div>
    </div>
  );
}

/**
 * 设置卡片。
 * @param props DSH 宿主属性
 */
export function PetSettingsCard(props: SettingsCardProps) {
  const { config, saving, error, backend } = useConfigStore();
  const t = useText();
  const [draftBackend, setDraftBackend] = useState(config.backendBase);
  const [draftGate, setDraftGate] = useState(config.gateBridgeBase);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void hydrate();
  }, []);

  useEffect(() => {
    setDraftBackend(config.backendBase);
  }, [config.backendBase]);

  useEffect(() => {
    setDraftGate(config.gateBridgeBase);
  }, [config.gateBridgeBase]);

  const backendLabel = useMemo(() => {
    if (!config.backendBase) return t("backendLocal");
    return backend.reachable ? t("backendOnline") : t("backendOffline");
  }, [config.backendBase, backend.reachable]);

  if (props.view === "summary") {
    return (
      <div className="hmp-card hmp-card--summary">
        <span className="hmp-card__title">{t("title")}</span>
        <span className="hmp-pill">{config.enabled ? t("enabled") : t("hide")}</span>
        <span className="hmp-pill">{backendLabel}</span>
      </div>
    );
  }

  const commit = async (patch: Parameters<typeof update>[0], message?: string) => {
    await update(patch);
    if (message) {
      setNotice(message);
      window.setTimeout(() => setNotice(null), 1600);
    }
  };

  return (
    <section className="hmp-card">
      <header className="hmp-card__head">
        <h3 className="hmp-card__title">{t("title")}</h3>
        <span className={`hmp-pill${config.enabled ? " is-on" : ""}`}>{backendLabel}</span>
      </header>

      <div className="hmp-group">
        <div className="hmp-group__title">{t("sectionGeneral")}</div>

        <Row label={t("enabled")} hint={t("enabledHint")}>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => void commit({ enabled: event.target.checked })}
          />
        </Row>

        <Row label={t("scale")}>
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.05}
            value={config.scale}
            // 拖动过程不落盘，松手才写，避免每帧一次 PUT
            onChange={(event) => void commit({ scale: Number(event.target.value) })}
          />
          <span className="hmp-value">{config.scale.toFixed(2)}×</span>
        </Row>

        <Row label={t("opacity")}>
          <input
            type="range"
            min={0.3}
            max={1}
            step={0.05}
            value={config.opacity}
            onChange={(event) => void commit({ opacity: Number(event.target.value) })}
          />
          <span className="hmp-value">{Math.round(config.opacity * 100)}%</span>
        </Row>

        <Row label={t("collapsed")}>
          <input
            type="checkbox"
            checked={config.collapsed}
            onChange={(event) => void commit({ collapsed: event.target.checked })}
          />
        </Row>

        <Row label={t("resetPosition")}>
          <button type="button" className="hmp-btn-text" onClick={() => void commit({ x: null, y: null })}>
            {t("resetPosition")}
          </button>
        </Row>
      </div>

      <div className="hmp-group">
        <div className="hmp-group__title">{t("sectionInteraction")}</div>

        <Row label={t("voice")} hint={t("voiceHint")}>
          <input
            type="checkbox"
            checked={config.voice}
            onChange={(event) => void commit({ voice: event.target.checked })}
          />
        </Row>

        <Row label={t("quiet")} hint={t("quietHint")}>
          <input
            type="checkbox"
            checked={config.quiet}
            onChange={(event) => void commit({ quiet: event.target.checked })}
          />
        </Row>

        <Row label={t("musicEnabled")} hint={t("musicHint")}>
          <input
            type="checkbox"
            checked={config.musicEnabled}
            onChange={(event) => void commit({ musicEnabled: event.target.checked })}
          />
        </Row>

        <Row label={t("logEnabled")} hint={t("logHint")}>
          <input
            type="checkbox"
            checked={config.logEnabled}
            onChange={(event) => void commit({ logEnabled: event.target.checked })}
          />
        </Row>

        <Row label={t("petLang")}>
          <select
            value={config.lang ?? ""}
            onChange={(event) => void commit({ lang: event.target.value || null })}
          >
            <option value="">{t("petLangFollow")}</option>
            {SUPPORTED_LANGS.map((lang) => (
              <option key={lang} value={lang}>
                {LANG_NAMES[lang] ?? lang}
              </option>
            ))}
          </select>
          <span className="hmp-value">{i18n.language}</span>
        </Row>
      </div>

      <div className="hmp-group">
        <div className="hmp-group__title">{t("sectionGate")}</div>
        <Row label={t("gateBridgeBase")} hint={t("gateBridgeBaseHint")}>
          <input
            type="url"
            className="hmp-input"
            placeholder="http://127.0.0.1:3778"
            value={draftGate}
            onChange={(event) => setDraftGate(event.target.value)}
          />
          <button
            type="button"
            className="hmp-btn-text"
            disabled={saving || draftGate === config.gateBridgeBase}
            onClick={() => void commit({ gateBridgeBase: draftGate.trim() }, t("saved"))}
          >
            {saving ? t("saving") : t("save")}
          </button>
        </Row>
        <Row label={t("gatePollIntervalMs")}>
          <input
            type="number"
            className="hmp-input hmp-input--narrow"
            min={500}
            max={30000}
            step={100}
            value={config.gatePollIntervalMs}
            onChange={(event) =>
              void commit({ gatePollIntervalMs: Number(event.target.value) })
            }
          />
          <span className="hmp-value">ms</span>
        </Row>
        <Row label={t("gateStatus")}>
          <span className={`hmp-pill${config.gateBridgeBase ? " is-on" : ""}`}>
            {config.gateBridgeBase ? t("gateConnectedHint") : t("gateNotConfigured")}
          </span>
        </Row>
      </div>

      <div className="hmp-group">
        <div className="hmp-group__title">{t("sectionBackend")}</div>
        <Row label={t("backendBase")} hint={t("backendBaseHint")}>
          <input
            type="url"
            className="hmp-input"
            placeholder="http://localhost:8080"
            value={draftBackend}
            onChange={(event) => setDraftBackend(event.target.value)}
          />
          <button
            type="button"
            className="hmp-btn-text"
            disabled={saving || draftBackend === config.backendBase}
            onClick={() => void commit({ backendBase: draftBackend.trim() }, t("saved"))}
          >
            {saving ? t("saving") : t("save")}
          </button>
        </Row>
        <Row label="Token">
          <span className="hmp-pill">
            {config.backendTokenConfigured ? t("tokenConfigured") : t("tokenMissing")}
          </span>
        </Row>
      </div>

      <footer className="hmp-card__foot">
        <button
          type="button"
          className="hmp-btn-text"
          onClick={() => void commit({ ...DEFAULT_CONFIG, enabled: config.enabled }, t("saved"))}
        >
          {t("resetAll")}
        </button>
        {saving ? <span className="hmp-status">{t("saving")}</span> : null}
        {notice ? <span className="hmp-status is-ok">{notice}</span> : null}
        {error ? <span className="hmp-status is-bad">{t("saveFailed")}</span> : null}
      </footer>
    </section>
  );
}

export default PetSettingsCard;
