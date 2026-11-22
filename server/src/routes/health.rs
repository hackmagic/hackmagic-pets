//! 健康检查接口
//!
//! 分两层语义：
//! - `status`: 进程是否活着（`ok` / `degraded`）。降级不代表不可用，
//!   表示「服务起来了，但某些能力（线上 AI、真实支付）走的是降级路径」。
//! - `runtime`: 各能力的具体就绪情况，供运维与启动脚本判断，
//!   避免把「降级运行」误判成「完全就绪」。
//!
//! 刻意保持 **HTTP 200**：进程健康即 200，能力降级通过 body 表达。
//! 若用 5xx 表达降级，负载均衡会把降级实例摘除，反而放大故障。

use axum::{extract::State, routing::get, Json, Router};
use serde_json::{json, Value};

use crate::payment::PaymentService;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/health", get(health))
}

/// 健康检查。
///
/// 取不到 `payment` 服务实例时按「未配置」处理，而不是报错 ——
/// 健康检查本身不应该因为可选组件缺失而失败。
pub async fn health(State(state): State<AppState>) -> Json<Value> {
    Json(readiness_report(state.payment.as_deref()))
}

/// 组装就绪报告（纯函数，便于单测）。
///
/// 与 `health` 分离的原因：`State<AppState>` 依赖 axum 的提取器约束，
/// 在单测里构造需要 `FromRef` 实现；把判定逻辑抽成纯函数后，
/// 测试只需传入 `Option<&PaymentService>`，不牵涉 web 框架。
fn readiness_report(payment: Option<&PaymentService>) -> Value {

    let payment_channel = payment.map(|p| p.channel_name()).unwrap_or("mock");
    let payment_configured = payment
        .map(|p| !matches!(p.channel_name(), "mock"))
        .unwrap_or(false);
    // 生产环境仍走 mock 意味着支付不可用，必须让调用方看得见
    let payment_production_ready = payment
        .map(|p| !p.is_prod || payment_configured)
        .unwrap_or(false);

    let ai_api_key = std::env::var("AI_API_KEY").unwrap_or_default();
    let ai_configured = !ai_api_key.trim().is_empty();
    let ai_provider = std::env::var("AI_PROVIDER")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "openai".to_string());

    let status = if ai_configured && payment_production_ready {
        "ok"
    } else {
        "degraded"
    };

    json!({
        "status": status,
        "service": "hackmagic-pets-server",
        "version": env!("CARGO_PKG_VERSION"),
        "runtime": {
            "payment": {
                "channel": payment_channel,
                "configured": payment_configured,
                "production_ready": payment_production_ready,
            },
            "ai": {
                "provider": ai_provider,
                "configured": ai_configured,
                "fallback_mode": !ai_configured,
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 未配置任何能力时，status 必须是 degraded 而不是 ok ——
    /// 这是「诚实上报」的核心断言：降级不能被伪装成就绪。
    #[test]
    fn unconfigured_reports_degraded() {
        let body = readiness_report(None);

        assert_eq!(body["status"], "degraded");
        assert_eq!(body["runtime"]["ai"]["fallback_mode"], true);
        assert_eq!(body["runtime"]["ai"]["configured"], false);
        assert_eq!(body["runtime"]["payment"]["configured"], false);
    }

    /// 响应必须始终带上 runtime 明细，供运维区分「活着」与「就绪」。
    #[test]
    fn always_reports_runtime_detail() {
        let body = readiness_report(None);

        assert!(body["runtime"]["payment"].is_object());
        assert!(body["runtime"]["ai"].is_object());
        // 版本号来自 Cargo.toml，必须非空
        assert!(body["version"].as_str().map(|v| !v.is_empty()).unwrap_or(false));
        assert_eq!(body["service"], "hackmagic-pets-server");
    }

    /// 未配真实渠道时，payment 不能被报告为 production_ready。
    #[test]
    fn mock_channel_is_not_production_ready() {
        let body = readiness_report(None);
        assert_eq!(body["runtime"]["payment"]["channel"], "mock");
        assert_eq!(body["runtime"]["payment"]["production_ready"], false);
    }
}
