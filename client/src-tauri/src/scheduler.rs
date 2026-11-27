//! 计划任务封装。
//!
//! M0 只做参数校验与契约占位：`upsert`/`remove` 在校验通过后返回
//! `ASSIST_UNSUPPORTED_PLATFORM`，`list` 返回空集合。真实注册（Windows
//! 任务计划程序 / launchd / systemd）在 M2 落地，见 PRD 10.2。
//!
//! 校验前置的意义：即使能力未实现，也绝不让未校验的 cron 或 argv 进入后续实现。

use serde::{Deserialize, Serialize};

use crate::assistant::error::{AssistError, AssistResult};

/// 单条 argv 长度上限。
pub const MAX_ARG_CHARS: usize = 512;
/// argv 条目数上限。
pub const MAX_ARGS: usize = 32;
/// 时区标识长度上限。
pub const MAX_TIMEZONE_CHARS: usize = 64;

/// 前端传入的注册请求（camelCase 入参，见 PRD 8.1）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpsertRequest {
    pub automation_id: String,
    pub cron: String,
    pub timezone: String,
    pub argv: Vec<String>,
}

/// 已注册任务（M2 起有数据）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SchedulerTask {
    pub os_task_id: String,
    pub automation_id: String,
    pub cron: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_run: Option<String>,
}

/// 与平台无关的注册参数（校验后）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedUpsert {
    pub automation_id: String,
    pub cron: String,
    pub timezone: String,
    pub argv: Vec<String>,
}

impl UpsertRequest {
    pub fn validate(self) -> AssistResult<ValidatedUpsert> {
        if self.automation_id.is_empty() || self.automation_id.chars().count() > 64 {
            return Err(AssistError::invalid_arg("automationId", "长度必须在 1..=64 之间"));
        }
        let cron = validate_cron(&self.cron)?;
        let timezone = validate_timezone(&self.timezone)?;
        let argv = validate_argv(&self.argv)?;
        Ok(ValidatedUpsert {
            automation_id: self.automation_id,
            cron,
            timezone,
            argv,
        })
    }
}

const MACROS: [&str; 5] = ["@yearly", "@monthly", "@weekly", "@daily", "@hourly"];

/// 每个字段的取值上限（分 时 日 月 周）。
const FIELD_MAX: [u32; 5] = [59, 23, 31, 12, 7];
/// 每个字段的取值下限。
const FIELD_MIN: [u32; 5] = [0, 0, 1, 1, 0];

/// 校验 5 段 cron 或 `@daily` 这类宏。通过时返回规范化后的表达式。
pub fn validate_cron(raw: &str) -> AssistResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AssistError::invalid_arg("cron", "不能为空"));
    }
    if trimmed.len() > 120 {
        return Err(AssistError::invalid_arg("cron", "长度超过上限"));
    }
    let lowered = trimmed.to_ascii_lowercase();
    if lowered.starts_with('@') {
        if !MACROS.contains(&lowered.as_str()) {
            return Err(AssistError::invalid_arg("cron", "不支持的宏，只允许 @yearly/@monthly/@weekly/@daily/@hourly"));
        }
        return Ok(lowered);
    }
    let fields: Vec<&str> = trimmed.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(AssistError::invalid_arg("cron", "必须为 5 段：分 时 日 月 周"));
    }
    for (idx, field) in fields.iter().enumerate() {
        validate_cron_field(field, idx)?;
    }
    Ok(fields.join(" "))
}

fn validate_cron_field(field: &str, idx: usize) -> AssistResult<()> {
    if field.is_empty() {
        return Err(AssistError::invalid_arg("cron", "存在空字段"));
    }
    for part in field.split(',') {
        validate_cron_part(part, idx)?;
    }
    Ok(())
}

fn validate_cron_part(part: &str, idx: usize) -> AssistResult<()> {
    if part.is_empty() {
        return Err(AssistError::invalid_arg("cron", "存在空片段"));
    }
    let (base, step) = match part.split_once('/') {
        Some((base, step)) => (base, Some(step)),
        None => (part, None),
    };
    if let Some(step) = step {
        let n: u32 = step
            .parse()
            .map_err(|_| AssistError::invalid_arg("cron", "步长必须是正整数"))?;
        if n == 0 {
            return Err(AssistError::invalid_arg("cron", "步长必须大于 0"));
        }
    }
    if base == "*" {
        return Ok(());
    }
    if let Some((start, end)) = base.split_once('-') {
        let start = parse_cron_number(start, idx)?;
        let end = parse_cron_number(end, idx)?;
        if start > end {
            return Err(AssistError::invalid_arg("cron", "区间起点大于终点"));
        }
        return Ok(());
    }
    parse_cron_number(base, idx)?;
    Ok(())
}

fn parse_cron_number(raw: &str, idx: usize) -> AssistResult<u32> {
    let value: u32 = raw
        .parse()
        .map_err(|_| AssistError::invalid_arg("cron", "字段必须是数字、* 或区间"))?;
    if value < FIELD_MIN[idx] || value > FIELD_MAX[idx] {
        return Err(AssistError::invalid_arg(
            "cron",
            &format!("字段 {} 超出取值范围", idx + 1),
        ));
    }
    Ok(value)
}

/// 时区：只接受 IANA 风格标识，避免把任意字符串写进系统任务。
pub fn validate_timezone(raw: &str) -> AssistResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_TIMEZONE_CHARS {
        return Err(AssistError::invalid_arg("timezone", "长度必须在 1..=64 之间"));
    }
    let valid = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
        && trimmed
            .chars()
            .next()
            .map(|c| c.is_ascii_alphabetic())
            .unwrap_or(false);
    if !valid {
        return Err(AssistError::invalid_arg("timezone", "必须是 IANA 时区标识"));
    }
    Ok(trimmed.to_string())
}

/// argv：逐项校验长度与非空，总量受限。
pub fn validate_argv(argv: &[String]) -> AssistResult<Vec<String>> {
    if argv.len() > MAX_ARGS {
        return Err(AssistError::invalid_arg("argv", "条目数超过上限"));
    }
    let mut total = 0usize;
    let mut out = Vec::with_capacity(argv.len());
    for arg in argv {
        if arg.trim().is_empty() {
            return Err(AssistError::invalid_arg("argv", "不允许空参数"));
        }
        if arg.chars().count() > MAX_ARG_CHARS {
            return Err(AssistError::invalid_arg("argv", "单条参数长度超过上限"));
        }
        if arg.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
            return Err(AssistError::invalid_arg("argv", "不允许包含控制字符"));
        }
        total += arg.chars().count();
        out.push(arg.clone());
    }
    if total > 2048 {
        return Err(AssistError::invalid_arg("argv", "参数总长度超过上限"));
    }
    Ok(out)
}

/// 注册（M0 未实现，校验通过后返回不可用）。
pub fn upsert(req: UpsertRequest) -> AssistResult<SchedulerTask> {
    let validated = req.validate()?;
    Err(AssistError::unsupported(
        "scheduler",
        &format!(
            "计划任务注册尚未实现（automationId={}，argv 条目 {} 个）",
            validated.automation_id,
            validated.argv.len()
        ),
    ))
}

/// 移除（M0 未实现）。
pub fn remove(os_task_id: &str) -> AssistResult<()> {
    if os_task_id.trim().is_empty() || os_task_id.chars().count() > 128 {
        return Err(AssistError::invalid_arg("osTaskId", "长度必须在 1..=128 之间"));
    }
    Err(AssistError::unsupported("scheduler", "计划任务注册尚未实现"))
}

/// 列出（M0 恒为空）。
pub fn list() -> AssistResult<Vec<SchedulerTask>> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(cron: &str, argv: Vec<&str>) -> UpsertRequest {
        UpsertRequest {
            automation_id: "auto-1".into(),
            cron: cron.into(),
            timezone: "Asia/Shanghai".into(),
            argv: argv.into_iter().map(str::to_string).collect(),
        }
    }

    #[test]
    fn accepts_valid_crons() {
        for ok in [
            "0 9 * * 1",
            "*/15 * * * *",
            "0 8-20 * * 1-5",
            "30 9 1,15 * *",
            "0 0 * * 7",
            "@daily",
            "@weekly",
        ] {
            assert!(validate_cron(ok).is_ok(), "应接受: {ok}");
        }
        assert_eq!(validate_cron(" @daily ").unwrap(), "@daily");
    }

    #[test]
    fn rejects_invalid_crons() {
        for bad in ["", "* * *", "* * * * * *", "60 * * * *", "0 24 * * *", "0 0 0 * *", "0 0 * 13 *", "*/0 * * * *", "5-1 * * * *", "@sometimes", "a b c d e"] {
            assert!(validate_cron(bad).is_err(), "应拒绝: {bad}");
        }
    }

    #[test]
    fn rejects_bad_timezone_and_argv() {
        assert!(validate_timezone("").is_err());
        assert!(validate_timezone("Asia/Shanghai\nrm -rf /").is_err());
        assert!(validate_timezone("1Asia/Shanghai").is_err());
        assert!(validate_argv(&["".to_string()]).is_err());
        assert!(validate_argv(&["a\nb".to_string()]).is_err());
        assert!(validate_argv(&vec!["a".to_string(); MAX_ARGS + 1]).is_err());
        assert!(validate_argv(&["x".repeat(MAX_ARG_CHARS + 1)]).is_err());
    }

    #[test]
    fn upsert_validates_before_reporting_unsupported() {
        let bad = upsert(UpsertRequest {
            automation_id: String::new(),
            cron: "0 9 * * *".into(),
            timezone: "UTC".into(),
            argv: vec!["x".into()],
        });
        assert_eq!(bad.unwrap_err().code, "ASSIST_INVALID_ARGUMENT");

        let err = upsert(req("0 9 * * 1", vec!["pets', '--run"])).unwrap_err();
        assert_eq!(err.code, "ASSIST_UNSUPPORTED_PLATFORM");
        assert_eq!(remove("task-1").unwrap_err().code, "ASSIST_UNSUPPORTED_PLATFORM");
        assert!(list().unwrap().is_empty());
    }
}
