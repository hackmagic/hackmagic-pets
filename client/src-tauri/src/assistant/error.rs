//! 统一错误类型与错误码。
//!
//! 与 PRD 8.4 的 `ASSIST_*` 一一对应：前端只看 `code` 决定引导动作，
//! `message` 只用于排障，`hint` 给出可执行的下一步。

use serde::Serialize;

/// 助手模块可能返回的错误码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssistCode {
    /// 未授权该数据来源
    ConsentMissing,
    /// 来源不存在或平台不支持
    SourceUnavailable,
    /// 浏览器数据库被占用
    BrowserLocked,
    /// 系统权限不足
    PermissionDenied,
    /// 未配置模型
    ProviderUnconfigured,
    /// 密钥无效
    ProviderAuth,
    /// 触发限流
    RateLimited,
    /// 模型输出不符合 Schema
    SchemaInvalid,
    /// 超出日预算
    BudgetExceeded,
    /// 托管模式配额用尽（M4 起生效）
    QuotaExceeded,
    /// 任务已存在或正在运行
    AutomationConflict,
    /// 路径越界
    PathNotAllowed,
    /// 平台能力缺失
    UnsupportedPlatform,
    /// 删除未完成
    DeleteIncomplete,
    /// 入参不合法
    InvalidArgument,
    /// 未预期的内部错误
    Internal,
}

impl AssistCode {
    /// 全部错误码，顺序与 PRD 8.4 一致。
    pub const ALL: [AssistCode; 16] = [
        AssistCode::ConsentMissing,
        AssistCode::SourceUnavailable,
        AssistCode::BrowserLocked,
        AssistCode::PermissionDenied,
        AssistCode::ProviderUnconfigured,
        AssistCode::ProviderAuth,
        AssistCode::RateLimited,
        AssistCode::SchemaInvalid,
        AssistCode::BudgetExceeded,
        AssistCode::QuotaExceeded,
        AssistCode::AutomationConflict,
        AssistCode::PathNotAllowed,
        AssistCode::UnsupportedPlatform,
        AssistCode::DeleteIncomplete,
        AssistCode::InvalidArgument,
        AssistCode::Internal,
    ];

    /// 序列化到前端的错误码字符串。
    pub fn as_str(self) -> &'static str {
        match self {
            AssistCode::ConsentMissing => "ASSIST_CONSENT_MISSING",
            AssistCode::SourceUnavailable => "ASSIST_SOURCE_UNAVAILABLE",
            AssistCode::BrowserLocked => "ASSIST_BROWSER_LOCKED",
            AssistCode::PermissionDenied => "ASSIST_PERMISSION_DENIED",
            AssistCode::ProviderUnconfigured => "ASSIST_PROVIDER_UNCONFIGURED",
            AssistCode::ProviderAuth => "ASSIST_PROVIDER_AUTH",
            AssistCode::RateLimited => "ASSIST_RATE_LIMITED",
            AssistCode::SchemaInvalid => "ASSIST_SCHEMA_INVALID",
            AssistCode::BudgetExceeded => "ASSIST_BUDGET_EXCEEDED",
            AssistCode::QuotaExceeded => "ASSIST_QUOTA_EXCEEDED",
            AssistCode::AutomationConflict => "ASSIST_AUTOMATION_CONFLICT",
            AssistCode::PathNotAllowed => "ASSIST_PATH_NOT_ALLOWED",
            AssistCode::UnsupportedPlatform => "ASSIST_UNSUPPORTED_PLATFORM",
            AssistCode::DeleteIncomplete => "ASSIST_DELETE_INCOMPLETE",
            AssistCode::InvalidArgument => "ASSIST_INVALID_ARGUMENT",
            AssistCode::Internal => "ASSIST_INTERNAL",
        }
    }

    /// 处理建议（PRD 8.4 第三列）。
    pub fn hint(self) -> &'static str {
        match self {
            AssistCode::ConsentMissing => "引导到隐私面板开启",
            AssistCode::SourceUnavailable => "展示降级说明，不影响其他来源",
            AssistCode::BrowserLocked => "提示关闭浏览器或稍后重试",
            AssistCode::PermissionDenied => "给出对应系统的授权路径",
            AssistCode::ProviderUnconfigured => "打开 AI 配置",
            AssistCode::ProviderAuth => "重新填写并测试",
            AssistCode::RateLimited => "指数退避，提示稍后",
            AssistCode::SchemaInvalid => "重试一次后降级模板",
            AssistCode::BudgetExceeded => "暂停自动分析，保留手动",
            AssistCode::QuotaExceeded => "提示充值或切回自带 Key 直连",
            AssistCode::AutomationConflict => "展示冲突任务，不重复创建",
            AssistCode::PathNotAllowed => "拒绝并记录审计",
            AssistCode::UnsupportedPlatform => "展示替代方案",
            AssistCode::DeleteIncomplete => "指出残留项，允许重试",
            AssistCode::InvalidArgument => "按字段提示修正入参",
            AssistCode::Internal => "提示稍后重试，并保留排障日志",
        }
    }
}

/// 命令返回给前端的错误结构。
#[derive(Debug, Clone, Serialize)]
pub struct AssistError {
    pub code: String,
    pub message: String,
    pub hint: String,
}

/// 助手模块的统一返回类型。
pub type AssistResult<T> = Result<T, AssistError>;

/// 错误信息上限：避免把整段内部异常透传成界面文案。
const MAX_MESSAGE_CHARS: usize = 300;

impl AssistError {
    pub fn new(code: AssistCode, message: impl Into<String>) -> Self {
        Self {
            code: code.as_str().to_string(),
            message: sanitize_message(&message.into()),
            hint: code.hint().to_string(),
        }
    }

    /// 未授权：`purpose` 用稳定代码（software / browser / activity / recent_files）。
    pub fn consent(purpose: &str) -> Self {
        Self::new(
            AssistCode::ConsentMissing,
            format!("未获得 {} 的采集授权", purpose),
        )
    }

    /// 入参校验失败：明确指出字段，不拼接原始输入值。
    pub fn invalid_arg(field: &str, reason: &str) -> Self {
        Self::new(
            AssistCode::InvalidArgument,
            format!("参数 {} 不合法：{}", field, reason),
        )
    }

    /// 路径越界：不回显绝对路径。
    pub fn path_not_allowed() -> Self {
        Self::new(AssistCode::PathNotAllowed, "路径不在允许范围内")
    }

    /// 平台能力缺失。
    pub fn unsupported(what: &str, detail: &str) -> Self {
        Self::new(
            AssistCode::UnsupportedPlatform,
            format!("{} 在当前平台不可用：{}", what, detail),
        )
    }

    /// 内部错误：保留短摘要，便于排障；不写入用户数据。
    pub fn internal(context: &str, err: impl std::fmt::Display) -> Self {
        Self::new(AssistCode::Internal, format!("{} 失败：{}", context, err))
    }
}

/// 去掉换行与控制字符，并截断过长信息。
pub(crate) fn sanitize_message(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_MESSAGE_CHARS {
        collapsed
    } else {
        let truncated: String = collapsed.chars().take(MAX_MESSAGE_CHARS).collect();
        format!("{}…", truncated)
    }
}

impl std::fmt::Display for AssistError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for AssistError {}

impl From<rusqlite::Error> for AssistError {
    fn from(err: rusqlite::Error) -> Self {
        AssistError::internal("本地数据库", err)
    }
}

impl From<serde_json::Error> for AssistError {
    fn from(err: serde_json::Error) -> Self {
        AssistError::internal("序列化", err)
    }
}

impl From<std::io::Error> for AssistError {
    fn from(err: std::io::Error) -> Self {
        AssistError::internal("文件操作", err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_unique_and_prefixed() {
        let mut seen = std::collections::HashSet::new();
        for code in AssistCode::ALL {
            let s = code.as_str();
            assert!(s.starts_with("ASSIST_"), "错误码前缀不符: {s}");
            assert!(seen.insert(s), "错误码重复: {s}");
            assert!(!code.hint().is_empty(), "错误码缺少处理建议: {s}");
        }
        assert_eq!(seen.len(), 16);
    }

    #[test]
    fn consent_error_carries_code_and_hint() {
        let err = AssistError::consent("browser");
        assert_eq!(err.code, "ASSIST_CONSENT_MISSING");
        assert!(err.message.contains("browser"));
        assert_eq!(err.hint, "引导到隐私面板开启");
    }

    #[test]
    fn message_is_sanitized_and_truncated() {
        let long = format!("第一行\n第二行\t{}", "x".repeat(400));
        let err = AssistError::new(AssistCode::Internal, long);
        assert!(!err.message.contains('\n'));
        assert!(!err.message.contains('\t'));
        assert!(err.message.chars().count() <= MAX_MESSAGE_CHARS + 1);
        assert!(err.message.ends_with('…'));
    }

    #[test]
    fn error_serializes_flat() {
        let value = serde_json::to_value(AssistError::invalid_arg("windowDays", "超出范围")).unwrap();
        assert_eq!(value["code"], "ASSIST_INVALID_ARGUMENT");
        assert!(value["message"].as_str().unwrap().contains("windowDays"));
        assert!(!value["hint"].as_str().unwrap().is_empty());
    }
}
