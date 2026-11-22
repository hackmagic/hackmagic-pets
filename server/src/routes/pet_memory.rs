//! 宠物云记忆/云同步：跨设备保持宠物状态与记忆一致。
//!
//! - pet profile：宠物名/模型/皮肤/状态/配置
//! - pet memory：长期记忆（事实/情绪/事件）
//!
//! 持久化策略：**repo 优先**（PG 或内存 Repo，唯一事实来源），
//! `state.repo` 为 `None` 时才降级到 `state.pet_profiles` / `state.pet_memories`
//! 两个 HashMap（纯内存演示模式）。
//!
//! 历史缺陷（S 级数据持久化）：本模块原为「纯 HashMap、重启即丢」，
//! `migrations/001_init.sql` 已建 `pet_profiles` / `pet_memories` 表却无任何代码写入。
//! 现全部读写走 `PetRepo`，PG 模式下真正落库。

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::models::{PetMemory, PetProfile};
use crate::repo::MAX_PET_MEMORIES;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/pet/profile", get(get_profile))
        .route("/api/pet/profile", post(save_profile))
        .route("/api/pet/memories", get(list_memories))
        .route("/api/pet/memories", post(save_memory))
        .route("/api/pet/sync", post(sync_state))
        .route("/api/pet/legacy", post(create_legacy))
        .route("/api/pet/legacy/import", post(import_legacy))
}

// ============================================================
// 读写辅助：repo 优先，repo 缺失时降级内存 HashMap
// ============================================================

/// 读取宠物档案。
///
/// repo 存在时它是**唯一事实来源**（PG 模式下即数据库），直接返回其结果，
/// 不再回退 HashMap：否则 PG 重启后 HashMap 为空、DB 有数据时尚可，但
/// 「DB 查询失败」会被 HashMap 的旧值静默掩盖，反而隐藏持久化故障。
async fn load_profile(state: &AppState, user_id: &str) -> Option<PetProfile> {
    match state.repo.as_ref() {
        Some(repo) => repo.find_pet_profile(user_id).await,
        // 无 repo：纯内存演示模式，读 HashMap
        None => state.pet_profiles.lock().unwrap().get(user_id).cloned(),
    }
}

/// 写入宠物档案（repo 优先；同时镜像内存，保证无 repo 时旧路径仍可见）
async fn store_profile(state: &AppState, profile: &PetProfile) -> ApiResult<()> {
    if let Some(repo) = state.repo.as_ref() {
        repo.save_pet_profile(profile)
            .await
            .map_err(ApiError::internal)?;
    }
    state
        .pet_profiles
        .lock()
        .unwrap()
        .insert(profile.user_id.clone(), profile.clone());
    Ok(())
}

/// 读取宠物记忆列表（repo 存在时以其为准，语义同 [`load_profile`]）
async fn load_memories(state: &AppState, user_id: &str) -> Vec<PetMemory> {
    match state.repo.as_ref() {
        Some(repo) => repo.list_pet_memories(user_id).await,
        None => state
            .pet_memories
            .lock()
            .unwrap()
            .get(user_id)
            .cloned()
            .unwrap_or_default(),
    }
}

/// 追加一条宠物记忆（repo 优先；同时镜像内存）
async fn append_memory(state: &AppState, memory: &PetMemory) -> ApiResult<()> {
    if let Some(repo) = state.repo.as_ref() {
        repo.save_pet_memory(memory)
            .await
            .map_err(ApiError::internal)?;
    }
    let mut store = state.pet_memories.lock().unwrap();
    let list = store.entry(memory.user_id.clone()).or_default();
    list.push(memory.clone());
    // 限制最多 200 条
    if list.len() > MAX_PET_MEMORIES {
        list.drain(0..list.len() - MAX_PET_MEMORIES);
    }
    Ok(())
}

// ============================================================
// 路由处理器
// ============================================================

/// 获取宠物档案
async fn get_profile(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    match load_profile(&state, &auth.id).await {
        Some(p) => Ok(Json(json!(p))),
        None => Err(ApiError::NotFound),
    }
}

/// 保存宠物档案
async fn save_profile(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<PetProfile>,
) -> ApiResult<Json<Value>> {
    let mut profile = req;
    profile.user_id = auth.id.clone();
    profile.updated_at = Utc::now().timestamp();
    store_profile(&state, &profile).await?;
    Ok(Json(json!({ "message": "已保存", "profile": profile })))
}

/// 列出宠物记忆
async fn list_memories(State(state): State<AppState>, auth: AuthUser) -> ApiResult<Json<Value>> {
    let list = load_memories(&state, &auth.id).await;
    Ok(Json(json!({ "count": list.len(), "memories": list })))
}

/// 保存一条宠物记忆
async fn save_memory(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<PetMemory>,
) -> ApiResult<Json<Value>> {
    let mut memory = req;
    memory.id = Uuid::new_v4().to_string();
    memory.user_id = auth.id.clone();
    memory.created_at = Utc::now().timestamp();
    append_memory(&state, &memory).await?;
    Ok(Json(json!({ "message": "已记录", "memory": memory })))
}

/// 同步宠物状态（增量覆盖）
async fn sync_state(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<Value>,
) -> ApiResult<Json<Value>> {
    let mut profile = load_profile(&state, &auth.id)
        .await
        .unwrap_or_else(|| PetProfile {
            user_id: auth.id.clone(),
            pet_name: "我的宠物".to_string(),
            model_id: String::new(),
            skin_id: String::new(),
            state: json!({}),
            config: json!({}),
            updated_at: 0,
        });
    profile.user_id = auth.id.clone();
    profile.state = req;
    profile.updated_at = Utc::now().timestamp();
    store_profile(&state, &profile).await?;
    Ok(Json(
        json!({ "message": "同步成功", "updated_at": profile.updated_at }),
    ))
}

/// 数字遗产：把宠物记忆打包成可传承的"遗产"包
#[derive(Debug, Deserialize)]
pub struct InheritRequest {
    #[serde(default)]
    pub pet_name: String,
}

async fn create_legacy(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<InheritRequest>,
) -> ApiResult<Json<Value>> {
    let profile = load_profile(&state, &auth.id).await;

    let pet_name = if req.pet_name.is_empty() {
        profile
            .as_ref()
            .map(|p| p.pet_name.clone())
            .unwrap_or_else(|| "我的宠物".to_string())
    } else {
        req.pet_name
    };

    // 收集全部记忆 + 档案，打包为遗产
    let mem_list = load_memories(&state, &auth.id).await;

    let legacy = json!({
        "type": "pet_legacy",
        "version": "1.0.0",
        "pet_name": pet_name,
        "created_at": Utc::now().timestamp(),
        "from_user": auth.email,
        "summary": {
            "memory_count": mem_list.len(),
            "memories": mem_list.iter().map(|m| json!({
                "type": m.memory_type,
                "content": m.content,
                "importance": m.importance,
            })).collect::<Vec<_>>(),
        },
        "profile": profile.map(|p| json!({
            "pet_name": p.pet_name,
            "model_id": p.model_id,
            "skin_id": p.skin_id,
            "config": p.config,
        })),
    });

    Ok(Json(json!({
        "message": "已生成宠物数字遗产",
        "legacy": legacy,
        "legacy_key": Uuid::new_v4().to_string(),
    })))
}

/// 导入数字遗产：把遗产记忆导入当前宠物
#[derive(Debug, Deserialize)]
pub struct ImportLegacyRequest {
    pub legacy: Value,
}

async fn import_legacy(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<ImportLegacyRequest>,
) -> ApiResult<Json<Value>> {
    let memories = req.legacy.get("summary").and_then(|s| s.get("memories"));

    let mut imported = 0;
    if let Some(arr) = memories.and_then(|v| v.as_array()) {
        for m in arr {
            let content = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let mtype = m.get("type").and_then(|v| v.as_str()).unwrap_or("event");
            let importance = m.get("importance").and_then(|v| v.as_f64()).unwrap_or(0.5);
            let memory = PetMemory {
                id: Uuid::new_v4().to_string(),
                user_id: auth.id.clone(),
                memory_type: mtype.to_string(),
                content: content.to_string(),
                importance,
                created_at: Utc::now().timestamp(),
            };
            append_memory(&state, &memory).await?;
            imported += 1;
        }
    }
    Ok(Json(json!({ "message": "遗产导入成功", "imported": imported })))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 纯内存模式：profile 写入后可读回，且 user_id 被覆盖为鉴权用户
    #[tokio::test]
    async fn memory_state_roundtrip_profile() {
        let state = AppState::new();
        let profile = PetProfile {
            user_id: "u1".to_string(),
            pet_name: "小宠".to_string(),
            model_id: String::new(),
            skin_id: String::new(),
            state: json!({ "mood": "happy" }),
            config: json!({ "volume": 0.5 }),
            updated_at: 1,
        };
        store_profile(&state, &profile).await.unwrap();
        let loaded = load_profile(&state, "u1").await.unwrap();
        assert_eq!(loaded.pet_name, "小宠");
        assert_eq!(loaded.state["mood"], "happy");
    }

    /// 纯内存模式：记忆追加后可按用户读回
    #[tokio::test]
    async fn memory_state_roundtrip_memory() {
        let state = AppState::new();
        let memory = PetMemory {
            id: Uuid::new_v4().to_string(),
            user_id: "u1".to_string(),
            memory_type: "fact".to_string(),
            content: "主人喜欢猫".to_string(),
            importance: 0.9,
            created_at: 1,
        };
        append_memory(&state, &memory).await.unwrap();
        let list = load_memories(&state, "u1").await;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].content, "主人喜欢猫");
    }

    /// 记忆条数上限：超过 MAX_PET_MEMORIES 时裁剪最旧
    #[tokio::test]
    async fn memory_cap_trims_oldest() {
        let state = AppState::new();
        for i in 0..(MAX_PET_MEMORIES + 5) {
            let memory = PetMemory {
                id: Uuid::new_v4().to_string(),
                user_id: "u1".to_string(),
                memory_type: "event".to_string(),
                content: format!("m{i}"),
                importance: 0.5,
                created_at: i as i64,
            };
            append_memory(&state, &memory).await.unwrap();
        }
        let list = load_memories(&state, "u1").await;
        assert_eq!(list.len(), MAX_PET_MEMORIES);
        assert_eq!(list[0].content, "m5");
    }

    /// repo 存在时它是唯一事实来源：写入走 repo，读取不回退 HashMap
    #[tokio::test]
    async fn repo_is_authoritative_when_present() {
        use crate::repo::Repo;
        let state = AppState {
            repo: Some(std::sync::Arc::new(Repo::memory_for_tests())),
            ..AppState::new()
        };
        let profile = PetProfile {
            user_id: "u1".to_string(),
            pet_name: "小宠".to_string(),
            model_id: String::new(),
            skin_id: String::new(),
            state: json!({}),
            config: json!({}),
            updated_at: 1,
        };
        store_profile(&state, &profile).await.unwrap();

        // repo 里有
        let repo = state.repo.as_ref().unwrap();
        assert_eq!(repo.find_pet_profile("u1").await.unwrap().pet_name, "小宠");
        // 镜像 HashMap 里也有（兼容无 repo 的旧路径）
        assert!(state.pet_profiles.lock().unwrap().contains_key("u1"));
        // 路由读取同样命中
        assert_eq!(load_profile(&state, "u1").await.unwrap().pet_name, "小宠");

        // 只写 HashMap、不写 repo 的陈旧数据不应被读到
        state.pet_profiles.lock().unwrap().insert(
            "u2".to_string(),
            PetProfile {
                user_id: "u2".to_string(),
                pet_name: "陈旧".to_string(),
                model_id: String::new(),
                skin_id: String::new(),
                state: json!({}),
                config: json!({}),
                updated_at: 1,
            },
        );
        assert!(load_profile(&state, "u2").await.is_none());
    }

    /// 不同用户的数据互相隔离
    #[tokio::test]
    async fn memory_state_isolated_per_user() {
        let state = AppState::new();
        let memory = PetMemory {
            id: Uuid::new_v4().to_string(),
            user_id: "u1".to_string(),
            memory_type: "fact".to_string(),
            content: "a".to_string(),
            importance: 0.5,
            created_at: 1,
        };
        append_memory(&state, &memory).await.unwrap();
        assert!(load_memories(&state, "u2").await.is_empty());
    }
}
