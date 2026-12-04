//! hackmagic-pets 核心服务（Rust / Axum）
//! 承载：用户、鉴权、收费、资源分发、管理后台、商店、异步任务
//! 生产组件：PostgreSQL / Redis / NATS / S3 / 支付 / 监控

// `async_trait` 宏在新版 clippy 上会给每个 async trait 方法生成
// `#[must_use]` 包装并触发 `double_must_use`（宏展开产物，非手写代码）。
// 这是已知的宏/工具链误报，故在 crate 级别关闭该 lint。
#![allow(clippy::double_must_use)]

mod ai_client;
mod cache;
mod config;
mod db;
mod error;
#[cfg(test)]
mod infra_smoke;
mod jwt;
mod messaging;
mod middleware;
mod models;
mod monitor;
mod payment;
mod rate_limit;
mod repo;
mod routes;
mod state;
mod storage;
mod worker;

use axum::Router;
use config::{Config, DEFAULT_CORS_ORIGINS};
use messaging::Messaging;
use state::AppState;
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    trace::TraceLayer,
};

#[tokio::main]
async fn main() {
    // 加载配置（.env + 环境变量）
    let config = Config::from_env();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,hackmagic_pets_server=debug".into()),
        )
        .init();

    // 启动前安全校验（fail-fast）：生产环境缺少强 JWT_SECRET / 使用弱口令时直接退出，
    // 绝不「带病启动」。
    if let Err(e) = config.validate() {
        tracing::error!("配置校验失败，拒绝启动: {e}");
        eprintln!("配置校验失败，拒绝启动: {e}");
        std::process::exit(1);
    }

    // 初始化数据库（失败时降级内存模式）
    let database = db::Database::connect(&config.database_url, 10).await;

    // 建表：连上 PG 却没建表会让所有写入静默失败、随后鉴权全线 401。
    // 建表失败属于「带病启动」，直接拒绝启动暴露问题，而不是降级掩盖。
    if let Err(e) = database.migrate().await {
        tracing::error!("数据库迁移失败，拒绝启动: {e}");
        eprintln!("数据库迁移失败，拒绝启动: {e}");
        std::process::exit(1);
    }

    let mut state = AppState::new_with_config(config.clone(), database).await;

    // 初始化缓存（Redis，失败降级内存）
    state.cache = Some(std::sync::Arc::from(cache::create_cache(&config.redis_url).await));

    // 初始化消息队列（NATS，失败降级内存队列）
    let messaging = Messaging::connect(&config.nats_url).await;
    let (publisher, task_consumer) = messaging.split();
    state.publisher = Some(publisher);

    // 初始化对象存储：配置了 S3 密钥就走真实 S3（含本地 MinIO），否则本地文件
    state.storage = Some(std::sync::Arc::from(storage::create_storage(
        &config.s3_endpoint,
        &config.s3_bucket,
        &config.s3_access_key,
        &config.s3_secret_key,
        &config.s3_region,
        if config.cdn_base.is_empty() {
            &config.s3_endpoint
        } else {
            &config.cdn_base
        },
    )));

    // 构建限流状态（默认 60s / 100 请求/IP）
    let rate_state = state
        .cache
        .as_ref()
        .map(|c| rate_limit::rate_limit_state(c.clone(), 60, 100));

    // 启动异步任务 Worker（消费 AI 生成任务）
    let state_arc = std::sync::Arc::new(state.clone());
    worker::spawn(state_arc, task_consumer);

    let app = build_app(state, rate_state);

    let addr = format!("{}:{}", config.host, config.port);
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("failed to bind address");
    tracing::info!(
        "hackmagic-pets server listening on http://{} (env: {})",
        addr,
        config.app_env
    );

    // 必须用 into_make_service_with_connect_info：限流中间件依赖 ConnectInfo<SocketAddr>
    // 取真实客户端 IP。用裸 `app` 时该扩展恒缺失，所有请求会退化到 rl:unknown 单桶。
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .expect("server error");
}

/// 构建应用路由
fn build_app(state: AppState, rate_state: Option<rate_limit::RateLimitState>) -> Router {
    let allowed_origins: Vec<String> = state
        .config
        .as_ref()
        .map(|c| c.cors_allowed_origins.clone())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            DEFAULT_CORS_ORIGINS
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        });
    let cors = cors_layer(&allowed_origins);

    let mut app = Router::new()
        .merge(routes::health::router())
        .merge(routes::auth::router())
        .merge(routes::users::router())
        .merge(routes::assets::router())
        .merge(routes::licenses::router())
        .merge(routes::orders::router())
        .merge(routes::store::router())
        .merge(routes::reviews::router())
        .merge(routes::favorites::router())
        .merge(routes::admin::router())
        .merge(routes::tasks::router())
        .merge(routes::upload::router())
        .merge(routes::ai::router())
        .merge(routes::assistant::router())
        .merge(routes::device::router())
        .merge(routes::webhook::router())
        .merge(routes::pet_memory::router())
        .merge(routes::game::router())
        .merge(monitor::router())
        .with_state(state)
        .layer(cors)
        .layer(TraceLayer::new_for_http());

    // 限流中间件（有缓存时启用）
    if let Some(rs) = rate_state {
        app = app.layer(axum::middleware::from_fn_with_state(
            rs,
            rate_limit::rate_limit_middleware,
        ));
    }

    // 请求计数中间件：`http_requests_total` 的唯一写入源。
    // 放在最外层（最后 layer），因此被限流拒绝的请求、CORS 预检也会被计入。
    app = app.layer(axum::middleware::from_fn(monitor::track_requests));

    app
}

/// 解析 CORS 白名单：丢弃非法 header 值并去重。
fn parse_cors_origins(allowed: &[String]) -> Vec<axum::http::HeaderValue> {
    let mut out: Vec<axum::http::HeaderValue> = Vec::new();
    for origin in allowed {
        let trimmed = origin.trim();
        if trimmed.is_empty() {
            continue;
        }
        match trimmed.parse::<axum::http::HeaderValue>() {
            Ok(value) => {
                if !out.contains(&value) {
                    out.push(value);
                }
            }
            Err(_) => tracing::warn!("忽略非法 CORS 来源: {trimmed}"),
        }
    }
    out
}

/// CORS 白名单层：仅回声白名单内的 Origin。
///
/// 历史缺陷：原为 `CorsLayer::permissive()`，任意站点都能携带用户 token 调用 API。
fn cors_layer(allowed: &[String]) -> CorsLayer {
    use axum::http::{header, Method};

    let origins = parse_cors_origins(allowed);
    if origins.is_empty() {
        tracing::warn!("CORS 白名单为空，跨域请求将被拒绝");
    }

    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT])
        .allow_credentials(true)
        .max_age(std::time::Duration::from_secs(3600))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_origins_parse_to_four_entries() {
        let raw: Vec<String> = DEFAULT_CORS_ORIGINS
            .split(',')
            .map(|s| s.trim().to_string())
            .collect();
        assert_eq!(parse_cors_origins(&raw).len(), 4);
    }

    #[test]
    fn parse_cors_origins_filters_empty_and_dedupes() {
        let raw = vec![
            "http://localhost:1420".to_string(),
            " http://localhost:1420 ".to_string(),
            String::new(),
            "tauri://localhost".to_string(),
        ];
        let parsed = parse_cors_origins(&raw);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0], "http://localhost:1420");
    }
}
