import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { SandboxGame } from "../game/runtime/SandboxGame";
import type { GameFactory } from "../game/runtime/GameTypes";

/**
 * 可选玩法列表。
 *
 * 现在只有沙盒（L0 骨架的验证载体）；L1 的「收集躲避」会加进来。
 * 用工厂而非实例，保证每次进入都是干净状态。
 */
const GAMES: { id: string; factory: GameFactory; descKey: string }[] = [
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
  onEnter: (factory: GameFactory, gameId: string) => void;
  /** 退出游戏 */
  onExit: () => void;
}

/**
 * 游戏面板：选择玩法并进入/退出。
 *
 * L0 阶段只有一个沙盒玩法，但面板结构已经按「多玩法」设计——
 * 加新玩法只需往 `GAMES` 里加一条，不用改 UI 结构。
 */
export function GamePanel({
  inGame,
  currentGameId,
  onEnter,
  onExit,
}: GamePanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(GAMES[0].id);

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
          <p className="gp-hint">{t("game.hintMove")}</p>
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
          <button
            className="gp-start"
            onClick={() => {
              const g = GAMES.find((x) => x.id === selected);
              if (g) onEnter(g.factory, g.id);
            }}
          >
            {t("game.start")}
          </button>
        </>
      )}
    </div>
  );
}
