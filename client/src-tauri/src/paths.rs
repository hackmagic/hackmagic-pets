//! 助手数据目录与路径校验。
//!
//! 约束（PRD 9.1 路径穿越）：
//! - 写入只发生在 `reports/` 下，文件名必须先净化，不接受任何分隔符；
//! - 外部传入的路径一律先 `canonicalize` 再做前缀比较，防止 `..` 与符号链接逃逸；
//! - 错误信息不回显绝对路径。

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

use crate::assistant::error::{AssistError, AssistResult};

/// 文件名长度上限（按字符计）。
pub const MAX_FILE_NAME_CHARS: usize = 120;

/// Windows 保留设备名，作为文件名会创建失败或行为异常。
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// 文件名中禁止出现的字符（含路径分隔符）。
const ILLEGAL_CHARS: [char; 9] = ['<', '>', ':', '"', '|', '?', '*', '/', '\\'];

/// 助手使用的目录集合。
#[derive(Debug, Clone)]
pub struct AssistantPaths {
    /// 应用数据目录（仅本应用可见）
    pub data_dir: PathBuf,
    /// 报告与导出目录
    pub report_dir: PathBuf,
    /// 本地 SQLite 文件
    pub db_path: PathBuf,
}

impl AssistantPaths {
    /// 从 Tauri 解析应用数据目录。
    pub fn resolve<R: Runtime>(app: &AppHandle<R>) -> AssistResult<Self> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| AssistError::internal("解析应用数据目录", e))?;
        Ok(Self::from_data_dir(data_dir))
    }

    /// 由数据目录推导其余路径（测试与无 AppHandle 场景使用）。
    pub fn from_data_dir(data_dir: PathBuf) -> Self {
        let report_dir = data_dir.join("reports");
        let db_path = data_dir.join("assistant.db");
        Self {
            data_dir,
            report_dir,
            db_path,
        }
    }

    /// 创建目录。权限收紧到当前用户。
    pub fn ensure(&self) -> AssistResult<()> {
        std::fs::create_dir_all(&self.report_dir)
            .map_err(|e| AssistError::internal("创建报告目录", e))?;
        restrict_permissions(&self.data_dir)?;
        restrict_permissions(&self.report_dir)?;
        Ok(())
    }

    /// 校验一个已存在的路径确实位于报告目录内。
    pub fn resolve_in_reports(&self, candidate: &Path) -> AssistResult<PathBuf> {
        let base = self
            .report_dir
            .canonicalize()
            .map_err(|_| AssistError::path_not_allowed())?;
        let target = candidate
            .canonicalize()
            .map_err(|_| AssistError::path_not_allowed())?;
        if !target.starts_with(&base) {
            return Err(AssistError::path_not_allowed());
        }
        if !target.is_file() {
            return Err(AssistError::path_not_allowed());
        }
        Ok(target)
    }

    /// 由「建议文件名」计算报告目录内的目标路径。
    pub fn report_path_for(&self, suggested_name: &str) -> AssistResult<PathBuf> {
        let name = sanitize_file_name(suggested_name)?;
        let target = self.report_dir.join(name);
        // 净化后的名字不含分隔符，这里再确认一次，防御后续改动破坏前提。
        if target.parent() != Some(self.report_dir.as_path()) {
            return Err(AssistError::path_not_allowed());
        }
        Ok(target)
    }
}

/// 文件名净化：拒绝分隔符、`..`、保留名与非法字符。
pub fn sanitize_file_name(raw: &str) -> AssistResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AssistError::invalid_arg("suggestedName", "不能为空"));
    }
    if trimmed.chars().count() > MAX_FILE_NAME_CHARS {
        return Err(AssistError::invalid_arg("suggestedName", "长度超过上限"));
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains("..") {
        return Err(AssistError::invalid_arg("suggestedName", "不允许包含相对路径"));
    }
    if trimmed.starts_with('.') {
        return Err(AssistError::invalid_arg("suggestedName", "不允许以点开头"));
    }
    if let Some(bad) = trimmed.chars().find(|c| ILLEGAL_CHARS.contains(c) || c.is_control()) {
        return Err(AssistError::invalid_arg(
            "suggestedName",
            &format!("不允许包含字符 {}", bad.escape_default()),
        ));
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err(AssistError::invalid_arg("suggestedName", "不允许以点或空格结尾"));
    }
    let stem = trimmed.split('.').next().unwrap_or_default();
    if stem.is_empty() {
        return Err(AssistError::invalid_arg("suggestedName", "缺少文件名"));
    }
    let stem_upper = stem.to_ascii_uppercase();
    if RESERVED_NAMES.contains(&stem_upper.as_str()) {
        return Err(AssistError::invalid_arg("suggestedName", "与系统保留名冲突"));
    }
    Ok(trimmed.to_string())
}

#[cfg(windows)]
fn restrict_permissions(path: &Path) -> AssistResult<()> {
    let meta = std::fs::metadata(path)
        .map_err(|e| AssistError::internal("读取目录属性", e))?;
    // 目录必须存在且不是只读标记的普通文件
    if !meta.is_dir() {
        return Err(AssistError::new(
            crate::assistant::error::AssistCode::Internal,
            "数据目录被同名文件占用",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn restrict_permissions(path: &Path) -> AssistResult<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = std::fs::metadata(path)
        .map_err(|e| AssistError::internal("读取目录属性", e))?
        .permissions();
    if perms.mode() & 0o777 != 0o700 {
        perms.set_mode(0o700);
        std::fs::set_permissions(path, perms)
            .map_err(|e| AssistError::internal("设置目录权限", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths() -> AssistantPaths {
        let dir = std::env::temp_dir().join(format!("pets-assistant-test-{}", uuid::Uuid::new_v4()));
        AssistantPaths::from_data_dir(dir)
    }

    #[test]
    fn accepts_plain_names() {
        assert_eq!(sanitize_file_name("weekly-2026-11-22.md").unwrap(), "weekly-2026-11-22.md");
        assert_eq!(sanitize_file_name("  周报.md  ").unwrap(), "周报.md");
        assert_eq!(sanitize_file_name("report (1).md").unwrap(), "report (1).md");
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for bad in ["../evil.md", "a/b.md", "a\\b.md", "..", ".", "a..b.md", ".hidden", "x."] {
            assert!(sanitize_file_name(bad).is_err(), "应拒绝: {bad}");
        }
    }

    #[test]
    fn rejects_illegal_and_reserved_names() {
        for bad in ["a:b.md", "a?b.md", "a*b.md", "a|b.md", "a\"b.md", "CON", "con.md", "LPT9.txt"] {
            assert!(sanitize_file_name(bad).is_err(), "应拒绝: {bad}");
        }
    }

    #[test]
    fn rejects_empty_and_too_long() {
        assert!(sanitize_file_name("   ").is_err());
        assert!(sanitize_file_name(&"a".repeat(MAX_FILE_NAME_CHARS + 1)).is_err());
    }

    #[test]
    fn report_path_stays_in_reports() {
        let paths = temp_paths();
        let target = paths.report_path_for("周报.md").unwrap();
        assert_eq!(target.parent().unwrap(), paths.report_dir.as_path());
        assert!(paths.report_path_for("../../evil.md").is_err());
        assert!(paths.report_path_for("/etc/passwd").is_err());
    }

    #[test]
    fn resolve_in_reports_blocks_outside_files() {
        let paths = temp_paths();
        paths.ensure().unwrap();
        let inside = paths.report_dir.join("ok.md");
        std::fs::write(&inside, "ok").unwrap();
        assert!(paths.resolve_in_reports(&inside).is_ok());

        let outside = paths.data_dir.join("assistant.db");
        std::fs::write(&outside, "x").unwrap();
        let err = paths.resolve_in_reports(&outside).unwrap_err();
        assert_eq!(err.code, "ASSIST_PATH_NOT_ALLOWED");

        let missing = paths.report_dir.join("missing.md");
        assert!(paths.resolve_in_reports(&missing).is_err());

        std::fs::remove_dir_all(&paths.data_dir).ok();
    }

    #[test]
    fn resolve_in_reports_blocks_directory() {
        let paths = temp_paths();
        paths.ensure().unwrap();
        let err = paths.resolve_in_reports(&paths.report_dir).unwrap_err();
        assert_eq!(err.code, "ASSIST_PATH_NOT_ALLOWED");
        std::fs::remove_dir_all(&paths.data_dir).ok();
    }
}
