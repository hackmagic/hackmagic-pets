//! 收费系统：订单创建/查询，支持 VIP 套装、月卡、按量计费、资产购买

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::{License, Order, OrderStatus, Plan};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/orders", get(list_orders))
        .route("/api/orders", post(create_order))
}

#[derive(Debug, Deserialize)]
pub struct CreateOrderRequest {
    /// "vip" | "monthly" | "pay_as_you_go" | "asset:{asset_id}"
    pub item: String,
    #[serde(default)]
    pub amount: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct OrderResponse {
    pub id: String,
    pub item: String,
    pub amount: f64,
    pub status: String,
}

/// 下单
async fn create_order(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CreateOrderRequest>,
) -> ApiResult<Json<Value>> {
    // 解析商品，计算金额
    let (item, amount, plan) = parse_item(&req.item, req.amount)?;

    let order = Order {
        id: Uuid::new_v4().to_string(),
        user_id: auth.id.clone(),
        item: item.clone(),
        amount,
        status: OrderStatus::Paid, // 演示：模拟支付成功
        created_at: Utc::now().timestamp(),
    };

    {
        let mut orders = state.orders.lock().unwrap();
        orders.insert(order.id.clone(), order.clone());
    }

    // 支付成功后发放授权
    grant_after_payment(&state, &auth.id, &item, plan)?;

    Ok(Json(json!({
        "order": OrderResponse {
            id: order.id,
            item: order.item,
            amount: order.amount,
            status: "paid".to_string(),
        },
        "message": "支付成功，已发放授权",
    })))
}

/// 列出我的订单
async fn list_orders(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    let orders = state.orders.lock().unwrap();
    let mine: Vec<&Order> = orders.values().filter(|o| o.user_id == auth.id).collect();
    Ok(Json(json!({ "count": mine.len(), "orders": mine })))
}

/// 解析商品项
fn parse_item(item: &str, amount: Option<f64>) -> ApiResult<(String, f64, Option<Plan>)> {
    match item {
        "vip" => Ok(("VIP 套装".to_string(), 199.0, Some(Plan::Vip))),
        "monthly" => Ok(("月卡".to_string(), 30.0, Some(Plan::Monthly))),
        "pay_as_you_go" => Ok(("按量计费充值".to_string(), amount.unwrap_or(0.0), Some(Plan::PayAsYouGo))),
        _ => {
            if let Some(id) = item.strip_prefix("asset:") {
                Ok((format!("购买资源 {id}"), amount.unwrap_or(0.0), None))
            } else {
                Err(ApiError::BadRequest("未知商品".to_string()))
            }
        }
    }
}

/// 支付成功后发放授权
fn grant_after_payment(
    state: &AppState,
    user_id: &str,
    item: &str,
    plan: Option<Plan>,
) -> ApiResult<()> {
    let now = Utc::now().timestamp();
    let mut licenses = state.licenses.lock().unwrap();

    match plan {
        Some(Plan::Vip) => {
            // VIP：解锁所有已审核资源（永久）
            let assets = state.assets.lock().unwrap();
            for asset in assets.values().filter(|a| a.approved) {
                licenses.insert(
                    format!("lic_{user_id}_{}", asset.id),
                    License {
                        id: format!("lic_{user_id}_{}", asset.id),
                        user_id: user_id.to_string(),
                        asset_id: asset.id.clone(),
                        granted_at: now,
                        expires_at: None,
                    },
                );
            }
        }
        Some(Plan::Monthly) => {
            // 月卡：30 天
            let asset_id = "monthly_membership".to_string();
            licenses.insert(
                format!("lic_{user_id}_{asset_id}"),
                License {
                    id: format!("lic_{user_id}_{asset_id}"),
                    user_id: user_id.to_string(),
                    asset_id,
                    granted_at: now,
                    expires_at: Some(now + 30 * 24 * 3600),
                },
            );
        }
        Some(Plan::PayAsYouGo) => {
            // 按量计费：发放积分（简化处理为余额授权）
            let asset_id = "usage_credits".to_string();
            licenses.insert(
                format!("lic_{user_id}_{asset_id}"),
                License {
                    id: format!("lic_{user_id}_{asset_id}"),
                    user_id: user_id.to_string(),
                    asset_id,
                    granted_at: now,
                    expires_at: Some(now + 365 * 24 * 3600),
                },
            );
        }
        None => {
            // 单个资源购买
            if let Some(id) = item.strip_prefix("购买资源 ") {
                let asset_id = id.to_string();
                licenses.insert(
                    format!("lic_{user_id}_{asset_id}"),
                    License {
                        id: format!("lic_{user_id}_{asset_id}"),
                        user_id: user_id.to_string(),
                        asset_id,
                        granted_at: now,
                        expires_at: None,
                    },
                );
            }
        }
    }
    Ok(())
}
