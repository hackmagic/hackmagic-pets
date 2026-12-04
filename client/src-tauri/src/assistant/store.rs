//! 本地 SQLite 存储层。
//!
//! 表结构与 PRD 7.1 一致（`app_settings` 为新增的键值表，见 PRD v1.2）。
//! 约定：
//! - 只存聚合与元数据，原始数据不落库；
//! - 授权记录只增不改，撤回写 `revoked_at`；
//! - 所有时间字段为 RFC 3339 字符串。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::assistant::error::{AssistError, AssistCode, AssistResult};
use crate::assistant::types::{now_iso, Profile, ProfileMode, Role, Stage};

/// 当前 schema 版本，写进 `PRAGMA user_version`。
pub const SCHEMA_VERSION: i32 = 2;

/// 建表语句（PRD 7.1 全量骨架 + `app_settings`）。
const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS consent_grants (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  notice_version INTEGER NOT NULL,
  granted_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS source_snapshots (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  status TEXT NOT NULL,
  aggregate_json TEXT NOT NULL,
  limitations_json TEXT NOT NULL DEFAULT '[]',
  collected_at TEXT NOT NULL,
  hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'balanced',
  role TEXT,
  stage TEXT,
  role_detail TEXT,
  purposes_json TEXT NOT NULL DEFAULT '[]',
  interests_json TEXT NOT NULL DEFAULT '[]',
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_json TEXT NOT NULL DEFAULT '{}',
  start_date TEXT,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS recommendations (
  id TEXT PRIMARY KEY,
  catalog_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  reason TEXT NOT NULL,
  score REAL NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  match_state TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL,
  acted_at TEXT
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL,
  content_md TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  llm_meta_json TEXT NOT NULL DEFAULT '{}',
  profile_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  trigger_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disabled',
  os_task_id TEXT,
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  scheduled_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  status TEXT NOT NULL,
  log_json TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  content TEXT NOT NULL,
  source TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1,
  sensitivity TEXT NOT NULL DEFAULT 'normal',
  scope TEXT NOT NULL DEFAULT 'global',
  pinned INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS memory_candidates (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  content TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS safety_policies (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  rules_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  decision TEXT NOT NULL,
  rule_id TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  purpose TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  bytes_sent INTEGER NOT NULL DEFAULT 0,
  redactions_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_cache (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  signature TEXT
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_minutes (
  minute_start TEXT NOT NULL,
  app TEXT NOT NULL,
  active_seconds INTEGER NOT NULL,
  idle_seconds INTEGER NOT NULL,
  switches INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (minute_start, app)
);

CREATE INDEX IF NOT EXISTS idx_consent_purpose ON consent_grants(purpose);
CREATE INDEX IF NOT EXISTS idx_snapshot_source ON source_snapshots(source, collected_at);
CREATE INDEX IF NOT EXISTS idx_recommendation_status ON recommendations(status);
CREATE INDEX IF NOT EXISTS idx_run_automation ON automation_runs(automation_id, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS idx_llm_calls_ts ON llm_calls(ts);
CREATE INDEX IF NOT EXISTS idx_activity_minute ON activity_minutes(minute_start);
"#;

/// 删除全部数据时清空表的顺序（先子表后父表）。
const PURGE_ORDER: [&str; 16] = [
    "automation_runs",
    "automations",
    "recommendations",
    "reports",
    "goals",
    "memory_entries",
    "memory_candidates",
    "source_snapshots",
    "llm_calls",
    "catalog_cache",
    "consent_grants",
    "profile",
    "safety_policies",
    "app_settings",
    "activity_minutes",
    "audit_log",
];

/// 分钟级活动聚合记录（表 `activity_minutes`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivityRow {
    pub minute_start: String,
    pub app: String,
    pub active_seconds: u32,
    pub idle_seconds: u32,
    pub switches: u32,
}

/// 已落库的报告。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredReport {
    pub id: String,
    pub kind: String,
    pub period_start: String,
    pub period_end: String,
    pub status: String,
    pub profile_version: i64,
    pub created_at: String,
    /// 只在 `get_report` 里填
    pub content_md: Option<String>,
    /// 只在 `get_report` 里填，报告结构化指标 JSON
    pub metrics_json: Option<String>,
}

/// 已落库的推荐记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredRecommendation {
    pub id: String,
    pub catalog_id: String,
    pub kind: String,
    pub title: String,
    pub url: String,
    pub reason: String,
    pub score: f64,
    pub match_state: String,
    pub status: String,
    pub created_at: String,
    pub acted_at: Option<String>,
}

/// 授权记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ConsentGrant {
    pub id: String,
    pub purpose: String,
    pub scope: Value,
    pub notice_version: u32,
    pub granted_at: String,
    pub expires_at: Option<String>,
    pub revoked_at: Option<String>,
}

/// 一键清除的结果。
#[derive(Debug, Clone, Serialize)]
pub struct PurgeReport {
    /// 每张表删除的行数
    pub counts: BTreeMap<String, u64>,
    /// 是否保留了一条匿名审计记录
    pub audit_kept: bool,
}

/// 本地库句柄。连接被 `Mutex` 串行化，命令层不需要额外的锁。
pub struct Store {
    conn: Mutex<Connection>,
    path: Option<PathBuf>,
}

impl Store {
    /// 打开（或创建）磁盘库。
    pub fn open(path: &Path) -> AssistResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AssistError::internal("创建数据库目录", e))?;
        }
        let conn = Connection::open(path)
            .map_err(|e| AssistError::internal("打开本地数据库", e))?;
        let store = Self::from_conn(conn, Some(path.to_path_buf()))?;
        Ok(store)
    }

    /// 内存库，测试用。
    pub fn open_in_memory() -> AssistResult<Self> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AssistError::internal("打开内存数据库", e))?;
        Self::from_conn(conn, None)
    }

    fn from_conn(conn: Connection, path: Option<PathBuf>) -> AssistResult<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| AssistError::internal("设置数据库参数", e))?;
        let store = Self {
            conn: Mutex::new(conn),
            path,
        };
        store.migrate()?;
        Ok(store)
    }

    /// 建表与版本检查。
    fn migrate(&self) -> AssistResult<()> {
        let conn = self.lock()?;
        let version: i32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|e| AssistError::internal("读取数据库版本", e))?;
        if version > SCHEMA_VERSION {
            return Err(AssistError::new(
                AssistCode::Internal,
                format!("本地数据库版本 {version} 高于客户端支持的 {SCHEMA_VERSION}，请升级客户端"),
            ));
        }
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| AssistError::internal("初始化数据库结构", e))?;
        if version != SCHEMA_VERSION {
            conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))
                .map_err(|e| AssistError::internal("写入数据库版本", e))?;
        }
        Ok(())
    }

    ///  crate 内共享连接：自动化/记忆等模块在同一个 crate 里扩展 Store 能力。
    pub(crate) fn lock(&self) -> AssistResult<MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| {
            AssistError::new(AssistCode::Internal, "数据库连接被占用，请稍后重试")
        })
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    // ---------------------------------------------------------------- 授权

    /// 是否存在**当前告知版本**、未撤回、未过期的授权。
    pub fn has_consent(&self, purpose: &str, notice_version: u32) -> AssistResult<bool> {
        let conn = self.lock()?;
        let now = now_iso();
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM consent_grants
                  WHERE purpose = ?1
                    AND revoked_at IS NULL
                    AND notice_version >= ?2
                    AND (expires_at IS NULL OR expires_at > ?3)
                  ORDER BY granted_at DESC
                  LIMIT 1",
                params![purpose, notice_version, now],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    /// 写入授权。同一用途 + 同一告知版本重复授权视为幂等，返回已有记录。
    pub fn grant_consent(
        &self,
        purpose: &str,
        scope: &Value,
        notice_version: u32,
    ) -> AssistResult<ConsentGrant> {
        let conn = self.lock()?;
        let existing: Option<ConsentGrant> = conn
            .query_row(
                "SELECT id, purpose, scope_json, notice_version, granted_at, expires_at, revoked_at
                   FROM consent_grants
                  WHERE purpose = ?1 AND revoked_at IS NULL AND notice_version = ?2
                  ORDER BY granted_at DESC LIMIT 1",
                params![purpose, notice_version],
                row_to_grant,
            )
            .optional()?;
        if let Some(grant) = existing {
            return Ok(grant);
        }
        let grant = ConsentGrant {
            id: Uuid::new_v4().to_string(),
            purpose: purpose.to_string(),
            scope: scope.clone(),
            notice_version,
            granted_at: now_iso(),
            expires_at: None,
            revoked_at: None,
        };
        conn.execute(
            "INSERT INTO consent_grants
               (id, purpose, scope_json, notice_version, granted_at, expires_at, revoked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL)",
            params![
                grant.id,
                grant.purpose,
                serde_json::to_string(&grant.scope)?,
                grant.notice_version,
                grant.granted_at
            ],
        )?;
        Ok(grant)
    }

    /// 撤回授权：写 `revoked_at`，不删除历史记录。
    pub fn revoke_consent(&self, purpose: &str) -> AssistResult<bool> {
        let conn = self.lock()?;
        let changed = conn.execute(
            "UPDATE consent_grants SET revoked_at = ?1
              WHERE purpose = ?2 AND revoked_at IS NULL",
            params![now_iso(), purpose],
        )?;
        Ok(changed > 0)
    }

    /// 全部授权记录（含已撤回），按授权时间倒序。
    pub fn list_consents(&self) -> AssistResult<Vec<ConsentGrant>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, purpose, scope_json, notice_version, granted_at, expires_at, revoked_at
               FROM consent_grants ORDER BY granted_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_grant)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ---------------------------------------------------------------- 档案

    pub fn get_profile(&self) -> AssistResult<Option<Profile>> {
        let conn = self.lock()?;
        let row = conn
            .query_row(
                "SELECT mode, role, stage, role_detail, purposes_json, interests_json,
                        locale, timezone, version, updated_at
                   FROM profile WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, i64>(8)?,
                        row.get::<_, String>(9)?,
                    ))
                },
            )
            .optional()?;

        let Some((mode, role, stage, detail, purposes, interests, locale, tz, version, updated)) =
            row
        else {
            return Ok(None);
        };

        Ok(Some(Profile {
            mode: mode_from_str(&mode)?,
            role: role.as_deref().map(role_from_str).transpose()?,
            stage: stage.as_deref().map(stage_from_str).transpose()?,
            role_detail: detail,
            purposes: serde_json::from_str(&purposes)
                .map_err(|e| AssistError::internal("读取档案用途", e))?,
            interests: serde_json::from_str(&interests)
                .map_err(|e| AssistError::internal("读取档案兴趣", e))?,
            locale,
            timezone: tz,
            version,
            updated_at: updated,
        }))
    }

    /// 保存档案：版本号由存储层自增，避免前端并发覆盖。
    pub fn save_profile(&self, profile: &Profile) -> AssistResult<Profile> {
        profile.validate()?;
        let conn = self.lock()?;
        let current: i64 = conn
            .query_row("SELECT version FROM profile WHERE id = 1", [], |row| row.get(0))
            .optional()?
            .unwrap_or(0);
        let mut saved = profile.clone();
        saved.version = current + 1;
        saved.updated_at = now_iso();
        conn.execute(
            "INSERT INTO profile
               (id, mode, role, stage, role_detail, purposes_json, interests_json,
                locale, timezone, version, updated_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
               mode = excluded.mode,
               role = excluded.role,
               stage = excluded.stage,
               role_detail = excluded.role_detail,
               purposes_json = excluded.purposes_json,
               interests_json = excluded.interests_json,
               locale = excluded.locale,
               timezone = excluded.timezone,
               version = excluded.version,
               updated_at = excluded.updated_at",
            params![
                mode_to_str(saved.mode),
                saved.role.map(role_to_str),
                saved.stage.map(stage_to_str),
                saved.role_detail,
                serde_json::to_string(&saved.purposes)?,
                serde_json::to_string(&saved.interests)?,
                saved.locale,
                saved.timezone,
                saved.version,
                saved.updated_at
            ],
        )?;
        Ok(saved)
    }

    // ---------------------------------------------------------------- 设置

    pub fn get_setting(&self, key: &str) -> AssistResult<Option<Value>> {
        let conn = self.lock()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            None => Ok(None),
            Some(text) => Ok(Some(serde_json::from_str(&text)?)),
        }
    }

    pub fn set_setting(&self, key: &str, value: &Value) -> AssistResult<()> {
        if key.is_empty() || key.chars().count() > 64 {
            return Err(AssistError::invalid_arg("key", "为空或过长"));
        }
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
               value_json = excluded.value_json,
               updated_at = excluded.updated_at",
            params![key, serde_json::to_string(value)?, now_iso()],
        )?;
        Ok(())
    }

    pub fn all_settings(&self) -> AssistResult<BTreeMap<String, Value>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare("SELECT key, value_json FROM app_settings ORDER BY key")?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = BTreeMap::new();
        for row in rows {
            let (key, raw) = row?;
            let value: Value = serde_json::from_str(&raw)?;
            out.insert(key, value);
        }
        Ok(out)
    }

    // ---------------------------------------------------------------- 报告

    /// 落库一份报告：`id` 相同则覆盖。
    pub fn save_report(
        &self,
        report: &crate::assistant::report::Report,
        markdown: &str,
    ) -> AssistResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO reports (id, kind, period_start, period_end, status, content_md, metrics_json, llm_meta_json, profile_version, created_at)
             VALUES (?1, ?2, ?3, ?4, 'ready', ?5, ?6, '{}', ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
               status = excluded.status,
               content_md = excluded.content_md,
               metrics_json = excluded.metrics_json,
               profile_version = excluded.profile_version,
               created_at = excluded.created_at",
            params![
                report.id,
                report.kind,
                report.period.start,
                report.period.end,
                markdown,
                serde_json::to_string(report)?,
                report.profile_version,
                report.generated_at,
            ],
        )?;
        Ok(())
    }

    /// 报告列表（不含正文，列表页不需要渲染大段 Markdown）。
    pub fn list_reports(&self, limit: usize) -> AssistResult<Vec<StoredReport>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, kind, period_start, period_end, status, profile_version, created_at
             FROM reports ORDER BY created_at DESC, id ASC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(StoredReport {
                id: row.get(0)?,
                kind: row.get(1)?,
                period_start: row.get(2)?,
                period_end: row.get(3)?,
                status: row.get(4)?,
                profile_version: row.get(5)?,
                created_at: row.get(6)?,
                content_md: None,
                metrics_json: None,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 按 id 读一份报告（含正文与指标 JSON）。
    pub fn get_report(&self, id: &str) -> AssistResult<Option<StoredReport>> {
        let conn = self.lock()?;
        let row = conn
            .query_row(
                "SELECT id, kind, period_start, period_end, status, profile_version, created_at, content_md, metrics_json
                 FROM reports WHERE id = ?1",
                params![id],
                |row| {
                    Ok(StoredReport {
                        id: row.get(0)?,
                        kind: row.get(1)?,
                        period_start: row.get(2)?,
                        period_end: row.get(3)?,
                        status: row.get(4)?,
                        profile_version: row.get(5)?,
                        created_at: row.get(6)?,
                        content_md: Some(row.get(7)?),
                        metrics_json: Some(row.get(8)?),
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// 删除一份报告。
    pub fn delete_report(&self, id: &str) -> AssistResult<bool> {
        let conn = self.lock()?;
        let changed = conn.execute("DELETE FROM reports WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    // ------------------------------------------------------------ 使用活动


    /// 累加某一分钟里某个应用的前台秒数。同一分钟内多次采样会合并。
    pub fn record_activity_minute(
        &self,
        minute_start: &str,
        app: &str,
        active_seconds: u32,
        idle_seconds: u32,
        switches: u32,
    ) -> AssistResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO activity_minutes (minute_start, app, active_seconds, idle_seconds, switches)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(minute_start, app) DO UPDATE SET
               active_seconds = active_seconds + excluded.active_seconds,
               idle_seconds = idle_seconds + excluded.idle_seconds,
               switches = switches + excluded.switches",
            params![minute_start, app, active_seconds, idle_seconds, switches],
        )?;
        Ok(())
    }

    /// 记录一段游戏游玩时长（L4 数据打通）。
    ///
    /// 把秒数摊到以当前时刻结尾的分钟桶里（每分钟最多 60 秒），
    /// `app` 固定为 `pet-game`：使用报告与习惯挖掘按 app 聚合即可得到
    /// 「用户每天晚上玩多久」，不会与真实应用名冲突。
    ///
    /// 上限 4 小时：异常大的入参只可能是伪造/计时错误，截断比写进报告更安全。
    pub fn record_game_play(&self, seconds: u32) -> AssistResult<()> {
        let total = seconds.min(4 * 60 * 60);
        if total == 0 {
            return Ok(());
        }
        let now = time::OffsetDateTime::parse(
            &now_iso(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap_or_else(|_| time::OffsetDateTime::now_utc());
        let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
        let local = now.to_offset(offset);
        // 截断到分钟：秒/纳秒置零，保证 key 与采样器写入的分钟键同构
        let mut minute = local
            .replace_second(0)
            .and_then(|t| t.replace_nanosecond(0))
            .unwrap_or(local);
        let mut remaining = total;
        while remaining > 0 {
            let chunk = remaining.min(60);
            let key = format!(
                "{:04}-{:02}-{:02}T{:02}:{:02}",
                minute.year(),
                u8::from(minute.month()),
                minute.day(),
                minute.hour(),
                minute.minute()
            );
            self.record_activity_minute(&key, "pet-game", chunk, 0, 0)?;
            remaining -= chunk;
            minute -= time::Duration::minutes(1);
        }
        Ok(())
    }

    /// 读时间区间内的分钟聚合记录，按分钟升序返回。
    pub fn activity_rows(&self, start: &str, end: &str) -> AssistResult<Vec<ActivityRow>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT minute_start, app, active_seconds, idle_seconds, switches
               FROM activity_minutes
              WHERE minute_start >= ?1 AND minute_start < ?2
              ORDER BY minute_start ASC, app ASC",
        )?;
        let rows = stmt.query_map(params![start, end], |row| {
            Ok(ActivityRow {
                minute_start: row.get(0)?,
                app: row.get(1)?,
                active_seconds: row.get(2)?,
                idle_seconds: row.get(3)?,
                switches: row.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ---------------------------------------------------------------- 审计

    /// 写审计日志。`detail` 只放计数与稳定代码，不放用户原文。
    pub fn audit(
        &self,
        actor: &str,
        action: &str,
        target: Option<&str>,
        decision: &str,
        detail: &Value,
    ) -> AssistResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO audit_log (id, ts, actor, action, target, decision, rule_id, detail_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7)",
            params![
                Uuid::new_v4().to_string(),
                now_iso(),
                actor,
                action,
                target,
                decision,
                serde_json::to_string(detail)?
            ],
        )?;
        Ok(())
    }

    /// 审计条数，测试与隐私面板用。
    pub fn audit_count(&self, action: &str) -> AssistResult<u64> {
        let conn = self.lock()?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM audit_log WHERE action = ?1",
            params![action],
            |row| row.get(0),
        )?;
        Ok(count as u64)
    }

    // ---------------------------------------------------------------- 清除

    /// 一键清除：业务表清空，审计只留一条匿名汇总。
    /// 写入或更新推荐记录（同一 `id` 覆盖分数与理由，保留用户状态）。
    pub fn save_recommendation(&self, rec: &crate::catalog::Recommendation) -> AssistResult<()> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO recommendations (id, catalog_id, kind, title, url, reason, score, evidence_json, match_state, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               score = excluded.score,
               reason = excluded.reason,
               evidence_json = excluded.evidence_json,
               match_state = excluded.match_state",
            params![
                rec.id,
                rec.catalog_id,
                serde_json::to_value(rec.kind)?.as_str().unwrap_or("software"),
                rec.title,
                rec.url,
                rec.reason,
                rec.score,
                rec.evidence.to_string(),
                rec.match_state,
                rec.status,
                rec.created_at,
            ],
        )?;
        Ok(())
    }

    /// 读取推荐记录（按创建时间倒序）。
    pub fn list_recommendations(&self, limit: usize) -> AssistResult<Vec<StoredRecommendation>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, catalog_id, kind, title, url, reason, score, match_state, status, created_at, acted_at
             FROM recommendations ORDER BY created_at DESC, id ASC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(StoredRecommendation {
                id: row.get(0)?,
                catalog_id: row.get(1)?,
                kind: row.get(2)?,
                title: row.get(3)?,
                url: row.get(4)?,
                reason: row.get(5)?,
                score: row.get(6)?,
                match_state: row.get(7)?,
                status: row.get(8)?,
                created_at: row.get(9)?,
                acted_at: row.get(10)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// 更新推荐状态（`accepted` / `dismissed` / `installed`），写 `acted_at`。
    pub fn set_recommendation_status(&self, id: &str, status: &str) -> AssistResult<bool> {
        let conn = self.lock()?;
        let changed = conn.execute(
            "UPDATE recommendations SET status = ?1, acted_at = ?2 WHERE id = ?3",
            params![status, now_iso(), id],
        )?;
        Ok(changed > 0)
    }

    /// 已采纳与已忽略的目录条目 ID，用于反馈打分。
    pub fn recommendation_feedback(&self) -> AssistResult<(Vec<String>, Vec<String>)> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT catalog_id, status FROM recommendations WHERE status IN ('accepted','installed','dismissed')",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        let mut accepted = Vec::new();
        let mut dismissed = Vec::new();
        for row in rows {
            let (id, status) = row?;
            if status == "dismissed" {
                dismissed.push(id);
            } else {
                accepted.push(id);
            }
        }
        Ok((accepted, dismissed))
    }

    pub fn purge_all(&self) -> AssistResult<PurgeReport> {
        let mut conn = self.lock()?;
        let tx = conn
            .transaction()
            .map_err(|e| AssistError::internal("开启事务", e))?;
        let mut counts = BTreeMap::new();
        for table in PURGE_ORDER {
            let before: i64 = tx
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
                .map_err(|e| AssistError::new(AssistCode::DeleteIncomplete, format!("统计 {table} 失败：{e}")))?;
            let deleted = tx
                .execute(&format!("DELETE FROM {table}"), [])
                .map_err(|e| AssistError::new(AssistCode::DeleteIncomplete, format!("清理 {table} 失败：{e}")))?;
            counts.insert(table.to_string(), before.max(deleted as i64) as u64);
        }
        // 留一条匿名审计：只有表名与行数，没有任何用户内容。
        tx.execute(
            "INSERT INTO audit_log (id, ts, actor, action, target, decision, rule_id, detail_json)
             VALUES (?1, ?2, 'system', 'data.purge_all', NULL, 'allow', NULL, ?3)",
            params![
                Uuid::new_v4().to_string(),
                now_iso(),
                serde_json::to_string(&counts)?
            ],
        )
        .map_err(|e| AssistError::new(AssistCode::DeleteIncomplete, format!("写入清除审计失败：{e}")))?;
        tx.commit()
            .map_err(|e| AssistError::new(AssistCode::DeleteIncomplete, format!("提交清除事务失败：{e}")))?;
        Ok(PurgeReport {
            counts,
            audit_kept: true,
        })
    }
}

fn row_to_grant(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConsentGrant> {
    let scope_json: String = row.get(2)?;
    let scope = serde_json::from_str(&scope_json).unwrap_or(Value::Null);
    Ok(ConsentGrant {
        id: row.get(0)?,
        purpose: row.get(1)?,
        scope,
        notice_version: row.get(3)?,
        granted_at: row.get(4)?,
        expires_at: row.get(5)?,
        revoked_at: row.get(6)?,
    })
}

fn mode_to_str(mode: ProfileMode) -> &'static str {
    match mode {
        ProfileMode::Focus => "focus",
        ProfileMode::Balanced => "balanced",
        ProfileMode::Play => "play",
    }
}

fn mode_from_str(raw: &str) -> AssistResult<ProfileMode> {
    match raw {
        "focus" => Ok(ProfileMode::Focus),
        "balanced" => Ok(ProfileMode::Balanced),
        "play" => Ok(ProfileMode::Play),
        other => Err(AssistError::new(
            AssistCode::Internal,
            format!("档案里的主动程度取值不合法：{other}"),
        )),
    }
}

fn role_to_str(role: Role) -> &'static str {
    match role {
        Role::Student => "student",
        Role::Worker => "worker",
        Role::Freelancer => "freelancer",
    }
}

fn role_from_str(raw: &str) -> AssistResult<Role> {
    match raw {
        "student" => Ok(Role::Student),
        "worker" => Ok(Role::Worker),
        "freelancer" => Ok(Role::Freelancer),
        other => Err(AssistError::new(
            AssistCode::Internal,
            format!("档案里的身份取值不合法：{other}"),
        )),
    }
}

fn stage_to_str(stage: Stage) -> &'static str {
    match stage {
        Stage::Primary => "primary",
        Stage::Middle => "middle",
        Stage::High => "high",
        Stage::College => "college",
    }
}

fn stage_from_str(raw: &str) -> AssistResult<Stage> {
    match raw {
        "primary" => Ok(Stage::Primary),
        "middle" => Ok(Stage::Middle),
        "high" => Ok(Stage::High),
        "college" => Ok(Stage::College),
        other => Err(AssistError::new(
            AssistCode::Internal,
            format!("档案里的学段取值不合法：{other}"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store() -> Store {
        Store::open_in_memory().expect("内存库应可创建")
    }

    #[test]
    fn schema_and_version_ready() {
        let s = store();
        let conn = s.lock().unwrap();
        let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tables, 16, "PRD 7.1 的 14 张表 + app_settings + activity_minutes");
    }

    #[test]
    fn consent_is_version_scoped_and_revocable() {
        let s = store();
        assert!(!s.has_consent("browser", 1).unwrap());
        let grant = s.grant_consent("browser", &json!({"includeHistory": false}), 1).unwrap();
        assert_eq!(grant.purpose, "browser");
        assert!(s.has_consent("browser", 1).unwrap());
        // 告知文案升级后需要重新确认
        assert!(!s.has_consent("browser", 2).unwrap());
        // 重复授权幂等
        let again = s.grant_consent("browser", &json!({}), 1).unwrap();
        assert_eq!(again.id, grant.id);
        assert_eq!(s.list_consents().unwrap().len(), 1);
        // 撤回
        assert!(s.revoke_consent("browser").unwrap());
        assert!(!s.has_consent("browser", 1).unwrap());
        assert!(!s.revoke_consent("browser").unwrap());
        let list = s.list_consents().unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].revoked_at.is_some());
    }

    #[test]
    fn expired_grant_is_ignored() {
        let s = store();
        s.grant_consent("activity", &json!({}), 1).unwrap();
        {
            let conn = s.lock().unwrap();
            conn.execute(
                "UPDATE consent_grants SET expires_at = '2000-01-01T00:00:00Z'",
                [],
            )
            .unwrap();
        }
        assert!(!s.has_consent("activity", 1).unwrap());
    }

    #[test]
    fn profile_roundtrip_bumps_version() {
        let s = store();
        assert!(s.get_profile().unwrap().is_none());
        let mut p = Profile::default_local("zh-CN", "Asia/Shanghai");
        p.role = Some(Role::Worker);
        p.role_detail = Some("前端开发".into());
        p.purposes = vec!["work".into()];
        let saved = s.save_profile(&p).unwrap();
        assert_eq!(saved.version, 1);
        let again = s.save_profile(&p).unwrap();
        assert_eq!(again.version, 2);
        let loaded = s.get_profile().unwrap().unwrap();
        assert_eq!(loaded.mode, ProfileMode::Balanced);
        assert_eq!(loaded.role, Some(Role::Worker));
        assert_eq!(loaded.role_detail.as_deref(), Some("前端开发"));
        assert_eq!(loaded.purposes, vec!["work".to_string()]);
    }

    #[test]
    fn invalid_profile_is_rejected() {
        let s = store();
        let mut p = Profile::default_local("zh-CN", "Asia/Shanghai");
        p.role = Some(Role::Student);
        let err = s.save_profile(&p).unwrap_err();
        assert_eq!(err.code, "ASSIST_INVALID_ARGUMENT");
        assert!(s.get_profile().unwrap().is_none());
    }

    #[test]
    fn settings_roundtrip() {
        let s = store();
        assert!(s.get_setting("provider").unwrap().is_none());
        s.set_setting("provider", &json!({"id":"deepseek","model":"deepseek-chat"}))
            .unwrap();
        assert_eq!(
            s.get_setting("provider").unwrap().unwrap()["model"],
            "deepseek-chat"
        );
        let all = s.all_settings().unwrap();
        assert_eq!(all.len(), 1);
        assert!(s.set_setting("", &json!(1)).is_err());
    }

    #[test]
    fn audit_records_decision_without_payload() {
        let s = store();
        s.audit("system", "collect.software", Some("installed_software"), "deny", &json!({"reason":"consent_missing"}))
            .unwrap();
        assert_eq!(s.audit_count("collect.software").unwrap(), 1);
        let conn = s.lock().unwrap();
        let detail: String = conn
            .query_row("SELECT detail_json FROM audit_log LIMIT 1", [], |r| r.get(0))
            .unwrap();
        assert!(detail.contains("consent_missing"));
    }

    #[test]
    fn purge_clears_business_data_and_keeps_anonymous_audit() {
        let s = store();
        s.grant_consent("software", &json!({}), 1).unwrap();
        let mut p = Profile::default_local("zh-CN", "Asia/Shanghai");
        p.purposes = vec!["study".into()];
        s.save_profile(&p).unwrap();
        s.set_setting("provider", &json!({"id":"deepseek"})).unwrap();
        s.audit("system", "collect.software", None, "allow", &json!({})).unwrap();

        let report = s.purge_all().unwrap();
        assert!(report.audit_kept);
        assert_eq!(report.counts["consent_grants"], 1);
        assert_eq!(report.counts["profile"], 1);
        assert!(s.list_consents().unwrap().is_empty());
        assert!(s.get_profile().unwrap().is_none());
        assert!(s.get_setting("provider").unwrap().is_none());
        assert_eq!(s.audit_count("collect.software").unwrap(), 0);
        assert_eq!(s.audit_count("data.purge_all").unwrap(), 1);
    }

    /// L4：游戏时长按分钟摊入 activity_minutes，可被报告聚合读回
    #[test]
    fn game_play_is_written_into_minute_buckets() {
        let s = store();
        // 90 秒 → 跨 2 个分钟桶（60 + 30），总秒数守恒
        s.record_game_play(90).unwrap();

        let now = time::OffsetDateTime::parse(
            &now_iso(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap()
        .to_offset(time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC));
        let start = format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}",
            now.year(),
            u8::from(now.month()),
            now.day(),
            now.hour(),
            now.minute()
        );
        // 往前多取 2 分钟，覆盖跨桶写入
        let rows = s.activity_rows("2000-01-01T00:00", "2999-01-01T00:00").unwrap();
        let total: u32 = rows.iter().map(|r| r.active_seconds).sum();
        assert_eq!(total, 90);
        assert!(rows.iter().all(|r| r.app == "pet-game"));
        assert!(rows.iter().all(|r| r.active_seconds <= 60));
        assert!(rows.iter().any(|r| r.minute_start == start));
    }

    /// 0 秒 / 异常大值：前者不写，后者被截断到 4 小时
    #[test]
    fn game_play_clamps_and_ignores_zero() {
        let s = store();
        s.record_game_play(0).unwrap();
        assert!(s.activity_rows("2000-01-01T00:00", "2999-01-01T00:00").unwrap().is_empty());

        s.record_game_play(u32::MAX).unwrap();
        let total: u32 = s
            .activity_rows("2000-01-01T00:00", "2999-01-01T00:00")
            .unwrap()
            .iter()
            .map(|r| r.active_seconds)
            .sum();
        assert_eq!(total, 4 * 60 * 60);
    }
}
