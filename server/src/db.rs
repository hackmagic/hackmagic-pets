//! 数据库访问层：PostgreSQL 连接池。
//!
//! 生产接入点：配置了 DATABASE_URL 后启用 sqlx 连接池；
//! 未配置或连接失败时，应用仍可降级为内存模式运行（演示/开发）。

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tracing::{info, warn};

/// 数据库实例封装（支持未连接状态）
#[derive(Clone)]
pub struct Database {
    pool: Option<PgPool>,
}

impl Database {
    /// 尝试创建连接池；失败时返回 None（降级为内存模式）
    pub async fn connect(url: &str, max_connections: u32) -> Self {
        match PgPoolOptions::new()
            .max_connections(max_connections)
            .connect(url)
            .await
        {
            Ok(pool) => {
                info!("database connected: PostgreSQL");
                Database { pool: Some(pool) }
            }
            Err(e) => {
                warn!("database unavailable, fallback to in-memory: {e}");
                Database { pool: None }
            }
        }
    }

    /// 获取连接池（生产接入时使用）
    #[allow(dead_code)]
    pub fn pool(&self) -> Option<&PgPool> {
        self.pool.as_ref()
    }

    pub fn is_connected(&self) -> bool {
        self.pool.is_some()
    }

    /// 健康检查
    #[allow(dead_code)]
    pub async fn ping(&self) -> bool {
        match &self.pool {
            Some(pool) => sqlx::query("SELECT 1")
                .execute(pool)
                .await
                .map(|_| true)
                .unwrap_or(false),
            None => false,
        }
    }
}

// 默认内存模式（演示）
impl Default for Database {
    fn default() -> Self {
        Database { pool: None }
    }
}
