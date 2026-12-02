//! 支付回调（Webhook）：接收支付渠道回调，验签后更新订单并发放授权。
//!
//! ## 签名算法（渠道对接必读）
//!
//! - 算法：`HMAC-SHA256`，密钥来自环境变量 `PAYMENT_WEBHOOK_SECRET`（生产必须配置）。
//! - 待签名串（canonical payload，UTF-8）：
//!   ```text
//!   {order_no}.{paid}.{timestamp}
//!   ```
//!   其中 `paid` 为小写 `true` / `false`，`timestamp` 为 Unix 秒级时间戳；
//!   字段之间用单个英文句点 `.` 连接，不做 URL 编码、不排序、不追加换行。
//! - 签名值：上述串的 HMAC-SHA256 结果，**小写十六进制**；允许带 `sha256=` 前缀。
//! - 校验：使用 `hmac` crate 的 `verify_slice`（常量时间比较），避免时序侧信道。
//! - 防重放：`timestamp` 与服务器当前时间偏差超过 [`TIMESTAMP_TOLERANCE_SECS`] 秒即拒绝；
//!   真实渠道必须携带 `timestamp`，mock 渠道在非 prod 环境可豁免。
//!
//! ## 环境语义
//!
//! - `provider == "mock"` 且 `APP_ENV != prod`：跳过验签（仅演示/本地联调）。
//! - 其余一切情况（真实渠道，或 prod 下的 mock）：必须验签。
//!   - 未配置 `PAYMENT_WEBHOOK_SECRET` → 503（明确「未配置」，绝不放行）；
//!   - 缺少/非法/过期 `timestamp`、签名不匹配 → 4xx。
//! - 演示端点 `POST /api/pay/mock/:order_no/notify` 在 prod 环境返回 404（等同于路由不存在）。
//! - 只有 `paid == true` 的回调才会补发授权（未支付绝不放货）。

use axum::body::Bytes;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::post;
use axum::{Json, Router};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;

use crate::error::{ApiError, ApiResult};
use crate::models::OrderStatus;
use crate::state::AppState;

/// 允许的时间戳偏差（秒），超出即判定为过期/重放
pub const TIMESTAMP_TOLERANCE_SECS: i64 = 300;

type HmacSha256 = Hmac<Sha256>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/webhook/payment", post(payment_webhook))
        .route("/api/webhook/stripe", post(stripe_webhook))
        .route("/api/pay/mock/:order_no/notify", post(mock_notify))
}

/// 支付回调请求（各渠道统一格式）
#[derive(Debug, Deserialize)]
pub struct PaymentWebhook {
    pub order_no: String,
    pub paid: bool,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub provider_txn: String,
    /// 渠道签名：HMAC-SHA256 小写 hex（可带 `sha256=` 前缀）
    #[serde(default)]
    pub signature: String,
    /// 渠道事件时间戳（Unix 秒）；真实渠道必填，用于防重放
    #[serde(default)]
    pub timestamp: Option<i64>,
}

/// 支付回调处理
async fn payment_webhook(
    State(state): State<AppState>,
    Json(req): Json<PaymentWebhook>,
) -> ApiResult<Json<Value>> {
    // 读取验签配置：优先用 AppState 中的 Config（启动时从环境加载），
    // 未注入 Config（如单测/纯内存演示）时直接读环境变量，prod 语义视为 dev。
    let (secret, is_prod) = match state.config.as_ref() {
        Some(cfg) => (cfg.payment_webhook_secret.clone(), cfg.is_prod()),
        None => (
            std::env::var("PAYMENT_WEBHOOK_SECRET")
                .ok()
                .filter(|s| !s.is_empty()),
            false,
        ),
    };

    // 验签（安全关键：失败即拒绝，不再「非空即通过」）
    verify_webhook(&req, secret.as_deref(), is_prod, chrono::Utc::now().timestamp())?;

    apply_payment_state(
        &state,
        &req.order_no,
        req.paid,
        Some(req.provider_txn.as_str()),
    )
    .await?;

    Ok(Json(json!({
        "message": "ok",
        "order_no": req.order_no,
        "provider_txn": req.provider_txn,
        "paid": req.paid,
    })))
}

/// 更新订单状态并按结果发放授权。
/// repo 是事实来源，内存 HashMap 只作兼容镜像。
async fn apply_payment_state(
    state: &AppState,
    order_no: &str,
    paid: bool,
    provider_txn: Option<&str>,
) -> ApiResult<()> {
    let status = if paid {
        OrderStatus::Paid
    } else {
        OrderStatus::Cancelled
    };
    let order_snapshot = match state.repo.as_ref() {
        Some(repo) => repo.find_order(order_no).await,
        None => state.orders.lock().unwrap().get(order_no).cloned(),
    };
    if let Some(repo) = state.repo.as_ref() {
        let _ = repo.update_order_status(order_no, status).await;
    }
    if let Some(order) = state.orders.lock().unwrap().get_mut(order_no) {
        order.status = status;
    }
    // 支付成功才补发授权（未支付/取消绝不放货）
    if paid {
        if let Some(mut order) = order_snapshot {
            order.status = OrderStatus::Paid;
            crate::routes::orders::grant_for_order(state, &order).await?;
        }
    }
    let _ = provider_txn; // 订单模型暂无渠道流水号字段，先记录进日志
    tracing::info!(order_no, paid, provider_txn = provider_txn.unwrap_or(""), "payment webhook applied");
    crate::monitor::inc_order();
    Ok(())
}

// ============================================================
// Stripe 官方回调（Stripe-Signature 验签，独立于自家 HMAC 协议）
// ============================================================

/// Stripe 回调：只处理 `checkout.session.completed` 且 `payment_status == "paid"`。
///
/// 验签失败一律 4xx；未配置 `STRIPE_WEBHOOK_SECRET` 一律 503（绝不放行）。
/// 事件里的 `order_no` 取自下单时写入的 `client_reference_id`，不信任 URL 参数。
async fn stripe_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    let secret = state
        .config
        .as_ref()
        .and_then(|c| c.stripe_webhook_secret.clone())
        .or_else(|| {
            std::env::var("STRIPE_WEBHOOK_SECRET")
                .ok()
                .filter(|s| !s.trim().is_empty())
        })
        .ok_or_else(|| ApiError::ServiceUnavailable {
            message: "Stripe Webhook 未配置验签密钥".to_string(),
            reason: "stripe_webhook_unconfigured".to_string(),
        })?;

    let signature = headers
        .get("stripe-signature")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !verify_stripe_signature(
        signature,
        &body,
        secret.as_bytes(),
        chrono::Utc::now().timestamp(),
    ) {
        return Err(ApiError::Forbidden(
            "Stripe 回调验签失败或已过期".to_string(),
        ));
    }

    let event: StripeEvent = serde_json::from_slice(&body)
        .map_err(|_| ApiError::BadRequest("Stripe 回调载荷非法".to_string()))?;
    if event.kind != "checkout.session.completed" {
        return Ok(Json(json!({ "received": true, "ignored": event.kind })));
    }
    let session = event.data.object;
    let paid = session
        .get("payment_status")
        .and_then(|v| v.as_str())
        == Some("paid");
    let Some(order_no) = session
        .get("metadata")
        .and_then(|m| m.get("order_no"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Err(ApiError::BadRequest(
            "Stripe 回调缺少 order_no".to_string(),
        ));
    };
    let txn = session
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    apply_payment_state(&state, order_no, paid, Some(txn)).await?;

    Ok(Json(json!({
        "received": true,
        "order_no": order_no,
        "paid": paid,
        "provider_txn": txn,
    })))
}

#[derive(Debug, Deserialize)]
struct StripeEvent {
    #[serde(rename = "type")]
    kind: String,
    data: StripeEventData,
}

#[derive(Debug, Deserialize)]
struct StripeEventData {
    object: serde_json::Value,
}

/// 校验 Stripe-Signature：`t=<秒>,v1=<hex>`，签名串是 `{t}.{raw_body}`。
/// 必须使用**原始 body**——重新序列化 JSON 会改变字节，签名必然失败。
fn verify_stripe_signature(header: &str, body: &[u8], secret: &[u8], now: i64) -> bool {
    let mut timestamp = None;
    let mut signatures = Vec::new();
    for part in header.split(',') {
        let mut kv = part.trim().splitn(2, '=');
        match (kv.next(), kv.next()) {
            (Some("t"), Some(v)) => timestamp = v.parse::<i64>().ok(),
            (Some("v1"), Some(v)) => signatures.push(v),
            _ => {}
        }
    }
    let Some(ts) = timestamp else { return false };
    if (now - ts).abs() > TIMESTAMP_TOLERANCE_SECS {
        return false;
    }
    let Ok(payload) = std::str::from_utf8(body) else {
        return false;
    };
    let signed = format!("{ts}.{payload}");
    signatures
        .iter()
        .any(|sig| verify_hmac(secret, &signed, sig))
}

/// Mock 渠道支付通知（演示用：模拟支付成功回调）
///
/// 生产环境（`APP_ENV=prod`）直接返回 404：该端点只用于本地演示/端到端测试，
/// 生产环境绝不允许「任何人调一下就把订单标成已支付」。
async fn mock_notify(
    State(state): State<AppState>,
    axum::extract::Path(order_no): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let is_prod = state
        .config
        .as_ref()
        .map(|c| c.is_prod())
        .unwrap_or(false);
    if !mock_notify_enabled(is_prod) {
        return Err(ApiError::NotFound);
    }

    // 查订单 → 若存在则标记已支付 + 按订单内容发放授权
    let order = match state.repo.as_ref() {
        Some(repo) => repo.find_order(&order_no).await,
        None => state.orders.lock().unwrap().get(&order_no).cloned(),
    }
    .ok_or(ApiError::NotFound)?;

    if let Some(repo) = state.repo.as_ref() {
        let _ = repo.update_order_status(&order_no, OrderStatus::Paid).await;
    }
    if let Some(o) = state.orders.lock().unwrap().get_mut(&order_no) {
        o.status = OrderStatus::Paid;
    }

    let mut paid_order = order;
    paid_order.status = OrderStatus::Paid;
    crate::routes::orders::grant_for_order(&state, &paid_order).await?;
    crate::monitor::inc_order();

    Ok(Json(json!({
        "message": "支付成功，已更新订单并发放授权",
        "order_no": order_no,
    })))
}

// ============================================================
// 验签核心（纯函数，便于单测）
// ============================================================

/// 演示用 mock 回调是否启用：生产环境一律关闭
fn mock_notify_enabled(is_prod: bool) -> bool {
    !is_prod
}

/// 构造待签名串：`{order_no}.{paid}.{timestamp}`
///
/// 该格式即渠道对接契约，改动属于破坏性变更，必须同步文档与渠道配置。
fn canonical_payload(order_no: &str, paid: bool, timestamp: i64) -> String {
    format!("{order_no}.{paid}.{timestamp}")
}

/// 计算 HMAC-SHA256，返回小写 hex（仅供单测构造签名；生产走 verify_hmac 的常量时间校验）
#[cfg(test)]
fn hmac_sha256_hex(secret: &[u8], payload: &str) -> String {
    // Hmac 接受任意长度密钥，new_from_slice 对 Hmac 不会失败
    let mut mac = HmacSha256::new_from_slice(secret).expect("HMAC 支持任意长度密钥");
    mac.update(payload.as_bytes());
    to_hex(&mac.finalize().into_bytes())
}

/// 常量时间校验签名
fn verify_hmac(secret: &[u8], payload: &str, signature: &str) -> bool {
    let Some(sig_bytes) = parse_signature_hex(signature) else {
        return false;
    };
    let Ok(mut mac) = HmacSha256::new_from_slice(secret) else {
        return false;
    };
    mac.update(payload.as_bytes());
    // verify_slice 为常量时间比较，避免按字节提前返回泄露信息
    mac.verify_slice(&sig_bytes).is_ok()
}

/// 解析签名：允许 `sha256=` 前缀，必须为 32 字节的 hex
fn parse_signature_hex(signature: &str) -> Option<Vec<u8>> {
    let raw = signature.trim();
    let raw = raw
        .strip_prefix("sha256=")
        .or_else(|| raw.strip_prefix("SHA256="))
        .unwrap_or(raw)
        .trim();
    if raw.len() != 64 || !raw.is_ascii() {
        return None;
    }
    let mut out = Vec::with_capacity(32);
    let bytes = raw.as_bytes();
    for pair in bytes.chunks(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push((hi * 16 + lo) as u8);
    }
    Some(out)
}

#[cfg(test)]
fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        // 写入 String 不会失败
        let _ = write!(s, "{b:02x}");
    }
    s
}

/// 校验回调是否可信
///
/// - `secret`：`PAYMENT_WEBHOOK_SECRET`（None/空 = 未配置）
/// - `is_prod`：`APP_ENV == "prod"`
/// - `now`：服务器当前 Unix 秒（注入以便单测）
fn verify_webhook(
    req: &PaymentWebhook,
    secret: Option<&str>,
    is_prod: bool,
    now: i64,
) -> Result<(), ApiError> {
    // mock 渠道仅在非 prod 环境允许跳过验签
    if req.provider == "mock" && !is_prod {
        return Ok(());
    }

    // 1) 密钥必须已配置：未配置一律拒绝，绝不退化为「非空即通过」
    let secret = match secret.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => s,
        None => {
            return Err(ApiError::ServiceUnavailable {
                message: "支付回调验签未配置（缺少 PAYMENT_WEBHOOK_SECRET），已拒绝处理"
                    .to_string(),
                reason: "webhook_secret_unconfigured".to_string(),
            })
        }
    };

    // 2) 防重放：真实渠道必须携带 timestamp，且偏差不超过容差窗口
    let timestamp = req.timestamp.ok_or_else(|| {
        ApiError::BadRequest("缺少 timestamp，无法做重放防护".to_string())
    })?;
    if (now - timestamp).abs() > TIMESTAMP_TOLERANCE_SECS {
        return Err(ApiError::Forbidden(format!(
            "回调时间戳超出允许窗口（±{TIMESTAMP_TOLERANCE_SECS} 秒），疑似重放"
        )));
    }

    // 3) HMAC-SHA256 常量时间验签
    let payload = canonical_payload(&req.order_no, req.paid, timestamp);
    if !verify_hmac(secret.as_bytes(), &payload, &req.signature) {
        return Err(ApiError::Forbidden("签名校验失败".to_string()));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "test-webhook-secret";

    fn req(provider: &str, paid: bool, timestamp: Option<i64>, signature: String) -> PaymentWebhook {
        PaymentWebhook {
            order_no: "order_123".to_string(),
            paid,
            provider: provider.to_string(),
            provider_txn: "txn_1".to_string(),
            signature,
            timestamp,
        }
    }

    fn sign(order_no: &str, paid: bool, timestamp: i64) -> String {
        hmac_sha256_hex(SECRET.as_bytes(), &canonical_payload(order_no, paid, timestamp))
    }

    #[test]
    fn canonical_payload_format_is_stable() {
        // 渠道对接契约：{order_no}.{paid}.{timestamp}，paid 为小写
        assert_eq!(canonical_payload("order_123", true, 1_700_000_000), "order_123.true.1700000000");
        assert_eq!(canonical_payload("order_123", false, 1_700_000_000), "order_123.false.1700000000");
    }

    #[test]
    fn correct_signature_passes() {
        let now = 1_700_000_000;
        let signature = sign("order_123", true, now);
        let r = req("wechat", true, Some(now), signature);
        assert!(verify_webhook(&r, Some(SECRET), true, now).is_ok());
    }

    #[test]
    fn signature_with_prefix_passes() {
        let now = 1_700_000_000;
        let signature = format!("sha256={}", sign("order_123", true, now));
        let r = req("wechat", true, Some(now), signature);
        assert!(verify_webhook(&r, Some(SECRET), true, now).is_ok());
    }

    #[test]
    fn wrong_signature_rejected() {
        let now = 1_700_000_000;
        // 用错误密钥签出的签名
        let bad = hmac_sha256_hex(b"another-secret", &canonical_payload("order_123", true, now));
        let r = req("wechat", true, Some(now), bad);
        assert!(matches!(
            verify_webhook(&r, Some(SECRET), true, now),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn empty_or_malformed_signature_rejected() {
        let now = 1_700_000_000;
        for sig in ["", "deadbeef", "not-hex-at-all", "zz".repeat(32).as_str()] {
            let r = req("wechat", true, Some(now), sig.to_string());
            assert!(
                matches!(verify_webhook(&r, Some(SECRET), true, now), Err(ApiError::Forbidden(_))),
                "签名 {sig:?} 应被拒绝"
            );
        }
    }

    #[test]
    fn missing_secret_rejected_with_503() {
        let now = 1_700_000_000;
        let signature = sign("order_123", true, now);
        let r = req("wechat", true, Some(now), signature);
        for secret in [None, Some(""), Some("   ")] {
            match verify_webhook(&r, secret, true, now) {
                Err(ApiError::ServiceUnavailable { reason, .. }) => {
                    assert_eq!(reason, "webhook_secret_unconfigured")
                }
                other => panic!("未配置密钥必须拒绝，实际: {other:?}"),
            }
        }
    }

    #[test]
    fn mock_skipped_only_outside_prod() {
        let now = 1_700_000_000;
        // 非 prod：mock 无需签名即可通过
        let dev = req("mock", true, None, String::new());
        assert!(verify_webhook(&dev, None, false, now).is_ok());

        // prod：mock 同样必须验签（无签名 → 拒绝）
        assert!(matches!(
            verify_webhook(&dev, Some(SECRET), true, now),
            Err(ApiError::Forbidden(_)) | Err(ApiError::BadRequest(_))
        ));
        // prod 且未配置密钥 → 503
        assert!(matches!(
            verify_webhook(&dev, None, true, now),
            Err(ApiError::ServiceUnavailable { .. })
        ));
    }

    #[test]
    fn expired_timestamp_rejected() {
        let now = 1_700_000_000;
        let old = now - TIMESTAMP_TOLERANCE_SECS - 1;
        let signature = sign("order_123", true, old);
        let r = req("wechat", true, Some(old), signature);
        assert!(matches!(
            verify_webhook(&r, Some(SECRET), true, now),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn future_timestamp_rejected() {
        let now = 1_700_000_000;
        let future = now + TIMESTAMP_TOLERANCE_SECS + 1;
        let signature = sign("order_123", true, future);
        let r = req("wechat", true, Some(future), signature);
        assert!(matches!(
            verify_webhook(&r, Some(SECRET), true, now),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn missing_timestamp_rejected_for_real_channel() {
        let now = 1_700_000_000;
        let r = req("wechat", true, None, String::new());
        assert!(matches!(
            verify_webhook(&r, Some(SECRET), true, now),
            Err(ApiError::BadRequest(_))
        ));
    }

    #[test]
    fn tolerance_boundary_is_inclusive() {
        let now = 1_700_000_000;
        let edge = now - TIMESTAMP_TOLERANCE_SECS;
        let signature = sign("order_123", true, edge);
        let r = req("wechat", true, Some(edge), signature);
        assert!(verify_webhook(&r, Some(SECRET), true, now).is_ok());
    }

    #[test]
    fn tampered_payload_rejected() {
        let now = 1_700_000_000;
        // 签名对 paid=true 有效，但回调声称 paid=false → 必须拒绝（防篡改金额/状态）
        let signature = sign("order_123", true, now);
        let r = req("wechat", false, Some(now), signature);
        assert!(matches!(
            verify_webhook(&r, Some(SECRET), true, now),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn mock_notify_disabled_in_prod_only() {
        assert!(!mock_notify_enabled(true), "生产环境必须关闭 mock 回调端点");
        assert!(mock_notify_enabled(false), "演示/测试环境保留 mock 回调");
    }

    // ── Stripe 官方签名 ──────────────────────────────────────
    #[test]
    fn stripe_signature_accepts_valid_header() {
        let now = 1_700_000_000;
        let body = br#"{"type":"checkout.session.completed"}"#;
        let signed = format!("{now}.{}", std::str::from_utf8(body).unwrap());
        let sig = hmac_sha256_hex(SECRET.as_bytes(), &signed);
        let header = format!("t={now},v1={sig}");
        assert!(verify_stripe_signature(&header, body, SECRET.as_bytes(), now));
    }

    #[test]
    fn stripe_signature_rejects_tampering_and_replay() {
        let now = 1_700_000_000;
        let body = br#"{"paid":true}"#;
        let signed = format!("{now}.{}", std::str::from_utf8(body).unwrap());
        let sig = hmac_sha256_hex(SECRET.as_bytes(), &signed);
        let header = format!("t={now},v1={sig}");
        assert!(!verify_stripe_signature(
            &header,
            br#"{"paid":false}"#,
            SECRET.as_bytes(),
            now
        ));
        assert!(!verify_stripe_signature(
            &header,
            body,
            SECRET.as_bytes(),
            now + TIMESTAMP_TOLERANCE_SECS + 1
        ));
        assert!(!verify_stripe_signature("", body, SECRET.as_bytes(), now));
    }
}
