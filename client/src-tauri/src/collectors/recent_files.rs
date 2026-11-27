//! 最近文件统计（PRD 4.3.4）。
//!
//! 只统计「数量 + 扩展名分布」，默认不返回文件名与路径。Windows 读取
//! `%APPDATA%\Microsoft\Windows\Recent` 下的快捷方式，扩展名从快捷方式里
//! 记录的原始文件名推断；macOS 与 Linux 在 M1 返回 `platform_not_supported`。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Instant, SystemTime};

use serde_json::json;

use crate::assistant::consent::{ConsentGate, Purpose};
use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::types::{
    CollectorResult, CollectorStats, ExtensionCount, RecentFileStats, SourceKind, SourceStatus,
};
use crate::collectors::{clamp_window_days, elapsed_ms};

/// 只读取快捷方式，不读取文件本体。
pub const LIMIT_LINK_FILES_ONLY: &str = "link_files_only";
/// 扩展名由快捷方式内容推断，可能缺失。
pub const LIMIT_EXTENSION_HEURISTIC: &str = "extension_from_link_heuristic";
/// 不采集文件名与完整路径。
pub const LIMIT_NAMES_NOT_COLLECTED: &str = "names_not_collected";
/// 非 Windows 平台暂不支持。
pub const LIMIT_PLATFORM_NOT_SUPPORTED: &str = "platform_not_supported";
/// 系统最近列表为空（可能被关闭或已清理）。
pub const LIMIT_RECENT_LIST_EMPTY: &str = "recent_list_empty";

/// 最多扫描的快捷方式数量。
pub const MAX_LINK_FILES: usize = 5000;
/// 单个快捷方式最多读取的字节数。
pub const MAX_SCAN_BYTES: u64 = 64 * 1024;
/// 返回的扩展名种类上限，其余归入 `other`。
pub const MAX_EXTENSIONS: usize = 12;

/// 最近文件目录（仅 Windows）。
pub fn recent_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    let dir = PathBuf::from(appdata)
        .join("Microsoft")
        .join("Windows")
        .join("Recent");
    dir.is_dir().then_some(dir)
}

/// 从快捷方式的 UTF-16LE 字符串里推断原始扩展名。
pub fn ext_from_link_bytes(bytes: &[u8]) -> Option<String> {
    let mut best: Option<String> = None;
    let mut run: Vec<u8> = Vec::new();
    let mut i = 0;
    while i + 1 < bytes.len() {
        let lo = bytes[i];
        let hi = bytes[i + 1];
        if hi == 0 && (0x20..0x7f).contains(&lo) {
            run.push(lo);
            i += 2;
        } else {
            if let Some(ext) = ext_from_ascii(&run) {
                best = Some(ext);
            }
            run.clear();
            i += 2;
        }
    }
    if let Some(ext) = ext_from_ascii(&run) {
        best = Some(ext);
    }
    best
}

fn ext_from_ascii(run: &[u8]) -> Option<String> {
    if run.len() < 5 {
        return None;
    }
    let text = std::str::from_utf8(run).ok()?;
    let ext = text.rsplit('.').next()?;
    if ext.len() < 2 || ext.len() > 8 || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    if ext.eq_ignore_ascii_case("lnk") {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

/// 把扩展名计数整理成结果结构。
pub fn summarize(
    total_files: u64,
    total_dirs: u64,
    exts: &BTreeMap<String, u64>,
) -> RecentFileStats {
    let mut pairs: Vec<(String, u64)> = exts.iter().map(|(k, v)| (k.clone(), *v)).collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut ext_counts: Vec<ExtensionCount> = pairs
        .iter()
        .take(MAX_EXTENSIONS)
        .map(|(ext, count)| ExtensionCount {
            ext: ext.clone(),
            count: *count,
        })
        .collect();
    let rest: u64 = pairs.iter().skip(MAX_EXTENSIONS).map(|(_, c)| *c).sum();
    if rest > 0 {
        ext_counts.push(ExtensionCount {
            ext: "other".to_string(),
            count: rest,
        });
    }
    RecentFileStats {
        total_files,
        total_dirs,
        ext_counts,
    }
}

/// 采集最近文件统计。
pub fn collect(
    gate: &ConsentGate<'_>,
    window_days: Option<u32>,
) -> AssistResult<CollectorResult<RecentFileStats>> {
    gate.require(Purpose::RecentFiles)?;
    let started = Instant::now();
    let days = clamp_window_days(window_days);

    #[cfg(windows)]
    let scanned = scan_recent(days)?;
    #[cfg(not(windows))]
    let scanned: Option<Scanned> = None;

    let (items, status, limitations) = match scanned {
        None => (
            RecentFileStats::default(),
            SourceStatus::Unsupported,
            vec![
                LIMIT_PLATFORM_NOT_SUPPORTED.to_string(),
                LIMIT_LINK_FILES_ONLY.to_string(),
            ],
        ),
        Some(scanned) => {
            let stats = summarize(scanned.total_files, scanned.total_dirs, &scanned.exts);
            let mut limitations = vec![
                LIMIT_LINK_FILES_ONLY.to_string(),
                LIMIT_EXTENSION_HEURISTIC.to_string(),
                LIMIT_NAMES_NOT_COLLECTED.to_string(),
            ];
            if scanned.total_files == 0 {
                limitations.push(LIMIT_RECENT_LIST_EMPTY.to_string());
            }
            (stats, SourceStatus::Ok, limitations)
        }
    };

    let count = u64::from(items.total_files);
    let result = CollectorResult {
        source: SourceKind::RecentFiles,
        status,
        collected_at: crate::assistant::types::now_iso(),
        window: Some(crate::collectors::window_from_days(days)),
        items: vec![items],
        stats: CollectorStats {
            count,
            duration_ms: elapsed_ms(started),
        },
        limitations,
        error: None,
    };

    gate.record_allowed(
        Purpose::RecentFiles,
        &json!({
            "status": result.status,
            "window_days": days,
            "total_files": count,
            "extensions": result.items.first().map(|s| s.ext_counts.len()).unwrap_or(0),
        }),
    )?;
    Ok(result)
}

/// 扫描结果。
pub struct Scanned {
    pub total_files: u64,
    pub total_dirs: u64,
    pub exts: BTreeMap<String, u64>,
}

#[cfg(windows)]
fn scan_recent(days: u32) -> AssistResult<Option<Scanned>> {
    match recent_dir() {
        Some(dir) => scan_dir(&dir, days).map(Some),
        None => Ok(None),
    }
}

#[cfg(windows)]
fn scan_dir(dir: &std::path::Path, days: u32) -> AssistResult<Scanned> {
    let since = SystemTime::now() - std::time::Duration::from_secs(u64::from(days) * 86_400);
    let mut scanned = Scanned {
        total_files: 0,
        total_dirs: 0,
        exts: BTreeMap::new(),
    };

    let entries = std::fs::read_dir(dir)
        .map_err(|e| AssistError::internal("读取最近文件目录", e))?;
    for entry in entries.flatten().take(MAX_LINK_FILES) {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            scanned.total_dirs += 1;
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if modified < since {
            continue;
        }
        if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| !e.eq_ignore_ascii_case("lnk"))
            .unwrap_or(true)
        {
            continue;
        }
        scanned.total_files += 1;
        if let Some(ext) = read_link_extension(&path) {
            *scanned.exts.entry(ext).or_insert(0) += 1;
        }
    }
    Ok(scanned)
}

#[cfg(windows)]
fn read_link_extension(path: &std::path::Path) -> Option<String> {
    use std::io::Read;
    let file = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    file.take(MAX_SCAN_BYTES).read_to_end(&mut buf).ok()?;
    ext_from_link_bytes(&buf)
}

#[cfg(not(windows))]
fn scan_recent(_days: u32) -> AssistResult<Option<Scanned>> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(text: &str) -> Vec<u8> {
        text.encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect::<Vec<u8>>()
    }

    #[test]
    fn requires_consent() {
        let store = crate::assistant::store::Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        assert_eq!(
            collect(&gate, Some(7)).unwrap_err().code,
            "ASSIST_CONSENT_MISSING"
        );
    }

    #[test]
    fn extracts_extension_from_utf16_link() {
        let mut bytes = vec![0u8; 16];
        bytes.extend(utf16(r"C:\Users\me\Documents\季度报告.docx"));
        bytes.extend([0x00, 0x00, 0x01, 0x02]);
        bytes.extend(utf16(r"C:\Users\me\Pictures\cover.PNG"));
        assert_eq!(ext_from_link_bytes(&bytes), Some("png".to_string()));
    }

    #[test]
    fn ignores_lnk_and_short_runs() {
        assert_eq!(ext_from_link_bytes(&utf16("a.lnk")), None);
        assert_eq!(ext_from_link_bytes(&utf16("x.y")), None);
        assert_eq!(ext_from_link_bytes(&[1, 2, 3, 4]), None);
    }

    #[test]
    fn summarize_orders_and_folds_tail() {
        let mut exts = BTreeMap::new();
        for i in 0..14 {
            exts.insert(format!("e{i}"), (i as u64) + 1);
        }
        exts.insert("pdf".to_string(), 50);
        let stats = summarize(100, 2, &exts);
        assert_eq!(stats.total_files, 100);
        assert_eq!(stats.total_dirs, 2);
        assert_eq!(stats.ext_counts[0].ext, "pdf");
        assert_eq!(stats.ext_counts[0].count, 50);
        assert_eq!(stats.ext_counts.len(), MAX_EXTENSIONS + 1);
        assert_eq!(stats.ext_counts.last().unwrap().ext, "other");
        assert_eq!(stats.ext_counts.last().unwrap().count, 3 + 2 + 1);
    }

    #[cfg(windows)]
    #[test]
    fn scans_directory_and_counts_extensions() {
        let dir = std::env::temp_dir().join(format!("hm-recent-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, target: &str| {
            let mut bytes = vec![0u8; 8];
            bytes.extend(target.encode_utf16().flat_map(|u| u.to_le_bytes()));
            std::fs::write(dir.join(name), bytes).unwrap();
        };
        write("a.lnk", r"C:\docs\plan.pdf");
        write("b.lnk", r"C:\docs\report.docx");
        write("c.lnk", r"C:\docs\notes.pdf");
        write("skip.txt", r"C:\docs\ignored.pdf");

        let scanned = scan_dir(&dir, 3650).unwrap();
        assert_eq!(scanned.total_files, 3);
        assert_eq!(scanned.exts.get("pdf"), Some(&2));
        assert_eq!(scanned.exts.get("docx"), Some(&1));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn windows_scan_returns_entries_or_empty() {
        let store = crate::assistant::store::Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::RecentFiles, json!({})).unwrap();
        let out = collect(&gate, Some(30)).unwrap();
        if recent_dir().is_some() {
            assert_eq!(out.status, SourceStatus::Ok);
            assert_eq!(out.items.len(), 1);
            assert!(out
                .limitations
                .contains(&LIMIT_NAMES_NOT_COLLECTED.to_string()));
        } else {
            assert_eq!(out.status, SourceStatus::Unsupported);
        }
        assert_eq!(store.audit_count("consent.check.recent_files").unwrap(), 1);
    }
}
