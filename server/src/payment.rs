//! 支付渠道抽象：微信 / 支付宝 / Stripe / 模拟。
//!
//! # 当前实现状态（诚实语义）
//!
//! 只有 [`PaymentChannel::Mock`] 是**完整可用**的：它立即返回 `paid = true`，
//! 仅用于演示与端到端测试，不具备任何资金能力。
//!
//! **生产环境（`APP_ENV=prod`）禁用 Mock 渠道**：未配置真实渠道时返回
//! `reason = Some("payment_unconfigured")`，调用方应视为 503 服务端配置问题。
//!
//! 真实渠道现状：
//!
//! - **Stripe 已接入**：服务端创建 Checkout Session，返回真实 `pay_url`；
//!   回调走 `/api/webhook/stripe`（`Stripe-Signature` 验签后才放货）。
//! - **微信 / 支付宝尚未接入**：缺商户私钥与平台证书配置，统一返回
//!   `paid = false, reason = Some("channel_not_implemented")`，且**不返回假 pay_url**。
//!   调用方应视为「服务端配置错误 / 渠道未上线」，而不是「用户放弃支付」。
//!
//! 生产环境（`APP_ENV=prod`）禁用 Mock 渠道：未配置真实渠道时返回
//! `reason = Some("payment_unconfigured")`，调用方视为 503，绝不允许免费拿货。

use serde::{Deserialize, Serialize};

/// 支付渠道
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PaymentChannel {
    Mock,      // 模拟（默认）
    Wechat,    // 微信支付
    Alipay,    // 支付宝
    Stripe,    // Stripe
}

/// 创建支付请求
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentRequest {
    pub order_no: String,
    pub amount: f64, // 元
    pub subject: String,
    pub currency: String,
}

/// 渠道未实现的机器可读原因码
pub const REASON_CHANNEL_NOT_IMPLEMENTED: &str = "channel_not_implemented";

/// 生产环境未配置任何真实支付渠道（只剩 Mock）时的原因码。
///
/// 生产环境永远不允许 Mock 渠道「自动支付成功」——否则等于免费拿货。
pub const REASON_PAYMENT_UNCONFIGURED: &str = "payment_unconfigured";

/// 真实渠道 API 调用失败（网络/密钥/额度等）——服务端问题，不落失败订单。
pub const REASON_PROVIDER_ERROR: &str = "payment_provider_error";

/// Stripe Checkout API 固定端点（不拼接用户可控字符串）
const STRIPE_CHECKOUT_URL: &str = "https://api.stripe.com/v1/checkout/sessions";

/// 支付结果
#[derive(Debug, Clone, Serialize)]
pub struct PaymentResult {
    pub order_no: String,
    pub paid: bool,
    pub provider: String,
    /// 支付跳转地址 / 二维码内容 / 凭证
    pub pay_url: Option<String>,
    pub provider_txn: Option<String>,
    /// 未支付的原因码；`paid == true` 时为 None。
    ///
    /// 已知取值：`channel_not_implemented`（渠道尚未接入，服务端侧问题）。
    /// 上层据此区分「渠道未实现」与「用户未完成支付」。
    pub reason: Option<String>,
}

/// 支付服务
pub struct PaymentService {
    pub channel: PaymentChannel,
    /// 是否生产环境：生产环境禁用 Mock 渠道（必须显式配置真实渠道）
    pub is_prod: bool,
    // 渠道配置（按需填充）
    #[allow(dead_code)]
    wechat_mch_id: Option<String>,
    #[allow(dead_code)]
    alipay_app_id: Option<String>,
    stripe_secret: Option<String>,
    /// 支付成功/取消后的跳转地址（前端路由，由环境变量配置）
    success_url: String,
    cancel_url: String,
}

impl PaymentService {
    pub fn from_env() -> Self {
        use std::env;
        let wechat_mch = env::var("WECHAT_MCH_ID").ok().filter(|v| !v.trim().is_empty());
        let alipay_app = env::var("ALIPAY_APP_ID").ok().filter(|v| !v.trim().is_empty());
        let stripe = env::var("STRIPE_SECRET_KEY").ok().filter(|v| !v.trim().is_empty());
        let is_prod = env::var("APP_ENV")
            .map(|v| v.trim() == "prod")
            .unwrap_or(false);

        let channel = if stripe.is_some() {
            PaymentChannel::Stripe
        } else if alipay_app.is_some() {
            PaymentChannel::Alipay
        } else if wechat_mch.is_some() {
            PaymentChannel::Wechat
        } else {
            PaymentChannel::Mock
        };

        PaymentService {
            channel,
            is_prod,
            wechat_mch_id: wechat_mch,
            alipay_app_id: alipay_app,
            stripe_secret: stripe,
            success_url: env::var("PAYMENT_SUCCESS_URL").unwrap_or_else(|_| {
                "http://localhost:1420/#/pay/success?session_id={CHECKOUT_SESSION_ID}".to_string()
            }),
            cancel_url: env::var("PAYMENT_CANCEL_URL")
                .unwrap_or_else(|_| "http://localhost:1420/#/pay/cancel".to_string()),
        }
    }

    pub fn channel_name(&self) -> &'static str {
        match self.channel {
            PaymentChannel::Mock => "mock",
            PaymentChannel::Wechat => "wechat",
            PaymentChannel::Alipay => "alipay",
            PaymentChannel::Stripe => "stripe",
        }
    }

    /// 创建支付订单，返回支付结果
    ///
    /// 只有 Mock 渠道会返回 `paid = true`，且**仅限非生产环境**；其余渠道当前一律返回
    /// `paid = false` 且 `reason = Some("channel_not_implemented")`，见模块级文档。
    /// 生产环境未配置真实渠道时返回 `reason = Some("payment_unconfigured")`。
    pub async fn create_payment(&self, req: &PaymentRequest) -> PaymentResult {
        match self.channel {
            PaymentChannel::Mock => {
                if self.is_prod {
                    // 生产环境绝不允许 Mock 自动支付成功（等于免费拿货）
                    return PaymentResult {
                        order_no: req.order_no.clone(),
                        paid: false,
                        provider: "mock".to_string(),
                        pay_url: None,
                        provider_txn: None,
                        reason: Some(REASON_PAYMENT_UNCONFIGURED.to_string()),
                    };
                }
                PaymentResult {
                    order_no: req.order_no.clone(),
                    paid: true, // 模拟：立即支付成功（仅演示/测试可用）
                    provider: "mock".to_string(),
                    pay_url: None,
                    provider_txn: Some(format!("mock_txn_{}", req.order_no)),
                    reason: None,
                }
            }
            PaymentChannel::Stripe => self.stripe_pay(req).await,
            PaymentChannel::Wechat | PaymentChannel::Alipay => {
                // 国内渠道尚未接入：显式返回「未实现」，不伪造 pay_url
                self.not_implemented(req)
            }
        }
    }

    /// 构造「渠道未实现」的显式结果
    fn not_implemented(&self, req: &PaymentRequest) -> PaymentResult {
        PaymentResult {
            order_no: req.order_no.clone(),
            paid: false,
            provider: self.channel_name().to_string(),
            pay_url: None,
            provider_txn: None,
            reason: Some(REASON_CHANNEL_NOT_IMPLEMENTED.to_string()),
        }
    }

    /// 构造「渠道 API 失败」结果：服务端问题，不落单、不放货。
    fn provider_error(&self, req: &PaymentRequest) -> PaymentResult {
        PaymentResult {
            order_no: req.order_no.clone(),
            paid: false,
            provider: self.channel_name().to_string(),
            pay_url: None,
            provider_txn: None,
            reason: Some(REASON_PROVIDER_ERROR.to_string()),
        }
    }

    /// Stripe Checkout Session 下单。
    ///
    /// 这里只负责「创建会话」，返回 `paid=false` + 真实 `pay_url`；
    /// 用户付款完成后由 `/api/webhook/stripe` 验签回调放货。
    /// 绝不在下单时就标记已支付——那是 Mock 才有的语义。
    async fn stripe_pay(&self, req: &PaymentRequest) -> PaymentResult {
        let secret = match self.stripe_secret.as_deref() {
            Some(s) if !s.trim().is_empty() => s,
            _ => return self.not_implemented(req),
        };
        let Some(unit_amount) = yuan_to_cents(req.amount) else {
            return self.provider_error(req);
        };

        let form = [
            ("mode", "payment".to_string()),
            ("success_url", self.success_url.clone()),
            ("cancel_url", self.cancel_url.clone()),
            ("client_reference_id", req.order_no.clone()),
            ("line_items[0][quantity]", "1".to_string()),
            (
                "line_items[0][price_data][currency]",
                req.currency.to_lowercase(),
            ),
            (
                "line_items[0][price_data][unit_amount]",
                unit_amount.to_string(),
            ),
            (
                "line_items[0][price_data][product_data][name]",
                req.subject.clone(),
            ),
        ];

        let response = reqwest::Client::new()
            .post(STRIPE_CHECKOUT_URL)
            .bearer_auth(secret)
            .form(&form)
            .send()
            .await;

        let response = match response {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                tracing::warn!(status = %r.status(), "stripe checkout rejected");
                return self.provider_error(req);
            }
            Err(e) => {
                tracing::warn!(error = %e, "stripe checkout unreachable");
                return self.provider_error(req);
            }
        };

        #[derive(Deserialize)]
        struct StripeSession {
            id: String,
            url: Option<String>,
        }
        match response.json::<StripeSession>().await {
            Ok(session) if session.url.as_deref().is_some_and(|u| !u.is_empty()) => PaymentResult {
                order_no: req.order_no.clone(),
                paid: false,
                provider: "stripe".to_string(),
                pay_url: session.url,
                provider_txn: Some(session.id),
                // 没有 reason：订单进入 Pending，等验签回调放货
                reason: None,
            },
            Ok(_) => {
                tracing::warn!("stripe checkout response missing url");
                self.provider_error(req)
            }
            Err(e) => {
                tracing::warn!(error = %e, "stripe checkout response malformed");
                self.provider_error(req)
            }
        }
    }
}

/// 元 → 最小货币单位（分）。拒绝负数、NaN 与超过 Stripe 单笔上限的金额。
pub fn yuan_to_cents(yuan: f64) -> Option<i64> {
    if !yuan.is_finite() || yuan <= 0.0 || yuan > 99_999_999.0 {
        return None;
    }
    Some((yuan * 100.0).round() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn svc(channel: PaymentChannel) -> PaymentService {
        PaymentService {
            channel,
            is_prod: false,
            wechat_mch_id: None,
            alipay_app_id: None,
            stripe_secret: None,
            success_url: "http://localhost:1420/#/pay/success".to_string(),
            cancel_url: "http://localhost:1420/#/pay/cancel".to_string(),
        }
    }

    fn svc_prod(channel: PaymentChannel) -> PaymentService {
        PaymentService {
            is_prod: true,
            ..svc(channel)
        }
    }

    fn request() -> PaymentRequest {
        PaymentRequest {
            order_no: "order_abc".to_string(),
            amount: 9.9,
            subject: "测试商品".to_string(),
            currency: "CNY".to_string(),
        }
    }

    #[tokio::test]
    async fn mock_channel_is_paid_and_has_txn() {
        let r = svc(PaymentChannel::Mock).create_payment(&request()).await;
        assert!(r.paid, "Mock 渠道是演示用，必须立即支付成功");
        assert_eq!(r.provider, "mock");
        assert_eq!(r.provider_txn.as_deref(), Some("mock_txn_order_abc"));
        assert!(r.reason.is_none(), "已支付时不应有未支付原因");
    }

    #[tokio::test]
    async fn unimplemented_channels_are_explicitly_not_implemented() {
        for (channel, name) in [
            (PaymentChannel::Stripe, "stripe"),
            (PaymentChannel::Wechat, "wechat"),
            (PaymentChannel::Alipay, "alipay"),
        ] {
            let r = svc(channel).create_payment(&request()).await;
            assert!(!r.paid, "{name} 渠道未接入，不得声称已支付");
            assert_eq!(r.provider, name);
            assert_eq!(
                r.reason.as_deref(),
                Some(REASON_CHANNEL_NOT_IMPLEMENTED),
                "{name} 渠道必须显式声明未实现"
            );
            assert!(
                r.pay_url.is_none(),
                "{name} 渠道不得返回后端不存在的 pay_url 占位"
            );
            assert!(r.provider_txn.is_none(), "{name} 渠道未支付不应有交易号");
            assert_eq!(r.order_no, "order_abc", "订单号必须原样回传");
        }
    }

    #[tokio::test]
    async fn unimplemented_result_serializes_reason() {
        let r = svc(PaymentChannel::Wechat).create_payment(&request()).await;
        let v = serde_json::to_value(&r).expect("PaymentResult 必须可序列化");
        assert_eq!(v["paid"], serde_json::json!(false));
        assert_eq!(
            v["reason"],
            serde_json::json!(REASON_CHANNEL_NOT_IMPLEMENTED)
        );
        assert_eq!(v["provider"], serde_json::json!("wechat"));
    }

    #[test]
    fn yuan_to_cents_rejects_invalid_amounts() {
        assert_eq!(yuan_to_cents(9.9), Some(990));
        assert_eq!(yuan_to_cents(0.01), Some(1));
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY, 1e9] {
            assert_eq!(yuan_to_cents(bad), None, "{bad} 不是合法支付金额");
        }
    }

    #[test]
    fn channel_name_matches_wire_contract() {
        assert_eq!(svc(PaymentChannel::Mock).channel_name(), "mock");
        assert_eq!(svc(PaymentChannel::Wechat).channel_name(), "wechat");
        assert_eq!(svc(PaymentChannel::Alipay).channel_name(), "alipay");
        assert_eq!(svc(PaymentChannel::Stripe).channel_name(), "stripe");
    }

    #[tokio::test]
    async fn production_mock_channel_never_pays() {
        let r = svc_prod(PaymentChannel::Mock)
            .create_payment(&request())
            .await;
        assert!(!r.paid, "生产环境 Mock 渠道不得自动支付成功");
        assert_eq!(r.reason.as_deref(), Some(REASON_PAYMENT_UNCONFIGURED));
        assert!(r.provider_txn.is_none());
        assert!(r.pay_url.is_none());
    }

    #[tokio::test]
    async fn development_mock_channel_still_pays() {
        let r = svc(PaymentChannel::Mock).create_payment(&request()).await;
        assert!(r.paid, "非生产环境 Mock 渠道保持演示可用");
        assert!(r.reason.is_none());
    }
}
