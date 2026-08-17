//! 限流中间件：基于缓存（Redis/内存）实现固定窗口 IP 限流。
//!
//! 使用方式：在 build_app 中 `.layer(RateLimitLayer::new(cache, 60, 100))`
//! 表示每 60 秒每 IP 最多 100 请求。

use std::sync::Arc;
use std::time::Duration;

use axum::extract::Request;
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::cache::Cache;

#[derive(Clone)]
pub struct RateLimitState {
    cache: Arc<dyn Cache>,
    window_secs: u64,
    max_requests: u64,
}

/// 构建限流状态（供中间件使用）
pub fn rate_limit_state(cache: Arc<dyn Cache>, window_secs: u64, max_requests: u64) -> RateLimitState {
    RateLimitState {
        cache,
        window_secs,
        max_requests,
    }
}

/// 限流中间件
pub async fn rate_limit_middleware(
    axum::extract::State(state): axum::extract::State<RateLimitState>,
    request: Request,
    next: Next,
) -> Response {
    // 获取客户端 IP
    let ip = request
        .headers()
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or("unknown").trim().to_string())
        .or_else(|| {
            request
                .extensions()
                .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
                .map(|c| c.0.ip().to_string())
        })
        .unwrap_or_else(|| "unknown".to_string());

    let key = format!("rl:{ip}:{}", state.window_secs);
    let ttl = Duration::from_secs(state.window_secs);

    // 原子自增（Cache trait 简化：get + set）
    let count: u64 = state
        .cache
        .get(&key)
        .await
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
        + 1;

    state.cache.set(&key, &count.to_string(), Some(ttl)).await;

    if count > state.max_requests {
        return (StatusCode::TOO_MANY_REQUESTS, "请求过于频繁").into_response();
    }

    next.run(request).await
}
