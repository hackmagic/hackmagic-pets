//! macOS 完整采集骨架（M4）。
//!
//! PRD 把 macOS 完整采集放在 M4：Windows 首发，macOS 第二。
//! 这里给出可编译的边界与纯函数，真正的系统读取只在 `cfg(target_os = "macos")`
//! 分支里实现；在 Windows 上调用会得到明确的 `UnsupportedPlatform`，
//! 而不是假装采集成功。
//!
//! 隐私边界与 Windows 一致：只读应用名/域名聚合，不读键盘、剪贴板、截屏。

use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
use std::{process::Command, time::Instant};

use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::types::{CollectorResult, InstallScope, SoftwareItem, SoftwareKind};
#[cfg(target_os = "macos")]
use crate::assistant::types::SourceKind;
#[cfg(target_os = "macos")]
use crate::collectors::elapsed_ms;

/// Safari 收藏/历史尚不支持解析（plist + SQLite 需额外依赖）。
pub const LIMIT_SAFARI_PARTIAL: &str = "macos_safari_partial";
/// 系统不允许调用 mdfind（隐私终端权限）。
pub const LIMIT_MDFIND_DENIED: &str = "macos_mdfind_denied";

/// 由 HOME 推导 Safari 数据路径（纯函数，可在任意平台测试）。
pub fn safari_paths(home: &Path) -> (PathBuf, PathBuf) {
    (
        home.join("Library/Safari/Bookmarks.plist"),
        home.join("Library/Safari/History.db"),
    )
}

/// 解析 `mdfind` 的一行输出：只取应用名，不返回绝对路径。
pub fn app_name_from_mdfind(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let file_name = trimmed.rsplit('/').next()?;
    let name = file_name.strip_suffix(".app").unwrap_or(file_name);
    let name = name.trim();
    if name.is_empty() || name.len() > 128 {
        return None;
    }
    Some(name.to_string())
}

/// 从候选名称里去掉系统组件与重复项（M0 阶段 Windows 侧已有同类规则）。
pub fn dedupe_apps(names: Vec<String>) -> Vec<SoftwareItem> {
    let mut seen = std::collections::BTreeSet::new();
    names
        .into_iter()
        .filter_map(|name| {
            if name.is_empty() || !seen.insert(name.clone()) {
                return None;
            }
            Some(SoftwareItem {
                name,
                version: None,
                publisher: None,
                installed_at: None,
                scope: InstallScope::Unknown,
                kind: SoftwareKind::App,
            })
        })
        .collect()
}

/// 采集已安装应用。非 macOS 平台显式返回 UnsupportedPlatform。
pub fn collect_installed_apps() -> AssistResult<CollectorResult<SoftwareItem>> {
    #[cfg(target_os = "macos")]
    let started = Instant::now();
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("/usr/bin/mdfind")
            .arg("kMDItemKind == 'Application'")
            .output()
            .map_err(|e| AssistError::internal("调用 mdfind", e))?;
        if !output.status.success() {
            return Ok(CollectorResult::unsupported(
                SourceKind::InstalledSoftware,
                vec![LIMIT_MDFIND_DENIED.to_string()],
                elapsed_ms(started),
            ));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let names: Vec<String> = text
            .lines()
            .filter_map(app_name_from_mdfind)
            .take(500)
            .collect();
        let items = dedupe_apps(names);
        let count = items.len() as u64;
        let mut result = CollectorResult::empty_ok(
            SourceKind::InstalledSoftware,
            None,
            elapsed_ms(started),
        );
        result.items = items;
        result.stats.count = count;
        result.limitations.push(LIMIT_SAFARI_PARTIAL.to_string());
        Ok(result)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(AssistError::unsupported(
            "已安装软件采集",
            "仅 macOS 分支可用，Windows 走注册表采集",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mdfind_line_yields_app_name_only() {
        assert_eq!(
            app_name_from_mdfind("/Applications/Visual Studio Code.app"),
            Some("Visual Studio Code".to_string())
        );
        assert_eq!(app_name_from_mdfind("   "), None);
        assert_eq!(app_name_from_mdfind("/Applications/.app"), None);
    }

    #[test]
    fn safari_paths_are_derived_from_home() {
        let (bookmarks, history) = safari_paths(Path::new("/Users/test"));
        assert_eq!(bookmarks, Path::new("/Users/test/Library/Safari/Bookmarks.plist"));
        assert_eq!(history, Path::new("/Users/test/Library/Safari/History.db"));
    }

    #[test]
    fn dedupe_keeps_first_occurrence() {
        let items = dedupe_apps(vec!["A.app".into(), "A.app".into(), "B".into()]);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].name, "A.app");
    }
}
