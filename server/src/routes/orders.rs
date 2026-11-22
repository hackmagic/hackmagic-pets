//! 收费系统：订单创建/查询，支持 VIP 套装、月卡、按量计费、资产购买
//!
//! 定价安全约定：**金额一律由服务端决定**，客户端传入的 `amount` 只在
//! 「按量计费充值」这一场景被接受，并做上下限校验（[`MIN_TOPUP`] ~ [`MAX_TOPUP`]）。
//! 资产/商店商品按 id 查库取价，客户端无法自定价格。

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::{License, Order, OrderStatus, Plan, StoreStatus};
use crate::repo::LicenseRepo;
use crate::state::AppState;

/// 按量计费单次充值下限（元）
pub const MIN_TOPUP: f64 = 1.0;
/// 按量计费单次充值上限（元），防止单笔异常大额订单
pub const MAX_TOPUP: f64 = 10_000.0;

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
    /// "vip" | "monthly" | "pay_as_you_go" | "asset:{asset_id}" | "store:{store_item_id}"
    pub item: String,
    /// **仅** `pay_as_you_go` 使用；其余商品的金额由服务端定价，此字段被忽略。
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

/// 服务端解析后的商品（展示名 / 金额 / 会员计划 / 需授权的资产 id）
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedItem {
    pub display: String,
    pub amount: f64,
    pub plan: Option<Plan>,
    pub asset_id: Option<String>,
}

/// 下单
async fn create_order(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<CreateOrderRequest>,
) -> ApiResult<Json<Value>> {
    // 解析商品：金额完全由服务端决定（客户端 amount 不参与定价）
    let resolved = resolve_item(&state, &req).await?;
    let amount = resolved.amount;
    let item = resolved.display.clone();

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

    // 未支付：渠道未实现 / 生产环境未配置渠道属于服务端问题 → 503，且**不落单**。
    if !payment_result.paid {
        if let Some(reason) = payment_result.reason.as_deref() {
            if reason == crate::payment::REASON_CHANNEL_NOT_IMPLEMENTED
                || reason == crate::payment::REASON_PAYMENT_UNCONFIGURED
            {
                return Err(ApiError::ServiceUnavailable {
                    message: format!(
                        "支付渠道 {} 不可用，未创建订单",
                        payment_result.provider
                    ),
                    reason: reason.to_string(),
                });
            }
        }
    }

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

    // 同时写 repo（唯一事实来源）与内存 HashMap（兼容 admin 统计/详情等旧路由）。
    // 历史缺陷：此处只写 HashMap，而 webhook.rs 用 repo.update_order_status 更新订单，
    // 导致 PG 模式下支付回调改不动订单。两条链路必须写同一份数据。
    if let Some(repo) = state.repo.as_ref() {
        let _ = repo.create_order(&order).await;
    }
    {
        let mut orders = state.orders.lock().unwrap();
        orders.insert(order.id.clone(), order.clone());
    }

    // 支付成功后发放授权
    if payment_result.paid {
        grant_after_payment(&state, &auth.id, &resolved).await?;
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

/// 取订单：repo 优先，未命中回退内存 HashMap。
///
/// repo 是唯一事实来源；HashMap 保留为降级路径（旧数据/纯内存演示）。
async fn load_order(state: &AppState, id: &str) -> Option<Order> {
    if let Some(repo) = state.repo.as_ref() {
        if let Some(order) = repo.find_order(id).await {
            return Some(order);
        }
    }
    state.orders.lock().unwrap().get(id).cloned()
}

/// 同步订单状态到两处存储（repo 为事实来源，HashMap 为兼容镜像）。
///
/// 调用前必须已释放 `state.orders` 的锁——本函数会 await。
async fn persist_order_status(state: &AppState, id: &str, status: OrderStatus) {
    if let Some(repo) = state.repo.as_ref() {
        let _ = repo.update_order_status(id, status).await;
    }
    if let Some(order) = state.orders.lock().unwrap().get_mut(id) {
        order.status = status;
    }
}

/// 列出我的订单
async fn list_orders(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    // repo 优先；HashMap 补充尚未迁移到 repo 的历史数据（按 id 去重）
    let mut mine: Vec<Order> = if let Some(repo) = state.repo.as_ref() {
        crate::repo::OrderRepo::by_user(repo.as_ref(), &auth.id).await
    } else {
        Vec::new()
    };
    let known: std::collections::HashSet<String> = mine.iter().map(|o| o.id.clone()).collect();
    let orders = state.orders.lock().unwrap();
    mine.extend(
        orders
            .values()
            .filter(|o| o.user_id == auth.id && !known.contains(&o.id))
            .cloned(),
    );
    Ok(Json(json!({ "count": mine.len(), "orders": mine })))
}

/// 订单详情
async fn order_detail(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let order = load_order(&state, &id).await.ok_or(ApiError::NotFound)?;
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
    let order = load_order(&state, &id).await.ok_or(ApiError::NotFound)?;
    if order.user_id != auth.id && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权操作该订单".to_string()));
    }
    if order.status == OrderStatus::Paid {
        return Err(ApiError::BadRequest("已支付订单请走退款".to_string()));
    }
    persist_order_status(&state, &id, OrderStatus::Cancelled).await;
    Ok(Json(json!({ "message": "订单已取消", "order_id": id })))
}

/// 退款：**仅管理员**可操作；标记退款 + 真正收回授权（PG / 内存均删除记录）
async fn refund_order(
    State(state): State<AppState>,
    auth: AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    // 退款属于资金操作，只允许管理员发起（普通用户不能给自己退款保留资产）
    auth.require_admin()?;

    let order = load_order(&state, &id).await.ok_or(ApiError::NotFound)?;
    if order.status != OrderStatus::Paid {
        return Err(ApiError::BadRequest("仅已支付订单可退款".to_string()));
    }
    let refunded_amount = order.amount;
    // 标记退款：repo + HashMap 双写（repo 为事实来源）
    persist_order_status(&state, &id, OrderStatus::Refunded).await;

    // 收回授权
    let user_id = order.user_id.clone();
    let asset_ids = revoke_targets(&state, &order).await;
    for asset_id in &asset_ids {
        if let Some(repo) = state.repo.as_ref() {
            let _ = repo.revoke_license(&user_id, asset_id).await;
        }
        // 内存镜像同步清理
        state
            .licenses
            .lock()
            .unwrap()
            .retain(|_, l| !(l.user_id == user_id && &l.asset_id == asset_id));
    }

    Ok(Json(json!({
        "message": "退款成功，已收回授权",
        "order_id": id,
        "refunded_amount": refunded_amount,
        "revoked_assets": asset_ids,
    })))
}

/// 退款时需要收回授权的资产 id 列表。
///
/// - VIP 套装：该用户当前持有的全部授权
/// - 「购买资源 {id}」：单个资产
/// - 其余（月卡 / 按量计费）：无资产授权可收回
async fn revoke_targets(state: &AppState, order: &Order) -> Vec<String> {
    if order.item.starts_with("VIP") {
        if let Some(repo) = state.repo.as_ref() {
            return LicenseRepo::by_user(repo.as_ref(), &order.user_id)
                .await
                .into_iter()
                .map(|l| l.asset_id)
                .collect();
        }
        let licenses = state.licenses.lock().unwrap();
        return licenses
            .values()
            .filter(|l| l.user_id == order.user_id)
            .map(|l| l.asset_id.clone())
            .collect();
    }
    if let Some(id) = order.item.strip_prefix("购买资源 ") {
        let id = id.trim();
        if !id.is_empty() {
            return vec![id.to_string()];
        }
    }
    Vec::new()
}

/// 管理：超时关闭所有未支付订单（供定时任务调用）
async fn expire_pending(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let now = Utc::now().timestamp();
    // 先在锁内挑出超时订单 id 并改 HashMap，释放锁后再同步 repo（避免持锁 await）
    let expired_ids: Vec<String> = {
        let mut orders = state.orders.lock().unwrap();
        let mut ids = Vec::new();
        for order in orders.values_mut() {
            // 超过 30 分钟未支付 → 关闭
            if order.status == OrderStatus::Pending && now - order.created_at > 1800 {
                order.status = OrderStatus::Cancelled;
                ids.push(order.id.clone());
            }
        }
        ids
    };
    for id in &expired_ids {
        if let Some(repo) = state.repo.as_ref() {
            let _ = repo.update_order_status(id, OrderStatus::Cancelled).await;
        }
    }
    Ok(Json(json!({ "message": "超时订单已关闭", "expired": expired_ids.len() })))
}

/// 解析商品并按**服务端价格**定价。
///
/// 客户端传入的 `amount` 只有 `pay_as_you_go` 会被采纳，其余一律忽略。
async fn resolve_item(state: &AppState, req: &CreateOrderRequest) -> ApiResult<ResolvedItem> {
    match req.item.as_str() {
        "vip" => Ok(ResolvedItem {
            display: "VIP 套装".to_string(),
            amount: 199.0,
            plan: Some(Plan::Vip),
            asset_id: None,
        }),
        "monthly" => Ok(ResolvedItem {
            display: "月卡".to_string(),
            amount: 30.0,
            plan: Some(Plan::Monthly),
            asset_id: None,
        }),
        "pay_as_you_go" => Ok(ResolvedItem {
            display: "按量计费充值".to_string(),
            amount: normalize_topup(req.amount)?,
            plan: Some(Plan::PayAsYouGo),
            asset_id: None,
        }),
        other => {
            if let Some(id) = other.strip_prefix("store:") {
                let id = id.trim();
                if id.is_empty() {
                    return Err(ApiError::BadRequest("商品 id 不能为空".to_string()));
                }
                let repo = state
                    .repo
                    .as_ref()
                    .ok_or(ApiError::Internal("存储未初始化".to_string()))?;
                let item = repo
                    .find_store_item(id)
                    .await
                    .ok_or_else(|| ApiError::BadRequest("商品不存在".to_string()))?;
                if item.status != StoreStatus::Approved {
                    return Err(ApiError::BadRequest("该商品未上架".to_string()));
                }
                let amount = check_price(item.price)?;
                Ok(ResolvedItem {
                    // 统一成「购买资源 {id}」：授权/退款逻辑都按该格式解析
                    display: format!("购买资源 {}", item.id),
                    amount,
                    plan: None,
                    asset_id: Some(item.id),
                })
            } else if let Some(id) = other.strip_prefix("asset:") {
                let id = id.trim();
                if id.is_empty() {
                    return Err(ApiError::BadRequest("资源 id 不能为空".to_string()));
                }
                let repo = state
                    .repo
                    .as_ref()
                    .ok_or(ApiError::Internal("存储未初始化".to_string()))?;
                let asset = repo
                    .find_asset(id)
                    .await
                    .ok_or_else(|| ApiError::BadRequest("资源不存在".to_string()))?;
                if !asset.approved {
                    return Err(ApiError::BadRequest("资源未上架".to_string()));
                }
                let amount = check_price(asset.price)?;
                Ok(ResolvedItem {
                    display: format!("购买资源 {}", asset.id),
                    amount,
                    plan: None,
                    asset_id: Some(asset.id),
                })
            } else {
                Err(ApiError::BadRequest("未知商品".to_string()))
            }
        }
    }
}

/// 校验按量计费充值金额（纯函数，便于单测）
fn normalize_topup(amount: Option<f64>) -> ApiResult<f64> {
    let amount = amount.ok_or_else(|| {
        ApiError::BadRequest("按量计费必须提供充值金额".to_string())
    })?;
    if !amount.is_finite() {
        return Err(ApiError::BadRequest("充值金额非法".to_string()));
    }
    // 保留到分
    let amount = (amount * 100.0).round() / 100.0;
    if amount < MIN_TOPUP || amount > MAX_TOPUP {
        return Err(ApiError::BadRequest(format!(
            "充值金额需在 {MIN_TOPUP} ~ {MAX_TOPUP} 元之间"
        )));
    }
    Ok(amount)
}

/// 校验服务端价格合法性（商品价格来自库，仍防脏数据）
fn check_price(price: f64) -> ApiResult<f64> {
    if !price.is_finite() || price < 0.0 || price > MAX_TOPUP {
        return Err(ApiError::BadRequest("商品价格异常，无法下单".to_string()));
    }
    Ok((price * 100.0).round() / 100.0)
}

/// 支付成功后发放授权
///
/// 写入两处：repo（唯一事实来源，供 `/api/licenses/check` 与 `/download` 判定）
/// 与内存 HashMap（兼容退款收回等仍按 HashMap 操作的历史逻辑）。
///
/// 历史缺陷：此前只写 HashMap，PG 模式下 VIP/月卡授权对 `repo.has_license` 不可见。
async fn grant_after_payment(
    state: &AppState,
    user_id: &str,
    resolved: &ResolvedItem,
) -> ApiResult<()> {
    let now = Utc::now().timestamp();

    // 先在锁内构造授权列表并写 HashMap，然后释放锁再 await repo（避免持锁跨 await）
    let granted: Vec<License> = {
        let mut licenses = state.licenses.lock().unwrap();
        let mut granted: Vec<License> = Vec::new();

        let push = |licenses: &mut std::collections::HashMap<String, License>,
                    granted: &mut Vec<License>,
                    asset_id: String,
                    expires_at: Option<i64>| {
            let license = License {
                id: format!("lic_{user_id}_{asset_id}"),
                user_id: user_id.to_string(),
                asset_id,
                granted_at: now,
                expires_at,
            };
            licenses.insert(license.id.clone(), license.clone());
            granted.push(license);
        };

        match resolved.plan {
            Some(Plan::Vip) => {
                // VIP：解锁所有已审核资源（永久）
                let assets = state.assets.lock().unwrap();
                let ids: Vec<String> = assets
                    .values()
                    .filter(|a| a.approved)
                    .map(|a| a.id.clone())
                    .collect();
                drop(assets);
                for asset_id in ids {
                    push(&mut licenses, &mut granted, asset_id, None);
                }
            }
            Some(Plan::Monthly) => {
                // 月卡：30 天
                push(
                    &mut licenses,
                    &mut granted,
                    "monthly_membership".to_string(),
                    Some(now + 30 * 24 * 3600),
                );
            }
            Some(Plan::PayAsYouGo) => {
                // 按量计费：发放积分（简化处理为余额授权）
                push(
                    &mut licenses,
                    &mut granted,
                    "usage_credits".to_string(),
                    Some(now + 365 * 24 * 3600),
                );
            }
            None => {
                // 单个资源 / 商店商品购买
                if let Some(id) = resolved.asset_id.as_ref() {
                    push(&mut licenses, &mut granted, id.clone(), None);
                }
            }
        }
        granted
    };

    // 同步写 repo：repo 是授权的唯一事实来源
    if let Some(repo) = state.repo.as_ref() {
        for license in &granted {
            let _ = repo.create_license(license).await;
        }
    }
    Ok(())
}

/// 由订单项文案还原商品语义（支付回调补单用）。
///
/// 与 [`resolve_item`] 的展示格式严格对应：VIP 套装 / 月卡 / 按量计费充值 / 购买资源 {id}。
pub(crate) fn resolved_from_order(order: &Order) -> Option<ResolvedItem> {
    let item = order.item.trim();
    let plan_and_asset: (Option<Plan>, Option<String>) = match item {
        "VIP 套装" => (Some(Plan::Vip), None),
        "月卡" => (Some(Plan::Monthly), None),
        "按量计费充值" => (Some(Plan::PayAsYouGo), None),
        other => match other.strip_prefix("购买资源 ").map(str::trim) {
            Some(id) if !id.is_empty() => (None, Some(id.to_string())),
            _ => return None,
        },
    };
    Some(ResolvedItem {
        display: item.to_string(),
        amount: order.amount,
        plan: plan_and_asset.0,
        asset_id: plan_and_asset.1,
    })
}

/// 支付回调补单：按订单内容补发授权（幂等：授权 id 固定为 `lic_{user}_{asset}`）。
pub(crate) async fn grant_for_order(state: &AppState, order: &Order) -> ApiResult<()> {
    match resolved_from_order(order) {
        Some(resolved) => grant_after_payment(state, &order.user_id, &resolved).await,
        None => {
            tracing::warn!(order_id = %order.id, item = %order.item, "回调补单：无法识别订单项，跳过授权");
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::models::{AssetType, StoreItem};
    use crate::repo::Repo;

    fn state_with_memory_repo() -> AppState {
        AppState {
            repo: Some(Arc::new(Repo::memory_for_tests())),
            ..AppState::default()
        }
    }

    fn store_item(id: &str, price: f64, status: StoreStatus) -> StoreItem {
        StoreItem {
            id: id.to_string(),
            name: "测试商品".to_string(),
            asset_type: AssetType::Model,
            author_id: "author-1".to_string(),
            author_name: "作者".to_string(),
            price,
            description: String::new(),
            pack_data: serde_json::json!({}),
            share_ratio: 0.7,
            status,
            sales: 0,
            revenue: 0.0,
            created_at: 0,
        }
    }

    fn req(item: &str, amount: Option<f64>) -> CreateOrderRequest {
        CreateOrderRequest {
            item: item.to_string(),
            amount,
        }
    }

    #[tokio::test]
    async fn fixed_price_items_ignore_client_amount() {
        let state = state_with_memory_repo();
        let vip = resolve_item(&state, &req("vip", Some(0.01))).await.unwrap();
        assert_eq!(vip.amount, 199.0);
        let monthly = resolve_item(&state, &req("monthly", Some(0.01)))
            .await
            .unwrap();
        assert_eq!(monthly.amount, 30.0);
    }

    #[tokio::test]
    async fn store_item_price_comes_from_server() {
        let state = state_with_memory_repo();
        let repo = state.repo.as_ref().unwrap();
        repo.create_store_item(&store_item("item-1", 9.9, StoreStatus::Approved))
            .await
            .unwrap();

        // 客户端谎报 0.01 元 → 服务端仍按 9.9 元定价
        let resolved = resolve_item(&state, &req("store:item-1", Some(0.01)))
            .await
            .unwrap();
        assert_eq!(resolved.amount, 9.9);
        assert_eq!(resolved.asset_id.as_deref(), Some("item-1"));
        assert_eq!(resolved.display, "购买资源 item-1");
    }

    #[tokio::test]
    async fn unknown_or_unapproved_item_rejected() {
        let state = state_with_memory_repo();
        let repo = state.repo.as_ref().unwrap();
        repo.create_store_item(&store_item("pending-1", 1.0, StoreStatus::Pending))
            .await
            .unwrap();

        assert!(matches!(
            resolve_item(&state, &req("store:missing", None)).await,
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            resolve_item(&state, &req("store:pending-1", None)).await,
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            resolve_item(&state, &req("asset:missing", None)).await,
            Err(ApiError::BadRequest(_))
        ));
        assert!(matches!(
            resolve_item(&state, &req("nonsense", None)).await,
            Err(ApiError::BadRequest(_))
        ));
    }

    #[test]
    fn topup_amount_is_bounded_and_rounded() {
        assert_eq!(normalize_topup(Some(10.005)).unwrap(), 10.01);
        assert!(normalize_topup(None).is_err());
        assert!(normalize_topup(Some(0.5)).is_err());
        assert!(normalize_topup(Some(-1.0)).is_err());
        assert!(normalize_topup(Some(MAX_TOPUP + 1.0)).is_err());
        assert!(normalize_topup(Some(f64::NAN)).is_err());
        assert!(normalize_topup(Some(f64::INFINITY)).is_err());
    }

    #[test]
    fn check_price_rejects_dirty_values() {
        assert_eq!(check_price(9.999).unwrap(), 10.0);
        assert!(check_price(-0.01).is_err());
        assert!(check_price(f64::NAN).is_err());
    }

    #[test]
    fn order_item_maps_back_to_resolved_item() {
        let make = |item: &str| Order {
            id: "o1".to_string(),
            user_id: "u1".to_string(),
            item: item.to_string(),
            amount: 9.9,
            status: OrderStatus::Paid,
            created_at: 0,
        };

        let vip = resolved_from_order(&make("VIP 套装")).unwrap();
        assert_eq!(vip.plan, Some(Plan::Vip));

        let asset = resolved_from_order(&make("购买资源 item-1")).unwrap();
        assert_eq!(asset.asset_id.as_deref(), Some("item-1"));
        assert_eq!(asset.plan, None);

        assert!(resolved_from_order(&make("未知格式")).is_none());
        assert!(resolved_from_order(&make("购买资源  ")).is_none());
    }

    /// 回调补单必须真正写入 repo 授权（内存后端可直接断言）
    #[tokio::test]
    async fn grant_for_order_writes_repo_license() {
        let state = state_with_memory_repo();
        let order = Order {
            id: "o1".to_string(),
            user_id: "u1".to_string(),
            item: "购买资源 item-1".to_string(),
            amount: 9.9,
            status: OrderStatus::Paid,
            created_at: 0,
        };
        grant_for_order(&state, &order).await.unwrap();
        let repo = state.repo.as_ref().unwrap();
        assert!(repo.has_license("u1", "item-1").await);
        // 幂等：重复补单不报错
        grant_for_order(&state, &order).await.unwrap();
    }
}
