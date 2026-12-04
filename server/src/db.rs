//! 数据库访问层：PostgreSQL 连接池。
//!
//! 生产接入点：配置了 DATABASE_URL 后启用 sqlx 连接池；
//! 未配置或连接失败时，应用仍可降级为内存模式运行（演示/开发）。

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tracing::{info, warn};

/// 建表脚本（按文件名顺序执行）。
///
/// 用 `include_str!` 内联而不是读文件系统：容器镜像里只拷二进制，
/// `migrations/` 不在运行阶段镜像中，运行时读盘必然失败。
const MIGRATIONS: &[(&str, &str)] = &[
    ("001_init.sql", include_str!("../migrations/001_init.sql")),
    ("002_pet_memory.sql", include_str!("../migrations/002_pet_memory.sql")),
    ("003_assistant.sql", include_str!("../migrations/003_assistant.sql")),
    ("004_device_bridge.sql", include_str!("../migrations/004_device_bridge.sql")),
    ("005_pet_game.sql", include_str!("../migrations/005_pet_game.sql")),
];

/// 数据库实例封装（支持未连接状态）
#[derive(Clone, Default)]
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

    /// 执行建表脚本（幂等：脚本本身用 `CREATE TABLE IF NOT EXISTS`）。
    ///
    /// 历史缺陷：仓库里从来没有执行 `migrations/*.sql` 的代码，配了 DATABASE_URL
    /// 连上 PG 后表根本不存在 → `create_user` 静默失败、`find_user` 恒为 None，
    /// 表现为「注册成功但随后所有鉴权接口 401」。CI 的 e2e 正是踩到这个。
    ///
    /// 未连接 PG（内存模式）时直接返回 Ok：内存实现不需要建表。
    pub async fn migrate(&self) -> anyhow::Result<()> {
        let Some(pool) = &self.pool else {
            return Ok(());
        };
        for (name, sql) in MIGRATIONS {
            sqlx::raw_sql(sql)
                .execute(pool)
                .await
                .map_err(|e| anyhow::anyhow!("迁移 {name} 执行失败: {e}"))?;
            info!("migration applied: {name}");
        }
        Ok(())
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

// 默认内存模式（演示）：由 `#[derive(Default)]` 提供

#[cfg(test)]
mod tests {
    use super::*;

    /// 迁移列表不能为空，且顺序稳定（001 建表 → 002 补强依赖 001 的表）。
    #[test]
    fn migrations_are_present_and_ordered() {
        assert_eq!(MIGRATIONS.len(), 5);
        assert_eq!(MIGRATIONS[0].0, "001_init.sql");
        assert_eq!(MIGRATIONS[1].0, "002_pet_memory.sql");
        assert_eq!(MIGRATIONS[2].0, "003_assistant.sql");
        assert_eq!(MIGRATIONS[3].0, "004_device_bridge.sql");
        assert_eq!(MIGRATIONS[4].0, "005_pet_game.sql");
    }

    /// 回归：迁移脚本必须是幂等的。
    ///
    /// 历史缺陷是「根本没有执行迁移的代码」，导致连上 PG 后表不存在，
    /// 注册静默失败、后续鉴权全线 401。补上执行器后，每次进程启动都会重放
    /// 这两个脚本，因此它们必须可以重复执行 —— 这里用文本断言守住这一点，
    /// 避免有人日后新增了不带 IF NOT EXISTS 的 DDL 却没人发现。
    #[test]
    fn migration_sql_is_idempotent() {
        for (name, sql) in MIGRATIONS {
            // 拆成以分号结尾的语句再逐条判断，避免跨行写法（如 INSERT ... ON CONFLICT
            // 分两行）被逐行检查误判。
            for stmt in sql.split(';') {
                let t = stmt.trim_start().to_uppercase();
                if t.is_empty() {
                    continue;
                }
                if t.starts_with("CREATE TABLE")
                    || t.starts_with("CREATE INDEX")
                    || t.starts_with("CREATE UNIQUE INDEX")
                {
                    assert!(
                        t.contains("IF NOT EXISTS"),
                        "{name} 含非幂等 DDL: {}",
                        &stmt.trim()[..stmt.trim().len().min(80)]
                    );
                }
                if t.starts_with("INSERT") {
                    assert!(
                        t.contains("ON CONFLICT"),
                        "{name} 含非幂等 INSERT: {}",
                        &stmt.trim()[..stmt.trim().len().min(80)]
                    );
                }
                assert!(
                    !t.starts_with("ALTER TABLE"),
                    "{name} 顶层出现 ALTER TABLE，请包进幂等 DO 块: {}",
                    &stmt.trim()[..stmt.trim().len().min(80)]
                );
            }
        }
    }

    /// pgvector 必须是可选依赖：缺扩展时迁移不能整体失败。
    ///
    /// CI 的 postgres:16 service container 默认不装 pgvector。若 001 里硬写
    /// `CREATE EXTENSION vector`，建表会在第一句就失败、整个迁移被放弃、
    /// 应用拒绝启动 —— e2e 就是这么全红的。这里锁死「扩展缺失要能降级」。
    #[test]
    fn pgvector_is_optional() {
        let init = MIGRATIONS[0].1;
        assert!(
            !init.contains("CREATE EXTENSION IF NOT EXISTS \"vector\""),
            "001 不得硬性安装 pgvector，否则无扩展的库会整体迁移失败"
        );
        assert!(
            init.contains("pg_extension") && init.contains("extname = 'vector'"),
            "embedding 列/索引应当在检测到 pgvector 后才创建"
        );
        // 列本身必须无条件存在：repo.rs 的 INSERT 显式写了 embedding。
        // 只跳过列会导致 PG 模式写记忆直接报错，比原来更糟。
        assert!(
            init.contains("ADD COLUMN embedding real[]"),
            "无 pgvector 时也要建 embedding 列（降级为 real[]），否则 INSERT 会失败"
        );
    }

    /// 未配置 DATABASE_URL（内存模式）时迁移是空操作，不应报错。
    #[tokio::test]
    async fn migrate_is_noop_without_pool() {
        let db = Database::default();
        assert!(!db.is_connected());
        assert!(db.migrate().await.is_ok());
    }

    /// 迁移脚本必须建出 repo 层实际依赖的全部唯一约束。
    ///
    /// repo.rs 用 `ON CONFLICT (email)` 和 `ON CONFLICT (user_id, asset_id)` 做幂等写入。
    /// PG 要求这些推断列上有**对应列的**唯一约束/索引才算匹配，
    /// 否则运行时报 `no unique or exclusion constraint matching the ON CONFLICT specification`。
    /// 历史上 users 只有 LOWER(email) 表达式索引，不满足该匹配，导致注册 500。
    #[test]
    fn migration_declares_on_conflict_targets() {
        let init = MIGRATIONS[0].1;
        // users.email 必须是列级 UNIQUE（表达式索引不参与 ON CONFLICT 推断）
        assert!(
            init.contains("email         VARCHAR(255) NOT NULL UNIQUE")
                || init.contains("email VARCHAR(255) NOT NULL UNIQUE"),
            "users.email 需要列级 UNIQUE 约束，否则 ON CONFLICT (email) 无法匹配"
        );
        // licenses 的 (user_id, asset_id) 复合唯一
        assert!(
            init.contains("UNIQUE (user_id, asset_id)"),
            "licenses 需要 UNIQUE (user_id, asset_id)，repo 依赖它做幂等授权"
        );
    }

    /// 回归：迁移不得再硬依赖 pgvector。
    #[test]
    fn migration_never_requires_pgvector_extension() {
        let init = MIGRATIONS[0].1;
        assert!(!init.contains("CREATE EXTENSION IF NOT EXISTS \"vector\""));
    }
}
