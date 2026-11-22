//! 收藏系统：收藏/取消收藏商店商品、我的收藏列表。
//!
//! # 数据来源
//!
//! - 收藏关系（user_id -> 商品 id 集合）目前存在进程内 `AppState::favorites`，
//!   服务重启后丢失；这是已知限制，后续应落库（`repo.rs` 由其他任务维护，本次未改）。
//! - 商品详情从**仓储层**（`crate::repo::Repo::find_store_item`）读取。
//!   `AppState::store_items` 这个 HashMap 自初始化后没有任何写入点，
//!   早期实现从它查询导致「我的收藏」恒为空，这里已修正为以 repo 为准。

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::ApiResult;
use crate::middleware::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/store/:id/favorite", post(toggle_favorite))
        .route("/api/store/favorites", get(my_favorites))
}

/// 收藏/取消收藏（切换）
async fn toggle_favorite(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let mut favorites = state.favorites.lock().unwrap();
    let set = favorites.entry(auth.id.clone()).or_default();
    if set.contains(&id) {
        set.remove(&id);
        Ok(Json(json!({ "message": "已取消收藏", "favorited": false })))
    } else {
        set.insert(id);
        Ok(Json(json!({ "message": "已收藏", "favorited": true })))
    }
}

/// 我的收藏列表
async fn my_favorites(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    // 先取出收藏 id 列表（不持有锁跨 await）
    let mut ids: Vec<String> = {
        let favorites = state.favorites.lock().unwrap();
        favorites
            .get(&auth.id)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default()
    };
    // 稳定顺序，避免 HashSet 迭代顺序导致响应抖动
    ids.sort();

    // 商品详情以仓储层为准；`state.store_items` 全仓无写入点，仅作降级兜底。
    // 公开视图必须脱敏：不返回 `pack_data`，且未上架商品对非作者/非管理员不可见。
    let auth_ref = Some(&auth);
    let mut items: Vec<Value> = Vec::with_capacity(ids.len());
    for id in &ids {
        let candidate = match state.repo.as_ref() {
            Some(repo) => repo.find_store_item(id).await,
            None => None,
        };
        let item = match candidate {
            Some(item) => Some(item),
            None => state.store_items.lock().unwrap().get(id).cloned(),
        };
        if let Some(item) = item {
            if crate::routes::store::is_visible(&item, auth_ref) {
                items.push(crate::routes::store::public_item(&item));
            }
        }
    }

    Ok(Json(json!({ "count": items.len(), "items": items })))
}
