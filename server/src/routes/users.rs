//! 用户信息接口

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;

use crate::error::ApiResult;
use crate::middleware::AuthUser;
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

/// 获取当前登录用户
async fn me(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<MeResponse>> {
    let user = state
        .users
        .lock()
        .unwrap()
        .get(&auth.id)
        .cloned()
        .ok_or(crate::error::ApiError::NotFound)?;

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
