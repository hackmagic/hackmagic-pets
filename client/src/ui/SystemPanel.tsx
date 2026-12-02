import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LocalSearch, SearchResult } from "../system/LocalSearch";
import { SecurityMonitor, SecurityAlert } from "../system/SecurityMonitor";
import { ConfigSystem } from "../system/ConfigSystem";
import { petStats, petStatsRates, resetPetStats } from "../pet/PetStats";

interface SystemPanelProps {
  search: LocalSearch;
  security: SecurityMonitor;
  config: ConfigSystem;
}

/** 系统面板：本地文件搜索 + 安全监控 + 配置 */
export function SystemPanel({ search, security, config }: SystemPanelProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [alerts, setAlerts] = useState<SecurityAlert[]>(security.recent);
  const [scanned, setScanned] = useState(false);
  const [monitorOn, setMonitorOn] = useState(config.get("security").monitorEnabled);
  const [perf, setPerf] = useState({
    fps: 0,
    target: 0,
    logicHz: 0,
    pushes: 0,
    dpr: 1,
    calls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    changes: [] as typeof petStats.dprChanges,
  });
  const dirHandleRef = useRef<FileSystemDirectoryHandle | null>(null);

  useEffect(() => {
    const unsub = config.subscribe((cfg) => setMonitorOn(cfg.security.monitorEnabled));
    return unsub;
  }, [config]);

  // 性能面板只在打开时轮询：桌面宠物常驻，后台定时器会白耗电
  useEffect(() => {
    if (!open) return;
    const sample = () => {
      const rates = petStatsRates();
      setPerf({
        fps: rates.fps,
        target: petStats.targetFps,
        logicHz: rates.logicHz,
        pushes: rates.pushesPerSec,
        dpr: petStats.dpr,
        calls: petStats.drawCalls,
        triangles: petStats.triangles,
        geometries: petStats.geometries,
        textures: petStats.textures,
        changes: [...petStats.dprChanges],
      });
    };
    sample();
    const timer = window.setInterval(sample, 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  const handleScan = async () => {
    try {
      // 请求目录权限（浏览器 File System Access API）
      const handle = await (window as unknown as {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker?.();
      if (handle) {
        dirHandleRef.current = handle;
        await search.scanDirectory(handle);
        setScanned(true);
      }
    } catch {
      // 用户取消或浏览器不支持，仅提示
      setScanned(true);
    }
  };

  const handleSearch = (q: string) => {
    setQuery(q);
    setResults(q ? search.search(q) : []);
  };

  const toggleMonitor = () => {
    const next = !monitorOn;
    setMonitorOn(next);
    config.set({ security: { ...config.get("security"), monitorEnabled: next } });
    setAlerts(security.recent);
  };

  return (
    <>
      <button className="cb-btn" title="系统" onClick={() => setOpen(!open)}>
        🛠
      </button>

      {open && (
        <div className="sys-overlay" onClick={() => setOpen(false)}>
          <div className="sys-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sys-head">
              <span>{t("cmd.menu")} · 系统</span>
              <button className="close" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>

            {/* 本地搜索 */}
            <section className="sys-sec">
              <div className="sec-title">🔍 {t("sys.search")}</div>
              <div className="sec-row">
                <button className="cb-btn sec-btn" onClick={handleScan}>
                  {scanned ? t("sys.rescan") : t("sys.scan")}
                </button>
                {scanned && (
                  <input
                    className="sec-input"
                    placeholder={t("sys.searchPlaceholder")}
                    value={query}
                    onChange={(e) => handleSearch(e.target.value)}
                  />
                )}
              </div>
              {results.length > 0 && (
                <ul className="sys-list">
                  {results.map((r, i) => (
                    <li key={i}>
                      <span className="fname">{r.name}</span>
                      <span className="ftype">{r.type}</span>
                    </li>
                  ))}
                </ul>
              )}
              {scanned && query && results.length === 0 && (
                <div className="sec-empty">{t("sys.notFound")}</div>
              )}
            </section>

            {/* 安全监控 */}
            <section className="sys-sec">
              <div className="sec-title">
                🛡 {t("sys.security")}
                <button className="cb-btn sec-toggle" onClick={toggleMonitor}>
                  {monitorOn ? "ON" : "OFF"}
                </button>
              </div>
              {alerts.length > 0 ? (
                <ul className="sys-list">
                  {alerts.slice(0, 5).map((a) => (
                    <li key={a.id} className={`alert-${a.level}`}>
                      <span className="fname">[{a.source}]</span> {a.message}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="sec-empty">{t("sys.noAlert")}</div>
              )}
            </section>

            {/* 性能（PR-4） */}
            <section className="sys-sec">
              <div className="sec-title">
                ⚡ {t("sys.performance")}
                <button
                  className="cb-btn sec-toggle"
                  onClick={() => {
                    resetPetStats();
                    setPerf((p) => ({ ...p, fps: 0, logicHz: 0, pushes: 0 }));
                  }}
                >
                  {t("sys.resample")}
                </button>
              </div>
              <div className="perf-grid">
                <span>{t("sys.fps")}</span>
                <b>{perf.fps.toFixed(1)}</b>
                <span>{t("sys.targetFps")}</span>
                <b>{perf.target}</b>
                <span>{t("sys.logicHz")}</span>
                <b>{perf.logicHz.toFixed(1)}</b>
                <span>{t("sys.statePushes")}</span>
                <b>{perf.pushes.toFixed(1)}/s</b>
                <span>{t("sys.dpr")}</span>
                <b>{perf.dpr.toFixed(2)}</b>
                <span>{t("sys.drawCalls")}</span>
                <b>{perf.calls}</b>
                <span>{t("sys.triangles")}</span>
                <b>{perf.triangles}</b>
                <span>{t("sys.gpuMemory")}</span>
                <b>
                  {perf.geometries} / {perf.textures}
                </b>
              </div>
              {perf.changes.length > 0 && (
                <div className="sec-empty">
                  {t("sys.dprChanges")}: {perf.changes.slice(-3).map((c) => `${c.from.toFixed(1)}→${c.to.toFixed(1)}`).join(", ")}
                </div>
              )}
            </section>

            {/* 配置 */}
            <section className="sys-sec">
              <div className="sec-title">⚙ {t("sys.config")}</div>
              <div className="sec-row">
                <button className="cb-btn sec-btn" onClick={() => config.reset()}>
                  {t("sys.reset")}
                </button>
                <button
                  className="cb-btn sec-btn"
                  onClick={() => navigator.clipboard.writeText(config.export())}
                >
                  {t("sys.export")}
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
