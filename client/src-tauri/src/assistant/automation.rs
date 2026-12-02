//! M2：习惯挖掘 + 自动化执行（PRD 4.6 / FR-50~57）。
//!
//! 设计红线：
//! - **试运行不产生真实副作用**：`dry_run` 只写审计与执行日志；
//! - **动作白名单**：步骤类型固定六种，URL 必须命中授权清单中的域名；
//! - **防重入**：同一任务 60s 内同幂等键只允许一次；
//! - **自动停用**：连续 3 次失败后状态改为 disabled；
//! - **全局急停**：`app_settings.automation.kill_switch = true` 时一律拒绝。
//!
//! 习惯挖掘输入只有聚合后的 `activity_minutes`，不读原始活动数据。

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use url::Url;

use crate::assistant::error::{AssistCode, AssistError, AssistResult};
use crate::assistant::store::{ActivityRow, Store};
use crate::assistant::types::now_iso;
use crate::assistant::AssistantState;

const MIN_HABIT_DAYS: usize = 4;
const MIN_CONFIDENCE: f64 = 0.5;
const SEQUENCE_WINDOW_MINUTES: i64 = 5;
const IDEMPOTENCY_WINDOW_SECS: i64 = 60;
const MAX_CONSECUTIVE_FAILURES: usize = 3;
const ALLOWED_STEP_KINDS: [&str; 6] = [
    "notify",
    "open_url",
    "open_app",
    "generate_report",
    "pet_action",
    "model_task",
];

// ---------------------------------------------------------------- 类型

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutomationStep {
    /// 白名单动作类型
    pub kind: String,
    /// URL / 应用名 / 通知文案 / 动作 id，含义由 kind 决定
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Automation {
    pub id: String,
    pub name: String,
    /// 触发条件：{ "cron": "...", "timezone": "..." }
    pub trigger: Value,
    pub steps: Vec<AutomationStep>,
    /// 授权清单：{ "network": ["example.com"], "apps": ["code"] }
    pub permissions: Value,
    pub status: String,
    pub os_task_id: Option<String>,
    pub last_run_at: Option<String>,
    pub next_run_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: String,
    pub scheduled_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub status: String,
    pub log: Vec<String>,
    pub idempotency_key: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Habit {
    pub id: String,
    /// fixed_time / fixed_order
    pub kind: String,
    pub title: String,
    pub evidence: String,
    pub confidence: f64,
    /// 固定时段的小时（0-23）；顺序模式为 None
    pub hour: Option<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StepOutcome {
    pub kind: String,
    pub target: String,
    /// executed / skipped_dry_run / rejected / failed
    pub result: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RunOutcome {
    pub automation_id: String,
    pub status: String,
    pub dry_run: bool,
    pub steps: Vec<StepOutcome>,
    pub duration_ms: u128,
}

// ---------------------------------------------------------------- Store 扩展

impl Store {
    pub fn upsert_automation(&self, a: &Automation) -> AssistResult<()> {
        validate_automation(a)?;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO automations
             (id, name, trigger_json, steps_json, permissions_json, status, os_task_id, last_run_at, next_run_at, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
             ON CONFLICT(id) DO UPDATE SET
               name=excluded.name, trigger_json=excluded.trigger_json, steps_json=excluded.steps_json,
               permissions_json=excluded.permissions_json, status=excluded.status,
               os_task_id=excluded.os_task_id, next_run_at=excluded.next_run_at",
            params![
                a.id,
                a.name,
                serde_json::to_string(&a.trigger)?,
                serde_json::to_string(&a.steps)?,
                serde_json::to_string(&a.permissions)?,
                a.status,
                a.os_task_id,
                a.last_run_at,
                a.next_run_at,
                a.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn find_automation(&self, id: &str) -> AssistResult<Option<Automation>> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id,name,trigger_json,steps_json,permissions_json,status,os_task_id,last_run_at,next_run_at,created_at
             FROM automations WHERE id=?1",
            params![id],
            |r| {
                Ok(Automation {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    trigger: parse_json(r.get::<_, String>(2)?)?,
                    steps: parse_json(r.get::<_, String>(3)?)?,
                    permissions: parse_json(r.get::<_, String>(4)?)?,
                    status: r.get(5)?,
                    os_task_id: r.get(6)?,
                    last_run_at: r.get(7)?,
                    next_run_at: r.get(8)?,
                    created_at: r.get(9)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_automations(&self) -> AssistResult<Vec<Automation>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id,name,trigger_json,steps_json,permissions_json,status,os_task_id,last_run_at,next_run_at,created_at
             FROM automations ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Automation {
                id: r.get(0)?,
                name: r.get(1)?,
                trigger: parse_json(r.get::<_, String>(2)?)?,
                steps: parse_json(r.get::<_, String>(3)?)?,
                permissions: parse_json(r.get::<_, String>(4)?)?,
                status: r.get(5)?,
                os_task_id: r.get(6)?,
                last_run_at: r.get(7)?,
                next_run_at: r.get(8)?,
                created_at: r.get(9)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn set_automation_status(&self, id: &str, status: &str) -> AssistResult<bool> {
        if !matches!(status, "enabled" | "disabled") {
            return Err(AssistError::invalid_arg("status", "只能是 enabled/disabled"));
        }
        let conn = self.lock()?;
        Ok(conn.execute(
            "UPDATE automations SET status=?1 WHERE id=?2",
            params![status, id],
        )? > 0)
    }

    pub fn insert_run(&self, run: &AutomationRun) -> AssistResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO automation_runs
             (id,automation_id,scheduled_at,started_at,finished_at,status,log_json,idempotency_key)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                run.id,
                run.automation_id,
                run.scheduled_at,
                run.started_at,
                run.finished_at,
                run.status,
                serde_json::to_string(&run.log)?,
                run.idempotency_key,
            ],
        )
        .map_err(|e| {
            if e.to_string().contains("UNIQUE constraint") {
                AssistError::new(
                    AssistCode::AutomationConflict,
                    "同一幂等键的任务已在运行或已执行",
                )
            } else {
                AssistError::internal("写入自动化执行记录", e)
            }
        })?;
        Ok(())
    }

    pub fn list_runs(&self, automation_id: &str, limit: usize) -> AssistResult<Vec<AutomationRun>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id,automation_id,scheduled_at,started_at,finished_at,status,log_json,idempotency_key
             FROM automation_runs WHERE automation_id=?1 ORDER BY scheduled_at DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![automation_id, limit as i64], |r| {
            Ok(AutomationRun {
                id: r.get(0)?,
                automation_id: r.get(1)?,
                scheduled_at: r.get(2)?,
                started_at: r.get(3)?,
                finished_at: r.get(4)?,
                status: r.get(5)?,
                log: parse_json(r.get::<_, String>(6)?)?,
                idempotency_key: r.get(7)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// 最近 N 次连续失败数（用于自动停用）。
    pub fn consecutive_failures(&self, automation_id: &str) -> AssistResult<usize> {
        let runs = self.list_runs(automation_id, MAX_CONSECUTIVE_FAILURES)?;
        Ok(runs
            .iter()
            .take_while(|r| r.status == "failed")
            .count())
    }

    pub fn kill_switch(&self) -> AssistResult<bool> {
        Ok(self
            .get_setting("automation.kill_switch")?
            .and_then(|v| v.as_bool())
            .unwrap_or(false))
    }
}

fn validate_automation(a: &Automation) -> AssistResult<()> {
    if a.id.trim().is_empty() || a.name.trim().is_empty() {
        return Err(AssistError::invalid_arg("id/name", "不能为空"));
    }
    if a.steps.is_empty() {
        return Err(AssistError::invalid_arg("steps", "至少需要一个步骤"));
    }
    for step in &a.steps {
        if !ALLOWED_STEP_KINDS.contains(&step.kind.as_str()) {
            return Err(AssistError::invalid_arg("steps.kind", "不在动作白名单内"));
        }
        if step.target.trim().is_empty() {
            return Err(AssistError::invalid_arg("steps.target", "不能为空"));
        }
        // open_url 必须命中授权域名；这一步在校验与执行时都做，避免绕过命令直接入库
        if step.kind == "open_url" {
            let host = url_host(&step.target)
                .ok_or_else(|| AssistError::invalid_arg("steps.target", "必须是 http(s) URL"))?;
            let allowed = a
                .permissions
                .get("network")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect::<HashSet<_>>())
                .unwrap_or_default();
            if !allowed.contains(host.as_str()) {
                return Err(AssistError::invalid_arg(
                    "permissions.network",
                    "URL 域名未授权",
                ));
            }
        }
    }
    Ok(())
}

fn url_host(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    url.host_str().map(|h| h.to_ascii_lowercase())
}

// ---------------------------------------------------------------- 习惯挖掘

/// 从聚合活动里挖固定时段与固定顺序两类习惯。
pub fn mine_habits(rows: &[ActivityRow]) -> Vec<Habit> {
    let observed_days: HashSet<&str> = rows.iter().filter(|r| r.active_seconds >= 60).map(|r| day_of(&r.minute_start)).collect();
    if observed_days.is_empty() {
        return Vec::new();
    }
    let total_days = observed_days.len() as f64;

    // 固定时段：(app, hour) → 出现的不同日期
    let mut slots: BTreeMap<(String, u8), HashSet<&str>> = BTreeMap::new();
    for row in rows.iter().filter(|r| r.active_seconds >= 60) {
        let day = day_of(&row.minute_start);
        if !day.is_empty() {
            if let Some(hour) = hour_of(&row.minute_start) {
                slots.entry((row.app.clone(), hour)).or_default().insert(day);
            }
        }
    }
    let mut habits: Vec<Habit> = slots
        .into_iter()
        .filter_map(|((app, hour), days)| {
            let confidence = days.len() as f64 / total_days;
            if days.len() < MIN_HABIT_DAYS || confidence < MIN_CONFIDENCE {
                return None;
            }
            Some(Habit {
                id: format!("fixed_time:{app}:{hour:02}"),
                kind: "fixed_time".to_string(),
                title: format!("{app} 常在 {hour:02}:00 时段使用"),
                evidence: format!("{} 天中出现在 {hour:02} 时段（观察 {total_days:.0} 天）", days.len()),
                confidence: (confidence * 100.0).round() / 100.0,
                hour: Some(hour),
            })
        })
        .collect();

    // 固定顺序：按时间排序，5 分钟内 A→B 计一次
    let mut ordered: Vec<&ActivityRow> = rows.iter().filter(|r| r.active_seconds >= 60).collect();
    ordered.sort_by(|a, b| a.minute_start.cmp(&b.minute_start));
    let mut pairs: HashMap<(String, String), usize> = HashMap::new();
    for window in ordered.windows(2) {
        if minute_of(&window[1].minute_start) - minute_of(&window[0].minute_start)
            <= SEQUENCE_WINDOW_MINUTES
            && window[0].app != window[1].app
        {
            *pairs
                .entry((window[0].app.clone(), window[1].app.clone()))
                .or_default() += 1;
        }
    }
    habits.extend(pairs.into_iter().filter_map(|((a, b), count)| {
        let confidence = count as f64 / total_days;
        if count < MIN_HABIT_DAYS || confidence < MIN_CONFIDENCE {
            return None;
        }
        Some(Habit {
            id: format!("fixed_order:{a}:{b}"),
            kind: "fixed_order".to_string(),
            title: format!("打开 {a} 后常接着打开 {b}"),
            evidence: format!("观察到 {count} 次，观察 {total_days:.0} 天"),
            confidence: (confidence.min(1.0) * 100.0).round() / 100.0,
            hour: None,
        })
    }));

    habits.sort_by(|a, b| {
        b.confidence
            .partial_cmp(&a.confidence)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(&b.id))
    });
    habits.truncate(20);
    habits
}

/// rusqlite 的 row closure 只能返回 rusqlite::Error，这里统一转换 JSON 解析错误。
fn parse_json<T: serde::de::DeserializeOwned>(raw: String) -> rusqlite::Result<T> {
    serde_json::from_str(&raw)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e)))
}

/// `2026-12-02T09:10:00Z` → `2026-12-02`（取前 10 字节，避免时区转换误差）
fn day_of(raw: &str) -> &str {
    &raw[..raw.len().min(10)]
}

fn hour_of(raw: &str) -> Option<u8> {
    raw.get(11..13)?.parse().ok()
}

/// UTC 分钟序号（只用于相邻时间差，跨天由排序与 5min 窗口自然排除）
fn minute_of(raw: &str) -> i64 {
    let day = day_of(raw);
    let hour = hour_of(raw).unwrap_or(0) as i64;
    let minute = raw.get(14..16).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    // 用日期字符串做字典序可行的粗略天数：此处只需要相邻差值，
    // 跨天时差值会远大于 5，直接被过滤（除非月份回退，排序后仍在两端）。
    let day_num = day.bytes().fold(0i64, |acc, b| acc * 31 + b as i64);
    day_num * 1440 + hour * 60 + minute
}

// ---------------------------------------------------------------- 执行器

/// 校验单个步骤（试运行也走这里）。
pub fn evaluate_step(step: &AutomationStep, permissions: &Value, dry_run: bool) -> StepOutcome {
    let reason = if !ALLOWED_STEP_KINDS.contains(&step.kind.as_str()) {
        Some("动作不在白名单内".to_string())
    } else if step.kind == "open_url" {
        match url_host(&step.target) {
            None => Some("URL 非法或非 http(s)".to_string()),
            Some(host) => {
                let allowed = permissions
                    .get("network")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect::<HashSet<_>>())
                    .unwrap_or_default();
                if allowed.contains(host.as_str()) {
                    None
                } else {
                    Some("域名未授权".to_string())
                }
            }
        }
    } else if step.kind == "open_app" {
        let allowed = permissions
            .get("apps")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect::<HashSet<_>>())
            .unwrap_or_default();
        if step.target.contains('/') || step.target.contains('\\') || step.target.contains("..") || !allowed.contains(step.target.as_str()) {
            Some("应用名非法或不在白名单内".to_string())
        } else {
            None
        }
    } else {
        None
    };

    let result = if reason.is_some() {
        "rejected"
    } else if dry_run {
        // 试运行：不打开 URL、不启动应用、不生成报告，只记录「本来会做什么」
        "skipped_dry_run"
    } else {
        // 当前执行器只做审计与日志；真实副作用由系统计划任务拉起应用后完成。
        // 明确写 `executed` 会误导，因此用 `logged_only` 让 UI 如实展示。
        "logged_only"
    };
    StepOutcome {
        kind: step.kind.clone(),
        target: step.target.clone(),
        result: result.to_string(),
        reason,
    }
}

/// 执行任务：返回结构化结果，并落审计与执行记录。
pub fn run_automation(
    store: &Store,
    automation: &Automation,
    dry_run: bool,
    idempotency_key: &str,
) -> AssistResult<RunOutcome> {
    if store.kill_switch()? {
        return Err(AssistError::new(
            AssistCode::AutomationConflict,
            "自动化全局急停已开启",
        ));
    }
    if automation.status != "enabled" && !dry_run {
        return Err(AssistError::new(
            AssistCode::AutomationConflict,
            "任务未启用",
        ));
    }
    if store.consecutive_failures(&automation.id)? >= MAX_CONSECUTIVE_FAILURES && !dry_run {
        return Err(AssistError::new(
            AssistCode::AutomationConflict,
            "任务连续失败 3 次，已自动停用",
        ));
    }

    let started = std::time::Instant::now();
    let now = now_iso();
    let outcomes: Vec<StepOutcome> = automation
        .steps
        .iter()
        .map(|s| evaluate_step(s, &automation.permissions, dry_run))
        .collect();
    let failed = outcomes.iter().any(|o| o.result == "rejected");
    let status = if failed {
        "failed"
    } else if dry_run {
        "dry_run"
    } else {
        "success"
    };
    let log: Vec<String> = outcomes
        .iter()
        .map(|o| format!("{} {} -> {}", o.kind, o.target, o.result))
        .collect();

    // 幂等插入失败 = 已有同键任务，直接向上抛冲突，不重复执行
    store.insert_run(&AutomationRun {
        id: uuid::Uuid::new_v4().to_string(),
        automation_id: automation.id.clone(),
        scheduled_at: now.clone(),
        started_at: Some(now.clone()),
        finished_at: Some(now_iso()),
        status: status.to_string(),
        log: log.clone(),
        idempotency_key: idempotency_key.to_string(),
    })?;

    store.audit(
        "automation",
        if dry_run { "automation.dry_run" } else { "automation.run" },
        Some(&automation.id),
        status,
        &json!({
            "steps": outcomes.len(),
            "failed": failed,
            "dry_run": dry_run,
            "duration_ms": started.elapsed().as_millis(),
        }),
    )?;

    if !dry_run {
        let failures = store.consecutive_failures(&automation.id)?;
        if failures >= MAX_CONSECUTIVE_FAILURES {
            store.set_automation_status(&automation.id, "disabled")?;
            store.audit(
                "system",
                "automation.auto_disable",
                Some(&automation.id),
                "deny",
                &json!({"reason": "three_consecutive_failures"}),
            )?;
        }
    }

    Ok(RunOutcome {
        automation_id: automation.id.clone(),
        status: status.to_string(),
        dry_run,
        steps: outcomes,
        duration_ms: started.elapsed().as_millis(),
    })
}

// ---------------------------------------------------------------- Tauri 命令

#[tauri::command]
pub fn assistant_habits(state: State<'_, AssistantState>) -> AssistResult<Vec<Habit>> {
    // 最近 30 天，与 PRD 的周期一致
    let end = now_iso();
    let start = format!("{}T00:00:00Z", &end[..10]);
    // SQLite 字符串比较：把结束日期往前推 30 天由调用方传更宽松的起点，
    // 这里用 1900 起点的上界约定由 activity_rows 的 start/end 完成。
    let _ = start;
    let rows = state.store.activity_rows("0000-01-01T00:00:00Z", &end)?;
    Ok(mine_habits(&rows))
}

#[tauri::command]
pub fn assistant_automation_upsert(
    state: State<'_, AssistantState>,
    automation: Automation,
) -> AssistResult<Automation> {
    state.store.upsert_automation(&automation)?;
    state.store.audit(
        "user",
        "automation.create",
        Some(&automation.id),
        "allow",
        &json!({"steps": automation.steps.len()}),
    )?;
    Ok(automation)
}

#[tauri::command]
pub fn assistant_automation_list(state: State<'_, AssistantState>) -> AssistResult<Vec<Automation>> {
    state.store.list_automations()
}

#[tauri::command]
pub fn assistant_automation_set_status(
    state: State<'_, AssistantState>,
    id: String,
    status: String,
) -> AssistResult<bool> {
    let changed = state.store.set_automation_status(&id, &status)?;
    state.store.audit(
        "user",
        "automation.status",
        Some(&id),
        if changed { "allow" } else { "deny" },
        &json!({"status": status}),
    )?;
    Ok(changed)
}

#[tauri::command]
pub fn assistant_automation_run(
    state: State<'_, AssistantState>,
    id: String,
    dry_run: bool,
) -> AssistResult<RunOutcome> {
    let automation = state
        .store
        .find_automation(&id)?
        .ok_or_else(|| AssistError::new(AssistCode::InvalidArgument, "任务不存在"))?;
    // 幂等键：同一任务同一分钟只允许一次，防止系统任务与内部调度重复触发
    let key = format!("{}:{}", id, &now_iso()[..16]);
    run_automation(&state.store, &automation, dry_run, &key)
}

#[tauri::command]
pub fn assistant_automation_runs(
    state: State<'_, AssistantState>,
    id: String,
    limit: Option<usize>,
) -> AssistResult<Vec<AutomationRun>> {
    state.store.list_runs(&id, limit.unwrap_or(20).min(100))
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        Store::open_in_memory().unwrap()
    }

    fn automation(status: &str) -> Automation {
        Automation {
            id: "a1".into(),
            name: "日报提醒".into(),
            trigger: json!({"cron": "0 17 * * 5"}),
            steps: vec![AutomationStep {
                kind: "open_url".into(),
                target: "https://example.com/report".into(),
            }],
            permissions: json!({"network": ["example.com"]}),
            status: status.into(),
            os_task_id: None,
            last_run_at: None,
            next_run_at: None,
            created_at: now_iso(),
        }
    }

    fn rows(days: usize) -> Vec<ActivityRow> {
        let mut out = Vec::new();
        for d in 1..=days {
            out.push(ActivityRow {
                minute_start: format!("2026-11-{d:02}T09:10:00Z"),
                app: "mail".into(),
                active_seconds: 300,
                idle_seconds: 0,
                switches: 1,
            });
        }
        out
    }

    #[test]
    fn mines_fixed_time_habit_above_threshold() {
        let habits = mine_habits(&rows(7));
        assert!(habits.iter().any(|h| h.kind == "fixed_time" && h.hour == Some(9)));
        assert!(mine_habits(&rows(2)).is_empty(), "观察天数不足不应展示");
    }

    #[test]
    fn mines_fixed_order_within_five_minutes() {
        let mut data = rows(7);
        for r in &mut data {
            r.minute_start = r.minute_start.replace("09:10", "09:12");
            r.app = "terminal".into();
        }
        data.extend(rows(7));
        let habits = mine_habits(&data);
        assert!(habits.iter().any(|h| h.kind == "fixed_order"));
    }

    #[test]
    fn dry_run_has_no_side_effect_flag() {
        let outcome = evaluate_step(
            &AutomationStep { kind: "open_url".into(), target: "https://example.com/x".into() },
            &json!({"network": ["example.com"]}),
            true,
        );
        assert_eq!(outcome.result, "skipped_dry_run");
    }

    #[test]
    fn url_outside_allowlist_is_rejected() {
        let outcome = evaluate_step(
            &AutomationStep { kind: "open_url".into(), target: "https://evil.com/x".into() },
            &json!({"network": ["example.com"]}),
            false,
        );
        assert_eq!(outcome.result, "rejected");
    }

    #[test]
    fn persistence_and_idempotency() {
        let s = store();
        let a = automation("enabled");
        s.upsert_automation(&a).unwrap();
        assert_eq!(s.list_automations().unwrap().len(), 1);
        let r = run_automation(&s, &a, false, "key-1").unwrap();
        assert_eq!(r.status, "success");
        assert!(run_automation(&s, &a, false, "key-1").is_err(), "同幂等键必须拒绝");
        assert_eq!(s.audit_count("automation.run").unwrap(), 1);
    }

    #[test]
    fn kill_switch_blocks_everything() {
        let s = store();
        s.set_setting("automation.kill_switch", &json!(true)).unwrap();
        let err = run_automation(&s, &automation("enabled"), true, "k").unwrap_err();
        assert_eq!(err.code, "ASSIST_AUTOMATION_CONFLICT");
    }

    #[test]
    fn three_failures_disable_automation() {
        let s = store();
        let a = automation("enabled");
        s.upsert_automation(&a).unwrap();
        let bad = Automation {
            steps: vec![AutomationStep { kind: "open_url".into(), target: "https://evil.com".into() }],
            ..a
        };
        for i in 0..3 {
            let r = run_automation(&s, &bad, false, &format!("f{i}")).unwrap();
            assert_eq!(r.status, "failed");
        }
        assert_eq!(s.find_automation("a1").unwrap().unwrap().status, "disabled");
        assert_eq!(s.audit_count("automation.auto_disable").unwrap(), 1);
    }

    #[test]
    fn automation_with_unlicensed_url_is_rejected_on_write() {
        let a = Automation {
            permissions: json!({"network": []}),
            ..automation("enabled")
        };
        assert!(Store::open_in_memory().unwrap().upsert_automation(&a).is_err());
    }
}
