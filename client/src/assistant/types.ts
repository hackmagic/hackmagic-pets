/**
 * 与 Rust 侧 DTO 一一对应的类型。
 *
 * 约定：Rust 返回 snake_case（这是前后端契约，见 PRD 8.1），入参用 camelCase，
 * 由 Tauri 自动转换。这里不做字段重命名，避免两套命名互相污染。
 */

/** 统一错误码（PRD 8.4，含 M0 新增两条）。 */
export type AssistCode =
  | "ASSIST_CONSENT_MISSING"
  | "ASSIST_SOURCE_UNAVAILABLE"
  | "ASSIST_BROWSER_LOCKED"
  | "ASSIST_PERMISSION_DENIED"
  | "ASSIST_PROVIDER_UNCONFIGURED"
  | "ASSIST_PROVIDER_AUTH"
  | "ASSIST_RATE_LIMITED"
  | "ASSIST_SCHEMA_INVALID"
  | "ASSIST_BUDGET_EXCEEDED"
  | "ASSIST_QUOTA_EXCEEDED"
  | "ASSIST_AUTOMATION_CONFLICT"
  | "ASSIST_PATH_NOT_ALLOWED"
  | "ASSIST_UNSUPPORTED_PLATFORM"
  | "ASSIST_DELETE_INCOMPLETE"
  | "ASSIST_INVALID_ARGUMENT"
  | "ASSIST_INTERNAL"
  /** 前端自用：不在 Tauri 环境里，命令无法调用 */
  | "ASSIST_BRIDGE_UNAVAILABLE";

export interface AssistErrorShape {
  code: AssistCode;
  message: string;
  hint?: string;
}

export type SourceKind = "installed_software" | "browser" | "activity" | "recent_files";

export type SourceStatus =
  | "ok"
  | "partial"
  | "permission_denied"
  | "locked"
  | "unsupported"
  | "error";

export interface Window {
  start: string;
  end: string;
}

export interface CollectorStats {
  count: number;
  duration_ms: number;
}

export interface CollectorError {
  code: string;
  message: string;
}

export interface CollectorResult<T> {
  source: SourceKind;
  status: SourceStatus;
  collected_at: string;
  window: Window | null;
  items: T[];
  stats: CollectorStats;
  limitations: string[];
  error: CollectorError | null;
}

export type InstallScope = "machine" | "user" | "unknown";
export type SoftwareKind = "app" | "runtime" | "driver";

export interface SoftwareItem {
  name: string;
  version: string | null;
  publisher: string | null;
  installed_at: string | null;
  scope: InstallScope;
  kind: SoftwareKind;
}

export interface DomainStat {
  domain: string;
  visits: number;
  minutes_est: number;
  first_seen: string;
  last_seen: string;
}

export interface DomainCount {
  domain: string;
  count: number;
}

export interface HistoryAggregate {
  rows: number;
  domains: DomainStat[];
  hour_histogram: number[];
}

export interface BookmarkAggregate {
  count: number;
  top_domains: DomainCount[];
}

export interface BrowserProfile {
  id: string;
  profile: string;
  status: SourceStatus;
  window_days: number;
  history: HistoryAggregate | null;
  bookmarks: BookmarkAggregate | null;
  limitations: string[];
}

export interface BrowserCollection {
  source: SourceKind;
  collected_at: string;
  window: Window | null;
  browsers: BrowserProfile[];
  limitations: string[];
}

export interface AppUsage {
  app: string;
  minutes: number;
  sessions: number;
}

export interface ActivityBucket {
  bucket_start: string;
  active_minutes: number;
  idle_minutes: number;
  switches: number;
  top_apps: AppUsage[];
}

export interface ExtensionCount {
  ext: string;
  count: number;
}

export interface RecentFileStats {
  total_files: number;
  total_dirs: number;
  ext_counts: ExtensionCount[];
}

export type ProfileMode = "focus" | "balanced" | "play";
export type Role = "student" | "worker" | "freelancer";
export type Stage = "primary" | "middle" | "high" | "college";

/** 用途标签，与 Rust 的 PURPOSE_TAGS 一致。 */
export const PURPOSE_TAGS = ["study", "work", "life", "entertainment"] as const;
export type PurposeTag = (typeof PURPOSE_TAGS)[number];

export interface Profile {
  mode: ProfileMode;
  role: Role | null;
  stage: Stage | null;
  role_detail: string | null;
  purposes: string[];
  interests: string[];
  locale: string;
  timezone: string;
  version: number;
  updated_at: string;
}

/** 授权用途（Rust 侧 Purpose 枚举）。 */
export const CONSENT_PURPOSES = ["software", "browser", "activity", "recent_files"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export interface ConsentGrant {
  id: string;
  purpose: ConsentPurpose;
  scope: unknown;
  notice_version: number;
  granted_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface ConsentList {
  notice_version: number;
  active: ConsentPurpose[];
  consents: ConsentGrant[];
}

export interface PurgeReport {
  /** 每张表删除的行数 */
  counts: Record<string, number>;
  /** 是否保留了一条匿名审计记录 */
  audit_kept: boolean;
}

export interface PathsInfo {
  data_dir: string;
  report_dir: string;
}

export interface PlatformInfo {
  os: string;
  version: string;
  arch: string;
  capabilities: Record<string, boolean>;
}

export interface SchedulerTask {
  os_task_id: string;
  automation_id: string;
  cron: string;
  next_run?: string;
}

export interface SecretStatus {
  configured: boolean;
}

export interface OkResponse {
  ok: boolean;
}

export interface ExportResult {
  path: string;
}

/** 目录条目类别。 */
export type CatalogKind = "software" | "resource" | "course" | "template";

/** 内置精选目录信息。 */
export interface CatalogInfo {
  version: string;
  updated_at: string;
  count: number;
  source: string;
}

/** 推荐条目（Rust 侧 `Recommendation` 的镜像）。 */
export interface Recommendation {
  id: string;
  catalog_id: string;
  kind: CatalogKind;
  title: string;
  url: string;
  reason: string;
  score: number;
  evidence: {
    license?: string;
    price_note?: string | null;
    platforms?: string[];
    level?: string | null;
    tags?: string[];
    role_match?: boolean;
    match_state?: string;
    risk?: boolean;
  };
  match_state: string;
  status: string;
  created_at: string;
}

/** 推荐结果。 */
export interface RecommendResponse {
  items: Recommendation[];
  catalog_version: string;
  generated_at: string;
  limitations: string[];
}

/** 推荐请求。 */
export interface RecommendRequest {
  limit?: number;
  installed?: string[];
  bookmarkedDomains?: string[];
}

/** 推荐动作状态。 */
export type RecommendAction = "accepted" | "dismissed" | "installed";

/** 报告类型。 */
export type ReportKind = "daily" | "weekly" | "monthly";

/** 报告周期。 */
export interface ReportPeriod {
  start: string;
  end: string;
  days: number;
  label: string;
}

/** 总量指标。 */
export interface ReportTotals {
  active_minutes: number;
  idle_minutes: number;
  avg_daily_minutes: number;
  deep_work_blocks: number;
  longest_focus_minutes: number;
  switches: number;
  switches_per_hour: number;
  late_night_minutes: number;
  distinct_apps: number;
}

/** 三维评分。 */
export interface ReportScores {
  focus: number;
  rhythm: number;
  rest: number;
}

export interface AppShare {
  app: string;
  minutes: number;
  share: number;
  switches: number;
}

export interface DayBucket {
  date: string;
  active_minutes: number;
  idle_minutes: number;
  switches: number;
  top_app: string | null;
}

export interface HourBucket {
  hour: number;
  active_minutes: number;
}

export interface Trend {
  current: number;
  previous: number;
  delta_pct: number | null;
}

export interface ReportComparison {
  active_minutes: Trend;
  deep_work_blocks: Trend;
  switches_per_hour: Trend;
}

export interface ReportInsight {
  id: string;
  severity: "info" | "good" | "warn" | string;
  data: Record<string, unknown>;
}

export type SuggestAction = "read" | "create_automation" | "open_app" | "start_focus";

export interface ReportSuggestion {
  id: string;
  action: SuggestAction;
  target: string | null;
  impact_minutes: number | null;
}

/** 完整报告。 */
export interface Report {
  id: string;
  kind: ReportKind;
  period: ReportPeriod;
  generated_at: string;
  profile_version: number;
  active_days: number;
  totals: ReportTotals;
  scores: ReportScores;
  headline: { id: string; data: Record<string, unknown> };
  apps: AppShare[];
  hours: HourBucket[];
  days: DayBucket[];
  comparison: ReportComparison;
  insights: ReportInsight[];
  suggestions: ReportSuggestion[];
  limitations: string[];
}

/** 报告详情（结构化 + Markdown）。 */
export interface ReportDetail extends Report {
  content_md: string;
}

/** 报告列表项。 */
export interface ReportSummary {
  id: string;
  kind: ReportKind;
  period_start: string;
  period_end: string;
  created_at: string;
  active_minutes: number;
  active_days: number;
}
