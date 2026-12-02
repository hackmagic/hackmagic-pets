//! 数据来源采集器。
//!
//! 统一约定（PRD 6.3）：
//! - 每个采集函数第一步必须过 `ConsentGate::require`，未授权直接返回
//!   `ASSIST_CONSENT_MISSING`，不读取任何系统数据；
//! - 采集过程不联网，单次预算 10s（PRD 8.1），超时交由调用方处理；
//! - 输出聚合结果，不含绝对路径，`limitations` 只放稳定代码；
//! - M0 阶段真实读取尚未实现，通过门禁后返回 `unsupported` 与
//!   `not_implemented_m0`，保证前端能区分「没授权」和「还没做」。

pub mod activity;
pub mod browser;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod macos;
pub mod recent_files;
pub mod software;

use std::time::Instant;

use time::{Duration, OffsetDateTime};

use crate::assistant::types::Window;

/// 采集实现尚未落地的稳定代码，由前端本地化。
pub const LIMIT_NOT_IMPLEMENTED: &str = "not_implemented_m0";
/// 默认回看天数。
pub const DEFAULT_WINDOW_DAYS: u32 = 30;
/// 回看天数上限，防止一次拉取过多历史。
pub const MAX_WINDOW_DAYS: u32 = 90;
/// 走查预算（毫秒），与 PRD 8.1 对齐。
pub const COLLECTOR_BUDGET_MS: u64 = 10_000;

/// 把前端传入的天数收敛到合法区间。
pub fn clamp_window_days(raw: Option<u32>) -> u32 {
    match raw {
        Some(days) if days >= 1 => days.min(MAX_WINDOW_DAYS),
        _ => DEFAULT_WINDOW_DAYS,
    }
}

/// 采集耗时（毫秒），用于填充 `CollectorStats.duration_ms`。
pub fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// 由天数生成采集窗口（UTC，RFC3339）。
pub fn window_from_days(days: u32) -> Window {
    let end = OffsetDateTime::now_utc();
    let start = end - Duration::days(i64::from(days));
    Window {
        start: format_iso(start),
        end: format_iso(end),
    }
}

fn format_iso(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| String::from("1970-01-01T00:00:00Z"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_window_days() {
        assert_eq!(clamp_window_days(None), DEFAULT_WINDOW_DAYS);
        assert_eq!(clamp_window_days(Some(0)), DEFAULT_WINDOW_DAYS);
        assert_eq!(clamp_window_days(Some(7)), 7);
        assert_eq!(clamp_window_days(Some(365)), MAX_WINDOW_DAYS);
    }

    #[test]
    fn window_is_ordered() {
        let w = window_from_days(7);
        assert!(w.start < w.end, "start={} end={}", w.start, w.end);
        assert!(crate::assistant::types::parse_iso(&w.start).is_some());
    }
}
