//! 收藏系统：收藏/取消收藏商店商品、我的收藏列表。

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
    let ids: Vec<String> = {
        let favorites = state.favorites.lock().unwrap();
        favorites
            .get(&auth.id)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default()
    };

    // 从内存商店表查询商品
    let items: Vec<Value> = {
        let store = state.store_items.lock().unwrap();
        ids.iter()
            .filter_map(|id| store.get(id).cloned())
            .map(|item| json!(item))
            .collect()
    };

    Ok(Json(json!({ "count": items.len(), "items": items })))
}
