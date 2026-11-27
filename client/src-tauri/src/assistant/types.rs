//! 跨端数据类型（与 PRD 6.3 / 8.1 的 JSON 形状保持一致）。
//!
//! 命名约定：
//! - 采集结果对外用 snake_case（与 PRD 6.3 示例一致）；
//! - 命令入参用 camelCase（与 PRD 8.1 表格一致），由各命令自己的参数结构体声明。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

use crate::assistant::error::{AssistError, AssistResult};

/// 当前 UTC 时间（RFC 3339）。
pub fn now_iso() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

/// 解析 RFC 3339 时间字符串。
pub fn parse_iso(raw: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(raw, &Rfc3339).ok()
}

/// 采集来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    InstalledSoftware,
    Browser,
    Activity,
    RecentFiles,
}

impl SourceKind {
    pub fn as_str(self) -> &'static str {
        match self {
            SourceKind::InstalledSoftware => "installed_software",
            SourceKind::Browser => "browser",
            SourceKind::Activity => "activity",
            SourceKind::RecentFiles => "recent_files",
        }
    }
}

/// 采集状态（PRD 6.3）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceStatus {
    Ok,
    Partial,
    PermissionDenied,
    Locked,
    Unsupported,
    Error,
}

/// 采集窗口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Window {
    pub start: String,
    pub end: String,
}

/// 采集统计。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollectorStats {
    pub count: u64,
    pub duration_ms: u64,
}

/// 采集过程中的错误摘要。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CollectorError {
    pub code: String,
    pub message: String,
}

/// 统一采集返回（PRD 6.3）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectorResult<T> {
    pub source: SourceKind,
    pub status: SourceStatus,
    pub collected_at: String,
    pub window: Option<Window>,
    pub items: Vec<T>,
    pub stats: CollectorStats,
    pub limitations: Vec<String>,
    pub error: Option<CollectorError>,
}

impl<T> CollectorResult<T> {
    /// 平台/实现尚未支持时的返回：状态明确、原因用稳定代码表达。
    pub fn unsupported(source: SourceKind, limitation_codes: Vec<String>, duration_ms: u64) -> Self {
        Self {
            source,
            status: SourceStatus::Unsupported,
            collected_at: now_iso(),
            window: None,
            items: Vec::new(),
            stats: CollectorStats {
                count: 0,
                duration_ms,
            },
            limitations: limitation_codes,
            error: None,
        }
    }

    /// 采集成功但结果为空。
    pub fn empty_ok(source: SourceKind, window: Option<Window>, duration_ms: u64) -> Self {
        Self {
            source,
            status: SourceStatus::Ok,
            collected_at: now_iso(),
            window,
            items: Vec::new(),
            stats: CollectorStats {
                count: 0,
                duration_ms,
            },
            limitations: Vec::new(),
            error: None,
        }
    }

    /// 失败但可用：记录错误摘要，保留已有的部分结果。
    pub fn partial_with_error(
        source: SourceKind,
        window: Option<Window>,
        items: Vec<T>,
        limitation_codes: Vec<String>,
        error: CollectorError,
        duration_ms: u64,
    ) -> Self {
        Self {
            source,
            status: SourceStatus::Partial,
            collected_at: now_iso(),
            window,
            stats: CollectorStats {
                count: items.len() as u64,
                duration_ms,
            },
            items,
            limitations: limitation_codes,
            error: Some(error),
        }
    }
}

/// 安装范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallScope {
    /// 全机器安装
    Machine,
    /// 仅当前用户
    User,
    /// 无法判断
    Unknown,
}

/// 软件类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareKind {
    /// 普通应用
    App,
    /// 运行时 / SDK / 命令行工具
    Runtime,
    /// 驱动
    Driver,
}

/// 已安装软件条目（PRD 4.3.1）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SoftwareItem {
    pub name: String,
    pub version: Option<String>,
    pub publisher: Option<String>,
    pub installed_at: Option<String>,
    pub scope: InstallScope,
    pub kind: SoftwareKind,
}

/// 域名聚合（浏览器历史）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomainStat {
    pub domain: String,
    pub visits: u64,
    pub minutes_est: u32,
    pub first_seen: String,
    pub last_seen: String,
}

/// 域名计数（书签）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomainCount {
    pub domain: String,
    pub count: u64,
}

/// 浏览器历史聚合（默认不含逐条 URL）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryAggregate {
    pub rows: u64,
    pub domains: Vec<DomainStat>,
    pub hour_histogram: Vec<u32>,
}

/// 浏览器书签聚合。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BookmarkAggregate {
    pub count: u64,
    pub top_domains: Vec<DomainCount>,
}

/// 单个浏览器配置档的结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowserProfile {
    /// chrome / edge / firefox / safari / brave / vivaldi / chromium
    pub id: String,
    /// 配置档名称（Default、Profile 1…）
    pub profile: String,
    pub status: SourceStatus,
    pub window_days: u32,
    pub history: Option<HistoryAggregate>,
    pub bookmarks: Option<BookmarkAggregate>,
    pub limitations: Vec<String>,
}

/// 浏览器采集结果（PRD 4.3.2）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserCollection {
    pub source: SourceKind,
    pub collected_at: String,
    pub window: Option<Window>,
    pub browsers: Vec<BrowserProfile>,
    pub limitations: Vec<String>,
}

impl BrowserCollection {
    pub fn empty(window: Option<Window>, limitation_codes: Vec<String>) -> Self {
        Self {
            source: SourceKind::Browser,
            collected_at: now_iso(),
            window,
            browsers: Vec::new(),
            limitations: limitation_codes,
        }
    }
}

/// 单个应用的使用统计。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppUsage {
    /// 进程名或可执行文件名，不含窗口标题
    pub app: String,
    pub minutes: u32,
    pub sessions: u32,
}

/// 一个时间桶的使用活动（PRD 4.3.3）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivityBucket {
    pub bucket_start: String,
    pub active_minutes: u32,
    pub idle_minutes: u32,
    pub switches: u32,
    pub top_apps: Vec<AppUsage>,
}

/// 扩展名分布。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionCount {
    pub ext: String,
    pub count: u64,
}

/// 最近文件统计（PRD 4.3.4，默认不含文件名与路径）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecentFileStats {
    pub total_files: u64,
    pub total_dirs: u64,
    pub ext_counts: Vec<ExtensionCount>,
}

impl Default for RecentFileStats {
    fn default() -> Self {
        Self {
            total_files: 0,
            total_dirs: 0,
            ext_counts: Vec::new(),
        }
    }
}

/// 主动程度三档（PRD 2.1）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileMode {
    /// 偏工作
    Focus,
    /// 均衡（默认）
    Balanced,
    /// 偏陪伴
    Play,
}

/// 身份。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Student,
    Worker,
    Freelancer,
}

/// 学段（仅学生）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Primary,
    Middle,
    High,
    College,
}

/// 用户档案（PRD 2.1 / 7.1 profile 表）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub mode: ProfileMode,
    pub role: Option<Role>,
    pub stage: Option<Stage>,
    pub role_detail: Option<String>,
    /// study / work / life / entertainment
    pub purposes: Vec<String>,
    pub interests: Vec<String>,
    pub locale: String,
    pub timezone: String,
    /// 每次保存自增，报告记录生成时版本
    pub version: i64,
    pub updated_at: String,
}

/// 可选用途标签。
pub const PURPOSE_TAGS: [&str; 4] = ["study", "work", "life", "entertainment"];

/// 兴趣与用途标签上限。
const MAX_TAGS: usize = 10;
const MAX_TAG_CHARS: usize = 32;
const MAX_ROLE_DETAIL_CHARS: usize = 64;

impl Profile {
    /// 跳过引导时的默认档案：均衡 + 通用推荐。
    pub fn default_local(locale: &str, timezone: &str) -> Self {
        Self {
            mode: ProfileMode::Balanced,
            role: None,
            stage: None,
            role_detail: None,
            purposes: Vec::new(),
            interests: Vec::new(),
            locale: locale.to_string(),
            timezone: timezone.to_string(),
            version: 1,
            updated_at: now_iso(),
        }
    }

    /// 保存前校验：字段枚举、长度与标签白名单。
    pub fn validate(&self) -> AssistResult<()> {
        if let Some(detail) = &self.role_detail {
            if detail.trim().is_empty() {
                return Err(AssistError::invalid_arg("roleDetail", "不能为空白"));
            }
            if detail.chars().count() > MAX_ROLE_DETAIL_CHARS {
                return Err(AssistError::invalid_arg("roleDetail", "长度超过上限"));
            }
        }
        if self.stage.is_some() && self.role != Some(Role::Student) {
            return Err(AssistError::invalid_arg("stage", "仅学生身份可选学段"));
        }
        if self.role == Some(Role::Student) && self.stage.is_none() {
            return Err(AssistError::invalid_arg("stage", "学生身份需要选择学段"));
        }
        for tag in &self.purposes {
            if !PURPOSE_TAGS.contains(&tag.as_str()) {
                return Err(AssistError::invalid_arg("purposes", "包含未知用途标签"));
            }
        }
        if self.purposes.len() > PURPOSE_TAGS.len() {
            return Err(AssistError::invalid_arg("purposes", "标签数量超出上限"));
        }
        if self.interests.len() > MAX_TAGS {
            return Err(AssistError::invalid_arg("interests", "标签数量超出上限"));
        }
        for tag in &self.interests {
            if tag.trim().is_empty() || tag.chars().count() > MAX_TAG_CHARS {
                return Err(AssistError::invalid_arg("interests", "标签为空或过长"));
            }
        }
        if self.locale.trim().is_empty() || self.locale.chars().count() > 16 {
            return Err(AssistError::invalid_arg("locale", "语言标签为空或过长"));
        }
        if self.timezone.trim().is_empty() || self.timezone.chars().count() > 64 {
            return Err(AssistError::invalid_arg("timezone", "时区为空或过长"));
        }
        Ok(())
    }

    /// K12 兜底（PRD 9.5）：小学 / 初中默认关闭历史采集与消费类推荐。
    pub fn k12_guard_active(&self) -> bool {
        self.role == Some(Role::Student)
            && matches!(self.stage, Some(Stage::Primary) | Some(Stage::Middle))
    }
}

/// 设置项的值。
pub type SettingValue = Value;

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> Profile {
        Profile::default_local("zh-CN", "Asia/Shanghai")
    }

    #[test]
    fn default_profile_is_valid() {
        assert!(profile().validate().is_ok());
        assert!(!profile().k12_guard_active());
    }

    #[test]
    fn student_requires_stage() {
        let mut p = profile();
        p.role = Some(Role::Student);
        assert!(p.validate().is_err());
        p.stage = Some(Stage::College);
        assert!(p.validate().is_ok());
        assert!(!p.k12_guard_active());
        p.stage = Some(Stage::Primary);
        assert!(p.k12_guard_active());
    }

    #[test]
    fn non_student_cannot_have_stage() {
        let mut p = profile();
        p.role = Some(Role::Worker);
        p.stage = Some(Stage::High);
        assert!(p.validate().is_err());
    }

    #[test]
    fn unknown_purpose_rejected() {
        let mut p = profile();
        p.purposes = vec!["study".into(), "hacking".into()];
        assert!(p.validate().is_err());
    }

    #[test]
    fn role_detail_length_checked() {
        let mut p = profile();
        p.role_detail = Some("前端".repeat(40));
        assert!(p.validate().is_err());
    }

    #[test]
    fn collector_result_uses_stable_limitation_codes() {
        let r: CollectorResult<SoftwareItem> =
            CollectorResult::unsupported(SourceKind::InstalledSoftware, vec!["not_implemented".into()], 1);
        assert_eq!(r.status, SourceStatus::Unsupported);
        assert_eq!(r.limitations, vec!["not_implemented".to_string()]);
        let json = serde_json::to_value(&r).unwrap();
        assert_eq!(json["source"], "installed_software");
        assert_eq!(json["status"], "unsupported");
        assert!(json["collected_at"].as_str().unwrap().contains('T'));
    }

    #[test]
    fn browser_collection_serializes_snake_case() {
        let c = BrowserCollection::empty(None, vec!["unsupported".into()]);
        let json = serde_json::to_value(&c).unwrap();
        assert_eq!(json["source"], "browser");
        assert!(json["browsers"].is_array());
    }
}
