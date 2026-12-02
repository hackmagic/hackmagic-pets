//! 管理后台接口（需管理员权限）

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::UserRole;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/stats", get(stats))
        .route("/api/admin/users", get(list_users))
        .route("/api/admin/assets", get(list_all_assets))
}

/// 数据看板统计。
///
/// 统一从 Repository 读取：PG 模式读真实表，内存模式读仓储内存实例。
/// 不再直接读 `AppState` 的镜像 HashMap（双写并非所有路径都覆盖，且 PG 模式下会恒 0）。
async fn stats(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let s = match state.repo.as_ref() {
        Some(repo) => repo.stats().await,
        None => crate::repo::RepoStats {
            users: state.users.lock().unwrap().len(),
            assets: state.assets.lock().unwrap().len(),
            orders: state.orders.lock().unwrap().len(),
            licenses: state.licenses.lock().unwrap().len(),
        },
    };
    Ok(Json(json!({
        "users": s.users,
        "assets": s.assets,
        "orders": s.orders,
        "licenses": s.licenses,
    })))
}

/// 用户列表（repo 优先，未初始化仓储时降级内存镜像）
async fn list_users(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let users = match state.repo.as_ref() {
        Some(repo) => repo.list_users().await,
        None => {
            let map = state.users.lock().unwrap();
            map.values().cloned().collect()
        }
    };
    let list: Vec<_> = users
        .iter()
        .map(|u| {
            json!({
                "id": u.id,
                "email": u.email,
                "nickname": u.nickname,
                "role": if u.role == UserRole::Admin { "admin" } else { "user" },
                "created_at": u.created_at,
            })
        })
        .collect();
    Ok(Json(json!({ "count": list.len(), "users": list })))
}

/// 全部资源列表（含未审核）
async fn list_all_assets(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    auth.require_admin()?;
    let assets = match state.repo.as_ref() {
        Some(repo) => repo.list_assets().await,
        None => {
            let map = state.assets.lock().unwrap();
            map.values().cloned().collect()
        }
    };
    Ok(Json(json!({ "count": assets.len(), "assets": assets })))
}

// 兼容保留错误类型引用
#[allow(dead_code)]
fn _unused(e: ApiError) -> ApiError {
    e
}
