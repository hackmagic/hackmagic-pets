//! 商店系统：创作者发布资产包、审核、购买、下载、特装分成结算

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::{AssetType, License, Order, OrderStatus, StoreItem, StoreStatus};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/store", get(store_list))
        .route("/api/store", post(publish_item))
        .route("/api/store/mine", get(my_items))
        .route("/api/store/:id", get(item_detail))
        .route("/api/store/:id/purchase", post(purchase_item))
        .route("/api/store/:id/download", get(download_item))
        // 管理审核
        .route("/api/admin/store/:id/approve", post(approve_item))
        .route("/api/admin/store/:id/reject", post(reject_item))
        .route("/api/admin/store/pending", get(pending_items))
        .route("/api/admin/settlements", get(settlements))
}

/// 发布请求
#[derive(Debug, Deserialize)]
pub struct PublishRequest {
    pub name: String,
    #[serde(default)]
    pub asset_type: Option<String>, // model/action/music/skin/pack
    pub price: f64,
    #[serde(default)]
    pub description: String,
    /// 资产包数据（Studio 生成的 manifest）
    pub pack_data: Value,
    /// 作者分成比例 0-1（默认 0.7）
    #[serde(default = "default_share")]
    pub share_ratio: f64,
}

fn default_share() -> f64 {
    0.7
}

/// 发布资产包（创作者）
async fn publish_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<PublishRequest>,
) -> ApiResult<Json<Value>> {
    if req.name.trim().is_empty() {
        return Err(ApiError::BadRequest("名称不能为空".to_string()));
    }
    if req.price < 0.0 {
        return Err(ApiError::BadRequest("价格不能为负".to_string()));
    }

    let user = {
        let users = state.users.lock().unwrap();
        users
            .get(&auth.id)
            .map(|u| u.clone())
            .ok_or(ApiError::Unauthorized)?
    };

    let asset_type = parse_type(req.asset_type.as_deref().unwrap_or("pack"))?;
    let item = StoreItem {
        id: Uuid::new_v4().to_string(),
        name: req.name,
        asset_type,
        author_id: auth.id.clone(),
        author_name: user.nickname,
        price: req.price,
        description: req.description,
        pack_data: req.pack_data,
        share_ratio: req.share_ratio.clamp(0.0, 1.0),
        status: StoreStatus::Pending,
        sales: 0,
        revenue: 0.0,
        created_at: Utc::now().timestamp(),
    };

    {
        let mut items = state.store_items.lock().unwrap();
        items.insert(item.id.clone(), item.clone());
    }

    Ok(Json(json!({
        "message": "发布成功，等待审核",
        "item": item,
    })))
}

/// 商店列表（已上架）
async fn store_list(
    State(state): State<AppState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let filter_type = params.get("type").map(|s| s.to_lowercase());
    let items = state.store_items.lock().unwrap();
    let list: Vec<&StoreItem> = items
        .values()
        .filter(|i| {
            i.status == StoreStatus::Approved
                && (filter_type.is_none()
                    || type_str(i.asset_type).starts_with(filter_type.as_deref().unwrap_or("")))
        })
        .collect();
    Ok(Json(json!({ "count": list.len(), "items": list })))
}

/// 我的发布
async fn my_items(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let items = state.store_items.lock().unwrap();
    let mine: Vec<&StoreItem> = items.values().filter(|i| i.author_id == auth.id).collect();
    Ok(Json(json!({ "count": mine.len(), "items": mine })))
}

/// 详情
async fn item_detail(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<StoreItem>> {
    let items = state.store_items.lock().unwrap();
    let item = items
        .get(&id)
        .cloned()
        .ok_or(ApiError::NotFound)?;
    Ok(Json(item))
}

/// 购买资产包（模拟支付 + 发放授权 + 分成结算）
async fn purchase_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let item = {
        let items = state.store_items.lock().unwrap();
        items
            .get(&id)
            .cloned()
            .ok_or(ApiError::NotFound)?
    };
    if item.status != StoreStatus::Approved {
        return Err(ApiError::BadRequest("该商品未上架".to_string()));
    }

    // 检查是否已有授权
    {
        let licenses = state.licenses.lock().unwrap();
        if licenses.contains_key(&format!("lic_{}_{}", auth.id, item.id)) {
            return Err(ApiError::BadRequest("已拥有该资产".to_string()));
        }
    }

    let now = Utc::now().timestamp();

    // 创建订单（模拟支付成功）
    let order_id = Uuid::new_v4().to_string();
    let order = Order {
        id: order_id.clone(),
        user_id: auth.id.clone(),
        item: format!("store:{}", item.name),
        amount: item.price,
        status: OrderStatus::Paid,
        created_at: now,
    };
    {
        let mut orders = state.orders.lock().unwrap();
        orders.insert(order.id.clone(), order);
    }

    // 发放授权
    {
        let mut licenses = state.licenses.lock().unwrap();
        licenses.insert(
            format!("lic_{}_{}", auth.id, item.id),
            License {
                id: format!("lic_{}_{}", auth.id, item.id),
                user_id: auth.id.clone(),
                asset_id: item.id.clone(),
                granted_at: now,
                expires_at: None,
            },
        );
    }

    // 特装分成结算：平台 + 作者
    let author_share = item.price * item.share_ratio;
    {
        let mut items = state.store_items.lock().unwrap();
        if let Some(it) = items.get_mut(&id) {
            it.sales += 1;
            it.revenue += author_share;
        }
        let mut settle = state.settlements.lock().unwrap();
        *settle.entry(item.author_id.clone()).or_insert(0.0) += author_share;
    }

    Ok(Json(json!({
        "message": "购买成功",
        "order_id": order_id,
        "item": item.name,
        "amount": item.price,
        "author_share": author_share,
    })))
}

/// 下载资产包（需授权）
async fn download_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    // 校验授权
    let licensed = {
        let licenses = state.licenses.lock().unwrap();
        licenses.contains_key(&format!("lic_{}_{}", auth.id, id))
    };
    if !licensed {
        return Err(ApiError::Forbidden("未购买该资产".to_string()));
    }

    let items = state.store_items.lock().unwrap();
    let item = items.get(&id).ok_or(ApiError::NotFound)?;
    Ok(Json(json!({
        "item_id": item.id,
        "name": item.name,
        "pack": item.pack_data,
    })))
}

/// 管理：审核通过
async fn approve_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    update_status(&state, &id, StoreStatus::Approved)?;
    Ok(Json(json!({ "message": "已上架" })))
}

/// 管理：审核驳回
async fn reject_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    update_status(&state, &id, StoreStatus::Rejected)?;
    Ok(Json(json!({ "message": "已驳回" })))
}

/// 管理：待审核列表
async fn pending_items(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let items = state.store_items.lock().unwrap();
    let list: Vec<&StoreItem> = items
        .values()
        .filter(|i| i.status == StoreStatus::Pending)
        .collect();
    Ok(Json(json!({ "count": list.len(), "items": list })))
}

/// 管理：作者分成结算总览
async fn settlements(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let settle = state.settlements.lock().unwrap();
    let users = state.users.lock().unwrap();
    let list: Vec<Value> = settle
        .iter()
        .map(|(uid, amount)| {
            let name = users
                .get(uid)
                .map(|u| u.nickname.clone())
                .unwrap_or_else(|| "未知".to_string());
            json!({ "author_id": uid, "author_name": name, "amount": amount })
        })
        .collect();
    Ok(Json(json!({ "count": list.len(), "settlements": list })))
}

fn update_status(state: &AppState, id: &str, status: StoreStatus) -> ApiResult<()> {
    let mut items = state.store_items.lock().unwrap();
    let item = items.get_mut(id).ok_or(ApiError::NotFound)?;
    item.status = status;
    Ok(())
}

fn parse_type(s: &str) -> ApiResult<AssetType> {
    Ok(match s.to_lowercase().as_str() {
        "model" => AssetType::Model,
        "action" => AssetType::Action,
        "music" => AssetType::Music,
        "skin" => AssetType::Skin,
        "pack" | "" => AssetType::Model, // 资产包默认归为 model 类
        _ => return Err(ApiError::BadRequest("未知资源类型".to_string())),
    })
}

fn type_str(t: AssetType) -> &'static str {
    use AssetType::*;
    match t {
        Model => "model",
        Action => "action",
        Music => "music",
        Skin => "skin",
    }
}
