import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GameFactory } from "../game/runtime/GameTypes";
import { BUILTIN_LEVELS, findLevel } from "../game/levels/presets";
import { factoryFromLevel, LEVEL_GAME_META } from "../game/levels/factory";
import type { LevelConfig, LevelGameId } from "../game/levels/types";
import { validateLevel } from "../game/levels/validate";
import { useGameStore, type GameMode } from "../store/gameStore";
import { gameProgress } from "../game/progress/GameProgressSync";

interface GamePanelProps {
  inGame: boolean;
  currentGameId: string | null;
  onEnter: (factory: GameFactory, gameId: string, mode: GameMode, levelId: string) => void;
  onExit: () => void;
  onSetMode: (mode: GameMode) => void;
}

/** 时间显示：-1 是宿主的「无限制」哨兵值 */
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "∞";
  return String(Math.ceil(seconds));
}

/**
 * 把关卡复制一份并覆盖编辑项。
 * 只改白名单字段，避免出现校验器拒绝的未知 key。
 */
function editLevel(base: LevelConfig, patch: { lives?: number; timeLimit?: number; count?: number }): LevelConfig {
  return {
    ...base,
    spawn: { ...base.spawn, ...(patch.lives !== undefined ? { lives: patch.lives } : {}) },
    rules: {
      ...base.rules,
      ...(patch.timeLimit !== undefined ? { timeLimit: patch.timeLimit } : {}),
      winCondition: {
        ...base.rules.winCondition,
        ...(patch.count !== undefined ? { count: patch.count } : {}),
      },
    },
  };
}

/**
 * 游戏面板：选玩法与关卡、编辑关卡参数、查看 HUD、进入/重开/退出。
 *
 * L3 起玩法列表由内置关卡派生——新增关卡/玩法只需往 presets 加数据，
 * UI 与宿主都不用改。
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
  const [game, setGame] = useState<LevelGameId>("collect");
  const [levelId, setLevelId] = useState(BUILTIN_LEVELS[0].id);
  const [draft, setDraft] = useState<LevelConfig>(BUILTIN_LEVELS[0]);
  const [editing, setEditing] = useState(false);
  const [progressTick, setProgressTick] = useState(0);
  const { score, lives, timeLeft, status, mode, agentMode, bestScore } = useGameStore();

  const gameLevels = useMemo(() => BUILTIN_LEVELS.filter((l) => l.game === game), [game]);
  const validation = useMemo(() => validateLevel(draft), [draft]);

  // 选中关卡的历史成绩（本地 + 服务端合并后的结果）。
  // 依赖 status/inGame 是为了在结算那一刻重新读缓存——游玩中缓存会更新。
  const selectedProgress = useMemo(
    () => gameProgress.get(game, levelId),
    [game, levelId, status, inGame, progressTick],
  );

  // 打开面板时拉一次服务端进度：换设备后不用先玩一局才看得到历史成绩。
  // 未登录/离线时 refreshFromServer 直接返回本地数据，不发请求。
  useEffect(() => {
    if (!open || inGame) return;
    let alive = true;
    void gameProgress.refreshFromServer().then(() => {
      if (alive) setProgressTick((v) => v + 1);
    });
    return () => {
      alive = false;
    };
  }, [open, inGame]);

  // 切换玩法时自动选中该玩法的第一关
  useEffect(() => {
    const first = BUILTIN_LEVELS.find((l) => l.game === game);
    if (first && !first.id.includes(levelId)) {
      setLevelId(first.id);
      setDraft(first);
    }
  }, [game]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (inGame) setOpen(true);
  }, [inGame]);

  // 游戏中显示玩法名（gameId 是 "collect"/"catch"；关卡 id 是 "collect-01"）
  const currentMeta = currentGameId && currentGameId in LEVEL_GAME_META
    ? LEVEL_GAME_META[currentGameId as LevelGameId]
    : null;
  const start = () => {
    if (!validation.ok || !validation.level) return;
    onEnter(factoryFromLevel(validation.level), validation.level.game, mode, validation.level.id);
  };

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
            {t("game.playing", {
              name: currentMeta ? t(currentMeta.descKey) : currentGameId ?? "",
            })}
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
            <button className={`gp-mode ${mode === "player" ? "active" : ""}`} onClick={() => onSetMode("player")}>
              {t("game.mode.player")}
            </button>
            <button className={`gp-mode ${mode === "auto" ? "active" : ""}`} onClick={() => onSetMode("auto")}>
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
          {currentGameId === "catch" && <p className="gp-hint">{t("game.hintCatch")}</p>}
          {(status === "won" || status === "lost") && (
            <div className="gp-result" role="status">
              <strong>
                {status === "won" ? t("game.result.won") : t("game.result.lost")}
              </strong>
              <span className="gp-best">
                {t("game.bestShort", { score: bestScore })}
              </span>
              <button className="gp-restart" onClick={start}>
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
          {/* 玩法 tabs */}
          <div className="gp-mode-switch" role="group" aria-label={t("game.mode.label")}>
            {(Object.keys(LEVEL_GAME_META) as LevelGameId[]).map((g) => (
              <button key={g} className={`gp-mode ${game === g ? "active" : ""}`} onClick={() => setGame(g)}>
                {LEVEL_GAME_META[g].icon} {t(LEVEL_GAME_META[g].descKey)}
              </button>
            ))}
          </div>

          {/* 关卡列表 */}
          <div className="gp-list gp-levels">
            {gameLevels.map((l) => (
              <button
                key={l.id}
                className={`gp-item ${levelId === l.id ? "active" : ""}`}
                onClick={() => {
                  setLevelId(l.id);
                  setDraft(l);
                  setEditing(false);
                }}
              >
                <span className="gp-item-name">{t(`game.level.${l.id}`)}</span>
                <span className="gp-item-meta">Lv.{l.difficulty}</span>
              </button>
            ))}
          </div>

          {selectedProgress && selectedProgress.plays > 0 && (
            <p className="gp-hint gp-best-line">
              {t("game.best", {
                score: selectedProgress.bestScore,
                plays: selectedProgress.plays,
              })}
            </p>
          )}

          {/* 关卡编辑器（L3） */}
          <button className="gp-edit-toggle" onClick={() => setEditing((v) => !v)}>
            {editing ? t("game.edit.close") : t("game.edit.open")}
          </button>
          {editing && (
            <div className="gp-editor">
              <label className="gp-field">
                {t("game.edit.lives")}
                <input
                  type="number"
                  min={1}
                  max={9}
                  value={draft.spawn.lives ?? 3}
                  onChange={(e) => setDraft((d) => editLevel(d, { lives: Number(e.target.value) }))}
                />
              </label>
              <label className="gp-field">
                {t("game.edit.time")}
                <input
                  type="number"
                  min={10}
                  max={600}
                  step={5}
                  value={draft.rules.timeLimit}
                  onChange={(e) => setDraft((d) => editLevel(d, { timeLimit: Number(e.target.value) }))}
                />
              </label>
              <label className="gp-field">
                {t("game.edit.count")}
                <input
                  type="number"
                  min={1}
                  max={40}
                  value={draft.rules.winCondition.count ?? 0}
                  onChange={(e) => setDraft((d) => editLevel(d, { count: Number(e.target.value) }))}
                />
              </label>
              <p className={`gp-valid ${validation.ok ? "ok" : "bad"}`} role="status">
                {validation.ok ? t("game.edit.valid") : validation.violations[0]}
              </p>
              <button className="gp-reset-level" onClick={() => {
                const base = findLevel(levelId);
                if (base) setDraft(base);
              }}>
                {t("game.edit.reset")}
              </button>
            </div>
          )}

          {/* 玩家/自主模式 */}
          <div className="gp-mode-switch" role="group" aria-label={t("game.mode.label")}>
            <button className={`gp-mode ${mode === "player" ? "active" : ""}`} onClick={() => onSetMode("player")}>
              {t("game.mode.player")}
            </button>
            <button className={`gp-mode ${mode === "auto" ? "active" : ""}`} onClick={() => onSetMode("auto")}>
              {t("game.mode.auto")}
            </button>
          </div>
          <p className="gp-hint">{mode === "auto" ? t("game.agent.hint") : t("game.hintMove")}</p>
          <button className="gp-start" onClick={start} disabled={!validation.ok}>
            {t("game.start")}
          </button>
        </>
      )}
    </div>
  );
}
