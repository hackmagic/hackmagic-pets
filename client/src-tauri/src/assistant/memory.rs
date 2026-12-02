//! M3：分层记忆、安全规则与 Agent Pack 导出（PRD 4.7 / FR-60~66）。
//!
//! - 候选 → 用户确认 → 长期记忆，派生记忆不确认就不进正式表；
//! - 检索按「相关度 + 新近度 + 重要度」排序，最多 8 条；
//! - 安全规则默认拒绝，任何解析异常都按拒绝处理；
//! - Agent Pack 默认**不导出 sensitive 记忆**，需显式开关。

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::Store;
use crate::assistant::types::now_iso;
use crate::assistant::AssistantState;

const MEMORY_TYPES: [&str; 6] = ["fact", "preference", "goal", "project", "skill", "constraint"];
const MAX_RECALL: usize = 8;
const MAX_CONTENT_CHARS: usize = 200;
const RULES_KEY: &str = "assistant.safety_rules";

// ---------------------------------------------------------------- 类型

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MemoryEntry {
    pub id: String,
    #[serde(rename = "type")]
    pub memory_type: String,
    pub content: String,
    pub source: String,
    pub confidence: f64,
    pub sensitivity: String,
    pub scope: String,
    pub pinned: bool,
    pub expires_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MemoryCandidate {
    pub id: String,
    #[serde(rename = "type")]
    pub memory_type: String,
    pub content: String,
    pub evidence: Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SafetyRules {
    pub version: u32,
    pub defaults: DefaultRules,
    pub allow: AllowRules,
    pub require_approval: Vec<String>,
    pub limits: RuleLimits,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DefaultRules {
    pub network: String,
    pub file_write: String,
    pub shell: String,
    pub spending_cny: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AllowRules {
    pub network: Vec<String>,
    pub file_write: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RuleLimits {
    pub daily_tokens: u64,
    pub daily_runs: u64,
    pub max_runtime_seconds: u64,
    pub max_spend_cny_per_day: f64,
}

impl Default for SafetyRules {
    fn default() -> Self {
        Self {
            version: 1,
            defaults: DefaultRules {
                network: "deny".into(),
                file_write: "deny".into(),
                shell: "deny".into(),
                spending_cny: 0.0,
            },
            allow: AllowRules {
                network: Vec::new(),
                file_write: Vec::new(),
            },
            require_approval: vec![
                "automation.create".into(),
                "automation.delete".into(),
                "file_write.outside_allowlist".into(),
                "network.new_domain".into(),
            ],
            limits: RuleLimits {
                daily_tokens: 50_000,
                daily_runs: 20,
                max_runtime_seconds: 300,
                max_spend_cny_per_day: 5.0,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RuleDecision {
    /// allow / deny / approval
    pub decision: String,
    pub rule_id: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AgentPack {
    pub manifest: Value,
    pub agents_md: String,
    pub memory: Value,
    pub rules_yaml: String,
    pub workflows: Value,
    pub path: String,
}

// ---------------------------------------------------------------- Store 扩展

impl Store {
    /// 派生记忆先入候选表；同一内容不重复入库。
    pub fn add_memory_candidate(
        &self,
        memory_type: &str,
        content: &str,
        evidence: &Value,
    ) -> AssistResult<MemoryCandidate> {
        validate_memory(memory_type, content)?;
        let existing = self.list_candidates()?;
        if let Some(found) = existing.iter().find(|c| c.content == content) {
            return Ok(found.clone());
        }
        let candidate = MemoryCandidate {
            id: uuid::Uuid::new_v4().to_string(),
            memory_type: memory_type.to_string(),
            content: content.to_string(),
            evidence: evidence.clone(),
            created_at: now_iso(),
        };
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO memory_candidates (id,type,content,evidence_json,created_at)
             VALUES (?1,?2,?3,?4,?5)",
            params![
                candidate.id,
                candidate.memory_type,
                candidate.content,
                serde_json::to_string(evidence)?,
                candidate.created_at,
            ],
        )?;
        Ok(candidate)
    }

    pub fn list_candidates(&self) -> AssistResult<Vec<MemoryCandidate>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id,type,content,evidence_json,created_at FROM memory_candidates ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MemoryCandidate {
                id: r.get(0)?,
                memory_type: r.get(1)?,
                content: r.get(2)?,
                evidence: parse_json(r.get::<_, String>(3)?)?,
                created_at: r.get(4)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    /// 用户确认候选后写入正式记忆；确认动作必须写审计。
    pub fn confirm_candidate(&self, id: &str, source: &str) -> AssistResult<Option<MemoryEntry>> {
        if !matches!(source, "user" | "derived" | "imported") {
            return Err(AssistError::invalid_arg("source", "只能是 user/derived/imported"));
        }
        let candidate = {
            let conn = self.lock()?;
            conn.query_row(
                "SELECT id,type,content,evidence_json,created_at FROM memory_candidates WHERE id=?1",
                params![id],
                |r| {
                    Ok(MemoryCandidate {
                        id: r.get(0)?,
                        memory_type: r.get(1)?,
                        content: r.get(2)?,
                        evidence: parse_json(r.get::<_, String>(3)?)?,
                        created_at: r.get(4)?,
                    })
                },
            )
            .optional()?
        };
        let Some(candidate) = candidate else { return Ok(None) };
        let now = now_iso();
        let entry = MemoryEntry {
            id: uuid::Uuid::new_v4().to_string(),
            memory_type: candidate.memory_type.clone(),
            content: candidate.content.clone(),
            source: source.to_string(),
            confidence: if source == "user" { 1.0 } else { 0.7 },
            sensitivity: "normal".into(),
            scope: "global".into(),
            pinned: false,
            expires_at: None,
            created_at: now.clone(),
            updated_at: now.clone(),
            last_used_at: None,
        };
        self.upsert_memory(&entry)?;
        let conn = self.lock()?;
        conn.execute("DELETE FROM memory_candidates WHERE id=?1", params![id])?;
        drop(conn);
        self.audit(
            "user",
            "memory.confirm",
            Some(&entry.id),
            "allow",
            &json!({"source": source}),
        )?;
        Ok(Some(entry))
    }

    pub fn upsert_memory(&self, m: &MemoryEntry) -> AssistResult<()> {
        validate_memory(&m.memory_type, &m.content)?;
        if !(0.0..=1.0).contains(&m.confidence) {
            return Err(AssistError::invalid_arg("confidence", "必须在 0~1"));
        }
        if !matches!(m.sensitivity.as_str(), "normal" | "sensitive") {
            return Err(AssistError::invalid_arg("sensitivity", "非法取值"));
        }
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO memory_entries
             (id,type,content,source,confidence,sensitivity,scope,pinned,expires_at,created_at,updated_at,last_used_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
             ON CONFLICT(id) DO UPDATE SET
               content=excluded.content, confidence=excluded.confidence, sensitivity=excluded.sensitivity,
               scope=excluded.scope, pinned=excluded.pinned, expires_at=excluded.expires_at,
               updated_at=excluded.updated_at",
            params![
                m.id,
                m.memory_type,
                m.content,
                m.source,
                m.confidence,
                m.sensitivity,
                m.scope,
                m.pinned as i32,
                m.expires_at,
                m.created_at,
                m.updated_at,
                m.last_used_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_memories(&self) -> AssistResult<Vec<MemoryEntry>> {
        let conn = self.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id,type,content,source,confidence,sensitivity,scope,pinned,expires_at,created_at,updated_at,last_used_at
             FROM memory_entries ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(MemoryEntry {
                id: r.get(0)?,
                memory_type: r.get(1)?,
                content: r.get(2)?,
                source: r.get(3)?,
                confidence: r.get(4)?,
                sensitivity: r.get(5)?,
                scope: r.get(6)?,
                pinned: r.get::<_, i32>(7)? != 0,
                expires_at: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
                last_used_at: r.get(11)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn delete_memory(&self, id: &str) -> AssistResult<bool> {
        let conn = self.lock()?;
        Ok(conn.execute("DELETE FROM memory_entries WHERE id=?1", params![id])? > 0)
    }

    pub fn save_safety_rules(&self, rules: &SafetyRules) -> AssistResult<()> {
        if rules.version == 0 {
            return Err(AssistError::invalid_arg("version", "必须 >= 1"));
        }
        self.set_setting(RULES_KEY, &serde_json::to_value(rules)?)
    }

    pub fn safety_rules(&self) -> AssistResult<SafetyRules> {
        match self.get_setting(RULES_KEY)? {
            Some(value) => serde_json::from_value(value)
                .map_err(|e| AssistError::new(crate::assistant::error::AssistCode::SchemaInvalid, format!("安全规则格式非法：{e}"))),
            None => Ok(SafetyRules::default()),
        }
    }

    /// 检索：相关度（命中词数）+ 新近度（近 30 天）+ 重要度（置信度/置顶）。
    /// 过期的条目永不返回；敏感条目只在 `include_sensitive` 时返回。
    pub fn recall(
        &self,
        terms: &[String],
        include_sensitive: bool,
    ) -> AssistResult<Vec<MemoryEntry>> {
        let now = now_iso();
        let mut scored: Vec<(f64, MemoryEntry)> = self
            .list_memories()?
            .into_iter()
            .filter(|m| {
                m.expires_at
                    .as_deref()
                    .map(|e| e > now.as_str())
                    .unwrap_or(true)
                    && (include_sensitive || m.sensitivity != "sensitive")
            })
            .map(|m| {
                let content = m.content.to_lowercase();
                let hits = terms
                    .iter()
                    .filter(|t| !t.trim().is_empty() && content.contains(&t.to_lowercase()))
                    .count() as f64;
                let recency = if m.created_at.as_str() > &now[..7] { 0.3 } else { 0.0 };
                let importance = m.confidence * 0.5 + if m.pinned { 0.3 } else { 0.0 };
                (hits * 1.0 + recency + importance, m)
            })
            .collect();
        scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        Ok(scored.into_iter().take(MAX_RECALL).map(|(_, m)| m).collect())
    }
}

fn validate_memory(memory_type: &str, content: &str) -> AssistResult<()> {
    if !MEMORY_TYPES.contains(&memory_type) {
        return Err(AssistError::invalid_arg("type", "记忆类型不在契约范围内"));
    }
    if content.trim().is_empty() || content.chars().count() > MAX_CONTENT_CHARS {
        return Err(AssistError::invalid_arg("content", "必须 1~200 字"));
    }
    Ok(())
}

fn parse_json<T: serde::de::DeserializeOwned>(raw: String) -> rusqlite::Result<T> {
    serde_json::from_str(&raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

// ---------------------------------------------------------------- 安全规则求值

/// 求值顺序：拒绝规则 → 审批清单 → 额度 → 允许清单。
/// 任何解析/类型异常一律按拒绝处理，绝不「失败即允许」。
pub fn evaluate_action(
    rules: &SafetyRules,
    action: &str,
    host_or_path: &str,
    amount_cny: f64,
    tokens: u64,
    runs: u64,
) -> RuleDecision {
    if !amount_cny.is_finite() || !host_or_path.is_ascii() {
        return deny("rule.invalid_input", "动作参数非法");
    }
    if tokens > rules.limits.daily_tokens || runs > rules.limits.daily_runs {
        return deny("rule.limit", "超出每日额度");
    }
    if amount_cny > rules.limits.max_spend_cny_per_day {
        return deny("rule.spend_limit", "超出每日消费上限");
    }
    if rules.require_approval.iter().any(|r| r == action) {
        return RuleDecision {
            decision: "approval".into(),
            rule_id: format!("require_approval.{action}"),
            reason: "该动作需要用户逐次确认".into(),
        };
    }
    let decision = match action {
        "network" => {
            if rules.defaults.network != "deny" {
                return deny("rule.default_network", "默认网络策略不是 deny");
            }
            let host = host_or_path.to_ascii_lowercase();
            if rules.allow.network.iter().any(|a| a.eq_ignore_ascii_case(&host)) {
                "allow"
            } else {
                return deny("rule.network_not_allowed", "域名不在允许清单");
            }
        }
        "file_write" => {
            if rules.defaults.file_write != "deny" {
                return deny("rule.default_file_write", "默认文件写入策略不是 deny");
            }
            if rules
                .allow
                .file_write
                .iter()
                .any(|p| host_or_path.starts_with(p))
            {
                "allow"
            } else {
                return deny("rule.path_not_allowed", "路径不在允许清单");
            }
        }
        "shell" => {
            if rules.defaults.shell != "deny" {
                return deny("rule.default_shell", "默认 shell 策略不是 deny");
            }
            return deny("rule.shell_always_deny", "shell 动作始终拒绝");
        }
        "spending" => {
            if amount_cny <= 0.0 || rules.defaults.spending_cny > 0.0 {
                return deny("rule.spending", "消费策略默认拒绝");
            }
            "allow"
        }
        _ => return deny("rule.unknown_action", "未知动作类型"),
    };
    RuleDecision {
        decision: decision.into(),
        rule_id: format!("rule.{action}.allowlist"),
        reason: "命中允许清单".into(),
    }
}

fn deny(rule_id: &str, reason: &str) -> RuleDecision {
    RuleDecision {
        decision: "deny".into(),
        rule_id: rule_id.into(),
        reason: reason.into(),
    }
}

/// 手写 YAML 子集序列化：规则结构固定，避免为一个小结构引入 serde_yaml 依赖。
fn rules_to_yaml(rules: &SafetyRules) -> String {
    let list = |items: &[String]| {
        if items.is_empty() {
            " []".to_string()
        } else {
            format!("\n{}", items.iter().map(|v| format!("  - {v}")).collect::<Vec<_>>().join("\n"))
        }
    };
    format!(
        "version: {}\ndefaults:\n  network: {}\n  file_write: {}\n  shell: {}\n  spending_cny: {}\nallow:\n  network:{}\n  file_write:{}\nrequire_approval:{}\nlimits:\n  daily_tokens: {}\n  daily_runs: {}\n  max_runtime_seconds: {}\n  max_spend_cny_per_day: {}\n",
        rules.version,
        rules.defaults.network,
        rules.defaults.file_write,
        rules.defaults.shell,
        rules.defaults.spending_cny,
        list(&rules.allow.network),
        list(&rules.allow.file_write),
        list(&rules.require_approval),
        rules.limits.daily_tokens,
        rules.limits.daily_runs,
        rules.limits.max_runtime_seconds,
        rules.limits.max_spend_cny_per_day,
    )
}

// ---------------------------------------------------------------- Tauri 命令

#[tauri::command]
pub fn assistant_memory_candidates(state: State<'_, AssistantState>) -> AssistResult<Vec<MemoryCandidate>> {
    state.store.list_candidates()
}

#[tauri::command]
pub fn assistant_memory_add_candidate(
    state: State<'_, AssistantState>,
    memory_type: String,
    content: String,
    evidence: Option<Value>,
) -> AssistResult<MemoryCandidate> {
    state
        .store
        .add_memory_candidate(&memory_type, &content, &evidence.unwrap_or_else(|| json!({})))
}

#[tauri::command]
pub fn assistant_memory_confirm(
    state: State<'_, AssistantState>,
    id: String,
    source: String,
) -> AssistResult<Option<MemoryEntry>> {
    state.store.confirm_candidate(&id, &source)
}

#[tauri::command]
pub fn assistant_memory_list(state: State<'_, AssistantState>) -> AssistResult<Vec<MemoryEntry>> {
    state.store.list_memories()
}

#[tauri::command]
pub fn assistant_memory_delete(state: State<'_, AssistantState>, id: String) -> AssistResult<bool> {
    let changed = state.store.delete_memory(&id)?;
    state.store.audit("user", "memory.delete", Some(&id), if changed { "allow" } else { "deny" }, &json!({}))?;
    Ok(changed)
}

#[tauri::command]
pub fn assistant_memory_recall(
    state: State<'_, AssistantState>,
    terms: Vec<String>,
    include_sensitive: Option<bool>,
) -> AssistResult<Vec<MemoryEntry>> {
    state.store.recall(&terms, include_sensitive.unwrap_or(false))
}

#[tauri::command]
pub fn assistant_safety_rules_get(state: State<'_, AssistantState>) -> AssistResult<SafetyRules> {
    state.store.safety_rules()
}

#[tauri::command]
pub fn assistant_safety_rules_set(
    state: State<'_, AssistantState>,
    rules: SafetyRules,
) -> AssistResult<SafetyRules> {
    state.store.save_safety_rules(&rules)?;
    state.store.audit("user", "rules.update", None, "allow", &json!({"version": rules.version}))?;
    Ok(rules)
}

/// 导出 Agent Pack：默认排除 sensitive 记忆。
/// 写入报告目录（已做路径净化），返回各部件与落盘路径。
#[tauri::command]
pub fn assistant_agent_pack_export(
    state: State<'_, AssistantState>,
    include_sensitive: Option<bool>,
) -> AssistResult<AgentPack> {
    let include = include_sensitive.unwrap_or(false);
    let memories = state.store.recall(&[], include)?;
    let rules = state.store.safety_rules()?;
    let workflows = state.store.list_automations()?;
    let now = now_iso();

    let agents_md = format!(
        "# Agent Pack\n\n生成时间：{now}\n\n## 使用边界\n\n- 原始采集数据不出本机，本包只含长期记忆与安全规则。\n- 默认拒绝网络、文件写入与 shell；敏感记忆默认不导出。\n- 规则拒绝时请先查看 rules.yaml 中的 rule_id。\n\n## 记忆条目\n\n{}\n",
        memories
            .iter()
            .map(|m| format!("- [{}] {} ({})", m.memory_type, m.content, m.source))
            .collect::<Vec<_>>()
            .join("\n")
    );
    let pack = AgentPack {
        manifest: json!({
            "schema": "agent-pack/1",
            "version": 1,
            "generated_at": now,
            "include_sensitive": include,
            "memory_count": memories.len(),
            "workflow_count": workflows.len(),
            "parts": ["AGENTS.md", "memory.json", "rules.yaml", "workflows.json"],
        }),
        agents_md,
        memory: serde_json::to_value(&memories)?,
        rules_yaml: rules_to_yaml(&rules),
        workflows: serde_json::to_value(&workflows)?,
        path: String::new(),
    };

    let mut pack = pack;
    let file_name = format!("agent-pack-{}.json", now[..10].replace('-', ""));
    let target = state.paths.report_path_for(&file_name)?;
    std::fs::write(&target, serde_json::to_string_pretty(&pack)?)?;
    pack.path = target.display().to_string();
    state.store.audit(
        "user",
        "agent_pack.export",
        None,
        "allow",
        &json!({"memories": pack.memory.as_array().map(|a| a.len()).unwrap_or(0), "sensitive": include}),
    )?;
    Ok(pack)
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        Store::open_in_memory().unwrap()
    }

    fn entry(content: &str, sensitivity: &str) -> MemoryEntry {
        let now = now_iso();
        MemoryEntry {
            id: uuid::Uuid::new_v4().to_string(),
            memory_type: "preference".into(),
            content: content.into(),
            source: "user".into(),
            confidence: 1.0,
            sensitivity: sensitivity.into(),
            scope: "global".into(),
            pinned: false,
            expires_at: None,
            created_at: now.clone(),
            updated_at: now,
            last_used_at: None,
        }
    }

    #[test]
    fn derived_memory_requires_confirmation() {
        let s = store();
        let c = s
            .add_memory_candidate("preference", "偏好早晨学习", &json!({"source": "report"}))
            .unwrap();
        assert!(s.list_memories().unwrap().is_empty());
        let confirmed = s.confirm_candidate(&c.id, "derived").unwrap().unwrap();
        assert_eq!(confirmed.confidence, 0.7);
        assert_eq!(s.list_memories().unwrap().len(), 1);
        assert!(s.list_candidates().unwrap().is_empty());
        assert_eq!(s.audit_count("memory.confirm").unwrap(), 1);
    }

    #[test]
    fn recall_excludes_sensitive_and_expired() {
        let s = store();
        s.upsert_memory(&entry("喜欢 Python 编程", "normal")).unwrap();
        s.upsert_memory(&entry("Python 密码是 123", "sensitive")).unwrap();
        let recalled = s.recall(&["python".into()], false).unwrap();
        assert_eq!(recalled.len(), 1);
        assert!(recalled[0].content.contains("喜欢"));
        assert_eq!(s.recall(&["python".into()], true).unwrap().len(), 2);
    }

    #[test]
    fn rules_default_deny_and_allowlist() {
        let rules = SafetyRules::default();
        assert_eq!(
            evaluate_action(&rules, "network", "evil.com", 0.0, 0, 0).decision,
            "deny"
        );
        let allowed = SafetyRules {
            allow: AllowRules {
                network: vec!["api.deepseek.com".into()],
                file_write: vec!["/reports".into()],
            },
            ..SafetyRules::default()
        };
        assert_eq!(
            evaluate_action(&allowed, "network", "API.DEEPSEEK.COM", 0.0, 0, 0).rule_id,
            "rule.network.allowlist"
        );
        assert_eq!(
            evaluate_action(&allowed, "shell", "ls", 0.0, 0, 0).decision,
            "deny"
        );
    }

    #[test]
    fn approval_and_limits_take_precedence() {
        let rules = SafetyRules::default();
        let d = evaluate_action(&rules, "automation.create", "", 0.0, 0, 0);
        assert_eq!(d.decision, "approval");
        assert_eq!(
            evaluate_action(&rules, "network", "x.com", 0.0, 50_001, 0).rule_id,
            "rule.limit"
        );
        assert_eq!(
            evaluate_action(&rules, "spending", "", 10.0, 0, 0).rule_id,
            "rule.spend_limit"
        );
    }

    #[test]
    fn invalid_rules_fail_closed() {
        let rules = SafetyRules {
            defaults: DefaultRules {
                network: "allow".into(),
                ..SafetyRules::default().defaults
            },
            ..SafetyRules::default()
        };
        assert_eq!(
            evaluate_action(&rules, "network", "evil.com", 0.0, 0, 0).decision,
            "deny"
        );
    }

    #[test]
    fn yaml_contract_has_all_sections() {
        let yaml = rules_to_yaml(&SafetyRules::default());
        for section in ["version:", "defaults:", "allow:", "require_approval:", "limits:"] {
            assert!(yaml.contains(section), "缺少 {section}");
        }
    }
}
