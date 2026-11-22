import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PetActionLog, type ActionSource, type PetActionEntry } from "../system/PetActionLog";

interface LogPanelProps {
  log: PetActionLog;
  onSetLogDir?: (dir: string) => void;
}

/** 动作名 → i18n key */
const ACTION_KEYS: Record<string, string> = {
  dance: "action.dance",
  mischief: "state.playful",
  eat_icon: "log.eatIcon",
  throw_icons: "log.throwIcons",
  care: "log.care",
  level_up: "log.levelUp",
  play: "log.play",
  speak: "log.speak",
  music: "log.music",
  quiet: "state.quiet",
};

/** 动作下拉标签（随语言变化） */
function actionLabel(t: (k: string) => string, action: string): string {
  return t(ACTION_KEYS[action] ?? `log.${action}`);
}

/**
 * 宠物动作日志面板：实时记录、过滤查询、导出到本地目录。
 */
export function LogPanel({ log, onSetLogDir }: LogPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<PetActionEntry[]>([]);
  const [filterAction, setFilterAction] = useState("");
  const [filterSource, setFilterSource] = useState<"" | ActionSource>("");
  const [dir, setDir] = useState(log.getLogDir());
  const [dirMsg, setDirMsg] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const refresh = () => setEntries(log.query({ action: filterAction || undefined, source: filterSource || undefined }));
    refresh();
    const unsub = log.subscribe(refresh);
    return unsub;
  }, [open, log, filterAction, filterSource]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [entries]);

  const handleSetDir = () => {
    // 未接线时按钮无反馈，这里给出可见提示
    if (!onSetLogDir) return;
    onSetLogDir(dir);
    setDirMsg(t("log.dirSaved"));
    setTimeout(() => setDirMsg(""), 2000);
  };

  return (
    <>
      <button className="cb-btn" title="宠物日志" onClick={() => setOpen(!open)}>
        📋
      </button>
      {open && (
        <div className="log-overlay" onClick={() => setOpen(false)}>
          <div className="log-panel" onClick={(e) => e.stopPropagation()}>
            <div className="log-head">
              <span>📋 {t("log.title")}</span>
              <button className="close" onClick={() => setOpen(false)}>×</button>
            </div>

            {/* 日志目录设置 */}
            <div className="log-toolbar">
              <input
                className="sec-input log-dir-input"
                value={dir}
                onChange={(e) => setDir(e.target.value)}
                placeholder={t("log.dirPlaceholder")}
              />
              <button className="cb-btn sec-btn" onClick={handleSetDir}>{t("log.setDir")}</button>
              <button className="cb-btn sec-btn" onClick={() => log.exportTextFile()}>{t("log.exportTxt")}</button>
              <button className="cb-btn sec-btn" onClick={() => log.exportJson()}>{t("log.exportJson")}</button>
              {dirMsg && <span className="log-dir-saved">{dirMsg}</span>}
            </div>

            {/* 过滤 */}
            <div className="log-filter">
              <select
                className="sec-input log-select"
                value={filterAction}
                onChange={(e) => setFilterAction(e.target.value)}
              >
                <option value="">{t("log.all")}</option>
                {Object.keys(ACTION_KEYS).map((k) => (
                  <option key={k} value={k}>{actionLabel(t, k)}</option>
                ))}
              </select>
              <select
                className="sec-input log-select"
                value={filterSource}
                onChange={(e) => setFilterSource(e.target.value as "" | ActionSource)}
              >
                <option value="">{t("log.allSource")}</option>
                <option value="user">{t("log.user")}</option>
                <option value="pet">{t("log.pet")}</option>
                <option value="system">{t("log.system")}</option>
              </select>
              <span className="log-count">{t("log.count")} {entries.length} {t("log.item")}</span>
            </div>

            {/* 日志列表 */}
            <div className="log-list" ref={listRef}>
              {entries.length === 0 ? (
                <div className="log-empty">暂无日志，和宠物互动一下吧</div>
              ) : (
                entries.map((e) => (
                  <div key={e.id} className="log-item">
                    <span className={`log-src ${e.source}`}>
                      {e.source === "user" ? "👆" : e.source === "pet" ? "🐾" : "⚙"}
                    </span>
                    <div className="log-body">
                      <div className="log-title">
                        {actionLabel(t, e.action)}
                        <span className="log-time">
                          {new Date(e.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="log-detail">{e.detail}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
