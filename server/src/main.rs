//! hackmagic-pets 核心服务（Rust / Axum）
//! 承载：用户、鉴权、收费、资源分发、管理后台、商店、异步任务
//! 生产组件：PostgreSQL / Redis / NATS / S3 / 支付 / 监控

mod cache;
mod config;
mod db;
mod error;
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
use config::Config;
use messaging::Messaging;
use state::AppState;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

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

    // 初始化数据库（失败时降级内存模式）
    let database = db::Database::connect(&config.database_url, 10).await;

    let mut state = AppState::new_with_config(config.clone(), database);

    // 初始化缓存（Redis，失败降级内存）
    state.cache = Some(std::sync::Arc::from(cache::create_cache(&config.redis_url).await));

    // 初始化消息队列（NATS，失败降级内存队列）
    let messaging = Messaging::connect(&config.nats_url).await;
    let (publisher, task_consumer) = messaging.split();
    state.publisher = Some(publisher);

    // 初始化对象存储（S3，本地端点降级本地文件）
    state.storage = Some(std::sync::Arc::from(storage::create_storage(
        &config.s3_endpoint,
        &config.s3_bucket,
        "", // access_key（预留）
        "", // secret_key（预留）
        "auto",
        &config.s3_endpoint,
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

    axum::serve(listener, app)
        .await
        .expect("server error");
}

/// 构建应用路由
fn build_app(state: AppState, rate_state: Option<rate_limit::RateLimitState>) -> Router {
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
        .merge(routes::webhook::router())
        .merge(routes::pet_memory::router())
        .merge(monitor::router())
        .with_state(state)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http());

    // 限流中间件（有缓存时启用）
    if let Some(rs) = rate_state {
        app = app.layer(axum::middleware::from_fn_with_state(
            rs,
            rate_limit::rate_limit_middleware,
        ));
    }
    app
}
