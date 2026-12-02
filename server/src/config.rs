//! 应用配置：从环境变量加载（12-factor）。
//! 支持 .env 文件 + 环境变量覆盖。
//!
//! 安全约定：
//! - `JWT_SECRET` 不再有硬编码默认值；开发环境未配置时由进程随机生成（重启后旧 token 失效），
//!   生产环境未配置/过短/等于示例占位值 → [`Config::validate`] 拒绝启动。
//! - `ADMIN_PASSWORD` 同理，没有默认口令；未配置时不会创建管理员账号。
//! - `CORS_ALLOWED_ORIGINS` 为逗号分隔的白名单，默认仅本地客户端与 Tauri 源。

use std::env;

/// 生产环境禁止使用的 JWT 密钥占位值（历史版本 / 示例文件里出现过的）
const FORBIDDEN_JWT_SECRETS: &[&str] = &[
    "dev-secret-change-me",
    "please-change-me-in-production",
    "hackmagic-pets-jwt-secret-change-in-production",
];

/// 开发/桌面客户端默认允许的跨域来源
pub const DEFAULT_CORS_ORIGINS: &str =
    "http://localhost:1420,tauri://localhost,http://tauri.localhost,https://tauri.localhost";

/// 应用配置
#[derive(Debug, Clone)]
pub struct Config {
    pub app_env: String,
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub redis_url: String,
    pub nats_url: String,
    /// JWT 签名密钥；空字符串表示开发环境使用进程内随机密钥
    pub jwt_secret: String,
    pub jwt_expires_hours: i64,
    pub s3_endpoint: String,
    pub s3_bucket: String,
    /// S3 访问密钥；与 endpoint 同时配置才启用真实对象存储
    pub s3_access_key: String,
    pub s3_secret_key: String,
    pub s3_region: String,
    pub cdn_base: String,
    pub admin_email: String,
    /// 管理员初始密码；None 表示不创建管理员账号
    pub admin_password: Option<String>,
    /// 支付回调 HMAC-SHA256 密钥（`PAYMENT_WEBHOOK_SECRET`）。
    /// 未配置时：真实渠道回调一律拒绝（503），绝不退化为「非空即通过」。
    pub payment_webhook_secret: Option<String>,
    /// Stripe 官方回调签名密钥（`STRIPE_WEBHOOK_SECRET`，形如 `whsec_...`）。
    /// 与自家渠道的 `PAYMENT_WEBHOOK_SECRET` 分开，避免两种签名串混用。
    pub stripe_webhook_secret: Option<String>,
    /// CORS 允许来源白名单（完全匹配）
    pub cors_allowed_origins: Vec<String>,
}

impl Config {
    /// 加载配置：读取 .env 文件 + 环境变量
    pub fn from_env() -> Self {
        // 加载 .env（存在则读，不存在忽略）
        let _ = dotenvy::dotenv();

        fn get(key: &str, default: &str) -> String {
            env::var(key).unwrap_or_else(|_| default.to_string())
        }
        fn get_opt(key: &str) -> Option<String> {
            env::var(key)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        }
        fn get_int(key: &str, default: i64) -> i64 {
            env::var(key)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(default)
        }

        let port: u16 = get_int("APP_PORT", 8080).clamp(0, 65535) as u16;
        let expires = get_int("JWT_EXPIRES_HOURS", 168).clamp(1, 24 * 30);

        let cors_allowed_origins = get_opt("CORS_ALLOWED_ORIGINS")
            .unwrap_or_else(|| DEFAULT_CORS_ORIGINS.to_string())
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        Config {
            app_env: get("APP_ENV", "dev"),
            host: get("APP_HOST", "0.0.0.0"),
            port,
            database_url: get("DATABASE_URL", "postgres://pets:pets@localhost:5432/hackmagic_pets"),
            redis_url: get("REDIS_URL", "redis://localhost:6379"),
            nats_url: get("NATS_URL", "nats://localhost:4222"),
            jwt_secret: get_opt("JWT_SECRET").unwrap_or_default(),
            jwt_expires_hours: expires,
            s3_endpoint: get("S3_ENDPOINT", "http://localhost:9000"),
            s3_bucket: get("S3_BUCKET", "hackmagic-pets"),
            s3_access_key: get("S3_ACCESS_KEY", ""),
            s3_secret_key: get("S3_SECRET_KEY", ""),
            s3_region: get("S3_REGION", "auto"),
            cdn_base: get("CDN_BASE", ""),
            admin_email: get("ADMIN_EMAIL", "admin@hackmagic.com"),
            admin_password: get_opt("ADMIN_PASSWORD"),
            payment_webhook_secret: get_opt("PAYMENT_WEBHOOK_SECRET"),
            stripe_webhook_secret: get_opt("STRIPE_WEBHOOK_SECRET"),
            cors_allowed_origins,
        }
    }

    /// 是否为生产环境
    pub fn is_prod(&self) -> bool {
        self.app_env == "prod"
    }

    /// 启动前安全校验：生产环境缺少关键密钥时拒绝启动（fail-fast）。
    pub fn validate(&self) -> Result<(), String> {
        if !self.is_prod() {
            return Ok(());
        }
        validate_jwt_secret(&self.jwt_secret, true)?;
        if matches!(
            self.admin_password.as_deref(),
            Some("admin123") | Some("password")
        ) {
            return Err("ADMIN_PASSWORD 使用了弱口令，生产环境必须更换".to_string());
        }
        Ok(())
    }
}

/// 校验 JWT 密钥强度（纯函数，便于单测）。
///
/// 非生产环境只要求非空；生产环境要求 ≥32 字符且不是历史占位值。
pub fn validate_jwt_secret(secret: &str, is_prod: bool) -> Result<(), String> {
    let secret = secret.trim();
    if !is_prod {
        return Ok(());
    }
    if secret.is_empty() {
        return Err("JWT_SECRET 未配置".to_string());
    }
    if secret.len() < 32 {
        return Err("JWT_SECRET 长度不足 32 字符".to_string());
    }
    if is_placeholder_secret(secret) {
        return Err("JWT_SECRET 使用了公开的示例占位值".to_string());
    }
    Ok(())
}

/// 是否明显是「示例/待替换」类占位密钥（含历史默认值与常见后缀变体）。
fn is_placeholder_secret(secret: &str) -> bool {
    let lower = secret.to_lowercase();
    FORBIDDEN_JWT_SECRETS
        .iter()
        .any(|placeholder| lower == *placeholder)
        || lower.contains("change-me")
        || lower.contains("change-in-production")
        || lower.contains("changeme")
        || lower.contains("replace-with")
        || lower.contains("placeholder")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dev_allows_empty_secret() {
        assert!(validate_jwt_secret("", false).is_ok());
    }

    #[test]
    fn prod_rejects_empty_short_and_placeholder_secrets() {
        assert!(validate_jwt_secret("", true).is_err());
        assert!(validate_jwt_secret("short-secret", true).is_err());
        assert!(validate_jwt_secret("dev-secret-change-me", true).is_err());
        assert!(validate_jwt_secret(
            "please-change-me-in-production-0123456789",
            true
        )
        .is_err());
    }

    #[test]
    fn prod_accepts_strong_secret() {
        assert!(validate_jwt_secret(
            "0123456789abcdef0123456789abcdef",
            true
        )
        .is_ok());
    }
}
