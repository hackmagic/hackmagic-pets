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

    // 写入 repo（PG 或内存），repo 为唯一事实来源
    //
    // 历史缺陷：这里原为 `let _ = repo.create_user(&user).await;`，写入失败被静默吞掉，
    // 于是「表不存在 / 磁盘满 / 唯一约束冲突」都会表现成「注册成功并返回 token」，
    // 而后续任何鉴权接口因查不到用户而 401，排查成本极高。
    // 现在失败即返回 500，让问题在注册这一步就暴露。
    if let Some(repo) = state.repo.as_ref() {
        repo.create_user(&user)
            .await
            .map_err(|e| ApiError::Internal(format!("创建用户失败: {e}")))?;
    }
    // 同时镜像到内存 HashMap：repo 之外的旧路由（/api/users/me、/api/admin/*）读的是
    // 这两个 HashMap，若不镜像，PG 模式下会「只有 repo 有数据」→ 404。
    //
    // 历史缺陷：此处原为反向条件 `if !repo.is_pg()`，导致 PG 模式跳过镜像，
    // 而 users.rs 只读 HashMap → 注册成功后 /api/users/me 必 404。
    // 正确语义是「无论哪种后端都镜像」，内存模式下两者本来就应一致。
    {
        let mut users = state.users.lock().unwrap();
        let mut email_index = state.email_index.lock().unwrap();
        users.insert(user.id.clone(), user.clone());
        email_index.insert(email.clone(), user.id.clone());
    }

    let token = state
        .jwt
        .create_token(&user.id, &user.email, "user")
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
    // 优先查 repo（唯一事实来源），未命中时回退内存 HashMap（兼容镜像/种子数据）
    let from_repo = match state.repo.as_ref() {
        Some(repo) => repo.find_user_by_email(&email).await,
        None => None,
    };
    let user = from_repo
        .or_else(|| {
            let user_id = state.email_index.lock().unwrap().get(&email).cloned()?;
            state.users.lock().unwrap().get(&user_id).cloned()
        })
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
    let token = state
        .jwt
        .create_token(&user.id, &user.email, role)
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
