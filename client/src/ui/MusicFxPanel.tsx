import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePetStore } from "../store/petStore";
import type { AudioTrack, EffectConfig } from "../music/MusicTypes";

/** 音乐效果参数（由控制栏 → App → PetScene.music 应用） */
export interface MusicFx {
  /** 混响开关 */
  reverb: boolean;
  /** 混响干湿比 0~1 */
  reverbMix: number;
  /** 是否循环当前片段 */
  loop: boolean;
  /** 音高偏移（半音）-12~12 */
  pitch: number;
  /** 播放速率 0.5~2 */
  rate: number;
}

export const defaultMusicFx: MusicFx = {
  reverb: false,
  reverbMix: 0.3,
  loop: false,
  pitch: 0,
  rate: 1,
};

interface MusicFxPanelProps {
  /** 参数变化时回调（实时生效） */
  onApplyFx: (fx: MusicFx) => void;
}

/** 由轨道当前配置推导面板初始值 */
function fxFromTrack(track: AudioTrack | null): MusicFx {
  if (!track) return defaultMusicFx;
  const reverb = track.effects.find((e) => e.type === "reverb");
  return {
    reverb: reverb?.enabled ?? false,
    reverbMix: reverb?.params.mix ?? defaultMusicFx.reverbMix,
    loop: track.loop !== null,
    pitch: track.pitch ?? 0,
    rate: track.rate ?? 1,
  };
}

/** 把面板参数合成为完整效果器链（保留 eq/compressor 既有配置） */
export function buildEffects(track: AudioTrack | null, fx: MusicFx): EffectConfig[] {
  const base: EffectConfig[] = track?.effects?.length
    ? track.effects.filter((e) => e.type !== "reverb")
    : [
        { type: "eq", enabled: true, params: { frequency: 1000, gain: 0 } },
        { type: "compressor", enabled: false, params: { threshold: -20, ratio: 4 } },
      ];
  return [
    ...base,
    { type: "reverb", enabled: fx.reverb, params: { mix: fx.reverbMix, decay: 1.5 } },
  ];
}

/**
 * 音乐效果面板：混响 / 循环 / 音高 / 速度。
 * 全部接到 MusicEngine 的真实 API（setEffects / setLoop / setPitch / setRate）。
 */
export function MusicFxPanel({ onApplyFx }: MusicFxPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const track = usePetStore((s) => s.currentTrack);
  const [fx, setFx] = useState<MusicFx>(() => fxFromTrack(track));

  // 换曲时同步面板显示为轨道真实配置
  useEffect(() => {
    setFx(fxFromTrack(track));
  }, [track]);

  // 实时生效
  useEffect(() => {
    if (open) onApplyFx(fx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fx, open]);

  const update = (p: Partial<MusicFx>) => setFx((s) => ({ ...s, ...p }));

  return (
    <>
      <button className="cb-btn" title={t("music.fx")} onClick={() => setOpen(!open)}>
        🎛
      </button>
      {open && (
        <div className="tweak-panel music-fx-panel">
          <div className="tweak-head">🎛 {t("music.fx")}</div>

          {!track && <div className="music-fx-hint">{t("music.noTrack")}</div>}

          <label className="tweak-row">
            <span>{t("music.reverb")}</span>
            <button
              className={`cb-btn sec-btn ${fx.reverb ? "active" : ""}`}
              onClick={() => update({ reverb: !fx.reverb })}
            >
              {fx.reverb ? "ON" : "OFF"}
            </button>
          </label>

          <label className="tweak-row">
            <span>{t("music.reverbMix")}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={fx.reverbMix}
              onChange={(e) => update({ reverbMix: parseFloat(e.target.value) })}
            />
            <b>{Math.round(fx.reverbMix * 100)}%</b>
          </label>

          <label className="tweak-row">
            <span>{t("music.loop")}</span>
            <button
              className={`cb-btn sec-btn ${fx.loop ? "active" : ""}`}
              onClick={() => update({ loop: !fx.loop })}
            >
              {fx.loop ? "ON" : "OFF"}
            </button>
          </label>

          <label className="tweak-row">
            <span>{t("music.pitch")}</span>
            <input
              type="range"
              min={-12}
              max={12}
              step={1}
              value={fx.pitch}
              onChange={(e) => update({ pitch: parseInt(e.target.value) })}
            />
            <b>{fx.pitch > 0 ? `+${fx.pitch}` : fx.pitch}</b>
          </label>

          <label className="tweak-row">
            <span>{t("music.rate")}</span>
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.1}
              value={fx.rate}
              onChange={(e) => update({ rate: parseFloat(e.target.value) })}
            />
            <b>{fx.rate.toFixed(1)}×</b>
          </label>

          <button
            className="cb-btn sec-btn music-fx-reset"
            onClick={() => setFx(defaultMusicFx)}
          >
            {t("music.reset")}
          </button>
        </div>
      )}
    </>
  );
}
