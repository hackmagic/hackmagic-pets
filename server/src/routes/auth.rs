//! 用户认证：注册 / 登录

use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand_core::OsRng;
use axum::extract::State;
use axum::routing::post;
use axum::{Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};
use crate::jwt;
use crate::models::{User, UserRole};
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
}

#[derive(Debug, Deserialize)]
pub struct RegisterRequest {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub nickname: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
pub struct AuthResponse {
    pub token: String,
    pub user: UserPublic,
}

#[derive(Debug, Serialize)]
pub struct UserPublic {
    pub id: String,
    pub email: String,
    pub nickname: String,
    pub role: String,
}

/// 注册
async fn register(
    State(state): State<AppState>,
    Json(req): Json<RegisterRequest>,
) -> ApiResult<Json<AuthResponse>> {
    if req.email.is_empty() || req.password.is_empty() {
        return Err(ApiError::BadRequest("邮箱和密码不能为空".to_string()));
    }
    if req.password.len() < 6 {
        return Err(ApiError::BadRequest("密码长度至少 6 位".to_string()));
    }

    // 邮箱唯一（优先查 repo）
    let email = req.email.trim().to_lowercase();
    if let Some(repo) = state.repo.as_ref() {
        if repo.find_user_by_email(&email).await.is_some() {
            return Err(ApiError::Conflict("邮箱已注册".to_string()));
        }
    } else if state.email_index.lock().unwrap().contains_key(&email) {
        return Err(ApiError::Conflict("邮箱已注册".to_string()));
    }

    // 哈希密码
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    let hash = argon2
        .hash_password(req.password.as_bytes(), &salt)
        .map_err(|e| ApiError::Internal(format!("密码加密失败: {e}")))?
        .to_string();

    let user = User {
        id: Uuid::new_v4().to_string(),
        email: email.clone(),
        nickname: req.nickname.unwrap_or_else(|| email.split('@').next().unwrap_or("用户").to_string()),
        password_hash: hash,
        role: UserRole::User,
        created_at: Utc::now().timestamp(),
    };

    // 写入 repo（PG 或内存）
    if let Some(repo) = state.repo.as_ref() {
        let _ = repo.create_user(&user).await;
    }
    // 内存模式同步到 HashMap（兼容其他路由）
    if !state.repo.as_ref().map(|r| r.is_pg()).unwrap_or(false) {
        let mut users = state.users.lock().unwrap();
        let mut email_index = state.email_index.lock().unwrap();
        users.insert(user.id.clone(), user.clone());
        email_index.insert(email.clone(), user.id.clone());
    }

    let token = jwt::create_token(&user.id, &user.email, "user")
        .map_err(|e| ApiError::Internal(format!("签发 token 失败: {e}")))?;

    Ok(Json(AuthResponse {
        token,
        user: UserPublic {
            id: user.id,
            email: user.email,
            nickname: user.nickname,
            role: "user".to_string(),
        },
    }))
}

/// 登录
async fn login(
    State(state): State<AppState>,
    Json(req): Json<LoginRequest>,
) -> ApiResult<Json<AuthResponse>> {
    let email = req.email.trim().to_lowercase();
    // 优先查 repo
    let user = if let Some(repo) = state.repo.as_ref() {
        repo.find_user_by_email(&email).await
    } else {
        let user_id = state
            .email_index
            .lock()
            .unwrap()
            .get(&email)
            .cloned()
            .ok_or(ApiError::Unauthorized)?;
        state
            .users
            .lock()
            .unwrap()
            .get(&user_id)
            .cloned()
    }
    .ok_or(ApiError::Unauthorized)?;

    let parsed_hash = PasswordHash::new(&user.password_hash)
        .map_err(|_| ApiError::Internal("密码哈希格式错误".to_string()))?;
    let valid = Argon2::default()
        .verify_password(req.password.as_bytes(), &parsed_hash)
        .is_ok();

    if !valid {
        return Err(ApiError::Unauthorized);
    }

    let role = if user.role == UserRole::Admin { "admin" } else { "user" };
    let token = jwt::create_token(&user.id, &user.email, role)
        .map_err(|e| ApiError::Internal(format!("签发 token 失败: {e}")))?;

    Ok(Json(AuthResponse {
        token,
        user: UserPublic {
            id: user.id,
            email: user.email,
            nickname: user.nickname,
            role: role.to_string(),
        },
    }))
}
