use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

/// 统一 API 错误
#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("资源未找到")]
    NotFound,
    #[error("参数错误: {0}")]
    BadRequest(String),
    #[error("未认证")]
    Unauthorized,
    #[error("禁止访问: {0}")]
    Forbidden(String),
    #[error("资源冲突: {0}")]
    Conflict(String),
    /// 依赖服务（AI 微服务等）不可用或降级；`reason` 为机器可读原因，供客户端本地化提示
    #[error("服务不可用: {message}")]
    ServiceUnavailable { message: String, reason: String },
    #[error("内部错误: {0}")]
    Internal(String),
}

pub type ApiResult<T> = Result<T, ApiError>;

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // 服务不可用：额外带机器可读 reason，客户端据此本地化提示
        if let ApiError::ServiceUnavailable { message, reason } = &self {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": message, "code": 503, "reason": reason })),
            )
                .into_response();
        }
        let (status, msg) = match &self {
            ApiError::NotFound => (StatusCode::NOT_FOUND, self.to_string()),
            ApiError::BadRequest(m) => (StatusCode::BAD_REQUEST, m.clone()),
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, "未认证或凭证失效".to_string()),
            ApiError::Forbidden(m) => (StatusCode::FORBIDDEN, m.clone()),
            ApiError::Conflict(m) => (StatusCode::CONFLICT, m.clone()),
            // 已在函数开头提前返回（此处仅为满足穷尽匹配）
            ApiError::ServiceUnavailable { message, .. } => {
                (StatusCode::SERVICE_UNAVAILABLE, message.clone())
            }
            ApiError::Internal(m) => (StatusCode::INTERNAL_SERVER_ERROR, m.clone()),
        };
        (status, Json(json!({ "error": msg, "code": status.as_u16() }))).into_response()
    }
}

/// 简单错误转换：从 anyhow/string 构造
impl From<String> for ApiError {
    fn from(s: String) -> Self {
        ApiError::Internal(s)
    }
}

impl ApiError {
    /// 从 anyhow 错误构造内部错误
    pub fn internal<E: std::fmt::Display>(e: E) -> Self {
        ApiError::Internal(e.to_string())
    }
}
