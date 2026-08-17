//! 文件上传：把资源文件（模型/皮肤/音频/资产包）上传到对象存储（S3/本地降级）。

use axum::extract::{Multipart, State};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/upload", post(upload_file))
}

/// 支持的上传类型 → 存储目录前缀
const ALLOWED_TYPES: &[(&str, &str)] = &[
    ("model", "models"),   // .glb/.gltf
    ("skin", "skins"),     // .png/.jpg
    ("audio", "audio"),    // .mp3/.wav/.ogg
    ("action", "actions"), // .json
    ("pack", "packs"),     // .json（资产包）
];

/// 上传文件
async fn upload_file(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> ApiResult<Json<Value>> {
    // 读取字段：type（用途）+ 文件
    let mut usage = String::new();
    let mut filename = String::new();
    let mut data: Vec<u8> = Vec::new();
    let mut content_type = String::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("读取上传内容失败".to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "type" {
            usage = field.text().await.unwrap_or_default();
        } else {
            filename = field.file_name().unwrap_or("file").to_string();
            content_type = field.content_type().unwrap_or("application/octet-stream").to_string();
            data = field
                .bytes()
                .await
                .map(|b| b.to_vec())
                .map_err(|_| ApiError::BadRequest("读取文件失败".to_string()))?;
        }
    }

    if data.is_empty() {
        return Err(ApiError::BadRequest("文件内容为空".to_string()));
    }

    // 校验用途
    let prefix = ALLOWED_TYPES
        .iter()
        .find(|(t, _)| t == &usage.as_str())
        .map(|(_, p)| p)
        .ok_or_else(|| ApiError::BadRequest("不支持的上传类型".to_string()))?;

    // 生成存储 key（防路径穿越：清洗文件名）
    let clean_name = filename
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '_' })
        .collect::<String>();
    let uid = &auth.id;
    let uuid_part = Uuid::new_v4().simple().to_string();
    let key = format!("{prefix}/{uid}/{uuid_part}/{clean_name}");

    // 写入对象存储（S3 或本地降级）
    let storage = state.storage.clone().ok_or(ApiError::BadRequest("存储未就绪".to_string()))?;
    let saved_key = storage
        .put(&key, &data, &content_type)
        .await
        .map_err(|_| ApiError::BadRequest("存储写入失败".to_string()))?;

    let url = storage.public_url(&saved_key);

    Ok(Json(json!({
        "message": "上传成功",
        "key": saved_key,
        "url": url,
        "size": data.len(),
        "usage": usage,
        "uploaded_by": auth.id,
    })))
}
