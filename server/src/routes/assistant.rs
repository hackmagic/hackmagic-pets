//! AI 生活管家服务端能力（M4，PRD 8.2）。
//!
//! - 精选目录：管理后台 CRUD → 发布签名版本 → 客户端按 ETag 拉取；
//! - 托管代理：JWT + 每日 token 配额，转发 OpenAI 兼容接口；
//! - 报告同步：只存元数据，正文不上服务端；
//! - 所有管理动作写审计。
//!
//! 无 PG 连接时这些端点返回 503，而不是静默使用内存假数据——
//! M4 的目录/配额必须是可信事实来源。

use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

type HmacSha256 = Hmac<Sha256>;

/// 每日默认 token 配额（可用 ASSISTANT_DAILY_TOKENS 覆盖）
pub const DEFAULT_DAILY_TOKENS: u64 = 50_000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/assistant/catalog", get(catalog_latest))
        .route("/api/assistant/catalog/version", get(catalog_version))
        .route("/api/assistant/usage", get(usage))
        .route("/api/assistant/llm/complete", post(llm_complete))
        .route("/api/assistant/reports/sync", post(report_upload).get(report_list))
        .route("/api/admin/assistant/catalog", get(admin_catalog_list).post(admin_catalog_create))
        .route("/api/admin/assistant/catalog/:id", patch(admin_catalog_patch))
        .route("/api/admin/assistant/catalog/publish", post(admin_catalog_publish))
        .route("/api/admin/assistant/catalog/audit", get(admin_catalog_audit))
}

pub(crate) fn db(state: &AppState) -> ApiResult<&PgPool> {
    state
        .database
        .as_ref()
        .and_then(|d| d.pool())
        .ok_or_else(|| ApiError::ServiceUnavailable {
            message: "AI 管家服务端能力需要 PostgreSQL".to_string(),
            reason: "assistant_db_unavailable".to_string(),
        })
}

fn today() -> String {
    Utc::now().format("%Y-%m-%d").to_string()
}

// ---------------------------------------------------------------- 配额

/// 粗估 token：中文按每字 1 token，英文按 4 字符 1 token。
/// 配额是防线而不是计费账单，宁可高估也不能低估。
pub fn estimate_tokens(text: &str) -> u64 {
    let cjk = text.chars().filter(|c| (*c as u32) >= 0x4E00 && (*c as u32) <= 0x9FFF).count() as u64;
    let other = text.chars().count() as u64 - cjk;
    cjk + other.div_ceil(4)
}

pub fn daily_quota() -> u64 {
    std::env::var("ASSISTANT_DAILY_TOKENS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(DEFAULT_DAILY_TOKENS)
}

async fn usage(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    let (tokens, requests): (i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(tokens),0), COALESCE(SUM(requests),0) FROM assistant_llm_usage WHERE user_id=$1 AND day=$2",
    )
    .bind(&auth.id)
    .bind(today())
    .fetch_one(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({
        "day": today(),
        "used_tokens": tokens,
        "requests": requests,
        "quota_tokens": daily_quota(),
    })))
}

#[derive(Debug, Deserialize)]
struct CompleteRequest {
    messages: Vec<Value>,
    #[serde(default)]
    model: Option<String>,
}

/// 托管 LLM 代理：先查配额 → 调用上游 → 成功才记账。
async fn llm_complete(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CompleteRequest>,
) -> ApiResult<Json<Value>> {
    if req.messages.is_empty() || req.messages.len() > 50 {
        return Err(ApiError::BadRequest("messages 数量必须在 1~50".to_string()));
    }
    let estimated = estimate_tokens(
        &req.messages
            .iter()
            .map(|m| m.get("content").and_then(|c| c.as_str()).unwrap_or(""))
            .collect::<Vec<_>>()
            .join("\n"),
    );
    let pool = db(&state)?;
    let used: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(tokens),0) FROM assistant_llm_usage WHERE user_id=$1 AND day=$2",
    )
    .bind(&auth.id)
    .bind(today())
    .fetch_one(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    let quota = daily_quota();
    if (used as u64).saturating_add(estimated) > quota {
        return Err(ApiError::ServiceUnavailable {
            message: "今日托管模型额度已用尽".to_string(),
            reason: "ASSIST_QUOTA_EXCEEDED".to_string(),
        });
    }

    let base = std::env::var("AI_BASE_URL")
        .unwrap_or_else(|_| "https://api.openai.com/v1".to_string());
    let key = std::env::var("AI_API_KEY").unwrap_or_default();
    if key.is_empty() {
        return Err(ApiError::ServiceUnavailable {
            message: "服务端未配置 AI_API_KEY".to_string(),
            reason: "ASSIST_PROVIDER_UNCONFIGURED".to_string(),
        });
    }
    let model = req
        .model
        .unwrap_or_else(|| "deepseek-chat".to_string());
    let body = json!({"model": model, "messages": req.messages});
    let response = reqwest::Client::new()
        .post(format!("{}/chat/completions", base.trim_end_matches('/')))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(|e| ApiError::ServiceUnavailable {
            message: "上游模型服务不可用".to_string(),
            reason: format!("assistant_upstream_error: {e}"),
        })?;
    if !response.status().is_success() {
        return Err(ApiError::ServiceUnavailable {
            message: "上游模型服务返回错误".to_string(),
            reason: format!("assistant_upstream_status: {}", response.status()),
        });
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;

    // 上游返回真实 usage 时用真实值，否则用估算值（高估安全）
    let actual = payload
        .get("usage")
        .and_then(|u| u.get("total_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(estimated);
    sqlx::query(
        "INSERT INTO assistant_llm_usage (user_id,day,tokens,requests) VALUES ($1,$2,$3,1)
         ON CONFLICT (user_id,day) DO UPDATE SET tokens=tokens+EXCLUDED.tokens, requests=requests+1",
    )
    .bind(&auth.id)
    .bind(today())
    .bind(actual as i64)
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(payload))
}

// ---------------------------------------------------------------- 精选目录

#[derive(Debug, Serialize, Deserialize)]
struct CatalogEntry {
    id: String,
    kind: String,
    title: String,
    url: String,
    #[serde(default)]
    platforms: Vec<String>,
    #[serde(default)]
    license: String,
    #[serde(default)]
    price_note: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

fn validate_entry(e: &CatalogEntry) -> ApiResult<()> {
    if e.id.trim().is_empty() || e.title.trim().is_empty() {
        return Err(ApiError::BadRequest("id/title 不能为空".to_string()));
    }
    let parsed = url::Url::parse(&e.url).map_err(|_| ApiError::BadRequest("url 非法".to_string()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiError::BadRequest("url 只允许 http(s)".to_string()));
    }
    // 排序不可售卖：价格只作为说明文本，不允许是数值字段
    if e.price_note.as_deref().is_some_and(|p| p.parse::<f64>().is_ok()) {
        return Err(ApiError::BadRequest("price_note 必须是说明文本".to_string()));
    }
    Ok(())
}

async fn catalog_latest(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<axum::response::Response, ApiError> {
    let pool = db(&state)?;
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT version, payload_json FROM assistant_catalog_releases ORDER BY published_at DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    match row {
        Some((version, payload)) => {
            // 客户端可用 If-None-Match 判断版本
            if headers
                .get(header::IF_NONE_MATCH)
                .and_then(|v| v.to_str().ok())
                == Some(version.as_str())
            {
                return Ok(StatusCode::NOT_MODIFIED.into_response());
            }
            let parsed: Value = serde_json::from_str(&payload)
                .map_err(|e| ApiError::Internal(e.to_string()))?;
            let mut resp_headers = HeaderMap::new();
            if let Ok(value) = HeaderValue::from_str(&version) {
                resp_headers.insert(header::ETAG, value);
            }
            Ok((resp_headers, Json(parsed)).into_response())
        }
        None => Err(ApiError::NotFound),
    }
}

async fn catalog_version(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    let version: Option<String> =
        sqlx::query_scalar("SELECT version FROM assistant_catalog_releases ORDER BY published_at DESC LIMIT 1")
            .fetch_optional(pool)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"version": version.unwrap_or_else(|| "builtin".to_string())})))
}

async fn admin_catalog_list(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let pool = db(&state)?;
    let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT id,kind,title,url,status FROM assistant_catalog_entries ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"entries": rows})))
}

async fn admin_catalog_create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(entry): Json<CatalogEntry>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    validate_entry(&entry)?;
    let pool = db(&state)?;
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO assistant_catalog_entries
         (id,kind,title,url,platforms_json,license,price_note,tags_json,roles_json,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'[]','draft',$9,$9)",
    )
    .bind(&entry.id)
    .bind(&entry.kind)
    .bind(&entry.title)
    .bind(&entry.url)
    .bind(serde_json::to_string(&entry.platforms).unwrap())
    .bind(&entry.license)
    .bind(&entry.price_note)
    .bind(serde_json::to_string(&entry.tags).unwrap())
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    catalog_audit(pool, &auth.id, "catalog.create", Some(&entry.id), &json!({})).await?;
    Ok(Json(json!({"id": entry.id, "status": "draft"})))
}

#[derive(Debug, Serialize, Deserialize)]
struct PatchEntry {
    title: Option<String>,
    status: Option<String>,
}

async fn admin_catalog_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(patch): Json<PatchEntry>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    if let Some(status) = patch.status.as_deref() {
        if !matches!(status, "draft" | "active" | "rejected") {
            return Err(ApiError::BadRequest("status 非法".to_string()));
        }
    }
    let pool = db(&state)?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM assistant_catalog_entries WHERE id=$1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    if exists.is_none() {
        return Err(ApiError::NotFound);
    }
    sqlx::query(
        "UPDATE assistant_catalog_entries SET title=COALESCE($2,title), status=COALESCE($3,status), updated_at=$4 WHERE id=$1",
    )
    .bind(&id)
    .bind(&patch.title)
    .bind(&patch.status)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    catalog_audit(pool, &auth.id, "catalog.patch", Some(&id), &serde_json::to_value(&patch).unwrap_or_default()).await?;
    Ok(Json(json!({"id": id, "updated": true})))
}

/// HMAC-SHA256 目录签名。注意：对称密钥随桌面客户端分发只能防篡改于「顺手改 JSON」，
/// 不能防逆向提取密钥；正式上线应换成非对称签名（ed25519）。
pub fn sign_catalog(payload: &str, secret: &[u8]) -> String {
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC 接受任意长度密钥");
    mac.update(payload.as_bytes());
    let bytes = mac.finalize().into_bytes();
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

async fn admin_catalog_publish(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let pool = db(&state)?;
    let rows: Vec<(String, String, String, String, String, String)> = sqlx::query_as(
        "SELECT id,kind,title,url,platforms_json,license FROM assistant_catalog_entries WHERE status='active' ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    let entries: Vec<Value> = rows
        .iter()
        .map(|(id, kind, title, url, platforms, license)| {
            json!({
                "id": id, "kind": kind, "title": title, "url": url,
                "platforms": serde_json::from_str::<Value>(platforms).unwrap_or_else(|_| json!([])),
                "license": license,
            })
        })
        .collect();
    let version = Utc::now().format("%Y%m%d%H%M%S").to_string();
    let payload = json!({"version": version, "updated_at": Utc::now().to_rfc3339(), "entries": entries});
    let raw = serde_json::to_string(&payload).map_err(|e| ApiError::Internal(e.to_string()))?;
    let secret = std::env::var("CATALOG_SIGNING_SECRET").unwrap_or_default();
    if secret.is_empty() {
        return Err(ApiError::ServiceUnavailable {
            message: "未配置 CATALOG_SIGNING_SECRET，拒绝发布未签名目录".to_string(),
            reason: "catalog_signing_unconfigured".to_string(),
        });
    }
    let signature = sign_catalog(&raw, secret.as_bytes());
    sqlx::query(
        "INSERT INTO assistant_catalog_releases (version,payload_json,signature,published_at) VALUES ($1,$2,$3,$4)",
    )
    .bind(&version)
    .bind(&raw)
    .bind(&signature)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    catalog_audit(pool, &auth.id, "catalog.publish", Some(&version), &json!({"entries": entries.len()})).await?;
    Ok(Json(json!({"version": version, "entries": entries.len()})))
}

async fn admin_catalog_audit(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let pool = db(&state)?;
    let rows: Vec<(String, String, String, String, String)> = sqlx::query_as(
        "SELECT admin_id,action,target,detail_json,ts FROM assistant_catalog_audit ORDER BY ts DESC LIMIT 100",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"entries": rows})))
}

async fn catalog_audit(
    pool: &PgPool,
    admin: &str,
    action: &str,
    target: Option<&str>,
    detail: &Value,
) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO assistant_catalog_audit (id,admin_id,action,target,detail_json,ts) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(admin)
    .bind(action)
    .bind(target)
    .bind(serde_json::to_string(detail).unwrap_or_else(|_| "{}".to_string()))
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(())
}

// ---------------------------------------------------------------- 报告同步（仅元数据）

#[derive(Debug, Deserialize)]
struct ReportMeta {
    report_id: String,
    title: String,
    #[serde(default)]
    period: String,
    #[serde(default)]
    byte_size: u64,
}

async fn report_upload(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(meta): Json<ReportMeta>,
) -> ApiResult<Json<Value>> {
    if meta.report_id.trim().is_empty() || meta.title.trim().is_empty() {
        return Err(ApiError::BadRequest("report_id/title 不能为空".to_string()));
    }
    let pool = db(&state)?;
    sqlx::query(
        "INSERT INTO assistant_reports_meta (user_id,report_id,title,period,byte_size,created_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id,report_id) DO UPDATE SET title=EXCLUDED.title, period=EXCLUDED.period, byte_size=EXCLUDED.byte_size",
    )
    .bind(&auth.id)
    .bind(&meta.report_id)
    .bind(&meta.title)
    .bind(&meta.period)
    .bind(meta.byte_size as i64)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"synced": true})))
}

async fn report_list(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    let rows: Vec<(String, String, String, i64, String)> = sqlx::query_as(
        "SELECT report_id,title,period,byte_size,created_at FROM assistant_reports_meta WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(&auth.id)
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"reports": rows})))
}

// ---------------------------------------------------------------- 测试

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_estimate_overcounts_cjk() {
        assert_eq!(estimate_tokens("你好"), 2);
        assert_eq!(estimate_tokens("abcd"), 1);
        assert_eq!(estimate_tokens("你好abcd"), 3);
    }

    #[test]
    fn catalog_signature_is_stable_and_secret_bound() {
        let a = sign_catalog("{}", b"secret");
        assert_eq!(a, sign_catalog("{}", b"secret"));
        assert_ne!(a, sign_catalog("{}", b"other"));
        assert_eq!(a.len(), 64);
    }

    #[test]
    fn entry_validation_rejects_javascript_urls() {
        assert!(validate_entry(&CatalogEntry {
            id: "x".into(), kind: "software".into(), title: "X".into(),
            url: "javascript:alert(1)".into(), platforms: vec![], license: "MIT".into(),
            price_note: None, tags: vec![],
        }).is_err());
        assert!(validate_entry(&CatalogEntry {
            id: "x".into(), kind: "software".into(), title: "X".into(),
            url: "https://example.com".into(), platforms: vec![], license: "MIT".into(),
            price_note: Some("free".into()), tags: vec![],
        }).is_ok());
    }
}
