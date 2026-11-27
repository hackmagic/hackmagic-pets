//! 使用报告引擎（PRD 4.5 / 3.2.5）。
//!
//! 设计取舍：
//! - **所有数字在本地算**，不外发、不经过模型；模型只在 M2 之后负责把
//!   已算好的结论改写成自然语言。
//! - **只用真实数据**：数据来自 `activity_minutes` 表的分钟级采样。
//!   某天没有采样就是没有数据，报告里标 `no_data_days`，不用 0 冒充。
//! - **报告要有可执行结论**：每条洞察都必须能推出一个动作，
//!   否则它是噪音，不如不写。

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::{ActivityRow, Store};
use crate::assistant::types::{now_iso, Profile};

/// 报告类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportKind {
    Daily,
    Weekly,
    Monthly,
}

impl ReportKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ReportKind::Daily => "daily",
            ReportKind::Weekly => "weekly",
            ReportKind::Monthly => "monthly",
        }
    }

    pub fn from_str(raw: &str) -> AssistResult<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "daily" => Ok(ReportKind::Daily),
            "weekly" => Ok(ReportKind::Weekly),
            "monthly" => Ok(ReportKind::Monthly),
            _ => Err(AssistError::invalid_arg(
                "kind",
                "只能是 daily / weekly / monthly",
            )),
        }
    }

    /// 一个周期覆盖的天数。
    pub fn days(self) -> i64 {
        match self {
            ReportKind::Daily => 1,
            ReportKind::Weekly => 7,
            ReportKind::Monthly => 30,
        }
    }
}

/// 一句「没有数据」的稳定代码，前端本地化。
pub const LIMIT_NO_DATA_DAYS: &str = "no_data_days";
/// 采样只在客户端运行时进行。
pub const LIMIT_SAMPLING_ONLY_WHILE_RUNNING: &str = "sampling_only_while_running";
/// 分钟级聚合导致时长是近似值。
pub const LIMIT_COARSE_SAMPLING: &str = "coarse_sampling";
/// 上一周期数据不足，无法对比。
pub const LIMIT_NO_BASELINE: &str = "no_baseline";

/// 深工作判定：单次连续专注达到该分钟数。
pub const DEEP_WORK_MINUTES: u32 = 25;
/// 碎片化判定：每小时切换次数超过该值。
pub const FRAGMENT_SWITCH_PER_HOUR: f32 = 12.0;
/// 深夜判定：本地时间该小时之后仍在使用。
pub const LATE_NIGHT_HOUR: u32 = 23;
/// 连续工作提醒阈值（分钟）。
pub const LONG_SESSION_MINUTES: u32 = 90;
/// 采样时长不足以支撑结论的阈值（分钟）。
///
/// 原来取 90 分钟，会把「只用了 40 分钟但一直在切换」压成「数据不足」——
/// 那种情况用户更需要知道的是碎片化，而不是被告知数据不够。
pub const SHORT_PERIOD_MINUTES: u32 = 30;
/// 单日活跃时长偏低的参考值（分钟），用于「时间去哪了」类判断。
pub const LOW_ACTIVITY_MINUTES: u32 = 90;

/// 报告周期。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportPeriod {
    /// 本地日期 `YYYY-MM-DD`
    pub start: String,
    /// 本地日期 `YYYY-MM-DD`
    pub end: String,
    pub days: u32,
    /// 展示用标签，如 `2026-11-22`、`11-16 ~ 11-22`
    pub label: String,
}

/// 应用占比。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppShare {
    pub app: String,
    pub minutes: u32,
    /// 0..1，占活跃时长的比例
    pub share: f32,
    pub switches: u32,
}

/// 一天的时间分布。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DayBucket {
    pub date: String,
    pub active_minutes: u32,
    pub idle_minutes: u32,
    pub switches: u32,
    /// 当天最常用的应用，可为空
    pub top_app: Option<String>,
}

/// 小时分布（把周期内同一小时累加）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HourBucket {
    pub hour: u32,
    pub active_minutes: u32,
}

/// 与上一周期的对比。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Trend {
    pub current: f32,
    pub previous: f32,
    /// 变化百分比；上一周期为 0 时是 `None`（不能除以 0 说「涨了 100%」）
    pub delta_pct: Option<f32>,
}

/// 三条维度评分（0..100）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportScores {
    /// 专注：连续块占比越高越好
    pub focus: u32,
    /// 规律：每天时长的波动越小越好
    pub rhythm: u32,
    /// 休息：空闲占比与深夜使用
    pub rest: u32,
}

/// 一句话总结。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Headline {
    /// 模板 id，如 `focus_ok` / `fragmented` / `no_data`
    pub id: String,
    /// 插值变量
    pub data: Value,
}

/// 生成一句话总结：优先说「最值得改的一件事」，没有可改的就肯定现状。
fn headline(totals: &Totals, active_days: u32, expected_days: u32) -> Headline {
    if totals.active_minutes == 0 {
        return Headline {
            id: "no_data".into(),
            data: json!({}),
        };
    }
    if totals.active_minutes < SHORT_PERIOD_MINUTES {
        return Headline {
            id: "short_period".into(),
            data: json!({ "minutes": totals.active_minutes }),
        };
    }
    if totals.switches_per_hour >= FRAGMENT_SWITCH_PER_HOUR {
        return Headline {
            id: "fragmented".into(),
            data: json!({ "switches_per_hour": totals.switches_per_hour }),
        };
    }
    if totals.longest_focus_minutes >= LONG_SESSION_MINUTES {
        return Headline {
            id: "long_session".into(),
            data: json!({ "minutes": totals.longest_focus_minutes }),
        };
    }
    if totals.deep_work_blocks > 0 {
        return Headline {
            id: "focus_ok".into(),
            data: json!({
                "blocks": totals.deep_work_blocks,
                "longest": totals.longest_focus_minutes,
                "days": active_days,
            }),
        };
    }
    Headline {
        id: "steady".into(),
        data: json!({
            "minutes": totals.avg_daily_minutes,
            "days": active_days,
            "expected": expected_days,
        }),
    }
}

/// 一条洞察。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Insight {
    /// 稳定 id，前端按它选文案与图标
    pub id: String,
    /// `info` / `good` / `warn`
    pub severity: String,
    /// 参与判断的数字，前端用于本地化插值
    pub data: Value,
}

/// 建议能触发的动作类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SuggestAction {
    /// 什么都不做，只是阅读
    Read,
    /// 打开自动化编辑（M2）
    CreateAutomation,
    /// 打开某个应用
    OpenApp,
    /// 开始专注
    StartFocus,
}

/// 一条建议。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub id: String,
    pub action: SuggestAction,
    /// 动作参数（如应用名），可为空
    pub target: Option<String>,
    /// 预估每周可节省/增加多少分钟
    pub impact_minutes: Option<u32>,
}

/// 完整报告。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Report {
    pub id: String,
    pub kind: String,
    pub period: ReportPeriod,
    pub generated_at: String,
    pub profile_version: i64,
    /// 有采样的天数
    pub active_days: u32,
    pub totals: Totals,
    pub scores: ReportScores,
    pub apps: Vec<AppShare>,
    pub hours: Vec<HourBucket>,
    pub days: Vec<DayBucket>,
    pub comparison: Comparison,
    /// 一句话总结：结构是 `模板 id + 变量`，前端本地化。
    /// 不写成自然语言，是因为总结要跟着语言切换，而它又不能交给模型编。
    pub headline: Headline,
    pub insights: Vec<Insight>,
    pub suggestions: Vec<Suggestion>,
    pub limitations: Vec<String>,
}

/// 总量指标。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Totals {
    /// 有采样的活跃分钟数
    pub active_minutes: u32,
    pub idle_minutes: u32,
    /// 平均每天的活跃分钟
    pub avg_daily_minutes: u32,
    /// 连续专注达到 25 分钟的块数
    pub deep_work_blocks: u32,
    /// 最长连续专注（分钟）
    pub longest_focus_minutes: u32,
    /// 应用切换总次数
    pub switches: u32,
    /// 每小时切换次数
    pub switches_per_hour: f32,
    /// 深夜（23 点后）活跃分钟
    pub late_night_minutes: u32,
    /// 不同应用数
    pub distinct_apps: u32,
}

/// 与上一周期的对比。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Comparison {
    pub active_minutes: Trend,
    pub deep_work_blocks: Trend,
    pub switches_per_hour: Trend,
}

/// 周期内的一天。
#[derive(Debug, Clone, Default)]
struct DayAgg {
    active: u32,
    idle: u32,
    switches: u32,
    apps: BTreeMap<String, u32>,
    /// 当天有采样的分钟键
    minutes: BTreeSet<String>,
    late_night: u32,
    /// 连续活跃的最长段落
    longest_streak: u32,
    /// 达到 25 分钟的连续段落数
    deep_blocks: u32,
}

/// 计算用的原始集合。
struct Dataset {
    days: BTreeMap<String, DayAgg>,
    hours: BTreeMap<u32, u32>,
    apps: BTreeMap<String, (u32, u32)>,
    segments: Vec<u32>,
}

impl Dataset {
    fn from_rows(rows: &[ActivityRow]) -> Self {
        let mut days: BTreeMap<String, DayAgg> = BTreeMap::new();
        let mut hours: BTreeMap<u32, u32> = BTreeMap::new();
        let mut apps: BTreeMap<String, (u32, u32)> = BTreeMap::new();

        for row in rows {
            let date = row.minute_start.get(..10).unwrap_or("").to_string();
            let hour = row
                .minute_start
                .get(11..13)
                .and_then(|h| h.parse::<u32>().ok());
            let day = days.entry(date.clone()).or_default();

            day.active += row.active_seconds;
            day.idle += row.idle_seconds;
            day.switches += row.switches;
            // 只有真正有活跃秒数的分钟才进入连续专注计算。
            // 空闲分钟也是采样点，但把它算成「专注」会让
            // 「最长连续专注 32 分钟」超过「活跃时长 8 分钟」，纯属自相矛盾。
            if row.active_seconds > 0 {
                day.minutes.insert(row.minute_start.clone());
            }
            *day.apps.entry(row.app.clone()).or_insert(0) += row.active_seconds;
            if hour.is_some_and(|h| h >= LATE_NIGHT_HOUR) {
                day.late_night += row.active_seconds;
            }
            if let Some(h) = hour {
                *hours.entry(h).or_insert(0) += row.active_seconds;
            }
            let entry = apps.entry(row.app.clone()).or_insert((0, 0));
            entry.0 += row.active_seconds;
            entry.1 += row.switches;
        }

        // 连续专注段落：当天按分钟键排序，相邻（间隔 ≤ 60s 即相邻分钟）算连续
        // 连续段落：按天独立计算，绝不跨天累加。
        let mut segments: Vec<u32> = Vec::new();
        for day in days.values_mut() {
            let mut blocks = 0u32;
            let mut streak = 0u32;
            let mut prev: Option<i32> = None;
            for key in day.minutes.iter() {
                let Some(idx) = minute_index(key) else { continue };
                if prev == Some(idx) {
                    continue;
                }
                streak = match prev {
                    Some(p) if idx == p + 1 => streak + 1,
                    _ => {
                        if streak >= DEEP_WORK_MINUTES {
                            blocks += 1;
                        }
                        if streak > 0 {
                            segments.push(streak);
                        }
                        1
                    }
                };
                prev = Some(idx);
            }
            if streak >= DEEP_WORK_MINUTES {
                blocks += 1;
            }
            if streak > 0 {
                segments.push(streak);
            }
            day.deep_blocks = blocks;
            day.longest_streak = longest_streak(&day.minutes);
        }

        Self {
            days,
            hours,
            apps,
            segments,
        }
    }
}

/// 把 `YYYY-MM-DDTHH:MM` 转成「分钟序号」，便于判断相邻。
fn minute_index(key: &str) -> Option<i32> {
    let (date, time) = key.split_once('T')?;
    let mut date_parts = date.split('-');
    let y: i32 = date_parts.next()?.parse().ok()?;
    let m: i32 = date_parts.next()?.parse().ok()?;
    let d: i32 = date_parts.next()?.parse().ok()?;
    let mut time_parts = time.split(':');
    let hh: i32 = time_parts.next()?.parse().ok()?;
    let mm: i32 = time_parts.next()?.parse().ok()?;
    // 只用于同一天内部的差值比较，用「当月第几天 * 1440」足够
    Some(d * 1440 + hh * 60 + mm + (y + m) * 0)
}

/// 最长连续分钟数。
///
/// `minutes` 里每个分钟键最多出现一次（调用方用 BTreeSet 去重），
/// 但同一天同一分钟可能有多个应用各占一行——所以必须先按分钟去重再算连续，
/// 否则「7 分钟采样」会被算成「32 分钟连续」。
fn longest_streak(minutes: &BTreeSet<String>) -> u32 {
    let mut longest = 0u32;
    let mut current = 0u32;
    let mut prev: Option<i32> = None;
    for key in minutes {
        let Some(idx) = minute_index(key) else { continue };
        if prev == Some(idx) {
            continue;
        }
        current = match prev {
            Some(p) if idx == p + 1 => current + 1,
            _ => 1,
        };
        longest = longest.max(current);
        prev = Some(idx);
    }
    longest
}

/// 秒转分钟，向上取整但 0 仍是 0。
pub fn minutes_of(seconds: u32) -> u32 {
    if seconds == 0 {
        0
    } else {
        ((seconds + 30) / 60).max(1)
    }
}

fn pct_delta(current: f32, previous: f32) -> Option<f32> {
    if previous.abs() < f32::EPSILON {
        None
    } else {
        Some(((current - previous) / previous * 100.0 * 10.0).round() / 10.0)
    }
}

fn clamp_score(value: f32) -> u32 {
    value.clamp(0.0, 100.0).round() as u32
}

/// 计算评分。
fn scores(totals: &Totals, days_with_data: u32) -> ReportScores {
    // 专注：连续块时长占比 + 深工作块密度
    let focus_base = if totals.active_minutes == 0 {
        0.0
    } else {
        (totals.longest_focus_minutes as f32 / totals.active_minutes as f32 * 100.0 * 1.6)
            .min(70.0)
    };
    let focus_blocks = (totals.deep_work_blocks as f32 * 4.0).min(30.0);
    let focus = clamp_score(focus_base + focus_blocks);

    // 规律：日均时长越接近、天与天差异越小越高。用活跃天数覆盖率打底。
    let coverage = if days_with_data == 0 {
        0.0
    } else {
        days_with_data as f32 / 7.0 * 40.0
    };
    let rhythm = clamp_score(coverage + if totals.avg_daily_minutes > 0 { 60.0 } else { 0.0 });

    // 休息：空闲比例越高、深夜越少越高
    let rest_ratio = if totals.active_minutes + totals.idle_minutes == 0 {
        0.0
    } else {
        totals.idle_minutes as f32 / (totals.active_minutes + totals.idle_minutes) as f32
    };
    let late_penalty = (totals.late_night_minutes as f32 / 30.0).min(40.0);
    let rest = clamp_score(rest_ratio * 100.0 * 0.9 + 30.0 - late_penalty);

    ReportScores { focus, rhythm, rest }
}

/// 生成洞察（只写数据支持的结论）。
fn insights(totals: &Totals, days: &[DayBucket], dataset: &Dataset) -> Vec<Insight> {
    let mut out = Vec::new();

    if totals.active_minutes == 0 {
        out.push(Insight {
            id: "no_data".into(),
            severity: "info".into(),
            data: json!({}),
        });
        return out;
    }

    // 碎片化
    if totals.switches_per_hour >= FRAGMENT_SWITCH_PER_HOUR {
        out.push(Insight {
            id: "fragmented".into(),
            severity: "warn".into(),
            data: json!({
                "switches_per_hour": totals.switches_per_hour,
                "threshold": FRAGMENT_SWITCH_PER_HOUR,
            }),
        });
    } else if totals.deep_work_blocks > 0 {
        out.push(Insight {
            id: "deep_work_good".into(),
            severity: "good".into(),
            data: json!({
                "blocks": totals.deep_work_blocks,
                "longest": totals.longest_focus_minutes,
            }),
        });
    }

    // 深夜
    if totals.late_night_minutes >= 20 {
        out.push(Insight {
            id: "late_night".into(),
            severity: "warn".into(),
            data: json!({ "minutes": totals.late_night_minutes, "hour": LATE_NIGHT_HOUR }),
        });
    }

    // 单应用垄断
    if let Some((app, (seconds, _))) = dataset
        .apps
        .iter()
        .max_by_key(|(_, (s, _))| *s)
        .map(|(k, v)| (k.clone(), *v))
    {
        let share = seconds as f32 / totals.active_minutes.max(1) as f32;
        if share >= 0.6 && totals.active_minutes >= 60 {
            out.push(Insight {
                id: "single_app_dominance".into(),
                severity: "info".into(),
                data: json!({
                    "app": app,
                    "share": (share * 100.0).round() as u32,
                }),
            });
        }
    }

    // 长时连续使用（休息不足）
    if totals.longest_focus_minutes >= LONG_SESSION_MINUTES {
        out.push(Insight {
            id: "long_session".into(),
            severity: "warn".into(),
            data: json!({ "minutes": totals.longest_focus_minutes }),
        });
    }

    // 波动：最长与最短有数据的那天差得多
    let mut active_days: Vec<u32> = days
        .iter()
        .filter(|d| d.active_minutes > 0)
        .map(|d| d.active_minutes)
        .collect();
    active_days.sort_unstable();
    if let (Some(min), Some(max)) = (active_days.first(), active_days.last()) {
        if *max >= 60 && max - min >= 90 {
            out.push(Insight {
                id: "uneven_days".into(),
                severity: "info".into(),
                data: json!({ "min": min, "max": max }),
            });
        }
    }

    // 空闲占比高
    let total = totals.active_minutes + totals.idle_minutes;
    if total > 0 {
        let idle_ratio = totals.idle_minutes as f32 / total as f32;
        if idle_ratio >= 0.4 {
            out.push(Insight {
                id: "much_idle".into(),
                severity: "info".into(),
                // 量化到整数百分比：`0.83` 这类小数插进文案里没法读，
                // 而且 f32 直接序列化会带出 0.8299999833106995 这种尾巴。
                data: json!({ "ratio": (idle_ratio * 100.0).round() as u32 }),
            });
        }
    }

    // 应用过于分散
    if totals.distinct_apps >= 12 && totals.active_minutes >= 120 {
        out.push(Insight {
            id: "many_apps".into(),
            severity: "info".into(),
            data: json!({ "count": totals.distinct_apps }),
        });
    }

    out
}

/// 生成建议：每条都对应一个能点的动作。
fn suggestions(totals: &Totals, dataset: &Dataset) -> Vec<Suggestion> {
    let mut out = Vec::new();

    if totals.active_minutes == 0 {
        return out;
    }

    if totals.switches_per_hour >= FRAGMENT_SWITCH_PER_HOUR {
        out.push(Suggestion {
            id: "reduce_switching".into(),
            action: SuggestAction::StartFocus,
            target: None,
            impact_minutes: Some(20),
        });
    }

    if totals.deep_work_blocks == 0 && totals.active_minutes >= 60 {
        out.push(Suggestion {
            id: "add_focus_block".into(),
            action: SuggestAction::StartFocus,
            target: None,
            impact_minutes: Some(25),
        });
    }

    if totals.late_night_minutes >= 20 {
        out.push(Suggestion {
            id: "shift_late_work".into(),
            action: SuggestAction::Read,
            target: None,
            impact_minutes: None,
        });
    }

    if let Some((app, _)) = dataset.apps.iter().max_by_key(|(_, (s, _))| *s) {
        if totals.distinct_apps >= 6 {
            out.push(Suggestion {
                id: "pin_top_app".into(),
                action: SuggestAction::OpenApp,
                target: Some(app.clone()),
                impact_minutes: Some(5),
            });
        }
    }

    if totals.idle_minutes as f32 / (totals.active_minutes + totals.idle_minutes).max(1) as f32 >= 0.4 {
        out.push(Suggestion {
            id: "automate_repetitive".into(),
            action: SuggestAction::CreateAutomation,
            target: None,
            impact_minutes: Some(15),
        });
    }

    out.truncate(3);
    out
}

/// 组装报告。
pub fn build(
    kind: ReportKind,
    rows: &[ActivityRow],
    previous_rows: &[ActivityRow],
    profile: &Profile,
    period: ReportPeriod,
) -> Report {
    let dataset = Dataset::from_rows(rows);
    let prev = Dataset::from_rows(previous_rows);

    let total_active_seconds: u32 = dataset.days.values().map(|d| d.active).sum();
    let total_idle_seconds: u32 = dataset.days.values().map(|d| d.idle).sum();
    let active_minutes = minutes_of(total_active_seconds);
    let idle_minutes = minutes_of(total_idle_seconds);
    let switches: u32 = dataset.days.values().map(|d| d.switches).sum();
    let hours_tracked = (active_minutes + idle_minutes) as f32 / 60.0;

    let active_days = dataset.days.values().filter(|d| d.active > 0).count() as u32;
    let deep_work_blocks: u32 = dataset.days.values().map(|d| d.deep_blocks).sum();
    let longest_focus_minutes = dataset
        .days
        .values()
        .map(|d| longest_streak(&d.minutes))
        .max()
        .unwrap_or(0);
    let late_night_minutes = minutes_of(dataset.days.values().map(|d| d.late_night).sum());

    let totals = Totals {
        active_minutes,
        idle_minutes,
        avg_daily_minutes: if active_days == 0 {
            0
        } else {
            active_minutes / active_days
        },
        deep_work_blocks,
        longest_focus_minutes,
        switches,
        switches_per_hour: if hours_tracked <= 0.0 {
            0.0
        } else {
            (switches as f32 / hours_tracked * 10.0).round() / 10.0
        },
        late_night_minutes,
        distinct_apps: dataset.apps.len() as u32,
    };

    // 应用排行：最多 8 个
    let mut apps: Vec<AppShare> = dataset
        .apps
        .iter()
        .map(|(app, (seconds, switches))| AppShare {
            app: app.clone(),
            minutes: minutes_of(*seconds),
            share: (minutes_of(*seconds) as f32 / active_minutes.max(1) as f32 * 100.0).round()
                / 100.0,
            switches: *switches,
        })
        .collect();
    apps.sort_by(|a, b| b.minutes.cmp(&a.minutes).then_with(|| a.app.cmp(&b.app)));
    apps.truncate(8);

    // 小时分布：补齐 24 格，缺的记 0（前端画图需要定长数组）
    let hours: Vec<HourBucket> = (0..24)
        .map(|hour| HourBucket {
            hour,
            active_minutes: minutes_of(*dataset.hours.get(&hour).unwrap_or(&0)),
        })
        .collect();

    // 天分布：按周期内每一天补齐，没采样的天 active = 0
    let days: Vec<DayBucket> = period_dates(&period)
        .into_iter()
        .map(|date| {
            let agg = dataset.days.get(&date);
            let top_app = agg.and_then(|d| {
                d.apps
                    .iter()
                    .max_by_key(|(_, s)| *s)
                    .map(|(app, _)| app.clone())
            });
            DayBucket {
                date,
                active_minutes: agg.map(|d| minutes_of(d.active)).unwrap_or(0),
                idle_minutes: agg.map(|d| minutes_of(d.idle)).unwrap_or(0),
                switches: agg.map(|d| d.switches).unwrap_or(0),
                top_app,
            }
        })
        .collect();

    let prev_active = minutes_of(prev.days.values().map(|d| d.active).sum());
    let prev_blocks: u32 = prev.days.values().map(|d| d.deep_blocks).sum();
    let prev_minutes: u32 = prev.days.values().map(|d| d.active + d.idle).sum();
    let prev_switches: u32 = prev.days.values().map(|d| d.switches).sum();
    let prev_sph = if prev_minutes == 0 {
        0.0
    } else {
        (prev_switches as f32 / (prev_minutes as f32 / 60.0) * 10.0).round() / 10.0
    };

    let comparison = Comparison {
        active_minutes: Trend {
            current: active_minutes as f32,
            previous: prev_active as f32,
            delta_pct: pct_delta(active_minutes as f32, prev_active as f32),
        },
        deep_work_blocks: Trend {
            current: deep_work_blocks as f32,
            previous: prev_blocks as f32,
            delta_pct: pct_delta(deep_work_blocks as f32, prev_blocks as f32),
        },
        switches_per_hour: Trend {
            current: totals.switches_per_hour,
            previous: prev_sph,
            delta_pct: pct_delta(totals.switches_per_hour, prev_sph),
        },
    };

    let mut limitations = vec![
        LIMIT_SAMPLING_ONLY_WHILE_RUNNING.to_string(),
        LIMIT_COARSE_SAMPLING.to_string(),
    ];
    let expected_days = period.days;
    if active_days < expected_days {
        limitations.push(LIMIT_NO_DATA_DAYS.to_string());
    }
    if prev.days.is_empty() {
        limitations.push(LIMIT_NO_BASELINE.to_string());
    }

    Report {
        id: format!(
            "report-{}-{}",
            kind.as_str(),
            period.end.replace('-', "")
        ),
        kind: kind.as_str().to_string(),
        scores: scores(&totals, active_days),
        headline: headline(&totals, active_days, expected_days),
        insights: insights(&totals, &days, &dataset),
        suggestions: suggestions(&totals, &dataset),
        period,
        generated_at: now_iso(),
        profile_version: profile.version,
        active_days,
        totals,
        apps,
        hours,
        days,
        comparison,
        limitations,
    }
}

/// 周期内的每一天（升序）。
fn period_dates(period: &ReportPeriod) -> Vec<String> {
    let Some((y, m, d)) = parse_date(&period.end) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(period.days as usize);
    for offset in (0..period.days).rev() {
        out.push(format_date(shift_days(y, m, d, -(offset as i64))));
    }
    out
}

fn parse_date(raw: &str) -> Option<(i32, u32, u32)> {
    let mut parts = raw.split('-');
    let y = parts.next()?.parse().ok()?;
    let m = parts.next()?.parse().ok()?;
    let d = parts.next()?.parse().ok()?;
    Some((y, m, d))
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// 日期加减（只处理天，够用且不引第三方库）。
fn shift_days(y: i32, m: u32, d: u32, delta: i64) -> (i32, u32, u32) {
    let mut yy = y;
    let mut mm = m as i32;
    let mut dd = d as i32 + delta as i32;
    while dd < 1 {
        mm -= 1;
        if mm < 1 {
            mm = 12;
            yy -= 1;
        }
        dd += days_in_month(yy, mm as u32) as i32;
    }
    loop {
        let dim = days_in_month(yy, mm as u32) as i32;
        if dd <= dim {
            break;
        }
        dd -= dim;
        mm += 1;
        if mm > 12 {
            mm = 1;
            yy += 1;
        }
    }
    (yy, mm as u32, dd as u32)
}

fn format_date((y, m, d): (i32, u32, u32)) -> String {
    format!("{y:04}-{m:02}-{d:02}")
}

/// 计算周期：以 `end_date`（本地日期）为终点，向前覆盖 `kind.days()` 天。
pub fn period_for(kind: ReportKind, end_date: Option<&str>) -> AssistResult<ReportPeriod> {
    let end = match end_date {
        Some(raw) if !raw.trim().is_empty() => {
            let trimmed = raw.trim();
            if parse_date(trimmed).is_none() {
                return Err(AssistError::invalid_arg("endDate", "必须是 YYYY-MM-DD"));
            }
            parse_date(trimmed).expect("刚才校验过")
        }
        _ => local_today(),
    };
    let days = kind.days();
    let start = shift_days(end.0, end.1, end.2, -(days - 1));
    let label = match kind {
        ReportKind::Daily => format_date(end),
        _ => format!("{} ~ {}", format_date(start), format_date(end)),
    };
    Ok(ReportPeriod {
        start: format_date(start),
        end: format_date(end),
        days: days as u32,
        label,
    })
}

/// 本地今天的日期。
pub fn local_today() -> (i32, u32, u32) {
    let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
    let now = time::OffsetDateTime::now_utc().to_offset(offset);
    (now.year(), u8::from(now.month()) as u32, now.day() as u32)
}

/// 生成 Markdown，落库与导出共用。
pub fn to_markdown(report: &Report) -> String {
    let mut md = String::new();
    md.push_str(&format!("# 使用报告 · {}\n\n", report.period.label));
    md.push_str(&format!(
        "> 覆盖 {} 天，{} 天有采样｜专注 {}｜规律 {}｜休息 {}\n\n",
        report.period.days, report.active_days, report.scores.focus, report.scores.rhythm, report.scores.rest
    ));

    md.push_str("## 时间去向\n\n");
    let t = &report.totals;
    md.push_str(&format!(
        "- 活跃 {} 分钟（日均 {}），空闲 {} 分钟\n",
        t.active_minutes, t.avg_daily_minutes, t.idle_minutes
    ));
    md.push_str(&format!(
        "- 专注块 {} 个，最长连续 {} 分钟\n",
        t.deep_work_blocks, t.longest_focus_minutes
    ));
    md.push_str(&format!(
        "- 切换 {} 次（每小时 {} 次），涉及 {} 个应用\n",
        t.switches, t.switches_per_hour, t.distinct_apps
    ));
    if t.late_night_minutes > 0 {
        md.push_str(&format!("- 深夜活跃 {} 分钟\n", t.late_night_minutes));
    }
    md.push('\n');

    if !report.apps.is_empty() {
        md.push_str("## 应用排行\n\n");
        md.push_str("| 应用 | 分钟 | 占比 |\n|------|------|------|\n");
        for app in &report.apps {
            md.push_str(&format!(
                "| {} | {} | {:.0}% |\n",
                app.app,
                app.minutes,
                app.share * 100.0
            ));
        }
        md.push('\n');
    }

    if !report.insights.is_empty() {
        md.push_str("## 结论\n\n");
        for insight in &report.insights {
            md.push_str(&format!("- `{}`（{}）\n", insight.id, insight.severity));
        }
        md.push('\n');
    }

    if !report.suggestions.is_empty() {
        md.push_str("## 建议\n\n");
        for s in &report.suggestions {
            md.push_str(&format!("- `{}`\n", s.id));
        }
        md.push('\n');
    }

    md.push_str(&format!(
        "\n数据来源：本机分钟级采样；报告生成于 {}。\n",
        report.generated_at
    ));
    md
}

/// 生成并落库。返回报告与 markdown。
pub fn generate(
    store: &Store,
    kind: ReportKind,
    end_date: Option<&str>,
) -> AssistResult<Report> {
    let profile = store
        .get_profile()?
        .ok_or_else(|| AssistError::invalid_arg("profile", "请先完成引导再生成报告"))?;
    let period = period_for(kind, end_date)?;

    let from = format!("{}T00:00", period.start);
    let to = format!("{}T23:59", period.end);
    let rows = store.activity_rows(&from, &to)?;

    // 上一周期：紧邻的同样长度
    let (py, pm, pd) = parse_date(&period.start).unwrap_or_else(local_today);
    let prev_end = shift_days(py, pm, pd, -1);
    let prev_start = shift_days(prev_end.0, prev_end.1, prev_end.2, -(kind.days() - 1));
    let prev_from = format!("{}T00:00", format_date(prev_start));
    let prev_to = format!("{}T23:59", format_date(prev_end));
    let previous = store.activity_rows(&prev_from, &prev_to)?;

    let report = build(kind, &rows, &previous, &profile, period);
    let markdown = to_markdown(&report);
    store.save_report(&report, &markdown)?;
    store.audit(
        "assistant",
        "report.generate",
        Some(report.kind.as_str()),
        "allow",
        &json!({
            "active_minutes": report.totals.active_minutes,
            "active_days": report.active_days,
            "insights": report.insights.len(),
            "suggestions": report.suggestions.len(),
        }),
    )?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(minute: &str, app: &str, active: u32, idle: u32, switches: u32) -> ActivityRow {
        ActivityRow {
            minute_start: minute.to_string(),
            app: app.to_string(),
            active_seconds: active,
            idle_seconds: idle,
            switches,
        }
    }

    fn profile() -> Profile {
        Profile::default_local("zh-CN", "Asia/Shanghai")
    }

    fn period(start: &str, end: &str, days: u32) -> ReportPeriod {
        ReportPeriod {
            start: start.into(),
            end: end.into(),
            days,
            label: format!("{start} ~ {end}"),
        }
    }

    #[test]
    fn date_math_handles_month_and_year_rollover() {
        assert_eq!(shift_days(2026, 11, 1, -1), (2026, 10, 31));
        assert_eq!(shift_days(2026, 1, 1, -1), (2025, 12, 31));
        assert_eq!(shift_days(2026, 3, 1, -1), (2026, 2, 28));
        assert_eq!(shift_days(2024, 3, 1, -1), (2024, 2, 29));
        assert_eq!(shift_days(2026, 12, 31, 1), (2027, 1, 1));
    }

    #[test]
    fn period_covers_requested_days() {
        let weekly = period_for(ReportKind::Weekly, Some("2026-11-22")).unwrap();
        assert_eq!(weekly.start, "2026-11-16");
        assert_eq!(weekly.end, "2026-11-22");
        assert_eq!(weekly.days, 7);
        assert_eq!(weekly.label, "2026-11-16 ~ 2026-11-22");

        let daily = period_for(ReportKind::Daily, Some("2026-11-22")).unwrap();
        assert_eq!(daily.start, "2026-11-22");
        assert_eq!(daily.label, "2026-11-22");

        assert!(period_for(ReportKind::Weekly, Some("2026/11/22")).is_err());
    }

    #[test]
    fn empty_period_reports_no_data_instead_of_zeros_pretending_data() {
        let r = build(
            ReportKind::Daily,
            &[],
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(r.totals.active_minutes, 0);
        assert_eq!(r.active_days, 0);
        assert!(r.insights.iter().any(|i| i.id == "no_data"));
        assert!(r.limitations.contains(&LIMIT_NO_DATA_DAYS.to_string()));
        assert!(r.limitations.contains(&LIMIT_NO_BASELINE.to_string()));
        assert!(r.suggestions.is_empty());
    }

    #[test]
    fn aggregates_apps_hours_and_days() {
        let rows = vec![
            row("2026-11-22T09:00", "code", 60, 0, 1),
            row("2026-11-22T09:01", "code", 60, 0, 0),
            row("2026-11-22T09:02", "chrome", 30, 30, 2),
            row("2026-11-22T23:30", "code", 60, 0, 0),
        ];
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(r.active_days, 1);
        assert_eq!(r.apps[0].app, "code");
        assert_eq!(r.apps[0].minutes, 3);
        assert_eq!(r.hours.len(), 24);
        assert_eq!(r.hours[9].active_minutes, 3);
        assert_eq!(r.hours[23].active_minutes, 1);
        assert_eq!(r.days.len(), 1);
        assert_eq!(r.days[0].date, "2026-11-22");
        assert_eq!(r.days[0].top_app.as_deref(), Some("code"));
        assert!(r.totals.late_night_minutes >= 1);
    }

    #[test]
    fn deep_work_blocks_count_contiguous_minutes() {
        let mut rows = Vec::new();
        // 30 分钟连续 → 一个深工作块
        for i in 0..30 {
            rows.push(row(
                &format!("2026-11-22T09:{:02}", i),
                "code",
                60,
                0,
                0,
            ));
        }
        // 断开后再 10 分钟 → 不算块
        for i in 0..10 {
            rows.push(row(
                &format!("2026-11-22T11:{:02}", i),
                "code",
                60,
                0,
                0,
            ));
        }
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(r.totals.deep_work_blocks, 1);
        assert_eq!(r.totals.longest_focus_minutes, 30);
        assert!(r.insights.iter().any(|i| i.id == "deep_work_good"));
    }

    #[test]
    fn fragmented_day_is_flagged() {
        let mut rows = Vec::new();
        for i in 0..60 {
            rows.push(row(
                &format!("2026-11-22T10:{:02}", i % 60),
                "code",
                60,
                0,
                5,
            ));
        }
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert!(r.totals.switches_per_hour >= FRAGMENT_SWITCH_PER_HOUR);
        assert!(r.insights.iter().any(|i| i.id == "fragmented"));
        assert!(r.suggestions.iter().any(|s| s.id == "reduce_switching"));
    }

    #[test]
    fn comparison_uses_previous_period() {
        let current = vec![row("2026-11-22T09:00", "code", 120, 0, 1)];
        let previous = vec![
            row("2026-11-21T09:00", "code", 60, 0, 1),
            row("2026-11-21T09:01", "code", 60, 0, 1),
        ];
        let r = build(
            ReportKind::Daily,
            &current,
            &previous,
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        // 上一周期 2 分钟、本周期 2 分钟 → 0%
        assert_eq!(r.comparison.active_minutes.delta_pct, Some(0.0));
        assert!(!r.limitations.contains(&LIMIT_NO_BASELINE.to_string()));
    }

    #[test]
    fn markdown_contains_sections_and_numbers() {
        let rows = vec![row("2026-11-22T09:00", "code", 300, 0, 2)];
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        let md = to_markdown(&r);
        assert!(md.contains("# 使用报告 · 2026-11-22"));
        assert!(md.contains("## 时间去向"));
        assert!(md.contains("## 应用排行"));
        assert!(md.contains("code"));
        assert!(md.contains("数据来源：本机分钟级采样"));
    }

    #[test]
    fn scores_stay_in_range() {
        let rows: Vec<ActivityRow> = (0..40)
            .map(|i| row(&format!("2026-11-22T09:{:02}", i), "code", 60, 30, 1))
            .collect();
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        for score in [r.scores.focus, r.scores.rhythm, r.scores.rest] {
            assert!(score <= 100);
        }
        assert!(r.scores.rest > 0);
    }

    #[test]
    fn longest_streak_never_exceeds_sampled_minutes() {
        // 同一分钟有多个应用各一行时，不能把「行数」当「分钟数」。
        let rows = vec![
            row("2026-11-22T09:00", "code", 60, 0, 1),
            row("2026-11-22T09:00", "chrome", 60, 0, 1),
            row("2026-11-22T09:01", "code", 60, 0, 1),
            row("2026-11-22T09:01", "chrome", 60, 0, 1),
            row("2026-11-22T09:02", "code", 60, 0, 1),
        ];
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        // 只有 09:00 09:01 09:02 三个不同分钟
        assert_eq!(r.totals.longest_focus_minutes, 3);
        assert!(r.totals.longest_focus_minutes <= r.totals.active_minutes);
    }

    #[test]
    fn insight_numbers_are_quantized_for_display() {
        // 空闲占比原来是 f32 原值，会序列化成 0.8299999833106995
        let rows: Vec<ActivityRow> = (0..10)
            .map(|i| row(&format!("2026-11-22T09:{:02}", i), "code", 30, 270, 0))
            .collect();
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        let idle = r
            .insights
            .iter()
            .find(|i| i.id == "much_idle")
            .expect("应命中空闲占比洞察");
        let ratio = idle.data.get("ratio").and_then(|v| v.as_u64()).unwrap();
        assert!(ratio <= 100, "占比应是 0..100 的整数，实际 {ratio}");
    }

    #[test]
    fn idle_minutes_do_not_count_as_focus() {
        // 8 分钟活跃 + 30 分钟空闲采样：最长连续专注必须 ≤ 活跃时长。
        let mut rows: Vec<ActivityRow> = (0..8)
            .map(|i| row(&format!("2026-11-22T09:{:02}", i), "code", 60, 0, 0))
            .collect();
        for i in 0..30 {
            rows.push(row(&format!("2026-11-22T10:{:02}", i), "code", 0, 60, 0));
        }
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(r.totals.active_minutes, 8);
        assert!(
            r.totals.longest_focus_minutes <= r.totals.active_minutes,
            "最长连续 {} 不该超过活跃 {}",
            r.totals.longest_focus_minutes,
            r.totals.active_minutes
        );
    }

    #[test]
    fn headline_picks_the_most_actionable_fact() {
        let empty = build(
            ReportKind::Daily,
            &[],
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(empty.headline.id, "no_data");

        // 碎片化优先于「有专注块」
        let mut rows = Vec::new();
        for i in 0..40 {
            rows.push(row(&format!("2026-11-22T10:{:02}", i), "code", 60, 0, 6));
        }
        let fragmented = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(fragmented.headline.id, "fragmented");
    }

    #[test]
    fn headline_celebrates_focus_when_it_exists() {
        let mut rows = Vec::new();
        for i in 0..30 {
            rows.push(row(&format!("2026-11-22T09:{:02}", i), "code", 60, 0, 0));
        }
        for i in 0..25 {
            rows.push(row(&format!("2026-11-22T14:{:02}", i), "code", 60, 0, 0));
        }
        let r = build(
            ReportKind::Daily,
            &rows,
            &[],
            &profile(),
            period("2026-11-22", "2026-11-22", 1),
        );
        assert_eq!(r.headline.id, "focus_ok");
        assert_eq!(r.scores.focus > 50, true);
    }

    #[test]
    fn report_kind_parsing_is_strict() {
        assert_eq!(ReportKind::from_str("weekly").unwrap(), ReportKind::Weekly);
        assert!(ReportKind::from_str("yearly").is_err());
        assert!(ReportKind::from_str("").is_err());
    }

    #[test]
    fn generate_requires_profile() {
        let store = Store::open_in_memory().unwrap();
        let err = generate(&store, ReportKind::Daily, Some("2026-11-22")).unwrap_err();
        assert_eq!(err.code, "ASSIST_INVALID_ARGUMENT");
    }

    #[test]
    fn generate_persists_and_reads_back() {
        let store = Store::open_in_memory().unwrap();
        let mut p = Profile::default_local("zh-CN", "Asia/Shanghai");
        p.role = Some(crate::assistant::types::Role::Worker);
        p.purposes = vec!["work".into()];
        store.save_profile(&p).unwrap();
        store
            .record_activity_minute("2026-11-22T09:00", "code", 60, 0, 1)
            .unwrap();
        let report = generate(&store, ReportKind::Daily, Some("2026-11-22")).unwrap();
        assert_eq!(report.kind, "daily");
        let stored = store.list_reports(5).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].kind, "daily");
        // 列表页不返回正文，正文要按 id 取
        let full = store.get_report(&stored[0].id).unwrap().unwrap();
        assert!(full.content_md.unwrap_or_default().contains("使用报告"));
        assert_eq!(store.audit_count("report.generate").unwrap(), 1);
    }
}
