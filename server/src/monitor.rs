//! 监控：Prometheus 指标 + 结构化日志。
//! 暴露 /metrics 供 Prometheus 抓取。
//! 预留基础设施：记录方法待各业务接入后使用。
#![allow(dead_code)]

use axum::{routing::get, Json, Router};
use prometheus::{Encoder, IntCounter, IntGauge, Registry, TextEncoder};
use serde_json::{json, Value};
use std::sync::OnceLock;

/// 全局指标注册表
pub(crate) struct Metrics {
    registry: Registry,
    http_requests: IntCounter,
    active_users: IntGauge,
    orders_total: IntCounter,
    ai_generate_total: IntCounter,
    store_purchase_total: IntCounter,
}

static METRICS: OnceLock<Metrics> = OnceLock::new();

pub(crate) fn get_metrics() -> &'static Metrics {
    METRICS.get_or_init(|| {
        let registry = Registry::new();

        let http_requests = IntCounter::new(
            "http_requests_total",
            "Total HTTP requests",
        )
        .unwrap();
        let active_users = IntGauge::new("active_users", "Active users").unwrap();
        let orders_total = IntCounter::new("orders_total", "Total orders").unwrap();
        let ai_generate_total =
            IntCounter::new("ai_generate_total", "Total AI generations").unwrap();
        let store_purchase_total =
            IntCounter::new("store_purchase_total", "Total store purchases").unwrap();

        registry.register(Box::new(http_requests.clone())).ok();
        registry.register(Box::new(active_users.clone())).ok();
        registry.register(Box::new(orders_total.clone())).ok();
        registry.register(Box::new(ai_generate_total.clone())).ok();
        registry.register(Box::new(store_purchase_total.clone())).ok();

        Metrics {
            registry,
            http_requests,
            active_users,
            orders_total,
            ai_generate_total,
            store_purchase_total,
        }
    })
}

/// 返回无状态 Router（可 merge 到任意有状态 Router）
pub fn router<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route("/metrics", get(metrics))
        .route("/api/metrics", get(metrics_json))
}

/// Prometheus 文本格式指标
async fn metrics() -> String {
    let m = get_metrics();
    let encoder = TextEncoder::new();
    let mut buf = Vec::new();
    encoder.encode(&m.registry.gather(), &mut buf).ok();
    String::from_utf8(buf).unwrap_or_default()
}

/// JSON 格式指标（调试）
async fn metrics_json() -> Json<Value> {
    let m = get_metrics();
    Json(json!({
        "http_requests": m.http_requests.get(),
        "active_users": m.active_users.get(),
        "orders_total": m.orders_total.get(),
        "ai_generate_total": m.ai_generate_total.get(),
        "store_purchase_total": m.store_purchase_total.get(),
    }))
}

// 便捷记录方法
impl Metrics {
    pub fn inc_request(&self) {
        self.http_requests.inc();
    }
    pub fn set_active_users(&self, n: i64) {
        self.active_users.set(n);
    }
    pub fn inc_order(&self) {
        self.orders_total.inc();
    }
    pub fn inc_ai_generate(&self) {
        self.ai_generate_total.inc();
    }
    pub fn inc_store_purchase(&self) {
        self.store_purchase_total.inc();
    }
}

/// 记录一次请求（公开便捷方法）
pub fn record_request() {
    get_metrics().inc_request();
}

/// 记录一次订单（公开便捷方法）
pub fn inc_order() {
    get_metrics().inc_order();
}

/// 记录一次 AI 生成（公开便捷方法）
pub fn inc_ai_generate() {
    get_metrics().inc_ai_generate();
}

/// 记录一次商店购买（公开便捷方法）
pub fn inc_store_purchase() {
    get_metrics().inc_store_purchase();
}

/// 记录结构化日志（JSON，便于 Loki/ELK 采集）
pub fn audit(event: &str, target: &str, detail: &str) {
    tracing::info!(
        event = event,
        target = target,
        detail = detail,
        "audit_log"
    );
}
