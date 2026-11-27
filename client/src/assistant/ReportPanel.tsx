/**
 * 使用报告面板（PRD 4.5）。
 *
 * 三块内容：
 * 1. 概览卡：活跃时长、专注块、切换次数等真实数字 + 三个维度评分环；
 * 2. 图表：应用排行条、24 小时分布、每日趋势——全部内联 SVG，
 *    不引图表库（一个月度报告不值得为它加 300KB 依赖，而且 SVG 能跟随主题色）；
 * 3. 结论与建议：每条建议都对应一个能点的动作。
 *
 * 数据全部来自本机采样，面板不发任何网络请求。
 */

import { useEffect, useMemo, useState } from "react";
import { usePetStore } from "../store/petStore";
import * as api from "./api";
import { tAssistant } from "./i18n";
import { useAssistantStore } from "./assistantStore";
import type {
  DayBucket,
  HourBucket,
  ReportDetail,
  ReportKind,
  ReportSuggestion,
  ReportSummary,
} from "./types";
import "./assistant.css";

const KINDS: readonly ReportKind[] = ["daily", "weekly", "monthly"];

/** 环形评分的半径与周长（viewBox 100×100）。 */
const RING_R = 34;
const RING_C = 2 * Math.PI * RING_R;

export default function ReportPanel() {
  const lang = usePetStore((s) => s.lang);
  const store = useAssistantStore();
  const t = (key: string, vars?: Record<string, string | number>) =>
    tAssistant(lang, key, vars);

  const [kind, setKind] = useState<ReportKind>("weekly");
  const [report, setReport] = useState<ReportDetail | null>(null);
  const [history, setHistory] = useState<ReportSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const desktop = useMemo(() => api.isTauriAvailable(), []);

  // 打开面板时拉一次历史，避免每次切 tab 都请求。
  useEffect(() => {
    if (!store.reportOpen || !desktop) return;
    void (async () => {
      try {
        setHistory(await api.listReports());
      } catch {
        // 历史拉不到不影响生成新报告
      }
    })();
  }, [store.reportOpen, desktop]);

  if (!store.reportOpen) return null;

  const generate = async (target: ReportKind = kind) => {
    if (!desktop) return;
    setLoading(true);
    setError(null);
    setNote(null);
    try {
      const detail = await api.generateReport(target);
      setReport(detail);
      setKind(target);
      setHistory(await api.listReports());
    } catch (err) {
      const code = api.isAssistError(err) ? err.code : "ASSIST_INTERNAL";
      setError(t(`error.${code}`));
    } finally {
      setLoading(false);
    }
  };

  const loadHistory = async (id: string) => {
    if (!desktop) return;
    setLoading(true);
    setError(null);
    try {
      const detail = await api.getReport(id);
      if (detail) {
        setReport(detail);
        setKind(detail.kind);
      }
    } catch (err) {
      const code = api.isAssistError(err) ? err.code : "ASSIST_INTERNAL";
      setError(t(`error.${code}`));
    } finally {
      setLoading(false);
    }
  };

  const doExport = async () => {
    if (!report || !desktop) return;
    try {
      const res = await api.exportReport(report.id);
      const name = res.path.split(/[\\/]/).pop() ?? res.path;
      setNote(t("report.exported", { name }));
    } catch (err) {
      const code = api.isAssistError(err) ? err.code : "ASSIST_INTERNAL";
      setError(t(`error.${code}`));
    }
  };

  const onSuggestion = async (s: ReportSuggestion) => {
    // 只有「打开应用」在 M1 能真正执行；其余跳转到对应面板，不假装做成。
    if (s.action === "open_app" && s.target) {
      await store.loadRecommendations({ installed: [s.target] });
      store.closeReport();
      return;
    }
    setNote(t(`report.action.${s.action}`));
  };

  return (
    <div className="pet-overlay" onClick={() => store.closeReport()} role="presentation">
      <div
        className="pet-panel report-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("report.title")}
      >
        <header className="report-head">
          <div>
            <h2>{t("report.title")}</h2>
            <p className="assist-hint">{t("report.subtitle")}</p>
          </div>
          <button
            className="cb-btn"
            onClick={() => store.closeReport()}
            aria-label={t("panel.close")}
          >
            ×
          </button>
        </header>

        <nav className="report-tabs" role="tablist">
          {KINDS.map((k) => (
            <button
              key={k}
              role="tab"
              aria-selected={kind === k}
              className={`report-tab${kind === k ? " is-on" : ""}`}
              onClick={() => {
                setKind(k);
                void generate(k);
              }}
            >
              {t(`report.tab.${k}`)}
            </button>
          ))}
          <span className="report-tabs__spacer" />
          <button className="cb-btn" onClick={() => void generate()} disabled={loading}>
            {loading
              ? t("report.loading")
              : report
                ? t("report.regenerate")
                : t("report.generate")}
          </button>
        </nav>

        {!desktop && <p className="assist-warn">{t("panel.need_desktop")}</p>}
        {error && <p className="assist-error">{error}</p>}
        {note && <p className="assist-hint">{note}</p>}

        <div className="report-body">
          {loading && !report && <p className="assist-hint">{t("report.loading")}</p>}

          {!report && !loading && (
            <div className="report-empty">
              <p>{t("report.empty")}</p>
              <p className="assist-hint">{t("report.empty_hint")}</p>
            </div>
          )}

          {report && (
            <>
              <p className="report-summary">
                {t(`report.headline.${report.headline.id}`, varsOf(report.headline.data))}
              </p>
              <PeriodBar report={report} t={t} />
              <ScoreRow report={report} t={t} />
              <MetricGrid report={report} t={t} />

              {report.apps.length > 0 && (
                <section className="report-card">
                  <h3>{t("report.section.apps")}</h3>
                  <AppBars apps={report.apps} />
                </section>
              )}

              <section className="report-card">
                <h3>{t("report.section.hours")}</h3>
                <HourChart hours={report.hours} max={maxHour(report.hours)} />
              </section>

              {report.days.length > 1 && (
                <section className="report-card">
                  <h3>{t("report.section.days")}</h3>
                  <DayChart days={report.days} max={maxDay(report.days)} />
                </section>
              )}

              {report.insights.length > 0 && (
                <section className="report-card">
                  <h3>{t("report.section.insights")}</h3>
                  <ul className="report-insights">
                    {report.insights.map((insight) => (
                      <li key={insight.id} className={`report-insight is-${insight.severity}`}>
                        <span className="report-insight__dot" aria-hidden="true" />
                        <span>{t(`report.insight.${insight.id}`, varsOf(insight.data))}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {report.suggestions.length > 0 && (
                <section className="report-card">
                  <h3>{t("report.section.suggestions")}</h3>
                  <ul className="report-suggestions">
                    {report.suggestions.map((s) => (
                      <li key={s.id} className="report-suggestion">
                        <div>
                          <p>{t(`report.suggest.${s.id}`, { target: s.target ?? "" })}</p>
                          {s.impact_minutes !== null && s.impact_minutes > 0 && (
                            <span className="report-impact">
                              ≈ {s.impact_minutes} {t("report.unit.min")}
                            </span>
                          )}
                        </div>
                        <button className="cb-btn" onClick={() => void onSuggestion(s)}>
                          {t(`report.action.${s.action}`)}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {report.limitations.length > 0 && (
                <ul className="report-limits">
                  {report.limitations.map((code) => (
                    <li key={code}>{t(`report.limit.${code}`)}</li>
                  ))}
                </ul>
              )}

              <div className="report-actions">
                <button className="cb-btn" onClick={() => void doExport()}>
                  {t("report.export")}
                </button>
              </div>
            </>
          )}

          {history.length > 0 && (
            <section className="report-card">
              <h3>{t("report.history")}</h3>
              <ul className="report-history">
                {history.map((row) => (
                  <li key={row.id}>
                    <button className="report-history__item" onClick={() => void loadHistory(row.id)}>
                      <span className={`report-history__kind is-${row.kind}`}>
                        {t(`report.tab.${row.kind}`)}
                      </span>
                      <span>{row.period_end}</span>
                      <span className="assist-hint">
                        {row.active_minutes} {t("report.unit.min")}
                      </span>
                    </button>
                    <button
                      className="cb-btn report-history__del"
                      onClick={async () => {
                        await api.deleteReport(row.id);
                        setHistory(await api.listReports());
                      }}
                    >
                      {t("report.delete")}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

type TFunc = (key: string, vars?: Record<string, string | number>) => string;

/** 把洞察里的数字转成 i18n 变量（只保留标量）。 */
function varsOf(data: Record<string, unknown>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === "number" || typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

/** 周期条：覆盖天数 + 与上一周期的对比。 */
function PeriodBar({ report, t }: { report: ReportDetail; t: TFunc }) {
  const trend = report.comparison.active_minutes;
  const delta = trend.delta_pct;
  const trendText =
    delta === null
      ? t("report.delta.flat")
      : delta >= 0
        ? t("report.delta.up", { pct: Math.abs(delta) })
        : t("report.delta.down", { pct: delta });
  return (
    <div className="report-period">
      <strong>{report.period.label}</strong>
      <span className="assist-hint">
        {t("report.days_covered", { days: report.period.days, active: report.active_days })}
      </span>
      <span className={`report-trend${delta !== null && delta < 0 ? " is-down" : ""}`}>
        {trendText}
      </span>
    </div>
  );
}

/** 三个维度评分环。 */
function ScoreRow({ report, t }: { report: ReportDetail; t: TFunc }) {
  const items = [
    { key: "focus", value: report.scores.focus },
    { key: "rhythm", value: report.scores.rhythm },
    { key: "rest", value: report.scores.rest },
  ];
  return (
    <div className="report-scores">
      {items.map((item) => (
        <div key={item.key} className="report-score">
          <svg viewBox="0 0 100 100" role="img" aria-label={`${item.key} ${item.value}`}>
            <circle cx="50" cy="50" r={RING_R} className="report-ring__bg" />
            <circle
              cx="50"
              cy="50"
              r={RING_R}
              className={`report-ring__fg is-${item.key}`}
              strokeDasharray={`${(item.value / 100) * RING_C} ${RING_C}`}
            />
            <text x="50" y="55" className="report-ring__text">
              {item.value}
            </text>
          </svg>
          <span>{t(`report.score.${item.key}`)}</span>
        </div>
      ))}
    </div>
  );
}

/** 数字网格。 */
function MetricGrid({ report, t }: { report: ReportDetail; t: TFunc }) {
  const x = report.totals;
  const cells = [
    { label: t("report.metric.active"), value: x.active_minutes, unit: t("report.unit.min") },
    { label: t("report.metric.idle"), value: x.idle_minutes, unit: t("report.unit.min") },
    { label: t("report.metric.avg"), value: x.avg_daily_minutes, unit: t("report.unit.min") },
    {
      label: t("report.metric.deep"),
      value: x.deep_work_blocks,
      unit: t("report.unit.count"),
    },
    {
      label: t("report.metric.longest"),
      value: x.longest_focus_minutes,
      unit: t("report.unit.min"),
    },
    {
      label: t("report.metric.switches"),
      value: x.switches_per_hour,
      unit: t("report.unit.times"),
    },
    { label: t("report.metric.apps"), value: x.distinct_apps, unit: "" },
    {
      label: t("report.metric.late"),
      value: x.late_night_minutes,
      unit: t("report.unit.min"),
    },
  ];
  return (
    <div className="report-metrics">
      {cells.map((cell) => (
        <div key={cell.label} className="report-metric">
          <span className="report-metric__label">{cell.label}</span>
          <span className="report-metric__value">
            {cell.value}
            {cell.unit ? <em>{cell.unit}</em> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

/** 应用排行：横向条 + 时长。 */
function AppBars({ apps }: { apps: ReportDetail["apps"] }) {
  const max = Math.max(...apps.map((a) => a.minutes), 1);
  return (
    <ul className="report-apps">
      {apps.map((app) => (
        <li key={app.app}>
          <span className="report-apps__name" title={app.app}>
            {app.app}
          </span>
          <span className="report-apps__track">
            <span
              className="report-apps__fill"
              style={{ width: `${Math.max((app.minutes / max) * 100, 2)}%` }}
            />
          </span>
          <span className="report-apps__value">{app.minutes}</span>
        </li>
      ))}
    </ul>
  );
}

/** 24 小时分布：柱状，夜间时段标色。 */
function HourChart({ hours, max }: { hours: HourBucket[]; max: number }) {
  const width = 320;
  const height = 96;
  const barWidth = width / hours.length;
  return (
    <svg
      className="report-chart"
      viewBox={`0 0 ${width} ${height + 16}`}
      role="img"
      aria-label="hourly"
      preserveAspectRatio="none"
    >
      {hours.map((h, i) => {
        const barHeight = max === 0 ? 0 : (h.active_minutes / max) * height;
        const late = h.hour >= 23 || h.hour < 6;
        return (
          <g key={h.hour}>
            <rect
              x={i * barWidth + 1}
              y={height - barHeight}
              width={Math.max(barWidth - 2, 1)}
              height={Math.max(barHeight, h.active_minutes > 0 ? 2 : 0)}
              className={late ? "report-bar is-late" : "report-bar"}
              rx="2"
            />
            {h.hour % 6 === 0 && (
              <text x={i * barWidth + barWidth / 2} y={height + 12} className="report-axis">
                {h.hour}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** 每日趋势：折线 + 点。 */
function DayChart({ days, max }: { days: DayBucket[]; max: number }) {
  const width = 320;
  const height = 88;
  const step = days.length > 1 ? width / (days.length - 1) : width;
  const points = days.map((d, i) => {
    const x = i * step;
    const y = max === 0 ? height : height - (d.active_minutes / max) * height;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg
      className="report-chart"
      viewBox={`0 0 ${width} ${height + 16}`}
      role="img"
      aria-label="daily"
      preserveAspectRatio="none"
    >
      <polyline className="report-line" points={points.join(" ")} />
      {days.map((d, i) => {
        const x = i * step;
        const y = max === 0 ? height : height - (d.active_minutes / max) * height;
        return <circle key={d.date} cx={x} cy={y} r={d.active_minutes > 0 ? 2.4 : 1.4} className="report-point" />;
      })}
      {days.map((d, i) => {
        if (days.length > 8 && i % 5 !== 0 && i !== days.length - 1) return null;
        return (
          <text key={`${d.date}-label`} x={i * step} y={height + 12} className="report-axis">
            {d.date.slice(5)}
          </text>
        );
      })}
    </svg>
  );
}

function maxHour(hours: HourBucket[]): number {
  return Math.max(...hours.map((h) => h.active_minutes), 1);
}

function maxDay(days: DayBucket[]): number {
  return Math.max(...days.map((d) => d.active_minutes), 1);
}
