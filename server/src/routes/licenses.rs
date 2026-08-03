//! 授权系统：校验用户是否拥有某资源

use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/licenses/check/:asset_id", get(check_license))
}

/// 校验当前用户是否拥有指定资源
async fn check_license(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(asset_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let licenses = state.licenses.lock().unwrap();
    let now = chrono::Utc::now().timestamp();

    let owned = licenses
        .values()
        .find(|l| l.user_id == auth.id && l.asset_id == asset_id)
        .map(|l| {
            l.expires_at.is_none_or(|exp| exp > now)
        })
        .unwrap_or(false);

    Ok(Json(json!({
        "asset_id": asset_id,
        "owned": owned,
        "user_id": auth.id,
    })))
}

// 内部辅助：用于其他地方判断授权
#[allow(dead_code)]
pub fn user_owns(state: &AppState, user_id: &str, asset_id: &str) -> Result<bool, ApiError> {
    let licenses = state.licenses.lock().unwrap();
    let now = chrono::Utc::now().timestamp();
    Ok(licenses
        .values()
        .any(|l| l.user_id == user_id && l.asset_id == asset_id && l.expires_at.is_none_or(|exp| exp > now)))
}
