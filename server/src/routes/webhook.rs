//! 支付回调（Webhook）：接收支付渠道回调，验签后更新订单并发放授权。

use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::models::{License, OrderStatus};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/webhook/payment", post(payment_webhook))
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
    /// 渠道签名（真实渠道需验签）
    #[serde(default)]
    pub signature: String,
}

/// 支付成功通知响应
#[derive(Debug, Serialize)]
pub struct WebhookResult {
    pub message: String,
}

/// 支付回调处理
async fn payment_webhook(
    State(state): State<AppState>,
    Json(req): Json<PaymentWebhook>,
) -> ApiResult<Json<Value>> {
    // 验签（简化：mock 渠道恒通过；真实渠道需校验 signature）
    if req.provider != "mock" && !verify_signature(&req.order_no, &req.signature) {
        return Err(ApiError::Forbidden("签名校验失败".to_string()));
    }

    // 更新订单状态
    if let Some(repo) = state.repo.as_ref() {
        let status = if req.paid { OrderStatus::Paid } else { OrderStatus::Cancelled };
        let _ = repo.update_order_status(&req.order_no, status).await;
        crate::monitor::inc_order();
    }

    Ok(Json(json!({
        "message": "ok",
        "order_no": req.order_no,
        "paid": req.paid,
    })))
}

/// Mock 渠道支付通知（演示用：模拟支付成功回调）
async fn mock_notify(
    State(state): State<AppState>,
    axum::extract::Path(order_no): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    // 查订单 → 若存在则标记已支付 + 发放授权
    if let Some(repo) = state.repo.as_ref() {
        if let Some(order) = repo.find_order(&order_no).await {
            // 更新状态
            let _ = repo.update_order_status(&order_no, OrderStatus::Paid).await;
            // 若是资产购买（item 形如 "store:name"），发放授权
            if order.item.starts_with("store:") {
                let asset_id = order.id.clone(); // 简化：用订单 id 关联（真实应查资产）
                let license = License {
                    id: format!("lic_{}_{}", order.user_id, asset_id),
                    user_id: order.user_id.clone(),
                    asset_id,
                    granted_at: chrono::Utc::now().timestamp(),
                    expires_at: None,
                };
                let _ = repo.create_license(&license).await;
            }
            crate::monitor::inc_order();
            return Ok(Json(json!({
                "message": "支付成功，已更新订单并发放授权",
                "order_no": order_no,
            })));
        }
    }
    Err(ApiError::NotFound)
}

/// 签名校验（占位：真实渠道用 HMAC/非对称验签）
fn verify_signature(order_no: &str, signature: &str) -> bool {
    // TODO: 按渠道实现真实验签（微信/支付宝/Stripe）
    !order_no.is_empty() && !signature.is_empty()
}
