//! 跨端 / 硬件桥接接口（移动端 App、桌面摆件固件）。
//!
//! 契约见 `docs/device-bridge-protocol.md`：
//! - 用户在主客户端用 JWT 配对设备，服务端只返回一次设备令牌；
//! - 设备用 `X-Device-Token` 上报状态/拉取指令，令牌只存 HMAC 摘要；
//! - 状态同步用单调递增 version 做「最后写入优先」，冲突不合并；
//! - 指令类型白名单固定五种，带幂等键，防重放。

use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::{get, post};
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
use crate::routes::assistant::db;
use crate::state::AppState;

type HmacSha256 = Hmac<Sha256>;

/// 允许下发到硬件/移动端的指令类型
pub const COMMAND_KINDS: [&str; 5] = ["pet_action", "speak", "display_text", "notify", "sync_request"];
/// 设备类型白名单
pub const DEVICE_KINDS: [&str; 3] = ["mobile", "desktop_figure", "wearable"];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/devices", post(pair_device).get(list_devices))
        .route("/api/devices/:id/state", post(update_state).get(get_state))
        .route("/api/devices/:id/commands", post(enqueue_command))
        .route("/api/devices/:id/commands/pending", get(pending_commands))
        .route("/api/devices/:id/commands/:cmd_id/ack", post(ack_command))
}

fn token_secret() -> String {
    std::env::var("DEVICE_TOKEN_SECRET")
        .or_else(|_| std::env::var("JWT_SECRET"))
        .unwrap_or_else(|_| "device-bridge-dev-secret".to_string())
}

/// 设备令牌只存摘要，库泄漏也无法冒充设备。
pub fn hash_token(token: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(token_secret().as_bytes())
        .expect("HMAC 接受任意长度密钥");
    mac.update(token.as_bytes());
    let bytes = mac.finalize().into_bytes();
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn device_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("x-device-token")
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.trim().is_empty())
}

async fn require_device(pool: &PgPool, id: &str, headers: &HeaderMap) -> ApiResult<()> {
    let token = device_token(headers).ok_or(ApiError::Forbidden("缺少设备令牌".to_string()))?;
    let stored: Option<String> =
        sqlx::query_scalar("SELECT token_hash FROM assistant_devices WHERE id=$1 AND status='paired'")
            .bind(id)
            .fetch_optional(pool)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    match stored {
        Some(hash) if hash == hash_token(token) => Ok(()),
        _ => Err(ApiError::Forbidden("设备令牌无效或设备已解绑".to_string())),
    }
}

#[derive(Debug, Deserialize)]
struct PairRequest {
    name: String,
    kind: String,
}

#[derive(Debug, Serialize)]
struct PairResponse {
    device_id: String,
    /// 只返回这一次；服务端不保存明文
    token: String,
}

async fn pair_device(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<PairRequest>,
) -> ApiResult<Json<PairResponse>> {
    if req.name.trim().is_empty() || req.name.len() > 64 {
        return Err(ApiError::BadRequest("name 必须 1~64 字符".to_string()));
    }
    if !DEVICE_KINDS.contains(&req.kind.as_str()) {
        return Err(ApiError::BadRequest("kind 不在白名单".to_string()));
    }
    let pool = db(&state)?;
    let id = Uuid::new_v4().to_string();
    let token = Uuid::new_v4().to_string() + &Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO assistant_devices (id,user_id,name,kind,token_hash,status,created_at)
         VALUES ($1,$2,$3,$4,$5,'paired',$6)",
    )
    .bind(&id)
    .bind(&auth.id)
    .bind(&req.name)
    .bind(&req.kind)
    .bind(hash_token(&token))
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(PairResponse {
        device_id: id,
        token,
    }))
}

async fn list_devices(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    let rows: Vec<(String, String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT id,name,kind,status,last_seen_at FROM assistant_devices WHERE user_id=$1 ORDER BY created_at DESC",
    )
    .bind(&auth.id)
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"devices": rows})))
}

#[derive(Debug, Deserialize)]
struct StateUpdate {
    version: i64,
    state: Value,
}

/// 单调版本写入；旧版本直接拒绝，避免乱序包把新状态覆盖回去。
async fn update_state(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    headers: HeaderMap,
    Json(req): Json<StateUpdate>,
) -> ApiResult<Json<Value>> {
    if req.version <= 0 {
        return Err(ApiError::BadRequest("version 必须为正整数".to_string()));
    }
    let pool = db(&state)?;
    require_device(pool, &id, &headers).await?;
    let current: Option<i64> = sqlx::query_scalar(
        "SELECT version FROM assistant_device_state WHERE device_id=$1",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    if current.is_some_and(|v| req.version <= v) {
        return Ok(Json(json!({"accepted": false, "reason": "stale_version"})));
    }
    sqlx::query(
        "INSERT INTO assistant_device_state (device_id,state_json,version,updated_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT(device_id) DO UPDATE SET state_json=EXCLUDED.state_json, version=EXCLUDED.version, updated_at=EXCLUDED.updated_at",
    )
    .bind(&id)
    .bind(serde_json::to_string(&req.state).unwrap_or_else(|_| "{}".to_string()))
    .bind(req.version)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    sqlx::query("UPDATE assistant_devices SET last_seen_at=$2 WHERE id=$1")
        .bind(&id)
        .bind(Utc::now().to_rfc3339())
        .execute(pool)
        .await
        .map_err(|e| ApiError::Internal(e.to_string()))?;
    Ok(Json(json!({"accepted": true, "version": req.version})))
}

async fn get_state(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    let owner: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM assistant_devices WHERE id=$1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    match owner {
        Some(owner) if owner == auth.id || auth.is_admin() => {}
        _ => return Err(ApiError::Forbidden("无权访问该设备".to_string())),
    }
    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT state_json,version FROM assistant_device_state WHERE device_id=$1",
    )
    .bind(&id)
    .fetch_optional(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    match row {
        Some((raw, version)) => Ok(Json(json!({
            "version": version,
            "state": serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| json!({})),
        }))),
        None => Ok(Json(json!({"version": 0, "state": {}}))),
    }
}

#[derive(Debug, Deserialize)]
pub struct CommandRequest {
    #[serde(rename = "type")]
    kind: String,
    payload: Value,
    idempotency_key: String,
}

/// 校验指令：类型白名单 + 文本长度 + payload 必须是对象。
pub fn validate_command(cmd: &CommandRequest) -> ApiResult<()> {
    if !COMMAND_KINDS.contains(&cmd.kind.as_str()) {
        return Err(ApiError::BadRequest("指令类型不在白名单".to_string()));
    }
    if !cmd.payload.is_object() {
        return Err(ApiError::BadRequest("payload 必须是对象".to_string()));
    }
    if cmd.idempotency_key.trim().is_empty() || cmd.idempotency_key.len() > 128 {
        return Err(ApiError::BadRequest("idempotency_key 必须 1~128 字符".to_string()));
    }
    if let Some(text) = cmd.payload.get("text").and_then(|v| v.as_str()) {
        if text.chars().count() > 500 {
            return Err(ApiError::BadRequest("text 超过 500 字".to_string()));
        }
    }
    Ok(())
}

async fn enqueue_command(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(req): Json<CommandRequest>,
) -> ApiResult<Json<Value>> {
    validate_command(&req)?;
    let pool = db(&state)?;
    let owner: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM assistant_devices WHERE id=$1")
            .bind(&id)
            .fetch_optional(pool)
            .await
            .map_err(|e| ApiError::Internal(e.to_string()))?;
    if owner.as_deref() != Some(auth.id.as_str()) && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权操作该设备".to_string()));
    }
    let command_id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO assistant_device_commands (id,device_id,command_json,status,idempotency_key,created_at)
         VALUES ($1,$2,$3,'pending',$4,$5)",
    )
    .bind(&command_id)
    .bind(&id)
    .bind(serde_json::to_string(&json!({"type": req.kind, "payload": req.payload})).map_err(|e| ApiError::Internal(e.to_string()))?)
    .bind(&req.idempotency_key)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE constraint") {
            ApiError::BadRequest("重复幂等键".to_string())
        } else {
            ApiError::Internal(e.to_string())
        }
    })?;
    Ok(Json(json!({"command_id": command_id, "status": "pending"})))
}

async fn pending_commands(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    require_device(pool, &id, &headers).await?;
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id,command_json FROM assistant_device_commands WHERE device_id=$1 AND status='pending' ORDER BY created_at ASC LIMIT 20",
    )
    .bind(&id)
    .fetch_all(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    let commands: Vec<Value> = rows
        .iter()
        .filter_map(|(id, raw)| {
            serde_json::from_str::<Value>(raw)
                .ok()
                .map(|v| json!({"id": id, "command": v}))
        })
        .collect();
    Ok(Json(json!({"commands": commands})))
}

async fn ack_command(
    State(state): State<AppState>,
    axum::extract::Path((id, cmd_id)): axum::extract::Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let pool = db(&state)?;
    require_device(pool, &id, &headers).await?;
    let success = body.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
    let status = if success { "done" } else { "failed" };
    let result = sqlx::query(
        "UPDATE assistant_device_commands SET status=$3, acked_at=$4 WHERE id=$1 AND device_id=$2 AND status='pending'",
    )
    .bind(&cmd_id)
    .bind(&id)
    .bind(status)
    .bind(Utc::now().to_rfc3339())
    .execute(pool)
    .await
    .map_err(|e| ApiError::Internal(e.to_string()))?;
    if result.rows_affected() == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"acked": true, "status": status})))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmd(kind: &str) -> CommandRequest {
        CommandRequest {
            kind: kind.into(),
            payload: json!({"text": "hi"}),
            idempotency_key: "k1".into(),
        }
    }

    #[test]
    fn command_kinds_are_whitelisted() {
        assert!(validate_command(&cmd("pet_action")).is_ok());
        assert!(validate_command(&cmd("shell")).is_err());
    }

    #[test]
    fn command_payload_is_bounded() {
        let mut c = cmd("speak");
        c.payload = json!({"text": "x".repeat(501)});
        assert!(validate_command(&c).is_err());
        c.payload = json!(["array"]);
        assert!(validate_command(&c).is_err());
    }

    #[test]
    fn device_token_hash_is_stable_and_one_way() {
        let h = hash_token("device-secret");
        assert_eq!(h, hash_token("device-secret"));
        assert_ne!(h, "device-secret");
        assert_eq!(h.len(), 64);
    }
}
