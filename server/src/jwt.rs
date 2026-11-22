//! JWT 签发与校验。
//!
//! 安全约定：
//! - 密钥不再硬编码在源码里，一律来自 [`crate::config::Config::jwt_secret`]。
//! - 开发环境未配置 `JWT_SECRET` 时使用**进程内随机密钥**：重启后旧 token 全部失效，
//!   避免「源码里的默认密钥被用来伪造管理员 token」。
//! - 生产环境由 [`crate::config::Config::validate`] 在启动时强制要求强密钥（fail-fast）。

use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};

use crate::config::Config;

/// JWT 声明
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,  // user id
    pub email: String,
    pub role: String, // "user" | "admin"
    pub exp: usize,
}

/// 携带签名密钥与有效期的 JWT 服务
#[derive(Clone)]
pub struct JwtService {
    encoding: EncodingKey,
    decoding: DecodingKey,
    expires_hours: i64,
}

impl JwtService {
    /// 用显式密钥构造（生产环境走这里）
    pub fn new(secret: &str, expires_hours: i64) -> Self {
        let bytes = secret.as_bytes();
        JwtService {
            encoding: EncodingKey::from_secret(bytes),
            decoding: DecodingKey::from_secret(bytes),
            expires_hours: expires_hours.clamp(1, 24 * 30),
        }
    }

    /// 开发/测试用：进程内随机密钥（不落盘、不可预测、重启即失效）
    pub fn dev() -> Self {
        let mut secret = [0u8; 32];
        OsRng.fill_bytes(&mut secret);
        JwtService {
            encoding: EncodingKey::from_secret(&secret),
            decoding: DecodingKey::from_secret(&secret),
            expires_hours: 24 * 7,
        }
    }

    /// 从应用配置构造：配置了 `JWT_SECRET` 用它，否则退化为进程内随机密钥。
    pub fn from_config(config: &Config) -> Self {
        let secret = config.jwt_secret.trim();
        if secret.is_empty() {
            JwtService::dev()
        } else {
            JwtService::new(secret, config.jwt_expires_hours)
        }
    }

    /// 签发 token
    pub fn create_token(
        &self,
        user_id: &str,
        email: &str,
        role: &str,
    ) -> Result<String, jsonwebtoken::errors::Error> {
        let exp = (Utc::now() + Duration::hours(self.expires_hours)).timestamp() as usize;
        let claims = Claims {
            sub: user_id.to_string(),
            email: email.to_string(),
            role: role.to_string(),
            exp,
        };
        encode(&Header::default(), &claims, &self.encoding)
    }

    /// 解码并校验 token（含过期校验）
    pub fn decode_token(&self, token: &str) -> Option<Claims> {
        decode::<Claims>(token, &self.decoding, &Validation::default())
            .ok()
            .map(|data| data.claims)
    }
}

impl std::fmt::Debug for JwtService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // 不打印密钥
        f.debug_struct("JwtService")
            .field("expires_hours", &self.expires_hours)
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_create_and_decode_token() {
        let jwt = JwtService::new("unit-test-secret-0123456789abcdef", 168);
        let token = jwt.create_token("user-1", "a@b.com", "user").unwrap();
        let claims = jwt.decode_token(&token).unwrap();
        assert_eq!(claims.sub, "user-1");
        assert_eq!(claims.email, "a@b.com");
        assert_eq!(claims.role, "user");
    }

    #[test]
    fn test_decode_invalid_token_returns_none() {
        let jwt = JwtService::dev();
        assert!(jwt.decode_token("invalid.token.here").is_none());
    }

    #[test]
    fn test_admin_role_preserved() {
        let jwt = JwtService::new("unit-test-secret-0123456789abcdef", 168);
        let token = jwt.create_token("admin-1", "admin@x.com", "admin").unwrap();
        let claims = jwt.decode_token(&token).unwrap();
        assert_eq!(claims.role, "admin");
    }

    #[test]
    fn test_token_from_other_secret_rejected() {
        let issuer = JwtService::new("issuer-secret-0123456789abcdef", 168);
        let other = JwtService::new("other-secret-0123456789abcdef", 168);
        let token = issuer.create_token("user-1", "a@b.com", "admin").unwrap();
        assert!(
            other.decode_token(&token).is_none(),
            "不同密钥签发的 token 必须校验失败"
        );
    }

    #[test]
    fn test_dev_service_uses_random_secret() {
        let a = JwtService::dev();
        let b = JwtService::dev();
        let token = a.create_token("user-1", "a@b.com", "user").unwrap();
        assert!(
            b.decode_token(&token).is_none(),
            "两个进程内随机密钥不能互相校验"
        );
        assert!(a.decode_token(&token).is_some());
    }
}
