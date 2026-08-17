//! 异步任务系统：AI 生成任务异步化。
//! 提交任务 → NATS 发布 → Worker 消费处理 → 结果可查询。
//! 无 NATS 时降级为进程内任务队列（同样异步处理）。

use axum::extract::{Path, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::Task;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/tasks/ai-generate", post(submit_ai_generate))
        .route("/api/tasks/:id", get(get_task))
}

/// AI 生成任务请求
#[derive(Debug, Deserialize)]
pub struct AiGenerateRequest {
    pub description: String,
    #[serde(default)]
    pub price: f64,
}

/// 提交 AI 生成任务（异步）
async fn submit_ai_generate(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<AiGenerateRequest>,
) -> ApiResult<Json<Value>> {
    if req.description.trim().is_empty() {
        return Err(ApiError::BadRequest("描述不能为空".to_string()));
    }

    let now = Utc::now().timestamp();
    let task = Task {
        id: Uuid::new_v4().to_string(),
        user_id: auth.id.clone(),
        kind: "ai_generate".to_string(),
        payload: json!({ "description": req.description, "price": req.price }),
        status: "pending".to_string(),
        result: None,
        error: None,
        created_at: now,
        updated_at: now,
    };

    // 记录任务到内存（供查询）
    {
        let mut tasks = state.tasks.lock().unwrap();
        tasks.insert(task.id.clone(), task.clone());
    }

    // 发布到消息队列（NATS 或内存通道）
    let subject = "ai.generate";
    let payload = json!({
        "task_id": task.id,
        "user_id": auth.id,
        "description": req.description,
        "price": req.price,
    })
    .to_string();

    if let Some(pubr) = state.publisher.as_ref() {
        pubr.publish(subject, &payload).await;
    }

    Ok(Json(json!({
        "task_id": task.id,
        "status": task.status,
        "message": "任务已提交，异步处理中",
    })))
}

/// 查询任务状态
async fn get_task(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Task>> {
    let tasks = state.tasks.lock().unwrap();
    let task = tasks
        .get(&id)
        .cloned()
        .ok_or(ApiError::NotFound)?;
    if task.user_id != auth.id && !auth.is_admin() {
        return Err(ApiError::Forbidden("无权访问".to_string()));
    }
    Ok(Json(task))
}
