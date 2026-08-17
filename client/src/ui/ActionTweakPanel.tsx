import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePetStore } from "../store/petStore";

interface ActionTweakPanelProps {
  onApplyTweaks: (tweaks: { amplitude: number; speed: number }) => void;
}

/**
 * 动作图形化调节器：幅度/速度滑块，实时作用于宠物动作。
 */
export function ActionTweakPanel({ onApplyTweaks }: ActionTweakPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const tweaks = usePetStore((s) => s.tweaks);
  const setTweaks = usePetStore((s) => s.setTweaks);

  // 实时生效
  useEffect(() => {
    if (open) onApplyTweaks(tweaks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tweaks, open]);

  const update = (p: Partial<{ amplitude: number; speed: number }>) => {
    setTweaks(p);
  };

  return (
    <>
      <button className="cb-btn" title="动作调节" onClick={() => setOpen(!open)}>
        🎚
      </button>
      {open && (
        <div className="tweak-panel">
          <div className="tweak-head">🎚 {t("action.tweaks") || "动作调节"}</div>
          <label className="tweak-row">
            <span>幅度</span>
            <input
              type="range"
              min={0.2}
              max={2}
              step={0.1}
              value={tweaks.amplitude}
              onChange={(e) => update({ amplitude: parseFloat(e.target.value) })}
            />
            <b>{tweaks.amplitude.toFixed(1)}</b>
          </label>
          <label className="tweak-row">
            <span>速度</span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.1}
              value={tweaks.speed}
              onChange={(e) => update({ speed: parseFloat(e.target.value) })}
            />
            <b>{tweaks.speed.toFixed(1)}</b>
          </label>
        </div>
      )}
    </>
  );
}
