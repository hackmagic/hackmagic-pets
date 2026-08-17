import { useTranslation } from "react-i18next";
import { usePetStore } from "../store/petStore";

interface CommandPanelProps {
  lang: string;
  commands: { id: string; name: string; description: string; triggers: string[] }[];
  onExecute: (id: string) => void;
}

/** 快速命令面板：列出所有命令，点击执行 */
export function CommandPanel({ lang, commands, onExecute }: CommandPanelProps) {
  const { t } = useTranslation();
  const open = usePetStore((s) => s.menuOpen);
  const setOpen = usePetStore((s) => s.setMenuOpen);

  if (!open) return null;

  return (
    <div className="command-overlay" onClick={() => setOpen(false)}>
      <div className="command-panel" onClick={(e) => e.stopPropagation()}>
        <div className="command-head">
          <span>{t("cmd.menu")}</span>
          <button className="close" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>
        <ul className="command-list">
          {commands.map((c) => (
            <li key={c.id} onClick={() => onExecute(c.id)}>
              <div className="cmd-name">
                {lang === "zh-CN" ? c.name : c.id}
              </div>
              <div className="cmd-desc">{c.description}</div>
              <div className="cmd-triggers">{c.triggers.join(" / ")}</div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
