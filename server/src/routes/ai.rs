//! AI 能力代理：把需要鉴权/服务端密钥的 AI 能力转发给 AI 微服务。
//!
//! 当前承载语音识别（ASR）闭环：
//! 客户端本地 VAD 静音切分 → `POST /api/ai/voice-parse`（JWT）
//! → AI 服务 `POST /ai/parse/voice` → 线上 ASR（Whisper / SenseVoice 等）→ 文本回传客户端。
//!
//! 降级约定（客户端据此本地化提示，不会 500 崩溃）：
//! - `reason = "ai_service_down"`：AI 服务未启动/网络不通/返回非 2xx
//! - `reason = "asr_unavailable"`：AI 服务在线但未配置 `AI_API_KEY` 或调用失败
//! - `reason = "asr_empty"`：ASR 正常但未识别到文本

use std::time::Duration;

use axum::extract::Multipart;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::error::{ApiError, ApiResult};
use crate::middleware::AuthUser;
use crate::state::AppState;

/// 单次语音片段大小上限（10 MB，远超 VAD 单句上限 12s 的音频体积）
const MAX_AUDIO_BYTES: usize = 10 * 1024 * 1024;

/// 调用 AI 服务超时
const AI_TIMEOUT_SECS: u64 = 30;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/ai/voice-parse", post(voice_parse))
}

/// multipart 中的一个部件
struct Part<'a> {
    name: &'a str,
    filename: Option<&'a str>,
    content_type: Option<&'a str>,
    data: &'a [u8],
}

/// 构造 multipart/form-data 请求体。
///
/// 手工构造（而非启用 reqwest `multipart` 特性）以保持依赖不变，同时便于单元测试。
fn build_multipart_body(boundary: &str, parts: &[Part<'_>]) -> Vec<u8> {
    let mut body: Vec<u8> = Vec::new();
    for p in parts {
        let mut head = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"",
            p.name
        );
        if let Some(f) = p.filename {
            head.push_str(&format!("; filename=\"{f}\""));
        }
        head.push_str("\r\n");
        if let Some(ct) = p.content_type {
            head.push_str(&format!("Content-Type: {ct}\r\n"));
        }
        head.push_str("\r\n");
        body.extend_from_slice(head.as_bytes());
        body.extend_from_slice(p.data);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

/// 清洗上传文件名：阻断 multipart 头注入（CRLF / 引号）与路径穿越
fn sanitize_audio_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    if cleaned.trim_matches('.').is_empty() {
        "voice.webm".to_string()
    } else {
        cleaned
    }
}

/// 清洗 Content-Type：仅保留合法 MIME 字符，阻断头部注入
fn sanitize_content_type(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '+' | '-' | '.' | ';' | '='))
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "application/octet-stream".to_string()
    } else {
        cleaned.to_ascii_lowercase()
    }
}

/// 校验上传音频：空内容 / 超限 / 不支持的类型
fn validate_audio_upload(content_type: &str, size: usize) -> Result<(), ApiError> {
    if size == 0 {
        return Err(ApiError::BadRequest("音频内容为空".to_string()));
    }
    if size > MAX_AUDIO_BYTES {
        return Err(ApiError::BadRequest(
            "音频片段过大（上限 10MB），请缩短后重试".to_string(),
        ));
    }
    let ct = sanitize_content_type(content_type);
    // audio/* 为主；MediaRecorder 在部分内核下对纯音频仍给 video/webm
    let allowed =
        ct.starts_with("audio/") || ct == "application/octet-stream" || ct == "video/webm";
    if !allowed {
        return Err(ApiError::BadRequest(
            "不支持的音频类型（需 audio/*）".to_string(),
        ));
    }
    Ok(())
}

/// ASR 降级失败信息
#[derive(Debug)]
struct AsrFailure {
    message: String,
    reason: &'static str,
}

/// 解析 AI 服务响应：仅 `status=ok` 且文本非空视为成功
fn extract_asr_text(payload: &Value) -> Result<String, AsrFailure> {
    let status = payload.get("status").and_then(Value::as_str).unwrap_or("");
    if status == "ok" {
        let text = payload
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !text.is_empty() {
            return Ok(text);
        }
        return Err(AsrFailure {
            message: "未识别到语音内容，请靠近麦克风重试".to_string(),
            reason: "asr_empty",
        });
    }
    if status == "empty" {
        return Err(AsrFailure {
            message: "未识别到语音内容，请靠近麦克风重试".to_string(),
            reason: "asr_empty",
        });
    }

    let detail = payload
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let message = match detail {
        "asr_provider_unconfigured" => "服务端语音识别不可用（未配置 AI_API_KEY）".to_string(),
        "asr_provider_error" => "服务端语音识别调用失败，请稍后重试".to_string(),
        other => format!("服务端语音识别不可用（{other}）"),
    };
    Err(AsrFailure {
        message,
        reason: "asr_unavailable",
    })
}

/// 转发音频到 AI 服务做识别
async fn forward_asr(
    filename: &str,
    content_type: &str,
    data: &[u8],
    language: &str,
) -> ApiResult<String> {
    let ai_base = crate::ai_client::service_url();
    let url = format!("{}/ai/parse/voice", ai_base);

    let safe_name = sanitize_audio_filename(filename);
    let safe_ct = sanitize_content_type(content_type);
    let boundary = format!("----hackmagicpets{}", uuid::Uuid::new_v4().simple());
    let parts = [
        Part {
            name: "audio",
            filename: Some(safe_name.as_str()),
            content_type: Some(safe_ct.as_str()),
            data,
        },
        Part {
            name: "language",
            filename: None,
            content_type: None,
            data: language.as_bytes(),
        },
    ];
    let body = build_multipart_body(&boundary, &parts);

    let client = reqwest::Client::new();
    let mut request = client
        .post(&url)
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .timeout(Duration::from_secs(AI_TIMEOUT_SECS));
    if let Some(token) = crate::ai_client::internal_token() {
        request = request.header(crate::ai_client::INTERNAL_TOKEN_HEADER, token);
    }
    let resp = request
        .send()
        .await
        .map_err(|e| {
            tracing::warn!("ai service unreachable: {e}");
            ApiError::ServiceUnavailable {
                message: "AI 服务不可用（请确认 ai-service 已启动）".to_string(),
                reason: "ai_service_down".to_string(),
            }
        })?;

    let http_status = resp.status();
    let payload: Value = resp.json().await.unwrap_or(Value::Null);

    if !http_status.is_success() {
        return Err(ApiError::ServiceUnavailable {
            message: format!("AI 服务返回错误：HTTP {http_status}"),
            reason: "ai_service_down".to_string(),
        });
    }

    extract_asr_text(&payload).map_err(|f| ApiError::ServiceUnavailable {
        message: f.message,
        reason: f.reason.to_string(),
    })
}

/// 语音识别（ASR）：接收本地 VAD 切分后的音频片段，返回识别文本
async fn voice_parse(auth: AuthUser, mut multipart: Multipart) -> ApiResult<Json<Value>> {
    let mut filename = String::from("voice.webm");
    let mut content_type = String::from("application/octet-stream");
    let mut language = String::from("zh-CN");
    let mut data: Vec<u8> = Vec::new();

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| ApiError::BadRequest("读取上传内容失败".to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "language" => {
                let v = field.text().await.unwrap_or_default();
                if !v.trim().is_empty() {
                    language = v.trim().to_string();
                }
            }
            "audio" => {
                filename = field.file_name().unwrap_or("voice.webm").to_string();
                content_type = field
                    .content_type()
                    .unwrap_or("application/octet-stream")
                    .to_string();
                data = field
                    .bytes()
                    .await
                    .map(|b| b.to_vec())
                    .map_err(|_| ApiError::BadRequest("读取音频失败".to_string()))?;
            }
            _ => { /* 忽略未知字段 */ }
        }
    }

    validate_audio_upload(&content_type, data.len())?;

    let text = forward_asr(&filename, &content_type, &data, &language).await?;
    crate::monitor::inc_voice_asr();

    tracing::info!(
        user = %auth.id,
        chars = text.chars().count(),
        bytes = data.len(),
        "voice asr ok"
    );

    Ok(Json(json!({
        "message": "ok",
        "text": text,
        "language": language,
        "source": "online-asr",
        "status": "ok",
    })))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multipart_body_contains_boundary_disposition_and_payload() {
        let parts = [
            Part {
                name: "audio",
                filename: Some("voice.webm"),
                content_type: Some("audio/webm"),
                data: b"AUDIOBYTES",
            },
            Part {
                name: "language",
                filename: None,
                content_type: None,
                data: b"zh-CN",
            },
        ];
        let body = build_multipart_body("BOUNDARY", &parts);
        let s = String::from_utf8_lossy(&body);

        assert!(s.starts_with("--BOUNDARY\r\n"));
        assert!(s.contains(
            "Content-Disposition: form-data; name=\"audio\"; filename=\"voice.webm\"\r\n"
        ));
        assert!(s.contains("Content-Type: audio/webm\r\n"));
        assert!(s.contains("AUDIOBYTES"));
        assert!(s.contains("Content-Disposition: form-data; name=\"language\"\r\n"));
        assert!(s.contains("zh-CN"));
        assert!(s.ends_with("--BOUNDARY--\r\n"));
    }

    #[test]
    fn sanitize_filename_blocks_header_injection_and_traversal() {
        assert_eq!(
            sanitize_audio_filename("../../etc/passwd"),
            ".._.._etc_passwd"
        );
        let injected = sanitize_audio_filename("a.webm\"\r\nX-Evil: 1");
        assert!(!injected.contains('\r'));
        assert!(!injected.contains('\n'));
        assert!(!injected.contains('"'));
        assert_eq!(sanitize_audio_filename(""), "voice.webm");
        assert_eq!(sanitize_audio_filename("..."), "voice.webm");
        assert_eq!(sanitize_audio_filename("voice.wav"), "voice.wav");
    }

    #[test]
    fn sanitize_content_type_blocks_crlf() {
        assert_eq!(sanitize_content_type("AUDIO/WEBM"), "audio/webm");
        let evil = sanitize_content_type("audio/webm\r\nX-Inject: 1");
        assert!(!evil.contains('\r'));
        assert!(!evil.contains('\n'));
        assert!(!evil.contains(' '));
        assert_eq!(sanitize_content_type(""), "application/octet-stream");
    }

    #[test]
    fn validate_rejects_empty_oversize_and_wrong_type() {
        assert!(validate_audio_upload("audio/webm", 0).is_err());
        assert!(validate_audio_upload("audio/webm", MAX_AUDIO_BYTES + 1).is_err());
        assert!(validate_audio_upload("text/plain", 1024).is_err());
        assert!(validate_audio_upload("audio/webm", 1024).is_ok());
        assert!(validate_audio_upload("audio/ogg;codecs=opus", 1024).is_ok());
        assert!(validate_audio_upload("video/webm", 1024).is_ok());
        assert!(validate_audio_upload("", 1024).is_ok());
    }

    #[test]
    fn extract_asr_text_handles_ok_empty_and_unavailable() {
        let ok = json!({"status": "ok", "text": "  跳舞  "});
        assert_eq!(extract_asr_text(&ok).unwrap(), "跳舞");

        let blank = json!({"status": "ok", "text": "   "});
        assert_eq!(extract_asr_text(&blank).unwrap_err().reason, "asr_empty");

        let empty = json!({"status": "empty", "reason": "asr_empty_text"});
        assert_eq!(extract_asr_text(&empty).unwrap_err().reason, "asr_empty");

        let unconfigured = json!({"status": "unavailable", "reason": "asr_provider_unconfigured"});
        let f = extract_asr_text(&unconfigured).unwrap_err();
        assert_eq!(f.reason, "asr_unavailable");
        assert!(f.message.contains("AI_API_KEY"));

        let unknown = json!({"status": "unavailable"});
        assert_eq!(
            extract_asr_text(&unknown).unwrap_err().reason,
            "asr_unavailable"
        );
    }
}

