//! 用户信息接口。
//!
//! 读取策略：**repo 优先**（唯一事实来源），repo 未命中时降级读内存 HashMap。
//! 历史缺陷：本接口只读 `state.users` HashMap，而 PG 模式下 `auth.rs` 只写 repo，
//! 导致注册成功后 `/api/users/me` 必 404。现改为 repo 优先，并保留 HashMap 降级。

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::User;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/users/me", get(me))
}

#[derive(Debug, Serialize)]
pub struct MeResponse {
    pub id: String,
    pub email: String,
    pub nickname: String,
    pub role: String,
}

/// 取用户：repo 优先，未命中回退内存 HashMap
async fn load_user(state: &AppState, user_id: &str) -> Option<User> {
    if let Some(repo) = state.repo.as_ref() {
        if let Some(user) = repo.find_user(user_id).await {
            return Some(user);
        }
    }
    state.users.lock().unwrap().get(user_id).cloned()
}

/// 获取当前登录用户
async fn me(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<MeResponse>> {
    let user = load_user(&state, &auth.id)
        .await
        .ok_or(ApiError::NotFound)?;

    Ok(Json(MeResponse {
        id: user.id,
        email: user.email,
        nickname: user.nickname,
        role: if user.role == crate::models::UserRole::Admin {
            "admin".to_string()
        } else {
            "user".to_string()
        },
    }))
}
