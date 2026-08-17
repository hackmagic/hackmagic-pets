//! 支付渠道抽象：微信 / 支付宝 / Stripe / 模拟。
//! 配置对应渠道参数后启用真实支付；否则使用模拟支付（演示）。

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

/// 支付结果
#[derive(Debug, Clone, Serialize)]
pub struct PaymentResult {
    pub order_no: String,
    pub paid: bool,
    pub provider: String,
    /// 支付跳转地址 / 二维码内容 / 凭证
    pub pay_url: Option<String>,
    pub provider_txn: Option<String>,
}

/// 支付服务
pub struct PaymentService {
    pub channel: PaymentChannel,
    // 渠道配置（按需填充）
    #[allow(dead_code)]
    wechat_mch_id: Option<String>,
    #[allow(dead_code)]
    alipay_app_id: Option<String>,
    #[allow(dead_code)]
    stripe_secret: Option<String>,
}

impl PaymentService {
    pub fn from_env() -> Self {
        use std::env;
        let wechat_mch = env::var("WECHAT_MCH_ID").ok();
        let alipay_app = env::var("ALIPAY_APP_ID").ok();
        let stripe = env::var("STRIPE_SECRET_KEY").ok();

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
            wechat_mch_id: wechat_mch,
            alipay_app_id: alipay_app,
            stripe_secret: stripe,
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
    pub async fn create_payment(&self, req: &PaymentRequest) -> PaymentResult {
        match self.channel {
            PaymentChannel::Mock => PaymentResult {
                order_no: req.order_no.clone(),
                paid: true, // 模拟：立即支付成功
                provider: "mock".to_string(),
                pay_url: None,
                provider_txn: Some(format!("mock_txn_{}", req.order_no)),
            },
            PaymentChannel::Stripe => self.stripe_pay(req).await,
            PaymentChannel::Wechat | PaymentChannel::Alipay => {
                // 国内渠道接入点（预留）
                PaymentResult {
                    order_no: req.order_no.clone(),
                    paid: false,
                    provider: self.channel_name().to_string(),
                    pay_url: Some(format!("/pay/{}/{}", self.channel_name(), req.order_no)),
                    provider_txn: None,
                }
            }
        }
    }

    /// Stripe 支付（预留真实接入）
    async fn stripe_pay(&self, _req: &PaymentRequest) -> PaymentResult {
        PaymentResult {
            order_no: _req.order_no.clone(),
            paid: false,
            provider: "stripe".to_string(),
            pay_url: None,
            provider_txn: None,
        }
    }
}
