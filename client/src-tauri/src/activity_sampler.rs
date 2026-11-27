//! 前台活动采样（PRD 4.3.3）。
//!
//! 每 30 秒取一次前台窗口所属进程与系统空闲时长，按分钟累加进本地库。
//! 只取进程名与可执行文件名：不读窗口标题、不读按键、不截图。
//! 未授权或已撤销授权时不写任何数据。

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use crate::assistant::consent::Purpose;
use crate::assistant::store::Store;
use crate::assistant::types::now_iso;

/// 采样间隔（PRD 4.3.3：30 秒）。
pub const SAMPLE_INTERVAL: Duration = Duration::from_secs(30);
/// 空闲超过该秒数视为非活跃，不计入使用时长。
pub const IDLE_THRESHOLD_SECS: u32 = 300;
/// 只采样最近这么多分钟的数据，避免一次补记过多。
pub const MAX_BACKFILL_MINUTES: i64 = 2;

/// 不计时的应用（密码管理器、银行客户端等）。
pub const EXCLUDED_APPS: &[&str] = &[
    "1password",
    "bitwarden",
    "dashlane",
    "keepass",
    "keepassxc",
    "lastpass",
    "nordpass",
    "protonpass",
    "authenticator",
    "bank",
    "icbc",
    "ccb",
    "abchina",
    "cmbchina",
    "boc",
];

/// 应用名是否在排除清单里（小写包含匹配）。
pub fn is_excluded(app: &str) -> bool {
    let lower = app.to_lowercase();
    EXCLUDED_APPS.iter().any(|name| lower.contains(name))
}

/// 把时间戳截断到分钟，作为聚合键（`YYYY-MM-DDTHH:MM`）。
pub fn minute_key(ts: time::OffsetDateTime) -> String {
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}",
        ts.year(),
        u8::from(ts.month()),
        ts.day(),
        ts.hour(),
        ts.minute()
    )
}

/// 分钟键对应的整点桶（`YYYY-MM-DDTHH:00`）。
pub fn hour_bucket(minute: &str) -> String {
    match minute.get(..13) {
        Some(prefix) => format!("{prefix}:00"),
        None => minute.to_string(),
    }
}

/// 启动后台采样线程；未授权时线程照常运行但不写数据。
pub fn spawn(store: Arc<Store>, notice_version: u32) {
    std::thread::Builder::new()
        .name("assistant-activity-sampler".into())
        .spawn(move || loop {
            std::thread::sleep(SAMPLE_INTERVAL);
            if let Err(err) = tick(&store, notice_version, SAMPLE_INTERVAL) {
                // 采样失败不应影响主流程，也不写日志细节（可能含应用名）。
                let _ = err;
            }
        })
        .ok();
}

/// 上一次采到的前台应用，用于统计切换次数。
fn last_app() -> &'static Mutex<Option<String>> {
    static LAST: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    LAST.get_or_init(|| Mutex::new(None))
}

/// 测试用：清掉上一次的前台应用记录。
#[cfg(test)]
pub(crate) fn reset_last_app() {
    if let Ok(mut guard) = last_app().lock() {
        *guard = None;
    }
}

/// 采一次样并落盘。
pub fn tick(store: &Store, notice_version: u32, elapsed: Duration) -> Result<(), String> {
    if !store
        .has_consent(Purpose::Activity.as_str(), notice_version)
        .map_err(|e| e.message)?
    {
        return Ok(());
    }
    let Some(app) = current_foreground_app() else {
        return Ok(());
    };
    tick_with(store, &app, idle_seconds(), elapsed)
}

/// 用给定的应用名与空闲时长落一次盘（便于测试，不接触系统接口）。
pub fn tick_with(
    store: &Store,
    app: &str,
    idle_secs: u32,
    elapsed: Duration,
) -> Result<(), String> {
    if is_excluded(app) || app.trim().is_empty() {
        return Ok(());
    }

    let seconds = elapsed.as_secs().min(120) as u32;
    let key = minute_key(now_iso_odt());
    let switches = {
        let mut guard = match last_app().lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let changed = guard.as_deref().is_some_and(|prev| prev != app);
        *guard = Some(app.to_string());
        u32::from(changed)
    };
    let (active, idle) = if idle_secs >= IDLE_THRESHOLD_SECS {
        (0, seconds)
    } else if idle_secs < seconds {
        // 上一个输入发生在采样间隔之内，说明这段时间一直在用。
        (seconds, 0)
    } else {
        (seconds.saturating_sub(idle_secs.min(seconds)), idle_secs.min(seconds))
    };
    store
        .record_activity_minute(&key, app, active, idle, switches)
        .map_err(|e| e.message)?;
    Ok(())
}

fn now_iso_odt() -> time::OffsetDateTime {
    // `now_iso()` 已是 UTC RFC3339；这里换算成本地时间再截断到分钟。
    time::OffsetDateTime::parse(&now_iso(), &time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| time::OffsetDateTime::now_utc())
        .to_offset(local_offset())
}

fn local_offset() -> time::UtcOffset {
    time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC)
}

/// 当前前台窗口所属进程名；取不到返回 None。
pub fn current_foreground_app() -> Option<String> {
    platform::foreground_app()
}

/// 系统空闲秒数；取不到按 0 处理（保守地算作活跃）。
pub fn idle_seconds() -> u32 {
    platform::idle_seconds()
}

/// 把可执行文件路径归一成小写应用名（去掉目录与 `.exe`）。
pub fn app_name_from_path(path: &str) -> Option<String> {
    let trimmed = path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let file = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed)
        .trim();
    if file.is_empty() {
        return None;
    }
    let stem = file
        .strip_suffix(".exe")
        .or_else(|| file.strip_suffix(".EXE"))
        .unwrap_or(file);
    let lower = stem.trim().to_lowercase();
    if lower.is_empty() {
        None
    } else {
        Some(lower)
    }
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    type Handle = isize;
    type Hwnd = isize;

    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[repr(C)]
    struct LastInputInfo {
        cb_size: u32,
        dw_time: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> Hwnd;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn QueryFullProcessImageNameW(
            handle: Handle,
            flags: u32,
            buffer: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetTickCount64() -> u64;
    }

    pub fn foreground_app() -> Option<String> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd == 0 {
                return None;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return None;
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle == 0 {
                return None;
            }
            let mut buffer = vec![0u16; 1024];
            let mut size = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return None;
            }
            let path = OsString::from_wide(&buffer[..size as usize])
                .to_string_lossy()
                .into_owned();
            super::app_name_from_path(&path)
        }
    }

    pub fn idle_seconds() -> u32 {
        unsafe {
            let mut info = LastInputInfo {
                cb_size: std::mem::size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if GetLastInputInfo(&mut info) == 0 {
                return 0;
            }
            let now = GetTickCount64() as u32;
            let delta = now.wrapping_sub(info.dw_time);
            delta / 1000
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn foreground_app() -> Option<String> {
        None
    }

    pub fn idle_seconds() -> u32 {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::store::Store;
    use serde_json::json;

    #[test]
    fn excludes_password_managers_and_banks() {
        assert!(is_excluded("KeePassXC"));
        assert!(is_excluded("1Password"));
        assert!(is_excluded("cmbchina-app"));
        assert!(!is_excluded("code"));
        assert!(!is_excluded("chrome"));
    }

    #[test]
    fn normalizes_app_name_from_path() {
        assert_eq!(
            app_name_from_path(r"C:\Program Files\Google\Chrome\Application\chrome.exe").as_deref(),
            Some("chrome")
        );
        assert_eq!(app_name_from_path(r"D:\tools\Code.EXE").as_deref(), Some("code"));
        assert_eq!(
            app_name_from_path(r#""C:\Program Files\Notepad++\notepad++.exe""#).as_deref(),
            Some("notepad++")
        );
        assert_eq!(app_name_from_path(""), None);
        assert_eq!(app_name_from_path("   "), None);
    }

    #[test]
    fn buckets_minutes_to_hours() {
        assert_eq!(hour_bucket("2026-11-22T18:37"), "2026-11-22T18:00");
        assert_eq!(hour_bucket("2026-11-22T18:00"), "2026-11-22T18:00");
        assert_eq!(minute_key(
            time::OffsetDateTime::parse(
                "2026-11-22T18:37:42Z",
                &time::format_description::well_known::Rfc3339
            )
            .unwrap()
        ), "2026-11-22T18:37");
    }

    #[test]
    fn tick_writes_nothing_without_consent() {
        let store = Store::open_in_memory().unwrap();
        tick(&store, 1, Duration::from_secs(30)).unwrap();
        assert!(store
            .activity_rows("2020-01-01T00:00", "2030-01-01T00:00")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn tick_with_counts_active_idle_and_switches() {
        super::reset_last_app();
        let store = Store::open_in_memory().unwrap();
        crate::assistant::consent::ConsentGate::new(&store)
            .grant(Purpose::Activity, json!({}))
            .unwrap();
        tick_with(&store, "code", 3, Duration::from_secs(30)).unwrap();
        tick_with(&store, "code", 3, Duration::from_secs(30)).unwrap();
        tick_with(&store, "chrome", 3, Duration::from_secs(30)).unwrap();
        tick_with(&store, "chrome", 400, Duration::from_secs(30)).unwrap();
        let rows = store
            .activity_rows("2020-01-01T00:00", "2030-01-01T00:00")
            .unwrap();
        let code = rows.iter().find(|r| r.app == "code").unwrap();
        assert_eq!(code.active_seconds, 60);
        assert_eq!(code.idle_seconds, 0);
        let chrome = rows.iter().find(|r| r.app == "chrome").unwrap();
        assert_eq!(chrome.active_seconds, 30);
        assert_eq!(chrome.idle_seconds, 30);
        assert_eq!(chrome.switches, 1);
    }

    #[test]
    fn tick_with_skips_excluded_apps() {
        super::reset_last_app();
        let store = Store::open_in_memory().unwrap();
        crate::assistant::consent::ConsentGate::new(&store)
            .grant(Purpose::Activity, json!({}))
            .unwrap();
        tick_with(&store, "keepassxc", 3, Duration::from_secs(30)).unwrap();
        assert!(store
            .activity_rows("2020-01-01T00:00", "2030-01-01T00:00")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn tick_records_when_consented() {
        let store = Store::open_in_memory().unwrap();
        crate::assistant::consent::ConsentGate::new(&store)
            .grant(Purpose::Activity, json!({}))
            .unwrap();
        tick(&store, 1, Duration::from_secs(30)).unwrap();
        // 桌面会话里应能取到前台应用；取不到时跳过断言，避免无头环境误判。
        if current_foreground_app().is_some() {
            let rows = store
                .activity_rows("2020-01-01T00:00", "2030-01-01T00:00")
                .unwrap();
            assert_eq!(rows.len(), 1);
            assert!(rows[0].active_seconds + rows[0].idle_seconds > 0);
        }
    }
}

