//! 应用配置：从环境变量加载（12-factor）。
//! 支持 .env 文件 + 环境变量覆盖。

use std::env;

/// 生产基础设施字段（redis/nats/s3/jwt）当前为预留，接入后读取
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct Config {
    pub app_env: String,
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub redis_url: String,
    pub nats_url: String,
    pub jwt_secret: String,
    pub jwt_expires_hours: i64,
    pub s3_endpoint: String,
    pub s3_bucket: String,
    pub admin_email: String,
    pub admin_password: String,
}

impl Config {
    /// 加载配置：读取 .env 文件 + 环境变量
    pub fn from_env() -> Self {
        // 加载 .env（存在则读，不存在忽略）
        let _ = dotenvy::dotenv();

        fn get(key: &str, default: &str) -> String {
            env::var(key).unwrap_or_else(|_| default.to_string())
        }
        fn get_int(key: &str, default: i64) -> i64 {
            env::var(key)
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(default)
        }

        let port: u16 = get_int("APP_PORT", 8080).clamp(0, 65535) as u16;

        Config {
            app_env: get("APP_ENV", "dev"),
            host: get("APP_HOST", "0.0.0.0"),
            port,
            database_url: get("DATABASE_URL", "postgres://pets:pets@localhost:5432/hackmagic_pets"),
            redis_url: get("REDIS_URL", "redis://localhost:6379"),
            nats_url: get("NATS_URL", "nats://localhost:4222"),
            jwt_secret: get("JWT_SECRET", "dev-secret-change-me"),
            jwt_expires_hours: get_int("JWT_EXPIRES_HOURS", 168),
            s3_endpoint: get("S3_ENDPOINT", "http://localhost:9000"),
            s3_bucket: get("S3_BUCKET", "hackmagic-pets"),
            admin_email: get("ADMIN_EMAIL", "admin@hackmagic.com"),
            admin_password: get("ADMIN_PASSWORD", "admin123"),
        }
    }

    /// 是否为生产环境
    #[allow(dead_code)]
    pub fn is_prod(&self) -> bool {
        self.app_env == "prod"
    }
}
