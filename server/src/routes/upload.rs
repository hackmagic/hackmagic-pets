//! 文件上传：把资源文件（模型/皮肤/音频/资产包）上传到对象存储（S3/本地降级）。
//!
//! 安全约定：
//! - 只有持有合法 token 的用户可上传（`auth.id` 必须是 UUID，杜绝路径注入）；
//! - 按用途限制扩展名与体积，避免「上传任意可执行文件 / 超大文件打满磁盘」；
//! - 文件名只保留安全字符，存储 key 由服务端拼接。

use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

/// 单次请求体硬上限（所有用途共用的天花板）
pub const MAX_UPLOAD_BYTES: usize = 50 * 1024 * 1024;

/// 文件名最大长度（清洗后）
const MAX_FILENAME_LEN: usize = 128;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/upload", post(upload_file))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
}

/// 上传规则：目录前缀 / 允许的扩展名 / 单文件体积上限
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UploadRule {
    pub prefix: &'static str,
    pub extensions: &'static [&'static str],
    pub max_bytes: usize,
}

const MB: usize = 1024 * 1024;

/// 用途 → 上传规则
pub fn upload_rule(usage: &str) -> Option<UploadRule> {
    let rule = match usage {
        "model" => UploadRule {
            prefix: "models", // .glb/.gltf
            extensions: &["glb", "gltf"],
            max_bytes: 50 * MB,
        },
        "skin" => UploadRule {
            prefix: "skins", // 图片
            extensions: &["png", "jpg", "jpeg", "webp"],
            max_bytes: 10 * MB,
        },
        "audio" => UploadRule {
            prefix: "audio", // 音频
            extensions: &["mp3", "wav", "ogg", "m4a"],
            max_bytes: 30 * MB,
        },
        "action" => UploadRule {
            prefix: "actions", // 动作数据
            extensions: &["json"],
            max_bytes: 5 * MB,
        },
        "pack" => UploadRule {
            prefix: "packs", // 资产包
            extensions: &["json"],
            max_bytes: 10 * MB,
        },
        _ => return None,
    };
    Some(rule)
}

/// 清洗文件名：只保留 ASCII 字母数字与 `._-`，并折叠连续下划线。
pub fn sanitize_filename(filename: &str) -> String {
    // 只取最后一段，避免外部传入的目录部分
    let base = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(filename)
        .trim();
    let clean: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let clean = clean.trim_matches('.').to_string();
    clean.chars().take(MAX_FILENAME_LEN).collect()
}

/// 校验扩展名与体积（纯函数，便于单测）
pub fn validate_upload(rule: &UploadRule, clean_name: &str, len: usize) -> Result<(), String> {
    if clean_name.is_empty() || !clean_name.contains('.') {
        return Err("文件名缺少扩展名".to_string());
    }
    let lower = clean_name.to_lowercase();
    let ext_ok = rule
        .extensions
        .iter()
        .any(|ext| lower.ends_with(&format!(".{ext}")));
    if !ext_ok {
        return Err(format!(
            "不支持的文件类型，仅允许 {}",
            rule.extensions.join("/")
        ));
    }
    if len == 0 {
        return Err("文件内容为空".to_string());
    }
    if len > rule.max_bytes {
        return Err(format!(
            "文件超出大小限制（最大 {} MB）",
            rule.max_bytes / MB
        ));
    }
    Ok(())
}

/// 上传文件
async fn upload_file(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> ApiResult<Json<Value>> {
    // 用户 id 必须是 UUID：它会进入存储路径，绝不允许 `..`/盘符等注入
    if Uuid::parse_str(&auth.id).is_err() {
        return Err(ApiError::Unauthorized);
    }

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
            content_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            data = field
                .bytes()
                .await
                .map(|b| b.to_vec())
                .map_err(|_| ApiError::BadRequest("读取文件失败".to_string()))?;
        }
    }

    // 校验用途
    let rule = upload_rule(usage.as_str())
        .ok_or_else(|| ApiError::BadRequest("不支持的上传类型".to_string()))?;

    // 生成存储 key（清洗文件名 + 扩展名/体积白名单）
    let clean_name = sanitize_filename(&filename);
    validate_upload(&rule, &clean_name, data.len()).map_err(ApiError::BadRequest)?;

    let prefix = rule.prefix;
    let uid = &auth.id;
    let uuid_part = Uuid::new_v4().simple().to_string();
    let key = format!("{prefix}/{uid}/{uuid_part}/{clean_name}");

    // 写入对象存储（S3 或本地降级）
    let storage = state
        .storage
        .clone()
        .ok_or(ApiError::BadRequest("存储未就绪".to_string()))?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_cover_known_usages_and_reject_unknown() {
        for usage in ["model", "skin", "audio", "action", "pack"] {
            assert!(upload_rule(usage).is_some(), "{usage} 应有上传规则");
        }
        assert!(upload_rule("").is_none());
        assert!(upload_rule("exe").is_none());
    }

    #[test]
    fn sanitize_filename_strips_directories_and_unsafe_chars() {
        assert_eq!(sanitize_filename("../../etc/passwd"), "passwd");
        assert_eq!(sanitize_filename("C:\\tmp\\evil.glb"), "evil.glb");
        assert_eq!(sanitize_filename("我的 模型.glb"), "_____.glb");
        assert_eq!(sanitize_filename("a/b\\c.glb"), "c.glb");
    }

    #[test]
    fn validate_upload_enforces_extension_whitelist() {
        let model = upload_rule("model").unwrap();
        assert!(validate_upload(&model, "cat.glb", 10).is_ok());
        assert!(validate_upload(&model, "cat.GLTF", 10).is_ok());
        assert!(validate_upload(&model, "cat.exe", 10).is_err());
        assert!(validate_upload(&model, "cat", 10).is_err());
        assert!(validate_upload(&model, "cat.glb", 0).is_err());

        let skin = upload_rule("skin").unwrap();
        assert!(validate_upload(&skin, "skin.png", 10).is_ok());
        assert!(validate_upload(&skin, "model.glb", 10).is_err());
    }

    #[test]
    fn validate_upload_enforces_size_limit() {
        let pack = upload_rule("pack").unwrap();
        assert!(validate_upload(&pack, "pack.json", pack.max_bytes).is_ok());
        assert!(validate_upload(&pack, "pack.json", pack.max_bytes + 1).is_err());
        assert!(pack.max_bytes <= MAX_UPLOAD_BYTES);
    }

    #[test]
    fn uuid_check_rejects_path_like_user_ids() {
        assert!(Uuid::parse_str("6f1c4a1e-0f0e-4a5e-9a2e-1c2b3a4d5e6f").is_ok());
        assert!(Uuid::parse_str("../../admin").is_err());
        assert!(Uuid::parse_str("C:\\tmp").is_err());
    }
}
