//! 已安装软件采集（PRD 4.3.1）。
//!
//! 统一先过授权门禁，再按平台读取：
//! - Windows：`HKLM` / `HKLM\WOW6432Node` / `HKCU` 的 `Uninstall` 键；
//! - 其他平台：返回 `unsupported`，等后续里程碑补 macOS / Linux。
//!
//! 只读注册表的「名称 / 版本 / 发布者 / 安装日期 / 安装范围」，不读取
//! 可执行文件内容，也不访问安装目录，输出里没有绝对路径。

use std::time::Instant;

use serde_json::json;

use crate::assistant::consent::{ConsentGate, Purpose};
use crate::assistant::error::AssistResult;
use crate::assistant::types::{
    CollectorResult, InstallScope, SoftwareItem, SoftwareKind, SourceKind, SourceStatus,
};
use crate::collectors::elapsed_ms;

/// 单次最多返回的条目数，避免注册表异常时拖垮界面。
pub const MAX_SOFTWARE_ITEMS: usize = 2000;
/// 名称与发布者的长度上限。
pub const MAX_FIELD_CHARS: usize = 160;

/// 便携版 / 绿色版不在注册表里的稳定限制代码。
pub const LIMIT_PORTABLE_APPS: &str = "portable_apps_not_covered";
/// Store 应用（Appx）尚未接入的稳定限制代码。
pub const LIMIT_STORE_APPS: &str = "store_apps_not_covered";
/// 部分注册表分支读取失败。
pub const LIMIT_REGISTRY_PARTIAL: &str = "registry_read_partial";
/// 条目数被截断。
pub const LIMIT_TRUNCATED: &str = "items_truncated";
/// 预算用尽。
pub const LIMIT_BUDGET: &str = "budget_exceeded";
/// 当前平台尚未实现。
pub const LIMIT_PLATFORM: &str = "platform_not_supported";

/// 采集已安装软件清单。
pub fn collect(gate: &ConsentGate<'_>) -> AssistResult<CollectorResult<SoftwareItem>> {
    gate.require(Purpose::Software)?;
    let started = Instant::now();

    let (mut items, mut limitations, failures) = platform::read_installed(started);
    items = dedup(items);
    items.sort_by_key(|item| item.name.to_lowercase());
    if items.len() > MAX_SOFTWARE_ITEMS {
        items.truncate(MAX_SOFTWARE_ITEMS);
        limitations.push(LIMIT_TRUNCATED.to_string());
    }

    let duration_ms = elapsed_ms(started);
    let status = if items.is_empty() && failures > 0 {
        SourceStatus::Error
    } else if failures > 0 || !limitations.is_empty() && limitations.iter().any(|l| l == LIMIT_REGISTRY_PARTIAL) {
        SourceStatus::Partial
    } else {
        SourceStatus::Ok
    };
    limitations.sort();
    limitations.dedup();

    let mut result = CollectorResult::empty_ok(SourceKind::InstalledSoftware, None, duration_ms);
    result.items = items;
    result.limitations = limitations;
    result.status = status;
    result.stats.count = result.items.len() as u64;

    gate.record_allowed(
        Purpose::Software,
        &json!({
            "status": result.status,
            "count": result.stats.count,
            "failures": failures,
        }),
    )?;
    Ok(result)
}

/// 去掉盘符路径与 UNC 路径片段；PRD 6.3 要求输出里不出现绝对路径。
pub fn strip_path_like(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let drive = c.is_ascii_alphabetic()
            && i + 2 < chars.len()
            && chars[i + 1] == ':'
            && (chars[i + 2] == '\\' || chars[i + 2] == '/');
        let unc = c == '\\' && i + 1 < chars.len() && chars[i + 1] == '\\';
        if drive || unc {
            while i < chars.len() && !chars[i].is_whitespace() {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// 把注册表里的原始值整理成可展示的文本：剥路径、去控制字符、压空白、截断。
pub fn clean_field(raw: &str) -> Option<String> {
    // 控制字符（含制表符）当分隔符处理，避免把两个词粘连成一个
    let flattened: String = strip_path_like(raw)
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let cleaned = flattened.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return None;
    }
    let trimmed: String = cleaned.chars().take(MAX_FIELD_CHARS).collect();
    Some(trimmed)
}

/// `YYYYMMDD` → `YYYY-MM-DD`；格式不对时返回 `None`，不猜。
pub fn parse_install_date(raw: &str) -> Option<String> {
    let digits = raw.trim();
    if digits.len() != 8 || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (year, rest) = digits.split_at(4);
    let (month, day) = rest.split_at(2);
    let month_num: u32 = month.parse().ok()?;
    let day_num: u32 = day.parse().ok()?;
    if !(1..=12).contains(&month_num) || !(1..=31).contains(&day_num) {
        return None;
    }
    Some(format!("{year}-{month}-{day}"))
}

/// 判断一条 Uninstall 记录是否应该跳过（补丁、系统组件、子项）。
pub fn should_skip(entry: &RawEntry) -> bool {
    if entry
        .display_name
        .as_deref()
        .and_then(clean_field)
        .is_none()
    {
        return true;
    }
    if entry.system_component == Some(1) {
        return true;
    }
    if entry.parent_key_name.is_some() || entry.release_type.is_some() {
        return true;
    }
    let name = entry.display_name.as_deref().unwrap_or("");
    let lower = name.to_lowercase();
    if lower.starts_with("update for ")
        || lower.starts_with("security update for ")
        || lower.starts_with("hotfix for ")
    {
        return true;
    }
    // Chrome 的「网页应用」（Gmail、YouTube…）会各占一条，按卸载命令识别
    if let Some(raw) = entry.uninstall_string.as_deref() {
        let lower = raw.to_lowercase();
        if lower.contains("chrome_proxy")
            || lower.contains("--app-id")
            || lower.contains("--uninstall-app-id")
        {
            return true;
        }
    }
    // KB5063878 这类补丁编号
    if lower.starts_with("kb") && lower[2..].chars().all(|c| c.is_ascii_digit()) && lower.len() > 3 {
        return true;
    }
    false
}

/// 按名称与发布者粗略归类；只用于聚合展示，不求精确。
pub fn classify_kind(name: &str, publisher: Option<&str>) -> SoftwareKind {
    let haystack = format!("{} {}", name, publisher.unwrap_or("")).to_lowercase();
    const RUNTIME_HINTS: [&str; 8] = [
        "runtime",
        "redistributable",
        ".net",
        "sdk",
        "visual c++",
        "jdk",
        "python",
        "node.js",
    ];
    if RUNTIME_HINTS.iter().any(|hint| haystack.contains(hint)) {
        return SoftwareKind::Runtime;
    }
    if haystack.contains(" driver") || haystack.ends_with("driver") {
        return SoftwareKind::Driver;
    }
    SoftwareKind::App
}

/// 同一名称 + 版本只保留一条；机器范围的优先于用户范围。
pub fn dedup(items: Vec<SoftwareItem>) -> Vec<SoftwareItem> {
    let mut seen: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut out: Vec<SoftwareItem> = Vec::with_capacity(items.len());
    for item in items {
        let key = format!(
            "{}\u{1}{}",
            item.name.to_lowercase(),
            item.version.as_deref().unwrap_or("")
        );
        match seen.get(&key).copied() {
            Some(index) => {
                if out[index].scope == InstallScope::User && item.scope == InstallScope::Machine {
                    out[index] = item;
                }
            }
            None => {
                seen.insert(key, out.len());
                out.push(item);
            }
        }
    }
    out
}

/// 注册表里一条记录的原始字段，便于纯函数测试。
#[derive(Debug, Clone, Default)]
pub struct RawEntry {
    pub display_name: Option<String>,
    pub display_version: Option<String>,
    pub publisher: Option<String>,
    pub install_date: Option<String>,
    pub system_component: Option<u32>,
    pub parent_key_name: Option<String>,
    pub release_type: Option<String>,
    pub uninstall_string: Option<String>,
}

impl RawEntry {
    /// 转成输出条目；返回 `None` 表示该记录应跳过。
    pub fn into_item(self, scope: InstallScope) -> Option<SoftwareItem> {
        if should_skip(&self) {
            return None;
        }
        let name = clean_field(self.display_name.as_deref()?)?;
        let publisher = self.publisher.as_deref().and_then(clean_field);
        let kind = classify_kind(&name, publisher.as_deref());
        Some(SoftwareItem {
            name,
            version: self.display_version.as_deref().and_then(clean_field),
            publisher,
            installed_at: self
                .install_date
                .as_deref()
                .and_then(parse_install_date),
            scope,
            kind,
        })
    }
}

#[cfg(windows)]
mod platform {
    use std::time::Instant;

    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};
    use winreg::RegKey;

    use super::{
        RawEntry, LIMIT_BUDGET, LIMIT_PLATFORM, LIMIT_PORTABLE_APPS, LIMIT_REGISTRY_PARTIAL,
        LIMIT_STORE_APPS,
    };
    use crate::assistant::types::{InstallScope, SoftwareItem};
    use crate::collectors::{elapsed_ms, COLLECTOR_BUDGET_MS};

    struct Hive {
        root: isize,
        path: &'static str,
        flags: u32,
        scope: InstallScope,
    }

    const HIVES: [Hive; 3] = [
        Hive {
            root: HKEY_LOCAL_MACHINE,
            path: r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            flags: KEY_READ | KEY_WOW64_64KEY,
            scope: InstallScope::Machine,
        },
        Hive {
            root: HKEY_LOCAL_MACHINE,
            path: r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            flags: KEY_READ | KEY_WOW64_32KEY,
            scope: InstallScope::Machine,
        },
        Hive {
            root: HKEY_CURRENT_USER,
            path: r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            flags: KEY_READ,
            scope: InstallScope::User,
        },
    ];

    fn read_string(key: &RegKey, name: &str) -> Option<String> {
        key.get_value::<String, _>(name).ok()
    }

    fn read_dword(key: &RegKey, name: &str) -> Option<u32> {
        key.get_value::<u32, _>(name).ok()
    }

    fn read_hive(hive: &Hive, started: Instant, items: &mut Vec<SoftwareItem>) -> Result<(), ()> {
        let root = RegKey::predef(hive.root);
        let key = match root.open_subkey_with_flags(hive.path, hive.flags) {
            Ok(key) => key,
            // 分支不存在（例如 32 位系统没有 WOW6432Node）不算失败
            Err(_) => return Ok(()),
        };
        for name in key.enum_keys().flatten() {
            if elapsed_ms(started) > COLLECTOR_BUDGET_MS {
                return Err(());
            }
            let Ok(sub) = key.open_subkey_with_flags(&name, hive.flags) else {
                continue;
            };
            let entry = RawEntry {
                display_name: read_string(&sub, "DisplayName"),
                display_version: read_string(&sub, "DisplayVersion"),
                publisher: read_string(&sub, "Publisher"),
                install_date: read_string(&sub, "InstallDate"),
                system_component: read_dword(&sub, "SystemComponent"),
                parent_key_name: read_string(&sub, "ParentKeyName"),
                release_type: read_string(&sub, "ReleaseType"),
                uninstall_string: read_string(&sub, "UninstallString"),
            };
            if let Some(item) = entry.into_item(hive.scope) {
                items.push(item);
            }
        }
        Ok(())
    }

    /// 返回（条目、限制代码、失败分支数）。
    pub fn read_installed(started: Instant) -> (Vec<SoftwareItem>, Vec<String>, usize) {
        let mut items = Vec::new();
        let mut limitations = vec![
            LIMIT_PORTABLE_APPS.to_string(),
            LIMIT_STORE_APPS.to_string(),
        ];
        let mut failures = 0usize;

        for hive in &HIVES {
            match read_hive(hive, started, &mut items) {
                Ok(()) => {}
                Err(()) => {
                    limitations.push(LIMIT_BUDGET.to_string());
                    failures += 1;
                    break;
                }
            }
        }

        if failures > 0 && items.is_empty() {
            limitations.push(LIMIT_PLATFORM.to_string());
        } else if failures > 0 {
            limitations.push(LIMIT_REGISTRY_PARTIAL.to_string());
        }
        (items, limitations, failures)
    }
}

#[cfg(not(windows))]
mod platform {
    use std::time::Instant;

    use super::{SoftwareItem, LIMIT_PLATFORM};
    use crate::assistant::types::SourceStatus;

    pub fn read_installed(_started: Instant) -> (Vec<SoftwareItem>, Vec<String>, usize) {
        let _ = SourceStatus::Unsupported;
        (Vec::new(), vec![LIMIT_PLATFORM.to_string()], 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::store::Store;

    fn entry(name: &str) -> RawEntry {
        RawEntry {
            display_name: Some(name.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn requires_consent_first() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        let err = collect(&gate).unwrap_err();
        assert_eq!(err.code, "ASSIST_CONSENT_MISSING");
        assert_eq!(store.audit_count("consent.check.software").unwrap(), 1);
    }

    #[test]
    fn after_consent_records_audit_and_reports_source() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Software, json!({})).unwrap();
        let out = collect(&gate).unwrap();
        assert_eq!(out.source, SourceKind::InstalledSoftware);
        assert_ne!(out.status, SourceStatus::Unsupported);
        assert!(out.collected_at.contains('T'));
        assert_eq!(out.stats.count, out.items.len() as u64);
        assert_eq!(store.audit_count("consent.check.software").unwrap(), 1);
    }

    #[test]
    fn skips_updates_system_components_and_children() {
        let mut hotfix = entry("KB5063878");
        assert!(should_skip(&hotfix));
        hotfix = entry("Security Update for Windows (KB123)");
        assert!(should_skip(&hotfix));
        let mut system = entry("Contoso Helper");
        system.system_component = Some(1);
        assert!(should_skip(&system));
        let mut child = entry("Contoso Sub");
        child.parent_key_name = Some("Contoso".into());
        assert!(should_skip(&child));
        let mut patch = entry("Contoso Patch");
        patch.release_type = Some("Security Update".into());
        assert!(should_skip(&patch));
        assert!(!should_skip(&entry("Visual Studio Code")));
    }

    #[test]
    fn cleans_fields_and_rejects_blank_names() {
        assert_eq!(clean_field("  Visual\tStudio\u{0007}  Code  "), Some("Visual Studio Code".into()));
        assert_eq!(clean_field("   "), None);
        let blank = RawEntry { display_name: Some(" ".into()), ..Default::default() };
        assert!(blank.into_item(InstallScope::Machine).is_none());
    }

    #[test]
    fn strips_drive_and_unc_paths() {
        assert_eq!(
            strip_path_like("Contoso Ltd. C:\\Users\\a\\AppData").trim(),
            "Contoso Ltd."
        );
        assert_eq!(strip_path_like("Vendor\\\\server\\share").trim(), "Vendor");
        // 反斜杠不是路径时不误伤
        assert_eq!(strip_path_like("Google\\Chrome"), "Google\\Chrome");
    }

    #[test]
    fn skips_chrome_web_apps() {
        let mut app = entry("Gmail");
        app.uninstall_string = Some(r#""C:\Program Files\Google\Chrome\Application\chrome_proxy.exe" --profile-directory=Default --app-id=abc"#.into());
        assert!(should_skip(&app));
        let mut normal = entry("Google Chrome");
        normal.uninstall_string = Some(r#""C:\Program Files\Google\Chrome\Application\chrome.exe""#.into());
        assert!(!should_skip(&normal));
    }

    #[test]
    fn parses_install_date_only_when_valid() {
        assert_eq!(parse_install_date("20260311"), Some("2026-03-11".into()));
        assert_eq!(parse_install_date("20261311"), None);
        assert_eq!(parse_install_date("2026-03-11"), None);
        assert_eq!(parse_install_date("202603"), None);
    }

    #[test]
    fn classifies_runtime_and_app() {
        assert_eq!(classify_kind("Microsoft Visual C++ Redistributable", Some("Microsoft")), SoftwareKind::Runtime);
        assert_eq!(classify_kind("Visual Studio Code", Some("Microsoft Corporation")), SoftwareKind::App);
        assert_eq!(classify_kind("NVIDIA Graphics Driver", None), SoftwareKind::Driver);
    }

    #[test]
    fn dedups_same_name_and_version_preferring_machine_scope() {
        let user = RawEntry {
            display_name: Some("Contoso App".into()),
            display_version: Some("1.0".into()),
            ..Default::default()
        }
        .into_item(InstallScope::User)
        .unwrap();
        let machine = RawEntry {
            display_name: Some("Contoso App".into()),
            display_version: Some("1.0".into()),
            ..Default::default()
        }
        .into_item(InstallScope::Machine)
        .unwrap();
        let newer = RawEntry {
            display_name: Some("Contoso App".into()),
            display_version: Some("2.0".into()),
            ..Default::default()
        }
        .into_item(InstallScope::User)
        .unwrap();

        let out = dedup(vec![user, machine, newer]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].scope, InstallScope::Machine);
    }

    #[test]
    fn raw_entry_keeps_version_publisher_and_date() {
        let item = RawEntry {
            display_name: Some("Contoso App".into()),
            display_version: Some("1.2.3".into()),
            publisher: Some("Contoso Ltd.".into()),
            install_date: Some("20260311".into()),
            ..Default::default()
        }
        .into_item(InstallScope::Machine)
        .unwrap();
        assert_eq!(item.name, "Contoso App");
        assert_eq!(item.version.as_deref(), Some("1.2.3"));
        assert_eq!(item.publisher.as_deref(), Some("Contoso Ltd."));
        assert_eq!(item.installed_at.as_deref(), Some("2026-03-11"));
    }
}
