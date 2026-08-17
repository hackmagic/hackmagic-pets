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
        .route("/api/orders/:id", get(order_detail))
        .route("/api/orders/:id/refund", post(refund_order))
        .route("/api/orders/:id/cancel", post(cancel_order))
        .route("/api/admin/orders/expire", post(expire_pending))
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

    let order_id = Uuid::new_v4().to_string();
    // 调用支付服务（模拟渠道立即成功；真实渠道返回支付地址）
    let payment_result = {
        let payment = state
            .payment
            .clone()
            .unwrap_or_else(|| std::sync::Arc::new(crate::payment::PaymentService::from_env()));
        payment
            .create_payment(&crate::payment::PaymentRequest {
                order_no: order_id.clone(),
                amount,
                subject: item.clone(),
                currency: "CNY".to_string(),
            })
            .await
    };

    let order_status = if payment_result.paid {
        OrderStatus::Paid
    } else {
        OrderStatus::Pending
    };

    let order = Order {
        id: order_id.clone(),
        user_id: auth.id.clone(),
        item: item.clone(),
        amount,
        status: order_status,
        created_at: Utc::now().timestamp(),
    };

    {
        let mut orders = state.orders.lock().unwrap();
        orders.insert(order.id.clone(), order.clone());
    }

    // 支付成功后发放授权
    if payment_result.paid {
        grant_after_payment(&state, &auth.id, &item, plan)?;
        crate::monitor::inc_order();
    }

    Ok(Json(json!({
        "order": OrderResponse {
            id: order.id,
            item: order.item,
            amount: order.amount,
            status: if payment_result.paid { "paid".to_string() } else { "pending".to_string() },
        },
        "pay_url": payment_result.pay_url,
        "provider": payment_result.provider,
        "message": if payment_result.paid { "支付成功，已发放授权" } else { "待支付" },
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

/// 订单详情
async fn order_detail(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let orders = state.orders.lock().unwrap();
    let order = orders
        .get(&id)
        .cloned()
        .ok_or(ApiError::NotFound)?;
    if order.user_id != auth.id && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权查看该订单".to_string()));
    }
    Ok(Json(json!({ "order": order })))
}

/// 取消未支付订单
async fn cancel_order(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let mut orders = state.orders.lock().unwrap();
    let order = orders.get_mut(&id).ok_or(ApiError::NotFound)?;
    if order.user_id != auth.id && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权操作该订单".to_string()));
    }
    if order.status == OrderStatus::Paid {
        return Err(ApiError::BadRequest("已支付订单请走退款".to_string()));
    }
    order.status = OrderStatus::Cancelled;
    Ok(Json(json!({ "message": "订单已取消", "order_id": id })))
}

/// 退款：撤销订单状态 + 收回授权
async fn refund_order(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let mut orders = state.orders.lock().unwrap();
    let order = orders.get_mut(&id).ok_or(ApiError::NotFound)?;
    if order.user_id != auth.id && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权操作该订单".to_string()));
    }
    if order.status != OrderStatus::Paid {
        return Err(ApiError::BadRequest("仅已支付订单可退款".to_string()));
    }
    // 标记退款
    order.status = OrderStatus::Refunded;
    let refunded_amount = order.amount;

    // 收回授权：按商品项匹配授权
    let user_id = order.user_id.clone();
    let item = order.item.clone();
    drop(orders);

    let mut licenses = state.licenses.lock().unwrap();
    let asset_ids: Vec<String> = if item.contains("VIP") {
        // VIP 退款：收回该用户全部资产授权
        let assets = state.assets.lock().unwrap();
        assets
            .values()
            .map(|a| a.id.clone())
            .collect()
    } else if let Some(id) = item.strip_prefix("购买资源 ") {
        vec![id.to_string()]
    } else {
        vec![]
    };
    for aid in &asset_ids {
        licenses.remove(&format!("lic_{user_id}_{aid}"));
    }
    drop(licenses);

    Ok(Json(json!({
        "message": "退款成功，已收回授权",
        "order_id": id,
        "refunded_amount": refunded_amount,
    })))
}

/// 管理：超时关闭所有未支付订单（供定时任务调用）
async fn expire_pending(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let now = Utc::now().timestamp();
    let mut orders = state.orders.lock().unwrap();
    let mut expired = 0;
    for order in orders.values_mut() {
        // 超过 30 分钟未支付 → 关闭
        if order.status == OrderStatus::Pending && now - order.created_at > 1800 {
            order.status = OrderStatus::Cancelled;
            expired += 1;
        }
    }
    Ok(Json(json!({ "message": "超时订单已关闭", "expired": expired })))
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
