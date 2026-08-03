//! 管理后台接口（需管理员权限）

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/stats", get(stats))
        .route("/api/admin/users", get(list_users))
        .route("/api/admin/assets", get(list_all_assets))
}

/// 数据看板统计
async fn stats(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let users = state.users.lock().unwrap().len();
    let assets = state.assets.lock().unwrap().len();
    let orders = state.orders.lock().unwrap().len();
    let licenses = state.licenses.lock().unwrap().len();
    Ok(Json(json!({
        "users": users,
        "assets": assets,
        "orders": orders,
        "licenses": licenses,
    })))
}

/// 用户列表
async fn list_users(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let users = state.users.lock().unwrap();
    let list: Vec<_> = users
        .values()
        .map(|u| json!({
            "id": u.id,
            "email": u.email,
            "nickname": u.nickname,
            "role": if u.role == crate::models::UserRole::Admin { "admin" } else { "user" },
            "created_at": u.created_at,
        }))
        .collect();
    Ok(Json(json!({ "count": list.len(), "users": list })))
}

/// 全部资源列表（含未审核）
async fn list_all_assets(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let assets = state.assets.lock().unwrap();
    let list: Vec<_> = assets.values().collect();
    Ok(Json(json!({ "count": list.len(), "assets": list })))
}

// 兼容保留错误类型引用
#[allow(dead_code)]
fn _unused(e: ApiError) -> ApiError {
    e
}
