//! 商店系统：创作者发布资产包、审核、购买、下载、特装分成结算
//! 数据访问统一走 Repository（PG 或内存降级）。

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
use crate::repo::StoreRepo;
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

pub(crate) fn get_repo(state: &AppState) -> ApiResult<&crate::repo::Repo> {
    state.repo.as_deref().ok_or(ApiError::Internal("存储未初始化".to_string()))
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

    let repo = get_repo(&state)?;
    let user = repo
        .find_user(&auth.id)
        .await
        .ok_or(ApiError::Unauthorized)?;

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

    repo.create_store_item(&item).await.map_err(ApiError::internal)?;

    // 资产包内容写入对象存储（S3 或本地文件）
    if let Some(storage) = state.storage.as_ref() {
        let key = format!("packs/{}", item.id);
        let data = item.pack_data.to_string().into_bytes();
        let _ = storage.put(&key, &data, "application/json").await;
    }

    Ok(Json(json!({
        "message": "发布成功，等待审核",
        "item": item,
    })))
}

/// 商店列表（已上架，带 Redis 缓存）
async fn store_list(
    State(state): State<AppState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let filter_type = params.get("type").map(|s| s.to_lowercase());

    // Redis 缓存：store:list:{type}
    let cache_key = format!("store:list:{}", filter_type.as_deref().unwrap_or("all"));
    if let Some(cache) = state.cache.as_ref() {
        if let Some(cached) = cache.get(&cache_key).await {
            let val: Value = serde_json::from_str(&cached).unwrap_or(Value::Null);
            if !val.is_null() {
                return Ok(Json(val));
            }
        }
    }

    let repo = get_repo(&state)?;
    let items = repo.approved_items(filter_type.as_deref()).await;

    let body = json!({ "count": items.len(), "items": items });
    if let Some(cache) = state.cache.as_ref() {
        let _ = cache
            .set(&cache_key, &body.to_string(), Some(std::time::Duration::from_secs(60)))
            .await;
    }
    Ok(Json(body))
}

/// 我的发布
async fn my_items(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    let mine = StoreRepo::by_author(repo, &auth.id).await;
    Ok(Json(json!({ "count": mine.len(), "items": mine })))
}

/// 详情
async fn item_detail(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    let item = repo.find_store_item(&id).await.ok_or(ApiError::NotFound)?;
    Ok(Json(json!(item)))
}

/// 购买资产包（支付 + 发放授权 + 分成结算）
async fn purchase_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    let item = repo.find_store_item(&id).await.ok_or(ApiError::NotFound)?;
    if item.status != StoreStatus::Approved {
        return Err(ApiError::BadRequest("该商品未上架".to_string()));
    }

    // 幂等：检查是否已有授权
    if repo.has_license(&auth.id, &item.id).await {
        return Err(ApiError::BadRequest("已拥有该资产".to_string()));
    }

    let now = Utc::now().timestamp();

    // 调用支付服务（模拟渠道立即成功）
    let payment_result = {
        let payment = state
            .payment
            .clone()
            .unwrap_or_else(|| std::sync::Arc::new(crate::payment::PaymentService::from_env()));
        payment
            .create_payment(&crate::payment::PaymentRequest {
                order_no: Uuid::new_v4().to_string(),
                amount: item.price,
                subject: item.name.clone(),
                currency: "CNY".to_string(),
            })
            .await
    };

    if !payment_result.paid {
        return Err(ApiError::BadRequest("支付未完成".to_string()));
    }

    // 创建订单
    let order_id = Uuid::new_v4().to_string();
    let order = Order {
        id: order_id.clone(),
        user_id: auth.id.clone(),
        item: format!("store:{}", item.name),
        amount: item.price,
        status: OrderStatus::Paid,
        created_at: now,
    };
    repo.create_order(&order).await.map_err(ApiError::internal)?;

    // 发放授权
    let license = License {
        id: format!("lic_{}_{}", auth.id, item.id),
        user_id: auth.id.clone(),
        asset_id: item.id.clone(),
        granted_at: now,
        expires_at: None,
    };
    repo.create_license(&license).await.map_err(ApiError::internal)?;

    // 特装分成结算
    let author_share = item.price * item.share_ratio;
    repo.record_sale(&item.id, author_share).await.map_err(ApiError::internal)?;
    {
        let mut settle = state.settlements.lock().unwrap();
        *settle.entry(item.author_id.clone()).or_insert(0.0) += author_share;
    }

    // 记录指标 + 失效缓存
    crate::monitor::inc_store_purchase();
    if let Some(cache) = state.cache.as_ref() {
        cache.del("store:list:all").await;
    }

    Ok(Json(json!({
        "message": "购买成功",
        "order_id": order_id,
        "item": item.name,
        "amount": item.price,
        "author_share": author_share,
        "provider": payment_result.provider,
    })))
}

/// 下载资产包（需授权）
async fn download_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    // 校验授权
    if !repo.has_license(&auth.id, &id).await {
        return Err(ApiError::Forbidden("未购买该资产".to_string()));
    }
    let item = repo.find_store_item(&id).await.ok_or(ApiError::NotFound)?;

    // 优先从对象存储读取资产包内容
    let pack: Value = if let Some(storage) = state.storage.as_ref() {
        let key = format!("packs/{}", item.id);
        match storage.get(&key).await {
            Ok(data) => serde_json::from_slice(&data).unwrap_or(item.pack_data.clone()),
            Err(_) => item.pack_data.clone(),
        }
    } else {
        item.pack_data.clone()
    };

    Ok(Json(json!({
        "item_id": item.id,
        "name": item.name,
        "pack": pack,
    })))
}

/// 管理：审核通过
async fn approve_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let repo = get_repo(&state)?;
    repo.update_store_status(&id, StoreStatus::Approved)
        .await
        .map_err(ApiError::internal)?;
    if let Some(cache) = state.cache.as_ref() {
        cache.del("store:list:all").await;
    }
    Ok(Json(json!({ "message": "已上架" })))
}

/// 管理：审核驳回
async fn reject_item(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let repo = get_repo(&state)?;
    repo.update_store_status(&id, StoreStatus::Rejected)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "message": "已驳回" })))
}

/// 管理：待审核列表
async fn pending_items(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let repo = get_repo(&state)?;
    let list = repo.pending_items().await;
    Ok(Json(json!({ "count": list.len(), "items": list })))
}

/// 管理：作者分成结算总览
async fn settlements(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    // 先克隆数据释放锁，再异步查询
    let settlements: Vec<(String, f64)> = {
        let settle = state.settlements.lock().unwrap();
        settle.iter().map(|(k, v)| (k.clone(), *v)).collect()
    };
    let repo = get_repo(&state)?;
    let mut list: Vec<Value> = Vec::new();
    for (uid, amount) in settlements {
        let name = repo
            .find_user(&uid)
            .await
            .map(|u| u.nickname)
            .unwrap_or_else(|| "未知".to_string());
        list.push(json!({ "author_id": uid, "author_name": name, "amount": amount }));
    }
    Ok(Json(json!({ "count": list.len(), "settlements": list })))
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
