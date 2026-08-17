//! 商店评论/评分系统：发表评论、查询评论、平均评分。

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::Review;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/store/:id/reviews", get(list_reviews))
        .route("/api/store/:id/review", post(create_review))
        .route("/api/store/:id/rating", get(rating_summary))
}

/// 发表评论请求
#[derive(Debug, Deserialize)]
pub struct ReviewRequest {
    pub rating: u8, // 1-5
    #[serde(default)]
    pub content: String,
}

/// 发表评论（需已购买）
async fn create_review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(req): Json<ReviewRequest>,
) -> ApiResult<Json<Value>> {
    // 校验评分范围
    if !(1..=5).contains(&req.rating) {
        return Err(ApiError::BadRequest("评分必须在 1-5 之间".to_string()));
    }

    // 校验已购买（有授权）—— 通过 Repository 检查（与购买同源）
    let repo = crate::routes::store::get_repo(&state)?;
    if !repo.has_license(&auth.id, &id).await {
        return Err(ApiError::Forbidden("购买后才能评价".to_string()));
    }

    let user_name = {
        let users = state.users.lock().unwrap();
        users
            .get(&auth.id)
            .map(|u| u.nickname.clone())
            .unwrap_or_else(|| "匿名用户".to_string())
    };

    let review = Review {
        id: Uuid::new_v4().to_string(),
        asset_id: id.clone(),
        user_id: auth.id.clone(),
        user_name,
        rating: req.rating,
        content: req.content,
        created_at: Utc::now().timestamp(),
    };

    {
        let mut reviews = state.reviews.lock().unwrap();
        let list = reviews.entry(id.clone()).or_default();
        // 同一用户只能评价一次（更新已有）
        if let Some(existing) = list.iter_mut().find(|r| r.user_id == auth.id) {
            existing.rating = review.rating;
            existing.content = review.content.clone();
            existing.created_at = Utc::now().timestamp();
            return Ok(Json(json!({ "message": "已更新评价", "review": existing })));
        }
        list.push(review.clone());
    }

    Ok(Json(json!({ "message": "评价成功", "review": review })))
}

/// 查询商品评论
async fn list_reviews(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let reviews = state.reviews.lock().unwrap();
    let list: Vec<&Review> = reviews
        .get(&id)
        .map(|v| v.iter().collect())
        .unwrap_or_default();
    Ok(Json(json!({ "count": list.len(), "reviews": list })))
}

/// 平均评分汇总
async fn rating_summary(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let reviews = state.reviews.lock().unwrap();
    let list: Vec<&Review> = reviews
        .get(&id)
        .map(|v| v.iter().collect())
        .unwrap_or_default();
    if list.is_empty() {
        return Ok(Json(json!({ "average": 0, "count": 0 })));
    }
    let sum: u32 = list.iter().map(|r| r.rating as u32).sum();
    let average = sum as f64 / list.len() as f64;
    Ok(Json(json!({
        "average": (average * 10.0).round() / 10.0,
        "count": list.len(),
    })))
}
