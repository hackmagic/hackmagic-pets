/**
 * Tauri 命令封装。
 *
 * 只在桌面客户端可用：浏览器预览时统一抛 `ASSIST_BRIDGE_UNAVAILABLE`，
 * 让界面可以显示「需要桌面客户端」而不是静默失败。
 */

import { invoke } from "@tauri-apps/api/core";
import type {
  ActivityBucket,
  AssistCode,
  CatalogInfo,
  AssistErrorShape,
  BrowserCollection,
  CollectorResult,
  ConsentList,
  ConsentPurpose,
  ExportResult,
  OkResponse,
  PathsInfo,
  RecommendAction,
  RecommendRequest,
  RecommendResponse,
  ReportDetail,
  ReportKind,
  ReportSummary,
  PlatformInfo,
  Profile,
  PurgeReport,
  RecentFileStats,
  SchedulerTask,
  SecretStatus,
  SoftwareItem,
} from "./types";

/** 是否运行在 Tauri 容器内。 */
export function isTauriAvailable(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 统一错误：界面按 code 分支，message 只用于日志。 */
export class AssistError extends Error {
  readonly code: AssistCode;
  readonly hint?: string;

  constructor(shape: AssistErrorShape) {
    super(shape.message);
    this.name = "AssistError";
    this.code = shape.code;
    this.hint = shape.hint;
  }
}

function toAssistError(raw: unknown): AssistError {
  if (raw && typeof raw === "object") {
    const shape = raw as Partial<AssistErrorShape>;
    if (typeof shape.code === "string" && typeof shape.message === "string") {
      return new AssistError({
        code: shape.code as AssistCode,
        message: shape.message,
        hint: shape.hint,
      });
    }
  }
  if (typeof raw === "string") {
    return new AssistError({ code: "ASSIST_INTERNAL", message: raw });
  }
  return new AssistError({ code: "ASSIST_INTERNAL", message: "未知错误" });
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriAvailable()) {
    throw new AssistError({
      code: "ASSIST_BRIDGE_UNAVAILABLE",
      message: "该功能需要在桌面客户端中使用",
    });
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw toAssistError(err);
  }
}

/** 判断是否为本模块抛出的错误。 */
export function isAssistError(err: unknown): err is AssistError {
  return err instanceof AssistError;
}

// ------------------------------------------------------------ 采集

export function collectSoftware(): Promise<CollectorResult<SoftwareItem>> {
  return call("assistant_collect_software");
}

export function collectBrowsers(options?: {
  windowDays?: number;
  includeHistory?: boolean;
  includeBookmarks?: boolean;
}): Promise<BrowserCollection> {
  return call("assistant_collect_browsers", {
    windowDays: options?.windowDays,
    includeHistory: options?.includeHistory,
    includeBookmarks: options?.includeBookmarks,
  });
}

export function collectActivity(window?: {
  start: string;
  end: string;
}): Promise<CollectorResult<ActivityBucket>> {
  return call("assistant_collect_activity", {
    start: window?.start,
    end: window?.end,
  });
}

export function collectRecentFiles(
  windowDays?: number,
): Promise<CollectorResult<RecentFileStats>> {
  return call("assistant_collect_recent_files", { windowDays });
}

// ------------------------------------------------------------ 授权与档案

export function grantConsent(
  purpose: ConsentPurpose,
  scope?: Record<string, unknown>,
): Promise<unknown> {
  return call("assistant_consent_grant", { purpose, scope });
}

export function revokeConsent(purpose: ConsentPurpose): Promise<OkResponse> {
  return call("assistant_consent_revoke", { purpose });
}

export function listConsents(): Promise<ConsentList> {
  return call("assistant_consent_list");
}

export function getProfile(): Promise<Profile | null> {
  return call("assistant_profile_get");
}

export function saveProfile(profile: Profile): Promise<Profile> {
  return call("assistant_profile_save", { profile });
}

// ------------------------------------------------------------ 设置

export function getSettings(): Promise<Record<string, unknown>> {
  return call("assistant_settings_get");
}

export function setSetting(key: string, value: unknown): Promise<OkResponse> {
  return call("assistant_settings_set", { key, value });
}

export function purgeAll(): Promise<PurgeReport> {
  return call("assistant_purge_all");
}

// ------------------------------------------------------------ 密钥

/** 密钥标识规则与 Rust 侧一致：小写字母开头，仅小写字母/数字/`. _ -`。 */
export async function catalogInfo(): Promise<CatalogInfo> {
  return call<CatalogInfo>("assistant_catalog_info", {});
}

export async function recommend(request: RecommendRequest = {}): Promise<RecommendResponse> {
  return call<RecommendResponse>("assistant_recommend", { request });
}

export async function recommendAct(id: string, status: RecommendAction): Promise<OkResponse> {
  return call<OkResponse>("assistant_recommend_act", { id, status });
}

// ------------------------------------------------------------ 桌面宠物窗

export interface PetWindowInfo {
  visible: boolean;
  always_on_top: boolean;
  click_through: boolean;
  scale: number;
  x: number | null;
  y: number | null;
  transparent_supported: boolean;
}

export function petWindowInfo(): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_info", {});
}

export function petWindowSetVisible(visible: boolean): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_set_visible", { visible });
}

export function petWindowSetAlwaysOnTop(enabled: boolean): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_set_always_on_top", { enabled });
}

export function petWindowSetClickThrough(enabled: boolean): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_set_click_through", { enabled });
}

export function petWindowSetScale(scale: number): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_set_scale", { scale });
}

export function petWindowStartDrag(): Promise<void> {
  return call<void>("pet_window_start_drag", {});
}

export function petWindowResetPosition(): Promise<PetWindowInfo> {
  return call<PetWindowInfo>("pet_window_reset_position", {});
}

/**
 * 让控制台窗显示并置前。
 *
 * 桌面宠物窗没有标题栏，右键"打开控制台"只能靠这条命令：
 * 光靠 petWindowResetPosition 是把宠物窗挪回来，不是显示控制台。
 */
export function petWindowShowConsole(): Promise<void> {
  return call<void>("pet_window_show_console", {});
}

// ------------------------------------------------------------ 使用报告

export async function generateReport(
  kind: ReportKind,
  endDate?: string,
): Promise<ReportDetail> {
  return call<ReportDetail>("assistant_report_generate", { kind, endDate });
}

export async function listReports(): Promise<ReportSummary[]> {
  return call<ReportSummary[]>("assistant_report_list", {});
}

export async function getReport(id: string): Promise<ReportDetail | null> {
  return call<ReportDetail | null>("assistant_report_get", { id });
}

export async function deleteReport(id: string): Promise<OkResponse> {
  return call<OkResponse>("assistant_report_delete", { id });
}

export async function exportReport(id: string): Promise<ExportResult> {
  return call<ExportResult>("assistant_report_export", { id });
}

export function secretIdForProvider(providerId: string): string {
  const normalized = providerId.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  if (!normalized || !/^[a-z]/.test(normalized)) {
    throw new AssistError({
      code: "ASSIST_INVALID_ARGUMENT",
      message: "providerId 必须以小写字母开头",
    });
  }
  return `provider.${normalized}.api_key`;
}

export function setSecret(id: string, value: string): Promise<OkResponse> {
  return call("assistant_secret_set", { id, value });
}

export function secretStatus(id: string): Promise<SecretStatus> {
  return call("assistant_secret_status", { id });
}

export function deleteSecret(id: string): Promise<OkResponse> {
  return call("assistant_secret_delete", { id });
}

// ------------------------------------------------------------ 计划任务

export function upsertScheduler(req: {
  automationId: string;
  cron: string;
  timezone: string;
  argv: string[];
}): Promise<SchedulerTask> {
  return call("assistant_scheduler_upsert", req);
}

export function removeScheduler(osTaskId: string): Promise<OkResponse> {
  return call("assistant_scheduler_remove", { osTaskId });
}

export function listScheduler(): Promise<{ tasks: SchedulerTask[] }> {
  return call("assistant_scheduler_list");
}

// ------------------------------------------------------------ 路径 / 导出 / 打开

export function pathsInfo(): Promise<PathsInfo> {
  return call("assistant_paths_info");
}

export function exportFile(
  suggestedName: string,
  content: string,
  mime = "text/markdown",
): Promise<ExportResult> {
  return call("assistant_export_file", { suggestedName, content, mime });
}

export function openUrl(url: string): Promise<OkResponse> {
  return call("assistant_open_url", { url });
}

export function openPath(path: string): Promise<OkResponse> {
  return call("assistant_open_path", { path });
}

export function platformInfo(): Promise<PlatformInfo> {
  return call("assistant_platform_info");
}
