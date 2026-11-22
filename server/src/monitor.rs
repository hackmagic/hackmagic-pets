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
    voice_asr_total: IntCounter,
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
        let voice_asr_total =
            IntCounter::new("voice_asr_total", "Total voice ASR requests").unwrap();
        let store_purchase_total =
            IntCounter::new("store_purchase_total", "Total store purchases").unwrap();

        registry.register(Box::new(http_requests.clone())).ok();
        registry.register(Box::new(active_users.clone())).ok();
        registry.register(Box::new(orders_total.clone())).ok();
        registry.register(Box::new(ai_generate_total.clone())).ok();
        registry.register(Box::new(voice_asr_total.clone())).ok();
        registry.register(Box::new(store_purchase_total.clone())).ok();

        Metrics {
            registry,
            http_requests,
            active_users,
            orders_total,
            ai_generate_total,
            voice_asr_total,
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
        "voice_asr_total": m.voice_asr_total.get(),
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
    pub fn inc_voice_asr(&self) {
        self.voice_asr_total.inc();
    }
    pub fn inc_store_purchase(&self) {
        self.store_purchase_total.inc();
    }
}

/// 记录一次请求（公开便捷方法）
pub fn record_request() {
    get_metrics().inc_request();
}

/// 请求计数中间件
///
/// 这是 `http_requests_total` 的**唯一写入源**：挂在全局路由最外层，
/// 每个进入服务的 HTTP 请求（含 4xx/5xx、限流 429、CORS 预检）都会自增一次。
/// 缺少它时 `/metrics` 的 `http_requests_total` 恒为 0，监控形同虚设。
pub async fn track_requests(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    record_request();
    next.run(request).await
}

/// 记录一次订单（公开便捷方法）
pub fn inc_order() {
    get_metrics().inc_order();
}

/// 记录一次 AI 生成（公开便捷方法）
pub fn inc_ai_generate() {
    get_metrics().inc_ai_generate();
}

/// 记录一次语音识别（公开便捷方法）
pub fn inc_voice_asr() {
    get_metrics().inc_voice_asr();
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
