//! 健康检查接口

use axum::{routing::get, Json, Router};
use serde_json::{json, Value};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/health", get(health))
}

pub async fn health() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "hackmagic-pets-server",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}
