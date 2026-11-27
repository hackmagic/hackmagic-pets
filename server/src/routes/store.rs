//! 商店系统：创作者发布资产包、审核、购买、下载、特装分成结算
//! 数据访问统一走 Repository（PG 或内存降级）。
//!
//! 付费内容保护：列表/详情/收藏等**公开**接口不返回 `pack_data`（资产包本体），
//! 只有通过 `GET /api/store/:id/download` 且持有授权时才能取到内容；
//! 未审核/被驳回/已下架的条目仅作者本人与管理员可见。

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

/// 解析发布者昵称：repo 优先，未命中回退内存镜像。
///
/// 抽成纯函数是为了能直接单测「两边取值的优先级」与「都查不到时的拒绝语义」，
/// 不必起 HTTP 服务。`publish_item` 与 `login` 共用同一套数据源策略，
/// 避免出现「登录能过、发布 401」的不一致。
fn resolve_author_name(
    repo_nickname: Option<String>,
    memory_nickname: Option<String>,
) -> ApiResult<String> {
    repo_nickname
        .or(memory_nickname)
        .ok_or(ApiError::Unauthorized)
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
    // 作者昵称来源与 login 保持同一策略：优先 repo，未命中回退内存镜像。
    //
    // 历史缺陷：这里原本只查 repo，查不到直接 401。而 login 会回退内存 HashMap，
    // 于是「内存里有、repo 没有」的账号会出现「登录成功但发布 401」的诡异现象
    // （历史上由 PG 建表缺失导致，CI e2e 因此长期红）。鉴权失败不应该表现为
    // 数据源不一致，故补齐回退；两处都查不到才判定为未认证。
    let repo_nickname = repo.find_user(&auth.id).await.map(|u| u.nickname);
    let memory_nickname = state
        .users
        .lock()
        .unwrap()
        .get(&auth.id)
        .map(|u| u.nickname.clone());
    let author_name = resolve_author_name(repo_nickname, memory_nickname)?;

    let asset_type = parse_type(req.asset_type.as_deref().unwrap_or("pack"))?;
    let item = StoreItem {
        id: Uuid::new_v4().to_string(),
        name: req.name,
        asset_type,
        author_id: auth.id.clone(),
        author_name,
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
///
/// 公开接口：不返回 `pack_data`（付费内容本体）。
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
    let items: Vec<Value> = repo
        .approved_items(filter_type.as_deref())
        .await
        .iter()
        .map(public_item)
        .collect();

    let body = json!({ "count": items.len(), "items": items });
    if let Some(cache) = state.cache.as_ref() {
        let _ = cache
            .set(&cache_key, &body.to_string(), Some(std::time::Duration::from_secs(60)))
            .await;
    }
    Ok(Json(body))
}

/// 公开视图：剥离 `pack_data`（付费内容），保留展示/定价所需字段。
pub(crate) fn public_item(item: &StoreItem) -> Value {
    json!({
        "id": item.id,
        "name": item.name,
        "asset_type": item.asset_type,
        "author_id": item.author_id,
        "author_name": item.author_name,
        "price": item.price,
        "description": item.description,
        "share_ratio": item.share_ratio,
        "status": item.status,
        "sales": item.sales,
        "revenue": item.revenue,
        "created_at": item.created_at,
    })
}

/// 我的发布（含 pack_data：作者看自己的内容）
async fn my_items(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    let mine = StoreRepo::by_author(repo, &auth.id).await;
    Ok(Json(json!({ "count": mine.len(), "items": mine })))
}

/// 详情
///
/// - 已上架：任何人可见，但**不含** `pack_data`
/// - 未上架（待审核/驳回/下架）：仅作者本人与管理员可见
async fn item_detail(
    State(state): State<AppState>,
    auth: Option<AuthUser>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let repo = get_repo(&state)?;
    let item = repo.find_store_item(&id).await.ok_or(ApiError::NotFound)?;

    let viewer = auth.as_ref();
    if !is_visible(&item, viewer) {
        // 不泄露「存在但未上架」的信息
        return Err(ApiError::NotFound);
    }

    let mut body = public_item(&item);
    if can_view_full(&item, viewer) {
        // 作者/管理员可见完整内容，便于预览与审核
        body["pack_data"] = item.pack_data.clone();
    }
    Ok(Json(body))
}

/// 是否有权查看完整内容（`pack_data`）：作者本人或管理员。
fn can_view_full(item: &StoreItem, auth: Option<&AuthUser>) -> bool {
    auth.map(|a| a.is_admin() || a.id == item.author_id)
        .unwrap_or(false)
}

/// 对当前访问者是否可见：已上架对所有人可见，其余仅作者/管理员可见。
pub(crate) fn is_visible(item: &StoreItem, auth: Option<&AuthUser>) -> bool {
    item.status == StoreStatus::Approved || can_view_full(item, auth)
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
    // 价格以库存为准，忽略任何客户端传参
    let amount = item.price;

    // 调用支付服务（模拟渠道立即成功）
    let payment_result = {
        let payment = state
            .payment
            .clone()
            .unwrap_or_else(|| std::sync::Arc::new(crate::payment::PaymentService::from_env()));
        payment
            .create_payment(&crate::payment::PaymentRequest {
                order_no: Uuid::new_v4().to_string(),
                amount,
                subject: item.name.clone(),
                currency: "CNY".to_string(),
            })
            .await
    };

    // 未支付：区分「渠道未实现 / 生产未配置渠道」（服务端侧问题，503）与
    // 「用户未完成支付」（400），避免把占位渠道的失败误报成用户行为。
    if !payment_result.paid {
        if let Some(reason) = payment_result.reason.as_deref() {
            if reason == crate::payment::REASON_CHANNEL_NOT_IMPLEMENTED
                || reason == crate::payment::REASON_PAYMENT_UNCONFIGURED
            {
                return Err(ApiError::ServiceUnavailable {
                    message: format!(
                        "支付渠道 {} 不可用，无法完成下单",
                        payment_result.provider
                    ),
                    reason: reason.to_string(),
                });
            }
        }
        return Err(ApiError::BadRequest("支付未完成".to_string()));
    }

    // 创建订单：item 用「购买资源 {id}」格式，与订单授权/退款逻辑保持一致
    let order_id = Uuid::new_v4().to_string();
    let order = Order {
        id: order_id.clone(),
        user_id: auth.id.clone(),
        item: format!("购买资源 {}", item.id),
        amount,
        status: OrderStatus::Paid,
        created_at: now,
    };
    repo.create_order(&order).await.map_err(ApiError::internal)?;
    {
        let mut orders = state.orders.lock().unwrap();
        orders.insert(order.id.clone(), order.clone());
    }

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

#[cfg(test)]
mod tests {
    use super::*;

    fn item(status: StoreStatus, author_id: &str) -> StoreItem {
        StoreItem {
            id: "item-1".to_string(),
            name: "付费资产包".to_string(),
            asset_type: AssetType::Model,
            author_id: author_id.to_string(),
            author_name: "作者".to_string(),
            price: 9.9,
            description: "描述".to_string(),
            pack_data: json!({"manifest": {"secret": "paid-content"}}),
            share_ratio: 0.7,
            status,
            sales: 0,
            revenue: 0.0,
            created_at: 0,
        }
    }

    fn user(id: &str, role: &str) -> AuthUser {
        AuthUser {
            id: id.to_string(),
            email: format!("{id}@example.com"),
            role: role.to_string(),
        }
    }

    #[test]
    fn public_item_never_exposes_pack_data() {
        let view = public_item(&item(StoreStatus::Approved, "author-1"));
        assert!(view.get("pack_data").is_none(), "公开视图不得包含资产包内容");
        assert_eq!(view["id"], json!("item-1"));
        assert_eq!(view["price"], json!(9.9));
    }

    #[test]
    fn pack_data_visible_only_to_author_and_admin() {
        let pending = item(StoreStatus::Pending, "author-1");
        assert!(!can_view_full(&pending, None));
        assert!(!can_view_full(&pending, Some(&user("stranger", "user"))));
        assert!(can_view_full(&pending, Some(&user("author-1", "user"))));
        assert!(can_view_full(&pending, Some(&user("admin-9", "admin"))));
    }

    #[test]
    fn pending_items_hidden_from_non_owners() {
        let pending = item(StoreStatus::Pending, "author-1");
        assert!(!is_visible(&pending, None));
        assert!(!is_visible(&pending, Some(&user("stranger", "user"))));
        assert!(is_visible(&pending, Some(&user("author-1", "user"))));
        assert!(is_visible(&pending, Some(&user("admin-9", "admin"))));

        let approved = item(StoreStatus::Approved, "author-1");
        assert!(is_visible(&approved, None));
    }

    /// 回归：repo 命中时优先用 repo 的昵称。
    #[test]
    fn author_name_prefers_repo() {
        let got = resolve_author_name(Some("repo名字".into()), Some("内存名字".into())).unwrap();
        assert_eq!(got, "repo名字");
    }

    /// 回归：repo 没有、内存有 → 回退内存而不是 401。
    ///
    /// 这是 CI e2e 长期红的直接原因：PG 建表缺失导致 repo 里查不到刚注册的
    /// 用户，而 login 读内存能过，publish 只读 repo 就 401。
    #[test]
    fn author_name_falls_back_to_memory() {
        let got = resolve_author_name(None, Some("内存名字".into())).unwrap();
        assert_eq!(got, "内存名字");
    }

    /// 两边都查不到才是真的未认证。
    #[test]
    fn author_name_rejects_when_both_sources_miss() {
        let err = resolve_author_name(None, None).unwrap_err();
        assert!(matches!(err, ApiError::Unauthorized));
    }
}
