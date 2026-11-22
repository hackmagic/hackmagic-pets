import { useTranslation } from "react-i18next";
import { usePetStore } from "../store/petStore";
import { Lang, LANG_NAMES, supportedLangs } from "../i18n/LanguageAdapter";
import { ActionTweakPanel } from "./ActionTweakPanel";
import { MusicFxPanel, type MusicFx } from "./MusicFxPanel";

interface ControlBarProps {
  onPlayAction: (id: string) => void;
  onToggleQuiet: () => void;
  onSetLang: (lang: Lang) => void;
  onImportMusic: (file: File) => void;
  onToggleVoice: () => void;
  voiceOn: boolean;
  onApplyTweaks: (tweaks: { amplitude: number; speed: number }) => void;
  /** 音乐效果（混响/循环/音高/速率）变化回调 */
  onApplyMusicFx: (fx: MusicFx) => void;
}

/** 底部控制栏：动作/音乐/语言/安静模式/动作调节 */
export function ControlBar({
  onPlayAction,
  onToggleQuiet,
  onSetLang,
  onImportMusic,
  onToggleVoice,
  voiceOn,
  onApplyTweaks,
  onApplyMusicFx,
}: ControlBarProps) {
  // 标准 useTranslation：语言切换自动重渲染
  const { t } = useTranslation();
  const quiet = usePetStore((s) => s.quietMode);
  const musicPlaying = usePetStore((s) => s.musicPlaying);
  const currentAction = usePetStore((s) => s.currentAction);
  const lang = usePetStore((s) => s.lang);
  const setMusicPlaying = usePetStore((s) => s.setMusicPlaying);

  const actions = [
    { id: "greet", label: "👋" },
    { id: "dance", label: "💃" },
    { id: "jump", label: "⬆" },
    { id: "spin", label: "🌀" },
  ];

  return (
    <div className="control-bar">
      <div className="cb-group">
        <span className="cb-label">{t("app.title")}</span>
        <div className="cb-actions">
          {actions.map((a) => (
            <button
              key={a.id}
              className={`cb-btn ${currentAction === a.id ? "active" : ""}`}
              onClick={() => onPlayAction(a.id)}
              title={a.id}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cb-group">
        <button
          className="cb-btn"
          onClick={() => setMusicPlaying(!musicPlaying)}
          title={t("cmd.music")}
        >
          {musicPlaying ? "⏸" : "▶"}
        </button>
        <label className="cb-upload" title="导入音乐">
          导入
          <input
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportMusic(f);
              e.target.value = "";
            }}
          />
        </label>
        <button
          className={`cb-btn ${quiet ? "active" : ""}`}
          onClick={onToggleQuiet}
          title={t("cmd.quiet")}
        >
          {quiet ? "🔕" : "🔔"}
        </button>
        <button
          className={`cb-btn ${voiceOn ? "active" : ""}`}
          onClick={onToggleVoice}
          title={t("footer.voice")}
        >
          {voiceOn ? "🎙" : "🔇"}
        </button>
        <ActionTweakPanel onApplyTweaks={onApplyTweaks} />
        <MusicFxPanel onApplyFx={onApplyMusicFx} />
      </div>

      <div className="cb-group cb-lang">
        <select
          value={lang}
          onChange={(e) => onSetLang(e.target.value as Lang)}
        >
          {supportedLangs.map((l) => (
            <option key={l} value={l}>
              {LANG_NAMES[l]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
