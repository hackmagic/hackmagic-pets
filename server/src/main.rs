//! hackmagic-pets 核心服务（Rust / Axum）
//! 承载：用户、鉴权、收费、资源分发、管理后台、商店

mod error;
mod jwt;
mod middleware;
mod models;
mod routes;
mod state;

use axum::Router;
use state::AppState;
use tower_http::{cors::CorsLayer, trace::TraceLayer};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,hackmagic_pets_server=debug".into()),
        )
        .init();

    let state = AppState::new();
    let app = build_app(state);

    let addr = "0.0.0.0:8080";
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind address");
    tracing::info!("hackmagic-pets server listening on http://{}", addr);

    axum::serve(listener, app)
        .await
        .expect("server error");
}

/// 构建应用路由
fn build_app(state: AppState) -> Router {
    Router::new()
        .merge(routes::health::router())
        .merge(routes::auth::router())
        .merge(routes::users::router())
        .merge(routes::assets::router())
        .merge(routes::licenses::router())
        .merge(routes::orders::router())
        .merge(routes::store::router())
        .merge(routes::admin::router())
        .with_state(state)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}
