//! 资源系统：模型/动作/音乐/皮肤 列表与详情

use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::ApiResult;
use crate::models::Asset;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/assets", get(list_assets))
        .route("/api/assets/:id", get(get_asset))
}

/// 资源列表（支持按类型过滤 ?type=model）
async fn list_assets(
    State(state): State<AppState>,
    axum::extract::Query(params): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let filter_type = params.get("type").map(|s| s.to_lowercase());
    let assets = state.assets.lock().unwrap();

    let list: Vec<&Asset> = assets
        .values()
        .filter(|a| {
            a.approved && (filter_type.is_none() || type_name(a.asset_type) == filter_type.as_deref().unwrap_or(""))
        })
        .collect();

    Ok(Json(json!({
        "count": list.len(),
        "assets": list,
    })))
}

/// 获取单个资源详情
async fn get_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Asset>> {
    let assets = state.assets.lock().unwrap();
    let asset = assets
        .get(&id)
        .cloned()
        .ok_or(crate::error::ApiError::NotFound)?;
    Ok(Json(asset))
}

fn type_name(t: crate::models::AssetType) -> &'static str {
    use crate::models::AssetType::*;
    match t {
        Model => "model",
        Action => "action",
        Music => "music",
        Skin => "skin",
    }
}
