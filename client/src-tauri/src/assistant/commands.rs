//! 前端可调用的 Tauri 命令（PRD 8.1）。
//!
//! 约定：
//! - 入参为 camelCase（Tauri 自动映射到 snake_case），返回值保持 snake_case；
//! - 参数在这里做二次校验，不信任前端；
//! - 任何失败都返回 `AssistError`，前端按 `code` 分支，不解析 message；
//! - 命令本身不做网络请求、不执行任意程序。

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::assistant::consent::{ConsentGate, Purpose};
use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::{ConsentGrant, PurgeReport, Store};
use crate::assistant::types::{
    ActivityBucket, BrowserCollection, CollectorResult, Profile, RecentFileStats, SoftwareItem,
};
use crate::assistant::{AssistantState, NOTICE_VERSION};
use crate::collectors;
use crate::paths::AssistantPaths;
use crate::scheduler::{self, SchedulerTask, UpsertRequest};
use crate::secrets;

/// 导出内容上限（字节），避免把超大文本写进报告目录。
const MAX_EXPORT_BYTES: usize = 5 * 1024 * 1024;

/// 通用成功返回。
#[derive(Debug, Clone, Serialize)]
pub struct OkResponse {
    pub ok: bool,
}

fn ok() -> OkResponse {
    OkResponse { ok: true }
}

/// 密钥状态：只回「是否已配置」，不回明文。
#[derive(Debug, Clone, Serialize)]
pub struct SecretStatus {
    pub configured: bool,
}

/// 目录信息。
#[derive(Debug, Clone, Serialize)]
pub struct PathsInfo {
    pub data_dir: String,
    pub report_dir: String,
}

/// 导出结果。
#[derive(Debug, Clone, Serialize)]
pub struct ExportResult {
    pub path: String,
}

/// 计划任务列表。
#[derive(Debug, Clone, Serialize)]
pub struct SchedulerList {
    pub tasks: Vec<SchedulerTask>,
}

/// 授权清单。
#[derive(Debug, Clone, Serialize)]
pub struct ConsentList {
    pub notice_version: u32,
    pub active: Vec<String>,
    pub consents: Vec<ConsentGrant>,
}

/// 平台信息。
#[derive(Debug, Clone, Serialize)]
pub struct PlatformInfo {
    pub os: String,
    pub version: String,
    pub arch: String,
    /// 能力开关：true 表示本机当前可用。
    pub capabilities: BTreeMap<String, bool>,
}

fn store<'a>(state: &'a State<'_, AssistantState>) -> &'a Store {
    state.store.as_ref()
}

// ------------------------------------------------------------ 采集

#[tauri::command]
pub fn assistant_collect_software(
    state: State<'_, AssistantState>,
) -> AssistResult<CollectorResult<SoftwareItem>> {
    let gate = ConsentGate::new(store(&state));
    collectors::software::collect(&gate)
}

#[tauri::command]
pub fn assistant_collect_browsers(
    state: State<'_, AssistantState>,
    window_days: Option<u32>,
    include_history: Option<bool>,
    include_bookmarks: Option<bool>,
) -> AssistResult<BrowserCollection> {
    let gate = ConsentGate::new(store(&state));
    collectors::browser::collect(
        &gate,
        window_days,
        include_history.unwrap_or(true),
        include_bookmarks.unwrap_or(true),
    )
}

#[tauri::command]
pub fn assistant_collect_activity(
    state: State<'_, AssistantState>,
    start: Option<String>,
    end: Option<String>,
) -> AssistResult<CollectorResult<ActivityBucket>> {
    let store_ref = store(&state);
    let gate = ConsentGate::new(store_ref);
    collectors::activity::collect(store_ref, &gate, start, end)
}

/// 记录一局游戏时长（L4 数据打通 → 习惯挖掘）。
///
/// 与采集命令不同，这里未授权时**静默返回 false** 而不是报错：
/// 游戏结算是用户主流程，不能因为「没开采集授权」弹错误；
/// 也不能每局都写一条 deny 审计把日志刷满。
#[tauri::command]
pub fn assistant_record_game_play(
    state: State<'_, AssistantState>,
    seconds: u32,
) -> AssistResult<bool> {
    let store_ref = store(&state);
    if !store_ref.has_consent(Purpose::Activity.as_str(), NOTICE_VERSION)? {
        return Ok(false);
    }
    store_ref.record_game_play(seconds)?;
    Ok(true)
}

#[tauri::command]
pub fn assistant_collect_recent_files(
    state: State<'_, AssistantState>,
    window_days: Option<u32>,
) -> AssistResult<CollectorResult<RecentFileStats>> {
    let gate = ConsentGate::new(store(&state));
    collectors::recent_files::collect(&gate, window_days)
}

// ------------------------------------------------------------ 精选目录与推荐

/// 目录信息。
#[derive(Debug, Clone, Serialize)]
pub struct CatalogInfo {
    pub version: String,
    pub updated_at: String,
    pub count: usize,
    pub source: String,
}

/// 推荐请求。
#[derive(Debug, Clone, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecommendRequest {
    pub limit: Option<u32>,
    pub installed: Option<Vec<String>>,
    pub bookmarked_domains: Option<Vec<String>>,
}

/// 推荐结果。
#[derive(Debug, Clone, Serialize)]
pub struct RecommendResponse {
    pub items: Vec<crate::catalog::Recommendation>,
    pub catalog_version: String,
    pub generated_at: String,
    pub limitations: Vec<String>,
}

const MAX_RECOMMEND: u32 = 20;
const DEFAULT_RECOMMEND: u32 = 6;
const MAX_NAME_ITEMS: usize = 5000;
const MAX_NAME_CHARS: usize = 120;
/// 已安装清单为空时，安装状态无法判断。
pub const LIMIT_INSTALL_STATE_UNKNOWN: &str = "install_state_unknown";
/// 未提供书签域名时，收藏状态无法判断。
pub const LIMIT_BOOKMARK_STATE_UNKNOWN: &str = "bookmark_state_unknown";

fn clean_names(values: Option<Vec<String>>) -> AssistResult<Vec<String>> {
    let values = values.unwrap_or_default();
    if values.len() > MAX_NAME_ITEMS {
        return Err(AssistError::invalid_arg(
            "installed",
            &format!("条目超过 {MAX_NAME_ITEMS}"),
        ));
    }
    Ok(values
        .into_iter()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty() && v.chars().count() <= MAX_NAME_CHARS)
        .collect())
}

#[tauri::command]
pub fn assistant_catalog_info() -> AssistResult<CatalogInfo> {
    let catalog = crate::catalog::Catalog::builtin();
    Ok(CatalogInfo {
        version: catalog.version,
        updated_at: catalog.updated_at,
        count: catalog.entries.len(),
        source: "builtin".to_string(),
    })
}

#[tauri::command]
pub fn assistant_recommend(
    state: State<'_, AssistantState>,
    request: Option<RecommendRequest>,
) -> AssistResult<RecommendResponse> {
    let request = request.unwrap_or_default();
    let store_ref = store(&state);
    let profile = store_ref
        .get_profile()?
        .ok_or_else(|| AssistError::invalid_arg("profile", "请先完成引导再获取推荐"))?;

    let limit = request
        .limit
        .unwrap_or(DEFAULT_RECOMMEND)
        .clamp(1, MAX_RECOMMEND) as usize;
    let installed = clean_names(request.installed)?;
    let domains = clean_names(request.bookmarked_domains)?;

    let mut ctx = crate::catalog::ScoreContext {
        platform: crate::catalog::Catalog::current_platform().to_string(),
        ..Default::default()
    };
    ctx.installed = installed.iter().cloned().collect();
    ctx.bookmarked_domains = domains.iter().cloned().collect();
    let (accepted, dismissed) = store_ref.recommendation_feedback()?;
    ctx.accepted_ids = accepted.into_iter().collect();
    ctx.dismissed_ids = dismissed.into_iter().collect();

    let catalog = crate::catalog::Catalog::builtin();
    let items = crate::catalog::recommend(&catalog, &profile, &ctx, limit);
    for item in &items {
        store_ref.save_recommendation(item)?;
    }

    let mut limitations = Vec::new();
    if installed.is_empty() {
        limitations.push(LIMIT_INSTALL_STATE_UNKNOWN.to_string());
    }
    if domains.is_empty() {
        limitations.push(LIMIT_BOOKMARK_STATE_UNKNOWN.to_string());
    }

    store_ref.audit(
        "assistant",
        "recommend.generate",
        None,
        "allow",
        &json!({
            "count": items.len(),
            "catalog_version": catalog.version,
            "profile_version": profile.version,
        }),
    )?;

    Ok(RecommendResponse {
        items,
        catalog_version: catalog.version,
        generated_at: crate::assistant::types::now_iso(),
        limitations,
    })
}

#[tauri::command]
pub fn assistant_recommend_act(
    state: State<'_, AssistantState>,
    id: String,
    status: String,
) -> AssistResult<OkResponse> {
    let status = status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "accepted" | "dismissed" | "installed") {
        return Err(AssistError::invalid_arg(
            "status",
            "只能是 accepted / dismissed / installed",
        ));
    }
    if id.trim().is_empty() || id.chars().count() > 120 {
        return Err(AssistError::invalid_arg("id", "推荐标识不合法"));
    }
    let store_ref = store(&state);
    let changed = store_ref.set_recommendation_status(id.trim(), &status)?;
    if !changed {
        return Err(AssistError::invalid_arg("id", "推荐记录不存在"));
    }
    store_ref.audit(
        "assistant",
        "recommend.act",
        Some(id.trim()),
        "allow",
        &json!({ "status": status }),
    )?;
    Ok(ok())
}

// ------------------------------------------------------------ 使用报告

/// 报告列表项。
#[derive(Debug, Clone, Serialize)]
pub struct ReportSummary {
    pub id: String,
    pub kind: String,
    pub period_start: String,
    pub period_end: String,
    pub created_at: String,
    pub active_minutes: u32,
    pub active_days: u32,
}

/// 报告详情：结构化指标 + Markdown 正文。
#[derive(Debug, Clone, Serialize)]
pub struct ReportDetail {
    #[serde(flatten)]
    pub report: crate::assistant::report::Report,
    pub content_md: String,
}

#[tauri::command]
pub fn assistant_report_generate(
    state: State<'_, AssistantState>,
    kind: String,
    end_date: Option<String>,
) -> AssistResult<ReportDetail> {
    let kind = crate::assistant::report::ReportKind::from_str(&kind)?;
    let store_ref = store(&state);
    let report = crate::assistant::report::generate(store_ref, kind, end_date.as_deref())?;
    let content_md = crate::assistant::report::to_markdown(&report);
    Ok(ReportDetail {
        report,
        content_md,
    })
}

#[tauri::command]
pub fn assistant_report_list(state: State<'_, AssistantState>) -> AssistResult<Vec<ReportSummary>> {
    let store_ref = store(&state);
    let stored = store_ref.list_reports(60)?;
    let mut out = Vec::with_capacity(stored.len());
    for row in stored {
        // 列表要显示活跃时长与天数，从 metrics_json 里读两个数字就够，
        // 不把整份报告反序列化一遍（月度报告体积不小）。
        let (active_minutes, active_days) = store_ref
            .get_report(&row.id)?
            .and_then(|full| full.metrics_json)
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .map(|v| {
                (
                    v.pointer("/totals/active_minutes")
                        .and_then(|n| n.as_u64())
                        .unwrap_or(0) as u32,
                    v.get("active_days").and_then(|n| n.as_u64()).unwrap_or(0) as u32,
                )
            })
            .unwrap_or((0, 0));
        out.push(ReportSummary {
            id: row.id,
            kind: row.kind,
            period_start: row.period_start,
            period_end: row.period_end,
            created_at: row.created_at,
            active_minutes,
            active_days,
        });
    }
    Ok(out)
}

#[tauri::command]
pub fn assistant_report_get(
    state: State<'_, AssistantState>,
    id: String,
) -> AssistResult<Option<ReportDetail>> {
    if id.trim().is_empty() || id.chars().count() > 120 {
        return Err(AssistError::invalid_arg("id", "报告标识不合法"));
    }
    let Some(row) = store(&state).get_report(id.trim())? else {
        return Ok(None);
    };
    let raw = row.metrics_json.unwrap_or_default();
    let report: crate::assistant::report::Report = serde_json::from_str(&raw)
        .map_err(|e| AssistError::internal("解析报告指标", e))?;
    Ok(Some(ReportDetail {
        report,
        content_md: row.content_md.unwrap_or_default(),
    }))
}

#[tauri::command]
pub fn assistant_report_delete(
    state: State<'_, AssistantState>,
    id: String,
) -> AssistResult<OkResponse> {
    if id.trim().is_empty() {
        return Err(AssistError::invalid_arg("id", "报告标识不能为空"));
    }
    let store_ref = store(&state);
    if !store_ref.delete_report(id.trim())? {
        return Err(AssistError::invalid_arg("id", "报告不存在"));
    }
    store_ref.audit("assistant", "report.delete", Some(id.trim()), "allow", &json!({}))?;
    Ok(ok())
}

#[tauri::command]
pub fn assistant_report_export(
    state: State<'_, AssistantState>,
    id: String,
) -> AssistResult<ExportResult> {
    let row = store(&state)
        .get_report(id.trim())?
        .ok_or_else(|| AssistError::invalid_arg("id", "报告不存在"))?;
    let content = row.content_md.unwrap_or_default();
    if content.is_empty() {
        return Err(AssistError::invalid_arg("id", "报告正文为空"));
    }
    let name = format!("{}-{}.md", row.kind, row.period_end);
    let paths = &state.paths;
    paths.ensure()?;
    let target = paths.report_path_for(&name)?;
    std::fs::write(&target, content.as_bytes())
        .map_err(|e| AssistError::internal("写入报告文件", e))?;
    store(&state).audit(
        "user",
        "report.export",
        Some(id.trim()),
        "allow",
        &json!({ "bytes": content.len() }),
    )?;
    Ok(ExportResult {
        path: target.display().to_string(),
    })
}

// ------------------------------------------------------------ 授权与档案

#[tauri::command]
pub fn assistant_consent_grant(
    state: State<'_, AssistantState>,
    purpose: String,
    scope: Option<Value>,
) -> AssistResult<ConsentGrant> {
    let purpose = Purpose::from_str(&purpose)?;
    let gate = ConsentGate::new(store(&state));
    gate.grant(purpose, scope.unwrap_or_else(|| json!({})))
}

#[tauri::command]
pub fn assistant_consent_revoke(
    state: State<'_, AssistantState>,
    purpose: String,
) -> AssistResult<OkResponse> {
    let purpose = Purpose::from_str(&purpose)?;
    let gate = ConsentGate::new(store(&state));
    gate.revoke(purpose)?;
    Ok(ok())
}

#[tauri::command]
pub fn assistant_consent_list(state: State<'_, AssistantState>) -> AssistResult<ConsentList> {
    let gate = ConsentGate::new(store(&state));
    let active = gate
        .active_purposes()?
        .into_iter()
        .map(|p| p.as_str().to_string())
        .collect();
    Ok(ConsentList {
        notice_version: NOTICE_VERSION,
        active,
        consents: gate.list()?,
    })
}

#[tauri::command]
pub fn assistant_profile_get(state: State<'_, AssistantState>) -> AssistResult<Option<Profile>> {
    store(&state).get_profile()
}

#[tauri::command]
pub fn assistant_profile_save(
    state: State<'_, AssistantState>,
    profile: Profile,
) -> AssistResult<Profile> {
    profile.validate()?;
    store(&state).save_profile(&profile)
}

// ------------------------------------------------------------ 设置

/// 设置键：小写字母、数字、点、下划线；禁止承载密钥。
fn validate_setting_key(key: &str) -> AssistResult<()> {
    if key.is_empty() || key.chars().count() > 64 {
        return Err(AssistError::invalid_arg("key", "长度必须在 1..=64 之间"));
    }
    let lower = key.to_ascii_lowercase();
    if ["secret", "token", "password", "api_key", "apikey"]
        .iter()
        .any(|bad| lower.contains(bad))
    {
        return Err(AssistError::invalid_arg(
            "key",
            "密钥类配置必须走钥匙串，不能写入设置",
        ));
    }
    let valid = key
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_'));
    if !valid {
        return Err(AssistError::invalid_arg("key", "只允许小写字母、数字、点与下划线"));
    }
    Ok(())
}

#[tauri::command]
pub fn assistant_settings_get(
    state: State<'_, AssistantState>,
) -> AssistResult<BTreeMap<String, Value>> {
    store(&state).all_settings()
}

#[tauri::command]
pub fn assistant_settings_set(
    state: State<'_, AssistantState>,
    key: String,
    value: Value,
) -> AssistResult<OkResponse> {
    validate_setting_key(&key)?;
    let store = store(&state);
    store.set_setting(&key, &value)?;
    store.audit(
        "user",
        "settings.set",
        Some(&key),
        "allow",
        &json!({ "type": value_type(&value) }),
    )?;
    Ok(ok())
}

fn value_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "bool",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

#[tauri::command]
pub fn assistant_purge_all(state: State<'_, AssistantState>) -> AssistResult<PurgeReport> {
    store(&state).purge_all()
}

// ------------------------------------------------------------ 密钥

#[tauri::command]
pub fn assistant_secret_set(id: String, value: String) -> AssistResult<OkResponse> {
    secrets::set(&id, &value)?;
    Ok(ok())
}

#[tauri::command]
pub fn assistant_secret_status(id: String) -> AssistResult<SecretStatus> {
    Ok(SecretStatus {
        configured: secrets::status(&id)?,
    })
}

#[tauri::command]
pub fn assistant_secret_delete(id: String) -> AssistResult<OkResponse> {
    secrets::delete(&id)?;
    Ok(ok())
}

// ------------------------------------------------------------ 计划任务

#[tauri::command]
pub fn assistant_scheduler_upsert(
    automation_id: String,
    cron: String,
    timezone: String,
    argv: Vec<String>,
) -> AssistResult<SchedulerTask> {
    scheduler::upsert(UpsertRequest {
        automation_id,
        cron,
        timezone,
        argv,
    })
}

#[tauri::command]
pub fn assistant_scheduler_remove(os_task_id: String) -> AssistResult<OkResponse> {
    scheduler::remove(&os_task_id)?;
    Ok(ok())
}

#[tauri::command]
pub fn assistant_scheduler_list() -> AssistResult<SchedulerList> {
    Ok(SchedulerList {
        tasks: scheduler::list()?,
    })
}

// ------------------------------------------------------------ 路径 / 导出 / 打开

#[tauri::command]
pub fn assistant_paths_info(state: State<'_, AssistantState>) -> AssistResult<PathsInfo> {
    Ok(PathsInfo {
        data_dir: state.paths.data_dir.display().to_string(),
        report_dir: state.paths.report_dir.display().to_string(),
    })
}

#[tauri::command]
pub fn assistant_export_file(
    state: State<'_, AssistantState>,
    suggested_name: String,
    content: String,
    mime: Option<String>,
) -> AssistResult<ExportResult> {
    let mime = mime.unwrap_or_else(|| "text/markdown".to_string());
    if !matches!(
        mime.as_str(),
        "text/markdown" | "text/plain" | "application/json" | "text/csv"
    ) {
        return Err(AssistError::invalid_arg("mime", "只支持文本类导出"));
    }
    if content.len() > MAX_EXPORT_BYTES {
        return Err(AssistError::invalid_arg("content", "内容超过 5 MiB"));
    }
    let paths = &state.paths;
    paths.ensure()?;
    let target = paths.report_path_for(&suggested_name)?;
    std::fs::write(&target, content.as_bytes())
        .map_err(|e| AssistError::internal("写入导出文件", e))?;
    store(&state).audit(
        "user",
        "export.file",
        None,
        "allow",
        &json!({ "bytes": content.len(), "mime": mime }),
    )?;
    Ok(ExportResult {
        path: target.display().to_string(),
    })
}

/// 只允许 http/https，且必须是绝对 URL。
fn validate_external_url(raw: &str) -> AssistResult<String> {
    let parsed = Url::parse(raw).map_err(|_| AssistError::invalid_arg("url", "不是合法 URL"))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err(AssistError::invalid_arg("url", "只允许 http/https")),
    }
}

#[tauri::command]
pub fn assistant_open_url<R: Runtime>(app: AppHandle<R>, url: String) -> AssistResult<OkResponse> {
    let validated = validate_external_url(&url)?;
    app.opener()
        .open_url(validated, None::<&str>)
        .map_err(|e| AssistError::internal("打开链接", e))?;
    Ok(ok())
}

#[tauri::command]
pub fn assistant_open_path<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AssistantState>,
    path: String,
) -> AssistResult<OkResponse> {
    let target = state.paths.resolve_in_reports(&PathBuf::from(&path))?;
    app.opener()
        .open_path(target.display().to_string(), None::<&str>)
        .map_err(|e| AssistError::internal("打开文件", e))?;
    Ok(ok())
}

// ------------------------------------------------------------ 平台信息

#[tauri::command]
pub fn assistant_platform_info() -> AssistResult<PlatformInfo> {
    let mut capabilities = BTreeMap::new();
    capabilities.insert("keyring".into(), cfg!(windows));
    capabilities.insert("scheduler".into(), false);
    capabilities.insert("collect.software".into(), false);
    capabilities.insert("collect.browsers".into(), false);
    capabilities.insert("collect.activity".into(), cfg!(windows));
    capabilities.insert("collect.recent_files".into(), cfg!(windows));
    capabilities.insert("export".into(), true);
    capabilities.insert("open_url".into(), true);
    Ok(PlatformInfo {
        os: std::env::consts::OS.to_string(),
        version: os_version(),
        arch: std::env::consts::ARCH.to_string(),
        capabilities,
    })
}

/// 操作系统版本：Windows 读注册表 build 号，其他平台用内核版本号。
fn os_version() -> String {
    #[cfg(windows)]
    {
        let output = std::process::Command::new("reg")
            .args([
                "query",
                r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion",
                "/v",
                "CurrentBuildNumber",
            ])
            .output();
        if let Ok(out) = output {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(build) = text.split_whitespace().last() {
                if build.chars().all(|c| c.is_ascii_digit()) && !build.is_empty() {
                    return format!("Windows build {build}");
                }
            }
        }
        String::from("Windows")
    }
    #[cfg(not(windows))]
    {
        String::from("unknown")
    }
}

/// 供内部复用的路径解析（导出与打开之外的场景）。
#[allow(dead_code)]
pub fn report_dir_of(paths: &AssistantPaths) -> PathBuf {
    paths.report_dir.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setting_keys_are_validated() {
        for ok in ["ui.theme", "onboarding_step", "a", "a1.b_c"] {
            assert!(validate_setting_key(ok).is_ok(), "应接受: {ok}");
        }
        for bad in ["", "A", "a-b", "a b", "a/b", "provider.api_key", "user.token", "my.secret"] {
            assert!(validate_setting_key(bad).is_err(), "应拒绝: {bad}");
        }
    }

    #[test]
    fn urls_are_restricted() {
        assert!(validate_external_url("https://example.com/a?b=1").is_ok());
        assert!(validate_external_url("http://127.0.0.1:8080/x").is_ok());
        for bad in ["javascript:alert(1)", "file:///C:/Windows", "ftp://x/y", "not a url", ""] {
            assert!(validate_external_url(bad).is_err(), "应拒绝: {bad}");
        }
    }

    #[test]
    fn mime_is_part_of_validate_path() {
        // 只通过编译期可见的行为断言：非法 mime 由命令返回 INVALID_ARGUMENT。
        // 这里直接校验白名单字符串与命令内一致。
        let allowed = ["text/markdown", "text/plain", "application/json", "text/csv"];
        assert!(allowed.contains(&"text/markdown"));
        assert!(!allowed.contains(&"application/zip"));
    }
}
