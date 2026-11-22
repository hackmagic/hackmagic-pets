//! 授权系统：校验用户是否拥有某资源。
//!
//! ## 事实来源（修复要点）
//!
//! `Repo` 是授权的唯一事实来源——与 `store.rs` 购买时写 `repo.create_license()`、
//! 下载时校验 `repo.has_license()` 保持一致。`state.licenses` 内存 HashMap 仅作为
//! **无 repo 时的降级**读取路径保留。
//!
//! 修复背景：此前 `/api/licenses/check/:asset_id` 只读内存 HashMap，而购买写的是 repo
//! → 购买后 check 返回 `owned:false`，与 `/download` 的结论相反（付费绕过/客诉）。
//! 本文件原有端点只有 `check` 一个，已统一；未新增端点以避免与 api-reference 文档脱节。

use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::ApiResult;
use crate::middleware::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/licenses/check/:asset_id", get(check_license))
}

/// 授权是否仍在有效期内（None = 永久）
fn license_valid(expires_at: Option<i64>, now: i64) -> bool {
    expires_at.is_none_or(|exp| exp > now)
}

/// 统一的授权判定。
///
/// - 有 repo：以 repo 为准（`repo.has_license`），与购买/下载链路同源；
/// - 内存模式（repo 为 MemoryRepo，即未接 PG 的降级）：repo 未命中时再查内存
///   HashMap，兼容尚未迁移到 repo 的订阅类授权（`orders.rs` 的 VIP/月卡/按量计费）。
///   该回退只存在于内存模式，不会让 PG 部署出现「两套真相」。
/// - 无 repo：纯 HashMap 降级。
async fn owns_asset(state: &AppState, user_id: &str, asset_id: &str) -> bool {
    let memory_owns = || {
        let now = chrono::Utc::now().timestamp();
        let licenses = state.licenses.lock().unwrap();
        licenses.values().any(|l| {
            l.user_id == user_id && l.asset_id == asset_id && license_valid(l.expires_at, now)
        })
    };

    match state.repo.as_ref() {
        Some(repo) => {
            if repo.has_license(user_id, asset_id).await {
                true
            } else if !repo.is_pg() {
                memory_owns()
            } else {
                false
            }
        }
        None => memory_owns(),
    }
}

/// 校验当前用户是否拥有指定资源
async fn check_license(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(asset_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let owned = owns_asset(&state, &auth.id, &asset_id).await;
    Ok(Json(json!({
        "asset_id": asset_id,
        "owned": owned,
        "user_id": auth.id,
    })))
}

/// 内部辅助：用于其他地方判断授权（与 check 端点同源，避免结论分叉）
#[allow(dead_code)]
pub async fn user_owns(state: &AppState, user_id: &str, asset_id: &str) -> bool {
    owns_asset(state, user_id, asset_id).await
}

#[cfg(test)]
mod tests {
    use super::license_valid;

    #[test]
    fn permanent_license_always_valid() {
        assert!(license_valid(None, 1_700_000_000));
    }

    #[test]
    fn expired_license_invalid() {
        let now = 1_700_000_000;
        assert!(!license_valid(Some(now), now));
        assert!(!license_valid(Some(now - 1), now));
        assert!(license_valid(Some(now + 1), now));
    }
}
