import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfigSystem, type AppConfig } from "../system/ConfigSystem";
import { BindMode } from "../i18n/LanguageAdapter";
import type { VoiceEngine } from "../voice/VoicePipeline";

interface SettingsPanelProps {
  config: ConfigSystem;
  onApply: (cfg: AppConfig) => void;
}

/**
 * 用户设置页：语言绑定、音量、宠物行为、语音朗读等。
 */
export function SettingsPanel({ config, onApply }: SettingsPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [cfg, setCfg] = useState<AppConfig>(config.config);
  const [exported, setExported] = useState("");

  useEffect(() => {
    if (open) {
      setCfg(config.config);
      onApply(config.config);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const update = (patch: Partial<AppConfig>) => {
    const next = { ...cfg, ...patch } as AppConfig;
    // 合并嵌套
    next.behavior = { ...cfg.behavior, ...(patch.behavior ?? {}) };
    next.security = { ...cfg.security, ...(patch.security ?? {}) };
    next.scene = { ...cfg.scene, ...(patch.scene ?? {}) };
    setCfg(next);
    config.set(next);
    onApply(next);
  };

  const handleExport = () => {
    setExported(config.export());
    navigator.clipboard.writeText(config.export()).catch(() => {});
  };

  const handleImport = () => {
    if (exported && config.import(exported)) {
      setCfg(config.config);
    }
  };

  return (
    <>
      <button className="cb-btn" title="设置" onClick={() => setOpen(!open)}>
        ⚙️
      </button>
      {open && (
        <div className="settings-overlay" onClick={() => setOpen(false)}>
          <div className="settings-panel" onClick={(e) => e.stopPropagation()}>
            <div className="settings-head">
              <span>⚙️ {t("sys.config")}</span>
              <button className="close" onClick={() => setOpen(false)}>×</button>
            </div>

            {/* 语言绑定模式 */}
            <div className="set-row">
              <label>{t("settings.bindMode")}</label>
              <select
                className="sec-input set-select"
                value={cfg.bindMode}
                onChange={(e) => update({ bindMode: e.target.value as BindMode })}
              >
                <option value="dynamic">{t("settings.dynamic")}</option>
                <option value="locked">{t("settings.locked")}</option>
              </select>
            </div>

            {/* 渲染省电档位：saver 锁 8fps + DPR 1 + 关阴影 */}
            <div className="set-row">
              <label>{t("settings.powerMode")}</label>
              <select
                className="sec-input set-select"
                value={cfg.powerMode}
                onChange={(e) => update({ powerMode: e.target.value as AppConfig["powerMode"] })}
              >
                <option value="high">{t("settings.powerHigh")}</option>
                <option value="balanced">{t("settings.powerBalanced")}</option>
                <option value="saver">{t("settings.powerSaver")}</option>
              </select>
            </div>

            {/* 宠物语音朗读 */}
            <div className="set-row">
              <label>{t("settings.petVoice")}</label>
              <button
                className={`cb-btn sec-btn ${cfg.petVoice ? "active" : ""}`}
                onClick={() => update({ petVoice: !cfg.petVoice })}
              >
                {cfg.petVoice ? "ON" : "OFF"}
              </button>
            </div>

            {/* 语音识别方式（浏览器识别 / 服务端 ASR） */}
            <div className="set-row">
              <label>{t("voice.engine")}</label>
              <select
                className="sec-input set-select"
                value={cfg.voiceEngine}
                onChange={(e) => update({ voiceEngine: e.target.value as VoiceEngine })}
              >
                <option value="auto">{t("voice.engineAuto")}</option>
                <option value="browser">{t("voice.engineBrowser")}</option>
                <option value="server">{t("voice.engineServer")}</option>
              </select>
            </div>

            {/* 音量 */}
            <div className="set-row">
              <label>{t("settings.volume")}</label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={cfg.musicVolume}
                onChange={(e) => update({ musicVolume: parseFloat(e.target.value) })}
              />
              <b>{Math.round(cfg.musicVolume * 100)}%</b>
            </div>

            {/* 行为参数 */}
            <div className="set-section">{t("settings.behavior")}</div>
            <div className="set-row">
              <label>{t("settings.mischief")}</label>
              <input
                type="range"
                min={20}
                max={100}
                value={cfg.behavior.mischiefThreshold}
                onChange={(e) =>
                  update({ behavior: { ...cfg.behavior, mischiefThreshold: parseInt(e.target.value) } })
                }
              />
              <b>{cfg.behavior.mischiefThreshold}</b>
            </div>
            <div className="set-row">
              <label>{t("settings.boredom")}</label>
              <input
                type="range"
                min={0.5}
                max={5}
                step={0.5}
                value={cfg.behavior.boredomRate}
                onChange={(e) =>
                  update({ behavior: { ...cfg.behavior, boredomRate: parseFloat(e.target.value) } })
                }
              />
              <b>{cfg.behavior.boredomRate}</b>
            </div>

            {/* 安全 */}
            <div className="set-section">{t("settings.security")}</div>
            <div className="set-row">
              <label>{t("settings.monitor")}</label>
              <button
                className={`cb-btn sec-btn ${cfg.security.monitorEnabled ? "active" : ""}`}
                onClick={() =>
                  update({ security: { ...cfg.security, monitorEnabled: !cfg.security.monitorEnabled } })
                }
              >
                {cfg.security.monitorEnabled ? "ON" : "OFF"}
              </button>
            </div>

            {/* 导入导出 */}
            <div className="set-section">{t("settings.data")}</div>
            <div className="set-row">
              <button className="cb-btn sec-btn" onClick={handleExport}>
                {t("sys.export")}
              </button>
              <button className="cb-btn sec-btn" onClick={() => config.reset()}>
                {t("sys.reset")}
              </button>
            </div>
            <input
              className="sec-input set-import"
              placeholder={t("settings.importPlaceholder")}
              value={exported}
              onChange={(e) => setExported(e.target.value)}
            />
            <button className="cb-btn sec-btn" onClick={handleImport}>
              {t("settings.import")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
