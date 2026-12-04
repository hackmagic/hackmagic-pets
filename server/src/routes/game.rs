//! 宠物游戏进度与战绩（PRD §6.2 / L4）。
//!
//! 设计要点：
//!
//! 1. **只存汇总**：一局一条记录（胜负/得分/时长/模式），不存逐帧事件，
//!    否则跨端同步的体积会随游玩时长线性膨胀（PRD §6.2 明确约束）。
//! 2. **进度与战绩一次写入**：`POST /records` 同时写战绩并 UPSERT 进度，
//!    避免「战绩写成功、进度没更新」的半成功状态。
//! 3. **最高分只增不减**：仓储层用 `GREATEST(旧值, 新值)` 合并，
//!    多端离线游玩后回传不会把最高分改小。
//! 4. **本地可玩、登录才同步**：未登录时客户端只写本地缓存，
//!    不把游戏变成「必须注册才能玩」。
//!
//! 鉴权：全部走 `AuthUser`，`user_id` 一律以 token 为准，请求体里的
//! `user_id` 会被覆盖——防止越权写他人进度。

use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::GameRecord;
use crate::repo::{DEFAULT_GAME_RECORD_LIMIT, MAX_GAME_RECORDS};
use crate::state::AppState;

/// 单局时长上限（秒）。24 小时的局基本只能是伪造数据，拒绝而非截断。
const MAX_DURATION_SECONDS: i64 = 86_400;
/// 单局得分上限，防止伪造超大分数污染最高分。
const MAX_SCORE: i64 = 1_000_000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/pet/games/progress", get(list_progress))
        .route("/api/pet/games/records", get(list_records))
        .route("/api/pet/games/records", post(save_record))
}

/// 取仓储层；纯 `AppState::new()` 演示状态没有 repo 时返回 503。
///
/// 走 503 而不是静默降级到进程内 HashMap：游戏进度是**跨端数据**，
/// 静默内存化会让用户以为已同步、换设备却什么都没有。
fn repo(state: &AppState) -> ApiResult<&crate::repo::Repo> {
    state.repo.as_deref().ok_or(ApiError::ServiceUnavailable {
        message: "游戏数据存储未启用".to_string(),
        reason: "game_store_unavailable".to_string(),
    })
}

/// 读取全部进度
async fn list_progress(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    let list = repo(&state)?.list_game_progress(&auth.id).await;
    Ok(Json(json!({ "count": list.len(), "progress": list })))
}

#[derive(Debug, Deserialize)]
struct RecordsQuery {
    limit: Option<usize>,
}

/// 读取最近战绩
async fn list_records(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<RecordsQuery>,
) -> ApiResult<Json<Value>> {
    // 夹紧上限：默认 20，最多 MAX_GAME_RECORDS，0 视为默认
    let limit = q
        .limit
        .filter(|n| *n > 0)
        .unwrap_or(DEFAULT_GAME_RECORD_LIMIT)
        .min(MAX_GAME_RECORDS);
    let records = repo(&state)?.list_game_records(&auth.id, limit).await;
    Ok(Json(json!({ "count": records.len(), "records": records })))
}

/// 写入一局战绩并累加进度
async fn save_record(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<GameRecord>,
) -> ApiResult<Json<Value>> {
    let mut record = req;
    // 身份与元数据一律由服务端决定，不信任请求体
    record.id = Uuid::new_v4().to_string();
    record.user_id = auth.id.clone();
    record.created_at = Utc::now().timestamp();
    validate(&record)?;

    let progress = repo(&state)?
        .save_game_record(&record)
        .await
        .map_err(ApiError::internal)?;

    Ok(Json(json!({
        "message": "已记录",
        "record": record,
        "progress": progress,
    })))
}

/// 入参校验。UGC/客户端数据一律视为不可信。
fn validate(record: &GameRecord) -> ApiResult<()> {
    if record.game_id.trim().is_empty() {
        return Err(ApiError::BadRequest("game_id 不能为空".to_string()));
    }
    if record.game_id.len() > 64 || record.level_id.len() > 64 {
        return Err(ApiError::BadRequest("game_id / level_id 过长".to_string()));
    }
    if !record
        .game_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::BadRequest("game_id 含非法字符".to_string()));
    }
    if record.mode != "player" && record.mode != "auto" {
        return Err(ApiError::BadRequest("mode 只能是 player 或 auto".to_string()));
    }
    if record.outcome != "won" && record.outcome != "lost" {
        return Err(ApiError::BadRequest("outcome 只能是 won 或 lost".to_string()));
    }
    if !(0..=MAX_SCORE).contains(&record.score) {
        return Err(ApiError::BadRequest("score 超出允许范围".to_string()));
    }
    if !(0..=MAX_DURATION_SECONDS).contains(&record.duration_seconds) {
        return Err(ApiError::BadRequest("duration_seconds 超出允许范围".to_string()));
    }
    Ok(())
}

/// 供测试直接构造合法记录，避免每个用例重复填字段
#[cfg(test)]
fn sample_record(game_id: &str, level_id: &str, outcome: &str, score: i64) -> GameRecord {
    GameRecord {
        id: String::new(),
        user_id: String::new(),
        game_id: game_id.to_string(),
        level_id: level_id.to_string(),
        mode: "player".to_string(),
        outcome: outcome.to_string(),
        score,
        duration_seconds: 30,
        created_at: 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::Repo;
    use std::sync::Arc;

    fn state_with_repo() -> AppState {
        AppState {
            repo: Some(Arc::new(Repo::memory_for_tests())),
            ..AppState::new()
        }
    }

    fn auth(id: &str) -> AuthUser {
        AuthUser {
            id: id.to_string(),
            email: format!("{id}@test.local"),
            role: "user".to_string(),
        }
    }

    /// 一局写入后：战绩可读回、进度 plays=1、最高分即本局得分
    #[tokio::test]
    async fn save_record_updates_progress() {
        let state = state_with_repo();
        let Json(v) = save_record(
            State(state.clone()),
            auth("u1"),
            Json(sample_record("collect", "collect-01", "won", 90)),
        )
        .await
        .unwrap();

        assert_eq!(v["progress"]["best_score"], 90);
        assert_eq!(v["progress"]["plays"], 1);
        assert_eq!(v["progress"]["total_seconds"], 30);
        assert_eq!(v["progress"]["cleared"], true);

        let Json(list) = list_records(State(state.clone()), auth("u1"), Query(RecordsQuery { limit: None }))
            .await
            .unwrap();
        assert_eq!(list["count"], 1);
        assert_eq!(list["records"][0]["score"], 90);
    }

    /// 最高分只增不减：低分回传不会覆盖历史最高分
    #[tokio::test]
    async fn best_score_never_decreases() {
        let state = state_with_repo();
        for (score, outcome) in [(90, "won"), (20, "lost"), (60, "lost")] {
            let _ = save_record(
                State(state.clone()),
                auth("u1"),
                Json(sample_record("collect", "collect-01", outcome, score)),
            )
            .await
            .unwrap();
        }
        let Json(v) = list_progress(State(state), auth("u1")).await.unwrap();
        assert_eq!(v["progress"][0]["best_score"], 90);
        assert_eq!(v["progress"][0]["plays"], 3);
        assert_eq!(v["progress"][0]["total_seconds"], 90);
        assert_eq!(v["progress"][0]["cleared"], true);
    }

    /// 越权防护：请求体里的 user_id 被 token 覆盖
    #[tokio::test]
    async fn user_id_is_taken_from_token() {
        let state = state_with_repo();
        let mut record = sample_record("collect", "collect-01", "won", 10);
        record.user_id = "attacker".to_string();
        let Json(v) = save_record(State(state.clone()), auth("victim"), Json(record))
            .await
            .unwrap();
        assert_eq!(v["record"]["user_id"], "victim");

        let Json(list) = list_progress(State(state), auth("attacker")).await.unwrap();
        assert_eq!(list["count"], 0);
    }

    /// 非法入参被拒绝，且不会落库
    #[tokio::test]
    async fn invalid_record_is_rejected() {
        let state = state_with_repo();

        let mut bad_mode = sample_record("collect", "collect-01", "won", 10);
        bad_mode.mode = "robot".to_string();
        assert!(save_record(State(state.clone()), auth("u1"), Json(bad_mode)).await.is_err());

        let mut bad_score = sample_record("collect", "collect-01", "won", -1);
        bad_score.score = -1;
        assert!(save_record(State(state.clone()), auth("u1"), Json(bad_score)).await.is_err());

        let mut long_duration = sample_record("collect", "collect-01", "won", 10);
        long_duration.duration_seconds = MAX_DURATION_SECONDS + 1;
        assert!(save_record(State(state.clone()), auth("u1"), Json(long_duration)).await.is_err());

        let bad_id = sample_record("collect; drop table", "c1", "won", 10);
        assert!(save_record(State(state), auth("u1"), Json(bad_id)).await.is_err());
    }

    /// 不同玩法/关卡各自独立计数
    #[tokio::test]
    async fn progress_is_per_game_and_level() {
        let state = state_with_repo();
        for (game, level) in [("collect", "collect-01"), ("catch", "catch-01"), ("collect", "collect-02")] {
            let _ = save_record(
                State(state.clone()),
                auth("u1"),
                Json(sample_record(game, level, "won", 50)),
            )
            .await
            .unwrap();
        }
        let Json(v) = list_progress(State(state.clone()), auth("u1")).await.unwrap();
        assert_eq!(v["count"], 3);

        let Json(catch) = list_records(
            State(state),
            auth("u1"),
            Query(RecordsQuery { limit: Some(1) }),
        )
        .await
        .unwrap();
        assert_eq!(catch["count"], 1, "limit 生效");
    }

    /// 未启用仓储时明确报 503，不静默丢数据
    #[tokio::test]
    async fn missing_repo_returns_unavailable() {
        let state = AppState::new();
        let err = list_progress(State(state), auth("u1")).await.unwrap_err();
        assert!(matches!(err, ApiError::ServiceUnavailable { .. }));
    }
}
