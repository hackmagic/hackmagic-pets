use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};

const SECRET: &[u8] = b"hackmagic-pets-jwt-secret-change-in-production";

/// JWT 声明
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,  // user id
    pub email: String,
    pub role: String, // "user" | "admin"
    pub exp: usize,
}

/// 签发 token（7 天有效）
pub fn create_token(user_id: &str, email: &str, role: &str) -> Result<String, jsonwebtoken::errors::Error> {
    let exp = (Utc::now() + Duration::days(7)).timestamp() as usize;
    let claims = Claims {
        sub: user_id.to_string(),
        email: email.to_string(),
        role: role.to_string(),
        exp,
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(SECRET),
    )
}

/// 解码并校验 token
pub fn decode_token(token: &str) -> Option<Claims> {
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(SECRET),
        &Validation::default(),
    )
    .ok()
    .map(|data| data.claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_create_and_decode_token() {
        let token = create_token("user-1", "a@b.com", "user").unwrap();
        let claims = decode_token(&token).unwrap();
        assert_eq!(claims.sub, "user-1");
        assert_eq!(claims.email, "a@b.com");
        assert_eq!(claims.role, "user");
    }

    #[test]
    fn test_decode_invalid_token_returns_none() {
        assert!(decode_token("invalid.token.here").is_none());
    }

    #[test]
    fn test_admin_role_preserved() {
        let token = create_token("admin-1", "admin@x.com", "admin").unwrap();
        let claims = decode_token(&token).unwrap();
        assert_eq!(claims.role, "admin");
    }
}
