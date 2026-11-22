//! 异步任务 Worker：消费消息队列中的任务并处理。
//!
//! 当前处理 `ai.generate` 任务：
//! 1. 更新任务状态为 running
//! 2. 调用 AI 服务（/studio/generate）或降级为本地规则生成
//! 3. 更新任务状态为 success/failed
//!
//! 无 NATS 时由内存队列驱动（同样异步）。

use std::sync::Arc;

use chrono::Utc;
use serde_json::{json, Value};

use crate::messaging::TaskConsumer;
use crate::state::AppState;

/// 启动任务消费循环
pub fn spawn(state: Arc<AppState>, mut consumer: TaskConsumer) {
    tokio::spawn(async move {
        tracing::info!("task worker started");
        while let Some((subject, payload)) = consumer.recv().await {
            match subject.as_str() {
                "ai.generate" => handle_ai_generate(&state, &payload).await,
                other => tracing::warn!("unknown task subject: {other}"),
            }
        }
    });
}

/// 处理 AI 生成任务
async fn handle_ai_generate(state: &Arc<AppState>, payload: &str) {
    let parsed: Value = serde_json::from_str(payload).unwrap_or(Value::Null);
    let task_id = parsed.get("task_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let description = parsed
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    if task_id.is_empty() {
        return;
    }

    // 标记 running
    update_task(state, &task_id, "running", None, None);

    // 调用 AI 服务生成资产包
    let result = call_ai_service(state, &description).await;

    match result {
        Ok(pack) => {
            update_task(
                state,
                &task_id,
                "success",
                Some(json!({
                    "pack_id": pack.get("pack_id").cloned().unwrap_or(Value::Null),
                    "assets": pack.get("manifest").cloned().unwrap_or(Value::Null),
                })),
                None,
            );
            crate::monitor::inc_ai_generate();
        }
        Err(e) => {
            update_task(state, &task_id, "failed", None, Some(e));
        }
    }
}

/// 更新任务状态
fn update_task(state: &Arc<AppState>, task_id: &str, status: &str, result: Option<Value>, error: Option<String>) {
    let mut tasks = state.tasks.lock().unwrap();
    if let Some(t) = tasks.get_mut(task_id) {
        t.status = status.to_string();
        t.result = result;
        t.error = error;
        t.updated_at = Utc::now().timestamp();
    }
}

/// 调用 AI 服务生成资产包；失败时本地降级生成占位结果
async fn call_ai_service(state: &Arc<AppState>, description: &str) -> Result<Value, String> {
    // AI 服务地址（可用环境变量 AI_SERVICE_URL 覆盖）
    let ai_base = crate::ai_client::service_url();
    let url = format!("{}/studio/generate", ai_base);

    let body = json!({ "description": description });
    let client = reqwest::Client::new();
    let mut request = client
        .post(&url)
        .json(&body)
        .timeout(std::time::Duration::from_secs(30));
    if let Some(token) = crate::ai_client::internal_token() {
        request = request.header(crate::ai_client::INTERNAL_TOKEN_HEADER, token);
    }
    match request.send().await {
        Ok(resp) if resp.status().is_success() => {
            resp.json::<Value>()
                .await
                .map_err(|e| format!("AI 服务响应解析失败: {e}"))
        }
        Ok(resp) => Err(format!("AI 服务错误: HTTP {}", resp.status())),
        Err(e) => {
            // AI 服务不可用：本地降级生成占位包
            tracing::warn!("AI service unavailable, local fallback: {e}");
            let _ = state;
            Ok(json!({
                "pack_id": format!("pack_local_{}", chrono::Utc::now().timestamp()),
                "manifest": {
                    "name": description,
                    "assets": {
                        "model": {},
                        "skins": [],
                        "actions": [],
                        "audio": [],
                        "interact": {"triggers": [], "commands": []}
                    }
                }
            }))
        }
    }
}
