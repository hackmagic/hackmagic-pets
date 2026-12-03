import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CollectGame } from "../game/runtime/CollectGame";
import { SandboxGame } from "../game/runtime/SandboxGame";
import type { GameFactory } from "../game/runtime/GameTypes";
import { useGameStore, type GameMode } from "../store/gameStore";

/**
 * 可选玩法列表。
 *
 * L1 起默认玩法是「收集躲避」——它是第一个有胜负条件的真实玩法；
 * 沙盒保留为宿主冒烟测试载体。用工厂而非实例，保证每次进入都是干净状态。
 */
const GAMES: { id: string; factory: GameFactory; descKey: string }[] = [
  {
    id: "collect",
    factory: () => new CollectGame(),
    descKey: "game.desc.collect",
  },
  {
    id: "sandbox",
    factory: () => new SandboxGame(),
    descKey: "game.desc.sandbox",
  },
];

interface GamePanelProps {
  /** 是否在游戏中 */
  inGame: boolean;
  /** 当前游戏 id */
  currentGameId: string | null;
  /** 进入游戏 */
  onEnter: (factory: GameFactory, gameId: string, mode: GameMode) => void;
  /** 退出游戏 */
  onExit: () => void;
  /** 切换玩家/自主模式（游戏中也可随时接管） */
  onSetMode: (mode: GameMode) => void;
}

/** 时间显示：-1 是宿主的「无限制」哨兵值 */
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "∞";
  return String(Math.ceil(seconds));
}

/**
 * 游戏面板：选择玩法、查看 HUD、进入/重开/退出。
 *
 * 结构按「多玩法」设计——加新玩法只需往 `GAMES` 里加一条。
 */
export function GamePanel({
  inGame,
  currentGameId,
  onEnter,
  onExit,
  onSetMode,
}: GamePanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(GAMES[0].id);
  const { score, lives, timeLeft, status, mode, agentMode } = useGameStore();

  // 游戏中自动打开面板，用户能看到当前状态与退出入口
  useEffect(() => {
    if (inGame) setOpen(true);
  }, [inGame]);

  const current = GAMES.find((g) => g.id === currentGameId);

  if (!open) {
    return (
      <button className="cb-btn game-btn" onClick={() => setOpen(true)} title={t("game.title")}>
        🎮
      </button>
    );
  }

  return (
    <div className="game-panel">
      <div className="gp-header">
        <span className="gp-title">{t("game.title")}</span>
        <button className="gp-close" onClick={() => setOpen(false)} aria-label={t("game.close")}>
          ×
        </button>
      </div>

      {inGame ? (
        <div className="gp-playing">
          <p className="gp-playing-text">
            {t("game.playing", { name: current ? t(current.descKey) : currentGameId ?? "" })}
          </p>
          <div className="gp-hud">
            <span className="gp-stat">
              {t("game.hud.score")} <b>{score}</b>
            </span>
            <span className="gp-stat">
              {t("game.hud.lives")} <b>{lives}</b>
            </span>
            <span className="gp-stat">
              {t("game.hud.time")} <b>{formatTime(timeLeft)}</b>
            </span>
          </div>
          <div className="gp-mode-switch" role="group" aria-label={t("game.mode.label")}>
            <button
              className={`gp-mode ${mode === "player" ? "active" : ""}`}
              onClick={() => onSetMode("player")}
            >
              {t("game.mode.player")}
            </button>
            <button
              className={`gp-mode ${mode === "auto" ? "active" : ""}`}
              onClick={() => onSetMode("auto")}
            >
              {t("game.mode.auto")}
            </button>
          </div>
          {mode === "auto" && (
            <p className="gp-hint gp-agent-hint">
              {t("game.agent.hint")}
              {agentMode && <span className="gp-agent-mode">{t(`game.agent.${agentMode}`)}</span>}
            </p>
          )}
          {mode === "player" && <p className="gp-hint">{t("game.hintMove")}</p>}
          {currentGameId === "collect" && <p className="gp-hint">{t("game.hintCollect")}</p>}
          {(status === "won" || status === "lost") && (
            <div className="gp-result" role="status">
              <strong>
                {status === "won" ? t("game.result.won") : t("game.result.lost")}
              </strong>
              <button
                className="gp-restart"
                onClick={() => {
                  if (current) onEnter(current.factory, current.id, mode);
                }}
              >
                {t("game.restart")}
              </button>
            </div>
          )}
          <button className="gp-exit" onClick={onExit}>
            {t("game.exit")}
          </button>
        </div>
      ) : (
        <>
          <div className="gp-list">
            {GAMES.map((g) => (
              <button
                key={g.id}
                className={`gp-item ${selected === g.id ? "active" : ""}`}
                onClick={() => setSelected(g.id)}
              >
                <span className="gp-item-name">{t(g.descKey)}</span>
              </button>
            ))}
          </div>
          <div className="gp-mode-switch" role="group" aria-label={t("game.mode.label")}>
            <button
              className={`gp-mode ${mode === "player" ? "active" : ""}`}
              onClick={() => onSetMode("player")}
            >
              {t("game.mode.player")}
            </button>
            <button
              className={`gp-mode ${mode === "auto" ? "active" : ""}`}
              onClick={() => onSetMode("auto")}
            >
              {t("game.mode.auto")}
            </button>
          </div>
          <p className="gp-hint">
            {mode === "auto" ? t("game.agent.hint") : t("game.hintMove")}
          </p>
          <button
            className="gp-start"
            onClick={() => {
              const g = GAMES.find((x) => x.id === selected);
              if (g) onEnter(g.factory, g.id, mode);
            }}
          >
            {t("game.start")}
          </button>
        </>
      )}
    </div>
  );
}
