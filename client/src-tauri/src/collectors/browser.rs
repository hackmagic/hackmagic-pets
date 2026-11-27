//! 浏览器收藏夹与历史采集（PRD 4.3.2）。
//!
//! 读取策略：浏览器运行时数据库被锁，统一复制到临时目录再只读打开，
//! 解析完删除临时文件；禁止写回原库。输出按域名聚合，不返回逐条 URL。
//! 单个浏览器失败只降级该条目的 `status`，不影响其他浏览器。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::json;

use crate::assistant::consent::{ConsentGate, Purpose};
use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::types::{
    BookmarkAggregate, BrowserCollection, BrowserProfile, DomainCount, DomainStat, HistoryAggregate,
    SourceKind, SourceStatus,
};
use crate::collectors::{clamp_window_days, elapsed_ms, window_from_days};

/// 浏览器未安装或没有可用配置档。
pub const LIMIT_NOT_INSTALLED: &str = "browser_not_installed";
/// 数据库被占用，复制失败。
pub const LIMIT_LOCKED: &str = "profile_locked";
/// 数据库结构不认识或查询失败。
pub const LIMIT_READ_FAILED: &str = "database_read_failed";
/// 用户没有勾选历史。
pub const LIMIT_HISTORY_NOT_REQUESTED: &str = "history_not_requested";
/// 用户没有勾选书签。
pub const LIMIT_BOOKMARKS_NOT_REQUESTED: &str = "bookmarks_not_requested";
/// 域名条数被截断。
pub const LIMIT_TRUNCATED: &str = "domains_truncated";
/// 书签解析失败。
pub const LIMIT_BOOKMARKS_FAILED: &str = "bookmarks_parse_failed";
/// 当前平台尚未实现。
pub const LIMIT_PLATFORM: &str = "platform_not_supported";

/// 每个配置档最多保留的域名数。
pub const MAX_DOMAINS_PER_PROFILE: usize = 200;
/// 每个浏览器最多读取的配置档数。
pub const MAX_PROFILES_PER_BROWSER: usize = 12;
/// 单次最多扫描的历史记录条数。
pub const MAX_VISITS_SCANNED: i64 = 200_000;
/// 书签聚合最多保留的域名数。
pub const MAX_BOOKMARK_DOMAINS: usize = 50;

/// Chromium 时间戳（1601-01-01 起的微秒）换成 Unix 秒。
pub fn chrome_time_to_unix_secs(micros: i64) -> Option<i64> {
    if micros <= 0 {
        return None;
    }
    Some(micros / 1_000_000 - 11_644_473_600)
}

/// Unix 秒换成 Chromium 时间戳，用于查询下界。
pub fn unix_secs_to_chrome_time(secs: i64) -> i64 {
    (secs + 11_644_473_600) * 1_000_000
}

/// 从 URL 取归一化域名：小写、去 `www.`、只留 http/https。
pub fn domain_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?.to_lowercase();
    let trimmed = host.strip_prefix("www.").unwrap_or(&host).to_string();
    if trimmed.is_empty() || !trimmed.contains('.') {
        return None;
    }
    Some(trimmed)
}

/// 一条历史访问（URL + 时间 + 停留时长）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Visit {
    pub url: String,
    pub at_unix: i64,
    pub duration_ms: u64,
}

/// 把访问记录聚合成域名统计与 24 小时分布。
pub fn aggregate_history(visits: &[Visit]) -> Option<HistoryAggregate> {
    aggregate_history_with_truncation(visits).0
}

/// 同 [`aggregate_history`]，额外返回域名是否被截断。
pub fn aggregate_history_with_truncation(visits: &[Visit]) -> (Option<HistoryAggregate>, bool) {
    if visits.is_empty() {
        return (None, false);
    }
    struct Acc {
        visits: u64,
        duration_ms: u64,
        first: i64,
        last: i64,
    }
    let mut by_domain: HashMap<String, Acc> = HashMap::new();
    let mut hour_histogram = vec![0u32; 24];
    let offset = local_offset();

    for visit in visits {
        let Some(domain) = domain_of(&visit.url) else {
            continue;
        };
        if let Some(hour) = hour_of(visit.at_unix, offset) {
            hour_histogram[hour as usize] = hour_histogram[hour as usize].saturating_add(1);
        }
        let entry = by_domain.entry(domain).or_insert(Acc {
            visits: 0,
            duration_ms: 0,
            first: visit.at_unix,
            last: visit.at_unix,
        });
        entry.visits += 1;
        entry.duration_ms = entry.duration_ms.saturating_add(visit.duration_ms);
        entry.first = entry.first.min(visit.at_unix);
        entry.last = entry.last.max(visit.at_unix);
    }

    let mut domains: Vec<DomainStat> = by_domain
        .into_iter()
        .map(|(domain, acc)| DomainStat {
            domain,
            visits: acc.visits,
            minutes_est: ((acc.duration_ms + 30_000) / 60_000) as u32,
            first_seen: date_of(acc.first, offset),
            last_seen: date_of(acc.last, offset),
        })
        .collect();
    domains.sort_by(|a, b| b.visits.cmp(&a.visits).then_with(|| a.domain.cmp(&b.domain)));
    let truncated = domains.len() > MAX_DOMAINS_PER_PROFILE;
    domains.truncate(MAX_DOMAINS_PER_PROFILE);

    (
        Some(HistoryAggregate {
            rows: visits.len() as u64,
            domains,
            hour_histogram,
        }),
        truncated,
    )
}

/// 把书签 URL 列表聚合成域名计数。
pub fn aggregate_bookmarks(urls: &[String]) -> BookmarkAggregate {
    let mut counts: HashMap<String, u64> = HashMap::new();
    for url in urls {
        if let Some(domain) = domain_of(url) {
            *counts.entry(domain).or_insert(0) += 1;
        }
    }
    let mut top_domains: Vec<DomainCount> = counts
        .into_iter()
        .map(|(domain, count)| DomainCount { domain, count })
        .collect();
    top_domains.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.domain.cmp(&b.domain)));
    top_domains.truncate(MAX_BOOKMARK_DOMAINS);
    BookmarkAggregate {
        count: urls.len() as u64,
        top_domains,
    }
}

/// 递归收集 Chrome 系 `Bookmarks` JSON 里的 URL。
pub fn chrome_bookmark_urls(root: &serde_json::Value) -> Vec<String> {
    fn walk(node: &serde_json::Value, out: &mut Vec<String>) {
        if let Some(url) = node.get("url").and_then(|v| v.as_str()) {
            out.push(url.to_string());
        }
        if let Some(children) = node.get("children").and_then(|v| v.as_array()) {
            for child in children {
                walk(child, out);
            }
        }
    }
    let mut out = Vec::new();
    for key in ["bookmark_bar", "other", "synced"] {
        if let Some(node) = root.get("roots").and_then(|r| r.get(key)) {
            walk(node, &mut out);
        }
    }
    out
}

fn local_offset() -> Option<time::UtcOffset> {
    time::UtcOffset::current_local_offset().ok()
}

fn hour_of(unix: i64, offset: Option<time::UtcOffset>) -> Option<u8> {
    let dt = time::OffsetDateTime::from_unix_timestamp(unix).ok()?;
    let dt = match offset {
        Some(off) => dt.to_offset(off),
        None => dt,
    };
    Some(u8::from(dt.hour()))
}

fn date_of(unix: i64, offset: Option<time::UtcOffset>) -> String {
    let Ok(dt) = time::OffsetDateTime::from_unix_timestamp(unix) else {
        return String::new();
    };
    let dt = match offset {
        Some(off) => dt.to_offset(off),
        None => dt,
    };
    format!(
        "{:04}-{:02}-{:02}",
        dt.year(),
        u8::from(dt.month()),
        dt.day()
    )
}

/// 复制到临时目录后只读打开，返回连接与临时目录句柄。
pub struct TempCopy {
    dir: PathBuf,
    pub path: PathBuf,
}

impl TempCopy {
    /// 复制 `source`（以及同名的 `-wal`）到临时目录。
    pub fn new(source: &Path) -> std::io::Result<Self> {
        let dir = std::env::temp_dir().join(format!("hackmagic-assist-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir)?;
        let file_name = source
            .file_name()
            .map(|n| n.to_owned())
            .unwrap_or_else(|| std::ffi::OsString::from("db.sqlite"));
        let path = dir.join(&file_name);
        std::fs::copy(source, &path)?;
        for suffix in ["-wal", "-shm"] {
            let sidecar = source.with_file_name(format!("{}{}", file_name.to_string_lossy(), suffix));
            if sidecar.exists() {
                let _ = std::fs::copy(&sidecar, dir.join(sidecar.file_name().unwrap()));
            }
        }
        Ok(Self { dir, path })
    }

    /// 打开临时副本。副本用完即删，因此允许读写：只读打开带 `-wal` 的库会因缺少
    /// 可写的 `-shm` 而失败，读写打开则能让 SQLite 自行做 WAL 恢复。
    pub fn open_read_only(&self) -> rusqlite::Result<rusqlite::Connection> {
        match rusqlite::Connection::open_with_flags(
            &self.path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) {
            Ok(conn) => Ok(conn),
            Err(_) => rusqlite::Connection::open_with_flags(
                &self.path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ),
        }
    }
}

impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// 采集浏览器数据。
pub fn collect(
    gate: &ConsentGate<'_>,
    window_days: Option<u32>,
    include_history: bool,
    include_bookmarks: bool,
) -> AssistResult<BrowserCollection> {
    if !include_history && !include_bookmarks {
        return Err(AssistError::invalid_arg(
            "includeHistory",
            "历史与书签至少选择一项",
        ));
    }
    gate.require(Purpose::Browser)?;
    let started = Instant::now();
    let days = clamp_window_days(window_days);
    let window = window_from_days(days);
    let window_start_unix = window_start_secs(days);

    let mut limitations = Vec::new();
    if !include_history {
        limitations.push(LIMIT_HISTORY_NOT_REQUESTED.to_string());
    }
    if !include_bookmarks {
        limitations.push(LIMIT_BOOKMARKS_NOT_REQUESTED.to_string());
    }

    let targets = platform::discover(days);
    let mut browsers: Vec<BrowserProfile> = Vec::new();
    let mut found_any = false;

    for target in targets {
        let mut reads_failed = 0usize;
        found_any = true;
        let mut profile = BrowserProfile {
            id: target.browser.to_string(),
            profile: target.profile.clone(),
            status: SourceStatus::Ok,
            window_days: days,
            history: None,
            bookmarks: None,
            limitations: Vec::new(),
        };
        if include_history {
            match read_history(&target, window_start_unix) {
                Ok((Some(aggregate), truncated)) => {
                    profile.history = Some(aggregate);
                    if truncated {
                        profile.limitations.push(LIMIT_TRUNCATED.to_string());
                    }
                }
                Ok((None, _)) => {}
                Err(code) => {
                    reads_failed += 1;
                    profile.limitations.push(code.to_string());
                    profile.status = SourceStatus::Partial;
                }
            }
        }
        if include_bookmarks {
            match read_bookmarks(&target) {
                Ok(Some(aggregate)) => profile.bookmarks = Some(aggregate),
                Ok(None) => {}
                Err(code) => {
                    reads_failed += 1;
                    profile.limitations.push(code.to_string());
                    if profile.status == SourceStatus::Ok {
                        profile.status = SourceStatus::Partial;
                    }
                }
            }
        }
        if profile.history.is_none() && profile.bookmarks.is_none() && reads_failed > 0 {
            profile.status = SourceStatus::Error;
        }
        profile.limitations.sort();
        profile.limitations.dedup();
        browsers.push(profile);
    }

    if !found_any {
        limitations.push(LIMIT_NOT_INSTALLED.to_string());
        limitations.push(LIMIT_PLATFORM.to_string());
    }

    let collection = BrowserCollection {
        source: SourceKind::Browser,
        collected_at: crate::assistant::types::now_iso(),
        window: Some(window),
        browsers,
        limitations,
    };

    gate.record_allowed(
        Purpose::Browser,
        &json!({
            "status": if found_any { "ok" } else { "unsupported" },
            "window_days": days,
            "include_history": include_history,
            "include_bookmarks": include_bookmarks,
            "profiles": collection.browsers.len(),
            "rows": collection
                .browsers
                .iter()
                .filter_map(|b| b.history.as_ref().map(|h| h.rows))
                .sum::<u64>(),
            "duration_ms": elapsed_ms(started),
        }),
    )?;
    Ok(collection)
}

fn window_start_secs(days: u32) -> i64 {
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    now - i64::from(days) * 86_400
}

fn read_history(
    target: &platform::Target,
    window_start_unix: i64,
) -> Result<(Option<HistoryAggregate>, bool), &'static str> {
    let Some(db) = target.history_path.as_deref() else {
        return Ok((None, false));
    };
    let copy = TempCopy::new(db).map_err(|_| LIMIT_LOCKED)?;
    let conn = copy.open_read_only().map_err(|_| LIMIT_READ_FAILED)?;
    let visits = match target.browser {
        "firefox" => read_firefox_visits(&conn, window_start_unix)?,
        _ => read_chromium_visits(&conn, window_start_unix)?,
    };
    Ok(aggregate_history_with_truncation(&visits))
}

fn read_chromium_visits(
    conn: &rusqlite::Connection,
    window_start_unix: i64,
) -> Result<Vec<Visit>, &'static str> {
    let lower = unix_secs_to_chrome_time(window_start_unix);
    let mut stmt = conn
        .prepare(
            "SELECT u.url, v.visit_time, COALESCE(v.visit_duration, 0)
             FROM visits v JOIN urls u ON u.id = v.url
             WHERE v.visit_time >= ?1
             ORDER BY v.visit_time DESC
             LIMIT ?2",
        )
        .map_err(|_| LIMIT_READ_FAILED)?;
    let rows = stmt
        .query_map(rusqlite::params![lower, MAX_VISITS_SCANNED], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(|_| LIMIT_READ_FAILED)?;
    let mut visits = Vec::new();
    for row in rows.flatten() {
        let Some(unix) = chrome_time_to_unix_secs(row.1) else {
            continue;
        };
        visits.push(Visit {
            url: row.0,
            at_unix: unix,
            duration_ms: (row.2.max(0) / 1_000) as u64,
        });
    }
    Ok(visits)
}

fn read_firefox_visits(
    conn: &rusqlite::Connection,
    window_start_unix: i64,
) -> Result<Vec<Visit>, &'static str> {
    let lower = window_start_unix * 1_000_000;
    let mut stmt = conn
        .prepare(
            "SELECT p.url, v.visit_date
             FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
             WHERE v.visit_date >= ?1
             ORDER BY v.visit_date DESC
             LIMIT ?2",
        )
        .map_err(|_| LIMIT_READ_FAILED)?;
    let rows = stmt
        .query_map(rusqlite::params![lower, MAX_VISITS_SCANNED], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|_| LIMIT_READ_FAILED)?;
    let mut visits = Vec::new();
    for row in rows.flatten() {
        let unix = row.1 / 1_000_000;
        if unix < window_start_unix {
            continue;
        }
        visits.push(Visit {
            url: row.0,
            at_unix: unix,
            duration_ms: 0,
        });
    }
    Ok(visits)
}

fn read_bookmarks(
    target: &platform::Target,
) -> Result<Option<BookmarkAggregate>, &'static str> {
    if target.browser == "firefox" {
        let Some(db) = target.bookmarks_path.as_deref() else {
            return Ok(None);
        };
        let copy = TempCopy::new(db).map_err(|_| LIMIT_LOCKED)?;
        let conn = copy.open_read_only().map_err(|_| LIMIT_READ_FAILED)?;
        let mut stmt = conn
            .prepare(
                "SELECT p.url
                 FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk
                 WHERE b.type = 1 AND p.url IS NOT NULL",
            )
            .map_err(|_| LIMIT_READ_FAILED)?;
        let urls: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|_| LIMIT_READ_FAILED)?
            .flatten()
            .collect();
        return Ok(Some(aggregate_bookmarks(&urls)));
    }

    let Some(path) = target.bookmarks_path.as_deref() else {
        return Ok(None);
    };
    let raw = std::fs::read_to_string(path).map_err(|_| LIMIT_LOCKED)?;
    let json: serde_json::Value = serde_json::from_str(&raw).map_err(|_| LIMIT_BOOKMARKS_FAILED)?;
    let urls = chrome_bookmark_urls(&json);
    Ok(Some(aggregate_bookmarks(&urls)))
}

/// 平台相关的配置档发现。Windows 先做；其他平台返回空表。
#[cfg(windows)]
mod platform {
    use std::path::PathBuf;

    use super::MAX_PROFILES_PER_BROWSER;

    /// 一个待读取的配置档。
    pub struct Target {
        pub browser: &'static str,
        pub profile: String,
        pub history_path: Option<PathBuf>,
        pub bookmarks_path: Option<PathBuf>,
    }

    fn local_app_data() -> Option<PathBuf> {
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from)
    }

    fn roaming_app_data() -> Option<PathBuf> {
        std::env::var_os("APPDATA").map(PathBuf::from)
    }

    fn chromium_profiles(
        browser: &'static str,
        root: PathBuf,
        out: &mut Vec<Target>,
    ) {
        let Ok(entries) = std::fs::read_dir(&root) else {
            return;
        };
        let mut profiles: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if !path.is_dir() {
                    return None;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "Default" || name.starts_with("Profile ") {
                    Some(path)
                } else {
                    None
                }
            })
            .collect();
        profiles.sort();
        for path in profiles.into_iter().take(MAX_PROFILES_PER_BROWSER) {
            let profile = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "Default".to_string());
            let history = path.join("History");
            let bookmarks = path.join("Bookmarks");
            out.push(Target {
                browser,
                profile,
                history_path: history.exists().then_some(history),
                bookmarks_path: bookmarks.exists().then_some(bookmarks),
            });
        }
    }

    fn firefox_profiles(out: &mut Vec<Target>) {
        let Some(base) = roaming_app_data().map(|p| p.join("Mozilla").join("Firefox").join("Profiles"))
        else {
            return;
        };
        let Ok(entries) = std::fs::read_dir(&base) else {
            return;
        };
        let mut profiles: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.join("places.sqlite").exists())
            .collect();
        profiles.sort();
        for path in profiles.into_iter().take(MAX_PROFILES_PER_BROWSER) {
            let profile = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "default".to_string());
            out.push(Target {
                browser: "firefox",
                profile,
                history_path: Some(path.join("places.sqlite")),
                bookmarks_path: Some(path.join("places.sqlite")),
            });
        }
    }

    /// 发现本机可读的配置档；返回空表示没有找到已安装的浏览器。
    pub fn discover(_days: u32) -> Vec<Target> {
        let mut out = Vec::new();
        if let Some(base) = local_app_data() {
            chromium_profiles(
                "chrome",
                base.join("Google").join("Chrome").join("User Data"),
                &mut out,
            );
            chromium_profiles(
                "edge",
                base.join("Microsoft").join("Edge").join("User Data"),
                &mut out,
            );
            chromium_profiles(
                "brave",
                base.join("BraveSoftware").join("Brave-Browser").join("User Data"),
                &mut out,
            );
            chromium_profiles(
                "chromium",
                base.join("Chromium").join("User Data"),
                &mut out,
            );
        }
        firefox_profiles(&mut out);
        out
    }
}

#[cfg(not(windows))]
mod platform {
    /// 一个待读取的配置档。
    pub struct Target {
        pub browser: &'static str,
        pub profile: String,
        pub history_path: Option<std::path::PathBuf>,
        pub bookmarks_path: Option<std::path::PathBuf>,
    }

    pub fn discover(_days: u32) -> Vec<Target> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::store::Store;

    fn visit(url: &str, at_unix: i64, duration_ms: u64) -> Visit {
        Visit {
            url: url.to_string(),
            at_unix,
            duration_ms,
        }
    }

    #[test]
    fn rejects_empty_selection() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        let err = collect(&gate, Some(7), false, false).unwrap_err();
        assert_eq!(err.code, "ASSIST_INVALID_ARGUMENT");
        assert_eq!(store.audit_count("consent.check.browser").unwrap(), 0);
    }

    #[test]
    fn requires_consent() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        assert_eq!(
            collect(&gate, Some(7), true, true).unwrap_err().code,
            "ASSIST_CONSENT_MISSING"
        );
    }

    #[test]
    fn reports_limitations_when_subsets_not_requested() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Browser, json!({})).unwrap();
        let out = collect(&gate, Some(200), true, false).unwrap();
        assert_eq!(out.source, SourceKind::Browser);
        assert!(out.limitations.contains(&"bookmarks_not_requested".to_string()));
        let window = out.window.expect("应带采集窗口");
        assert!(window.start < window.end);
        assert_eq!(store.audit_count("consent.check.browser").unwrap(), 1);
    }

    #[test]
    fn converts_chromium_time() {
        // 2024-01-01T00:00:00Z
        assert_eq!(chrome_time_to_unix_secs(13_348_540_800_000_000), Some(1_704_067_200));
        assert_eq!(chrome_time_to_unix_secs(0), None);
        assert_eq!(unix_secs_to_chrome_time(1_704_067_200), 13_348_540_800_000_000);
    }

    #[test]
    fn normalizes_domains() {
        assert_eq!(domain_of("https://WWW.Example.com/a?b=1"), Some("example.com".into()));
        assert_eq!(domain_of("http://sub.example.com:8080/x"), Some("sub.example.com".into()));
        assert_eq!(domain_of("file:///C:/x"), None);
        assert_eq!(domain_of("chrome://settings"), None);
        assert_eq!(domain_of("not a url"), None);
    }

    #[test]
    fn aggregates_visits_by_domain() {
        let base = 1_704_067_200;
        let visits = vec![
            visit("https://github.com/a", base + 60, 30_000),
            visit("https://github.com/b", base + 3_600, 90_000),
            visit("https://www.rust-lang.org/", base + 7_200, 0),
            visit("chrome://settings", base + 7_300, 0),
        ];
        let out = aggregate_history(&visits).unwrap();
        assert_eq!(out.rows, 4);
        assert_eq!(out.domains.len(), 2);
        assert_eq!(out.domains[0].domain, "github.com");
        assert_eq!(out.domains[0].visits, 2);
        assert_eq!(out.domains[0].minutes_est, 2);
        assert_eq!(out.domains[1].domain, "rust-lang.org");
        assert_eq!(out.hour_histogram.iter().sum::<u32>(), 3);
        assert!(!out.domains[0].first_seen.is_empty());
    }

    #[test]
    fn reports_truncation_when_domains_exceed_cap() {
        let base = 1_704_067_200;
        let visits: Vec<Visit> = (0..(MAX_DOMAINS_PER_PROFILE + 5))
            .map(|i| visit(&format!("https://d{i}.example.com/"), base + i as i64, 0))
            .collect();
        let (agg, truncated) = aggregate_history_with_truncation(&visits);
        assert!(truncated);
        assert_eq!(agg.unwrap().domains.len(), MAX_DOMAINS_PER_PROFILE);
        let (_, not_truncated) = aggregate_history_with_truncation(&visits[..2]);
        assert!(!not_truncated);
    }

    #[test]
    fn aggregates_bookmarks_and_truncates_domains() {
        let urls: Vec<String> = (0..60)
            .map(|i| format!("https://site{i}.example.com/page"))
            .collect();
        let out = aggregate_bookmarks(&urls);
        assert_eq!(out.count, 60);
        assert_eq!(out.top_domains.len(), MAX_BOOKMARK_DOMAINS);
    }

    #[test]
    fn walks_chrome_bookmark_json() {
        let json: serde_json::Value = serde_json::from_str(
            r#"{"roots":{"bookmark_bar":{"children":[
                {"type":"url","url":"https://github.com/x"},
                {"type":"folder","children":[{"type":"url","url":"https://www.crates.io/"}]}
            ]},"other":{"children":[{"type":"url","url":"https://doc.rust-lang.org/"}]}}}"#,
        )
        .unwrap();
        let urls = chrome_bookmark_urls(&json);
        assert_eq!(urls.len(), 3);
        let agg = aggregate_bookmarks(&urls);
        assert_eq!(agg.count, 3);
        assert!(agg.top_domains.iter().any(|d| d.domain == "github.com"));
        assert!(agg.top_domains.iter().any(|d| d.domain == "crates.io"));
    }

    #[test]
    fn temp_copy_is_removed_after_drop() {
        let dir = std::env::temp_dir().join(format!("hackmagic-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("History");
        std::fs::write(&source, b"sqlite-ish").unwrap();
        let path = {
            let copy = TempCopy::new(&source).unwrap();
            assert!(copy.path.exists());
            copy.path.clone()
        };
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
