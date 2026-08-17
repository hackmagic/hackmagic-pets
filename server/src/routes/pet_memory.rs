//! 宠物云记忆/云同步：跨设备保持宠物状态与记忆一致。
//!
//! - pet profile：宠物名/模型/皮肤/状态/配置
//! - pet memory：长期记忆（事实/情绪/事件）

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

/// 获取宠物档案
async fn get_profile(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    let profiles = state.pet_profiles.lock().unwrap();
    match profiles.get(&auth.id) {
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
    let mut profiles = state.pet_profiles.lock().unwrap();
    let mut profile = req;
    profile.user_id = auth.id.clone();
    profile.updated_at = Utc::now().timestamp();
    profiles.insert(auth.id.clone(), profile.clone());
    Ok(Json(json!({ "message": "已保存", "profile": profile })))
}

/// 列出宠物记忆
async fn list_memories(
    State(state): State<AppState>,
    auth: AuthUser,
) -> ApiResult<Json<Value>> {
    let memories = state.pet_memories.lock().unwrap();
    let list = memories.get(&auth.id).cloned().unwrap_or_default();
    Ok(Json(json!({ "count": list.len(), "memories": list })))
}

/// 保存一条宠物记忆
async fn save_memory(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<PetMemory>,
) -> ApiResult<Json<Value>> {
    let mut memories = state.pet_memories.lock().unwrap();
    let list = memories.entry(auth.id.clone()).or_default();
    let mut memory = req;
    memory.id = Uuid::new_v4().to_string();
    memory.user_id = auth.id.clone();
    memory.created_at = Utc::now().timestamp();
    list.push(memory.clone());
    // 限制最多 200 条
    if list.len() > 200 {
        list.drain(0..list.len() - 200);
    }
    Ok(Json(json!({ "message": "已记录", "memory": memory })))
}

/// 同步宠物状态（增量覆盖）
async fn sync_state(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(req): Json<Value>,
) -> ApiResult<Json<Value>> {
    let mut profiles = state.pet_profiles.lock().unwrap();
    let profile = profiles.entry(auth.id.clone()).or_insert(PetProfile {
        user_id: auth.id.clone(),
        pet_name: "我的宠物".to_string(),
        model_id: String::new(),
        skin_id: String::new(),
        state: json!({}),
        config: json!({}),
        updated_at: 0,
    });
    profile.state = req;
    profile.updated_at = Utc::now().timestamp();
    Ok(Json(json!({ "message": "同步成功", "updated_at": profile.updated_at })))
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
    let pet_name = if req.pet_name.is_empty() {
        let profiles = state.pet_profiles.lock().unwrap();
        profiles
            .get(&auth.id)
            .map(|p| p.pet_name.clone())
            .unwrap_or_else(|| "我的宠物".to_string())
    } else {
        req.pet_name
    };

    // 收集全部记忆 + 档案，打包为遗产
    let memories = state.pet_memories.lock().unwrap();
    let mem_list: Vec<&PetMemory> = memories.get(&auth.id).map(|v| v.iter().collect()).unwrap_or_default();
    let profiles = state.pet_profiles.lock().unwrap();
    let profile = profiles.get(&auth.id).cloned();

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

    let mut store = state.pet_memories.lock().unwrap();
    let list = store.entry(auth.id.clone()).or_default();

    let mut imported = 0;
    if let Some(arr) = memories.and_then(|v| v.as_array()) {
        for m in arr {
            let content = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let mtype = m.get("type").and_then(|v| v.as_str()).unwrap_or("event");
            let importance = m.get("importance").and_then(|v| v.as_f64()).unwrap_or(0.5);
            list.push(PetMemory {
                id: Uuid::new_v4().to_string(),
                user_id: auth.id.clone(),
                memory_type: mtype.to_string(),
                content: content.to_string(),
                importance,
                created_at: Utc::now().timestamp(),
            });
            imported += 1;
        }
    }
    Ok(Json(json!({ "message": "遗产导入成功", "imported": imported })))
}
