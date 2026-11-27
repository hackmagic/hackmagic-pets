//! 前台使用活动采集（PRD 4.3.3）。
//!
//! 只记录「哪个应用在前台多久、切换几次、空闲多久」，不读取窗口标题、
//! 不记录按键与截图。采样由 `crate::activity_sampler` 在后台完成，
//! 本采集器只把已经落盘的分钟记录聚合成小时桶。

use std::collections::BTreeMap;
use std::time::Instant;

use serde_json::json;

use crate::assistant::consent::{ConsentGate, Purpose};
use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::{ActivityRow, Store};
use crate::assistant::types::{
    parse_iso, ActivityBucket, AppUsage, CollectorResult, SourceKind, SourceStatus, Window,
};
use crate::collectors::elapsed_ms;

/// 只在客户端运行时采样，关闭期间没有数据。
pub const LIMIT_SAMPLING_ONLY_WHILE_RUNNING: &str = "sampling_only_while_running";
/// 采样间隔 30 秒，分钟时长为近似值。
pub const LIMIT_COARSE_SAMPLING: &str = "coarse_sampling";

/// 每个小时桶保留的应用数量上限。
pub const MAX_APPS_PER_BUCKET: usize = 5;
/// 默认窗口：最近 24 小时。
pub const DEFAULT_WINDOW_HOURS: i64 = 24;

/// 采集活动分桶。
pub fn collect(
    store: &Store,
    gate: &ConsentGate<'_>,
    start: Option<String>,
    end: Option<String>,
) -> AssistResult<CollectorResult<ActivityBucket>> {
    let window = build_window(start, end)?;
    gate.require(Purpose::Activity)?;
    let started = Instant::now();

    let (from, to) = window_bounds(window.as_ref());
    let rows = store.activity_rows(&from, &to)?;
    let buckets = aggregate(&rows);

    let mut result = CollectorResult {
        source: SourceKind::Activity,
        status: SourceStatus::Ok,
        collected_at: crate::assistant::types::now_iso(),
        window: window.clone(),
        items: buckets,
        stats: crate::assistant::types::CollectorStats {
            count: rows.len() as u64,
            duration_ms: elapsed_ms(started),
        },
        limitations: vec![
            LIMIT_SAMPLING_ONLY_WHILE_RUNNING.to_string(),
            LIMIT_COARSE_SAMPLING.to_string(),
        ],
        error: None,
    };
    if result.items.is_empty() {
        result.status = SourceStatus::Ok;
    }

    gate.record_allowed(
        Purpose::Activity,
        &json!({
            "status": result.status,
            "rows": rows.len(),
            "buckets": result.items.len(),
            "window_start": window.as_ref().map(|w| w.start.clone()),
            "window_end": window.as_ref().map(|w| w.end.clone()),
        }),
    )?;
    Ok(result)
}

/// 秒换算成分钟：不足一分钟但确实用过时记 1 分钟，避免展示成 0。
pub fn minutes_of(seconds: u64) -> u32 {
    if seconds == 0 {
        return 0;
    }
    (((seconds + 30) / 60).max(1)) as u32
}

/// 把分钟记录聚合成小时桶。
pub fn aggregate(rows: &[ActivityRow]) -> Vec<ActivityBucket> {
    struct Acc {
        active_seconds: u64,
        idle_seconds: u64,
        switches: u32,
        /// 应用名 -> (前台总秒数, 出现的分钟数)
        apps: BTreeMap<String, (u64, u32)>,
    }
    let mut map: BTreeMap<String, Acc> = BTreeMap::new();
    for row in rows {
        let key = crate::activity_sampler::hour_bucket(&row.minute_start);
        let entry = map.entry(key).or_insert_with(|| Acc {
            active_seconds: 0,
            idle_seconds: 0,
            switches: 0,
            apps: BTreeMap::new(),
        });
        entry.active_seconds += u64::from(row.active_seconds);
        entry.idle_seconds += u64::from(row.idle_seconds);
        entry.switches += row.switches;
        let slot = entry.apps.entry(row.app.clone()).or_insert((0, 0));
        slot.0 += u64::from(row.active_seconds) + u64::from(row.idle_seconds);
        slot.1 += 1;
    }

    map.into_iter()
        .map(|(bucket_start, acc)| {
            let mut apps: Vec<(String, (u64, u32))> = acc.apps.into_iter().collect();
            apps.sort_by(|a, b| {
                b.1 .0
                    .cmp(&a.1 .0)
                    .then_with(|| b.1 .1.cmp(&a.1 .1))
                    .then_with(|| a.0.cmp(&b.0))
            });
            let top_apps = apps
                .into_iter()
                .take(MAX_APPS_PER_BUCKET)
                .map(|(app, (seconds, sessions))| AppUsage {
                    app,
                    minutes: minutes_of(seconds),
                    sessions,
                })
                .collect();
            ActivityBucket {
                bucket_start,
                active_minutes: minutes_of(acc.active_seconds),
                idle_minutes: minutes_of(acc.idle_seconds),
                switches: acc.switches,
                top_apps,
            }
        })
        .collect()
}

/// 校验时间窗口：缺省允许为空，给了就必须是 RFC3339 且 start < end。
fn build_window(start: Option<String>, end: Option<String>) -> AssistResult<Option<Window>> {
    match (start, end) {
        (None, None) => Ok(None),
        (Some(s), Some(e)) => {
            let s_parsed = parse_iso(&s)
                .ok_or_else(|| AssistError::invalid_arg("start", "必须是 RFC3339 时间"))?;
            let e_parsed = parse_iso(&e)
                .ok_or_else(|| AssistError::invalid_arg("end", "必须是 RFC3339 时间"))?;
            if s_parsed >= e_parsed {
                return Err(AssistError::invalid_arg("start", "必须早于 end"));
            }
            Ok(Some(Window {
                start: s_parsed
                    .format(&time::format_description::well_known::Rfc3339)
                    .map_err(|_| AssistError::invalid_arg("start", "时间格式化失败"))?,
                end: e_parsed
                    .format(&time::format_description::well_known::Rfc3339)
                    .map_err(|_| AssistError::invalid_arg("end", "时间格式化失败"))?,
            }))
        }
        _ => Err(AssistError::invalid_arg(
            "window",
            "start 与 end 必须同时提供或同时省略",
        )),
    }
}

/// 窗口边界换算成分钟键；缺省取最近 24 小时。
fn window_bounds(window: Option<&Window>) -> (String, String) {
    // 分钟键按本地时区写入（用户看的是自己的作息），窗口边界也要换到本地再比较。
    let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
    let now = time::OffsetDateTime::now_utc().to_offset(offset);
    let (start, end) = match window {
        Some(w) => {
            let s = parse_iso(&w.start)
                .map(|t| t.to_offset(offset))
                .unwrap_or(now);
            let e = parse_iso(&w.end)
                .map(|t| t.to_offset(offset))
                .unwrap_or(now);
            (s, e)
        }
        None => (now - time::Duration::hours(DEFAULT_WINDOW_HOURS), now),
    };
    (minute_of(start), minute_of(end.saturating_add(time::Duration::minutes(1))))
}

fn minute_of(ts: time::OffsetDateTime) -> String {
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}",
        ts.year(),
        u8::from(ts.month()),
        ts.day(),
        ts.hour(),
        ts.minute()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::consent::ConsentGate;
    use crate::assistant::types::SourceStatus;
    use crate::assistant::store::Store;

    fn row(minute: &str, app: &str, active: u32, idle: u32, switches: u32) -> ActivityRow {
        ActivityRow {
            minute_start: minute.into(),
            app: app.into(),
            active_seconds: active,
            idle_seconds: idle,
            switches,
        }
    }

    #[test]
    fn window_validation() {
        assert!(build_window(None, None).unwrap().is_none());
        assert!(build_window(Some("2026-11-01T00:00:00Z".into()), None).is_err());
        assert!(build_window(
            Some("2026-11-01T00:00:00Z".into()),
            Some("2026-11-02T00:00:00Z".into())
        )
        .is_ok());
        assert!(build_window(
            Some("2026-11-02T00:00:00Z".into()),
            Some("2026-11-01T00:00:00Z".into())
        )
        .is_err());
        assert!(build_window(Some("昨天".into()), Some("今天".into())).is_err());
    }

    #[test]
    fn aggregates_minutes_into_hour_buckets() {
        let rows = vec![
            row("2026-11-22T18:00", "code", 60, 0, 2),
            row("2026-11-22T18:01", "code", 30, 0, 1),
            row("2026-11-22T18:02", "chrome", 30, 0, 0),
            row("2026-11-22T19:05", "code", 60, 60, 1),
        ];
        let buckets = aggregate(&rows);
        assert_eq!(buckets.len(), 2);
        assert_eq!(buckets[0].bucket_start, "2026-11-22T18:00");
        assert_eq!(buckets[0].active_minutes, 2);
        assert_eq!(buckets[0].switches, 3);
        assert_eq!(buckets[0].top_apps[0].app, "code");
        assert_eq!(buckets[0].top_apps[0].minutes, 2);
        assert_eq!(buckets[0].top_apps[0].sessions, 2);
        assert_eq!(buckets[1].idle_minutes, 1);
    }

    #[test]
    fn minutes_round_up_but_stay_zero_when_unused() {
        assert_eq!(minutes_of(0), 0);
        assert_eq!(minutes_of(1), 1);
        assert_eq!(minutes_of(30), 1);
        assert_eq!(minutes_of(59), 1);
        assert_eq!(minutes_of(60), 1);
        assert_eq!(minutes_of(90), 2);
        assert_eq!(minutes_of(120), 2);
    }

    #[test]
    fn requires_consent() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        assert_eq!(
            collect(&store, &gate, None, None).unwrap_err().code,
            "ASSIST_CONSENT_MISSING"
        );
    }

    #[test]
    fn empty_window_is_ok_with_limitations() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Activity, json!({})).unwrap();
        let out = collect(&store, &gate, None, None).unwrap();
        assert_eq!(out.status, SourceStatus::Ok);
        assert!(out.items.is_empty());
        assert_eq!(
            out.limitations,
            vec![
                LIMIT_SAMPLING_ONLY_WHILE_RUNNING.to_string(),
                LIMIT_COARSE_SAMPLING.to_string()
            ]
        );
    }

    #[test]
    fn reads_recorded_rows_inside_default_window() {
        let store = Store::open_in_memory().unwrap();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Activity, json!({})).unwrap();
        let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
        let minute = crate::activity_sampler::minute_key(
            time::OffsetDateTime::now_utc().to_offset(offset) - time::Duration::minutes(5),
        );
        store
            .record_activity_minute(&minute, "code", 30, 0, 1)
            .unwrap();
        let out = collect(&store, &gate, None, None).unwrap();
        assert_eq!(out.items.len(), 1);
        assert_eq!(
            out.items[0].bucket_start,
            crate::activity_sampler::hour_bucket(&minute)
        );
        assert_eq!(out.stats.count, 1);
    }
}
