//! 持久化访问层（Repository）
//!
//! 统一抽象数据访问：业务路由通过 `AppState::repo()` 访问，
//! 内部自动选择 PostgreSQL 实现或内存降级实现。
//!
//! - PG 连接成功：读写 PostgreSQL
//! - PG 未连接：使用进程内内存存储（演示/开发）
//!
//! 所有方法均为 async，避免阻塞 runtime。
//! 部分方法为渐进迁移预留，允许暂时未使用。
#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use sqlx::PgPool;

use crate::db::Database;
use crate::models::{
    Asset, AssetType, GameProgress, GameRecord, License, Order, OrderStatus, PetMemory, PetProfile,
    StoreItem, StoreStatus, User, UserRole,
};

// ============================================================
// Trait 定义
// ============================================================

#[async_trait]
pub trait UserRepo: Send + Sync {
    async fn create(&self, user: &User) -> anyhow::Result<()>;
    async fn find_by_id(&self, id: &str) -> Option<User>;
    async fn find_by_email(&self, email: &str) -> Option<User>;
    async fn list(&self) -> Vec<User>;
    /// 管理员 seed 专用 UPSERT：按 email 覆盖密码/昵称/角色。
    ///
    /// 用途：迁移脚本预置的占位管理员（`REPLACE_WITH_..._HASH`）需要被真实口令覆盖；
    /// 普通注册路径仍走 [`UserRepo::create`]，不会覆盖既有账号。
    async fn upsert_admin(&self, user: &User) -> anyhow::Result<()>;
}

#[async_trait]
pub trait AssetRepo: Send + Sync {
    async fn create(&self, asset: &Asset) -> anyhow::Result<()>;
    async fn find_by_id(&self, id: &str) -> Option<Asset>;
    async fn list(&self) -> Vec<Asset>;
}

#[async_trait]
pub trait LicenseRepo: Send + Sync {
    async fn create(&self, license: &License) -> anyhow::Result<()>;
    async fn has(&self, user_id: &str, asset_id: &str) -> bool;
    async fn by_user(&self, user_id: &str) -> Vec<License>;
    /// 收回授权（退款/风控用）：删除该用户对该资产的授权
    async fn revoke(&self, user_id: &str, asset_id: &str) -> anyhow::Result<()>;
}

#[async_trait]
pub trait OrderRepo: Send + Sync {
    async fn create(&self, order: &Order) -> anyhow::Result<()>;
    async fn find_by_id(&self, id: &str) -> Option<Order>;
    async fn by_user(&self, user_id: &str) -> Vec<Order>;
    async fn update_status(&self, id: &str, status: OrderStatus) -> anyhow::Result<()>;
}

#[async_trait]
pub trait StoreRepo: Send + Sync {
    async fn create(&self, item: &StoreItem) -> anyhow::Result<()>;
    async fn find_by_id(&self, id: &str) -> Option<StoreItem>;
    async fn by_author(&self, author_id: &str) -> Vec<StoreItem>;
    async fn approved(&self, asset_type: Option<&str>) -> Vec<StoreItem>;
    async fn pending(&self) -> Vec<StoreItem>;
    async fn update_status(&self, id: &str, status: StoreStatus) -> anyhow::Result<()>;
    async fn record_sale(&self, id: &str, revenue: f64) -> anyhow::Result<()>;
}

/// 宠物云记忆/数字遗产（S 级：数据必须落库，重启不丢）
///
/// 表结构见 `migrations/001_init.sql` 的 `pet_profiles` / `pet_memories`：
/// - profile 以 `user_id` 唯一，写入语义为 UPSERT
/// - memory 以 `id` 唯一，`embedding vector(1536)` 暂未接入 pgvector，写入 NULL
#[async_trait]
pub trait PetRepo: Send + Sync {
    async fn save_pet_profile(&self, profile: &PetProfile) -> anyhow::Result<()>;
    async fn find_pet_profile(&self, user_id: &str) -> Option<PetProfile>;
    async fn save_pet_memory(&self, memory: &PetMemory) -> anyhow::Result<()>;
    async fn list_pet_memories(&self, user_id: &str) -> Vec<PetMemory>;
}

/// 单用户记忆保留上限（超出裁剪最旧，与路由层语义一致）
pub const MAX_PET_MEMORIES: usize = 200;

/// 单用户战绩保留上限（超出裁剪最旧，防止长期游玩把表撑爆）
pub const MAX_GAME_RECORDS: usize = 500;

/// 单次查询战绩的默认上限
pub const DEFAULT_GAME_RECORD_LIMIT: usize = 20;

/// 游戏进度与战绩仓储（L4）。
#[async_trait]
pub trait GameRepo: Send + Sync {
    /// 写入一局结果，并原子地累加到进度。
    ///
    /// - `best_score` 取 `max(旧值, 新值)`（多端离线游玩不会把最高分改小）
    /// - `plays` +1、`total_seconds` 累加、`cleared` 按 `outcome == "won"` 置位
    async fn save_game_record(&self, record: &GameRecord) -> anyhow::Result<GameProgress>;

    /// 读取某用户的全部进度（按最近游玩倒序）
    async fn list_game_progress(&self, user_id: &str) -> Vec<GameProgress>;

    /// 读取最近战绩（时间倒序，`limit` 由调用方夹紧）
    async fn list_game_records(&self, user_id: &str, limit: usize) -> Vec<GameRecord>;
}

// 组合 Repository（仅 Repo 实现，避免 blanket 冲突）
pub trait Repository:
    UserRepo + AssetRepo + LicenseRepo + OrderRepo + StoreRepo + PetRepo + GameRepo
{
}

/// 管理后台看板计数。由仓储层直接提供，避免路由层读进程内 HashMap
/// 导致 PG 模式下统计恒 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RepoStats {
    pub users: usize,
    pub assets: usize,
    pub orders: usize,
    pub licenses: usize,
}

// ============================================================
// 内存实现（降级）
// ============================================================

pub struct MemoryRepo {
    users: Arc<Mutex<HashMap<String, User>>>,
    email_index: Arc<Mutex<HashMap<String, String>>>,
    assets: Arc<Mutex<HashMap<String, Asset>>>,
    licenses: Arc<Mutex<HashMap<String, License>>>,
    orders: Arc<Mutex<HashMap<String, Order>>>,
    store_items: Arc<Mutex<HashMap<String, StoreItem>>>,
    /// 宠物档案（user_id -> profile）
    pet_profiles: Arc<Mutex<HashMap<String, PetProfile>>>,
    /// 宠物记忆（user_id -> memories）
    pet_memories: Arc<Mutex<HashMap<String, Vec<PetMemory>>>>,
    /// 游戏进度（user|game|level -> progress）
    game_progress: Arc<Mutex<HashMap<String, GameProgress>>>,
    /// 游戏战绩（user_id -> records，按写入顺序）
    game_records: Arc<Mutex<HashMap<String, Vec<GameRecord>>>>,
}

impl MemoryRepo {
    pub fn new() -> Self {
        MemoryRepo {
            users: Arc::new(Mutex::new(HashMap::new())),
            email_index: Arc::new(Mutex::new(HashMap::new())),
            assets: Arc::new(Mutex::new(HashMap::new())),
            licenses: Arc::new(Mutex::new(HashMap::new())),
            orders: Arc::new(Mutex::new(HashMap::new())),
            store_items: Arc::new(Mutex::new(HashMap::new())),
            pet_profiles: Arc::new(Mutex::new(HashMap::new())),
            pet_memories: Arc::new(Mutex::new(HashMap::new())),
            game_progress: Arc::new(Mutex::new(HashMap::new())),
            game_records: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn seed(&self, users: Vec<User>, assets: Vec<Asset>) {
        {
            let mut map = self.users.lock().unwrap();
            let mut idx = self.email_index.lock().unwrap();
            for u in users {
                idx.insert(u.email.to_lowercase(), u.id.clone());
                map.insert(u.id.clone(), u);
            }
        }
        {
            let mut map = self.assets.lock().unwrap();
            for a in assets {
                map.insert(a.id.clone(), a);
            }
        }
    }

    pub async fn stats(&self) -> RepoStats {
        RepoStats {
            users: self.users.lock().unwrap().len(),
            assets: self.assets.lock().unwrap().len(),
            orders: self.orders.lock().unwrap().len(),
            licenses: self.licenses.lock().unwrap().len(),
        }
    }
}

#[async_trait]
impl UserRepo for MemoryRepo {
    async fn create(&self, user: &User) -> anyhow::Result<()> {
        let mut users = self.users.lock().unwrap();
        let mut idx = self.email_index.lock().unwrap();
        users.insert(user.id.clone(), user.clone());
        idx.insert(user.email.to_lowercase(), user.id.clone());
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<User> {
        self.users.lock().unwrap().get(id).cloned()
    }
    async fn find_by_email(&self, email: &str) -> Option<User> {
        let id = self
            .email_index
            .lock()
            .unwrap()
            .get(&email.to_lowercase())?
            .clone();
        self.users.lock().unwrap().get(&id).cloned()
    }
    async fn list(&self) -> Vec<User> {
        self.users.lock().unwrap().values().cloned().collect()
    }
    async fn upsert_admin(&self, user: &User) -> anyhow::Result<()> {
        let mut users = self.users.lock().unwrap();
        let mut idx = self.email_index.lock().unwrap();
        // 同 email 的旧记录先删除，避免留下两条
        if let Some(old_id) = idx.get(&user.email.to_lowercase()).cloned() {
            users.remove(&old_id);
        }
        users.insert(user.id.clone(), user.clone());
        idx.insert(user.email.to_lowercase(), user.id.clone());
        Ok(())
    }
}

#[async_trait]
impl AssetRepo for MemoryRepo {
    async fn create(&self, asset: &Asset) -> anyhow::Result<()> {
        self.assets.lock().unwrap().insert(asset.id.clone(), asset.clone());
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<Asset> {
        self.assets.lock().unwrap().get(id).cloned()
    }
    async fn list(&self) -> Vec<Asset> {
        self.assets.lock().unwrap().values().cloned().collect()
    }
}

#[async_trait]
impl LicenseRepo for MemoryRepo {
    async fn create(&self, license: &License) -> anyhow::Result<()> {
        self.licenses
            .lock()
            .unwrap()
            .insert(
                format!("lic_{}_{}", license.user_id, license.asset_id),
                license.clone(),
            );
        Ok(())
    }
    async fn has(&self, user_id: &str, asset_id: &str) -> bool {
        self.licenses
            .lock()
            .unwrap()
            .contains_key(&format!("lic_{}_{}", user_id, asset_id))
    }
    async fn by_user(&self, user_id: &str) -> Vec<License> {
        self.licenses
            .lock()
            .unwrap()
            .values()
            .filter(|l| l.user_id == user_id)
            .cloned()
            .collect()
    }
    async fn revoke(&self, user_id: &str, asset_id: &str) -> anyhow::Result<()> {
        let mut licenses = self.licenses.lock().unwrap();
        licenses.retain(|_, l| !(l.user_id == user_id && l.asset_id == asset_id));
        Ok(())
    }
}

#[async_trait]
impl OrderRepo for MemoryRepo {
    async fn create(&self, order: &Order) -> anyhow::Result<()> {
        self.orders.lock().unwrap().insert(order.id.clone(), order.clone());
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<Order> {
        self.orders.lock().unwrap().get(id).cloned()
    }
    async fn by_user(&self, user_id: &str) -> Vec<Order> {
        self.orders
            .lock()
            .unwrap()
            .values()
            .filter(|o| o.user_id == user_id)
            .cloned()
            .collect()
    }
    async fn update_status(&self, id: &str, status: OrderStatus) -> anyhow::Result<()> {
        if let Some(o) = self.orders.lock().unwrap().get_mut(id) {
            o.status = status;
        }
        Ok(())
    }
}

#[async_trait]
impl StoreRepo for MemoryRepo {
    async fn create(&self, item: &StoreItem) -> anyhow::Result<()> {
        self.store_items.lock().unwrap().insert(item.id.clone(), item.clone());
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<StoreItem> {
        self.store_items.lock().unwrap().get(id).cloned()
    }
    async fn by_author(&self, author_id: &str) -> Vec<StoreItem> {
        self.store_items
            .lock()
            .unwrap()
            .values()
            .filter(|i| i.author_id == author_id)
            .cloned()
            .collect()
    }
    async fn approved(&self, asset_type: Option<&str>) -> Vec<StoreItem> {
        self.store_items
            .lock()
            .unwrap()
            .values()
            .filter(|i| {
                i.status == StoreStatus::Approved
                    && (asset_type.is_none()
                        || type_str(i.asset_type).starts_with(asset_type.unwrap_or("")))
            })
            .cloned()
            .collect()
    }
    async fn pending(&self) -> Vec<StoreItem> {
        self.store_items
            .lock()
            .unwrap()
            .values()
            .filter(|i| i.status == StoreStatus::Pending)
            .cloned()
            .collect()
    }
    async fn update_status(&self, id: &str, status: StoreStatus) -> anyhow::Result<()> {
        if let Some(i) = self.store_items.lock().unwrap().get_mut(id) {
            i.status = status;
        }
        Ok(())
    }
    async fn record_sale(&self, id: &str, revenue: f64) -> anyhow::Result<()> {
        if let Some(i) = self.store_items.lock().unwrap().get_mut(id) {
            i.sales += 1;
            i.revenue += revenue;
        }
        Ok(())
    }
}

#[async_trait]
impl PetRepo for MemoryRepo {
    async fn save_pet_profile(&self, profile: &PetProfile) -> anyhow::Result<()> {
        self.pet_profiles
            .lock()
            .unwrap()
            .insert(profile.user_id.clone(), profile.clone());
        Ok(())
    }
    async fn find_pet_profile(&self, user_id: &str) -> Option<PetProfile> {
        self.pet_profiles.lock().unwrap().get(user_id).cloned()
    }
    async fn save_pet_memory(&self, memory: &PetMemory) -> anyhow::Result<()> {
        let mut store = self.pet_memories.lock().unwrap();
        let list = store.entry(memory.user_id.clone()).or_default();
        list.push(memory.clone());
        // 与路由层一致：单用户最多保留 200 条，超出裁剪最旧的
        if list.len() > MAX_PET_MEMORIES {
            list.drain(0..list.len() - MAX_PET_MEMORIES);
        }
        Ok(())
    }
    async fn list_pet_memories(&self, user_id: &str) -> Vec<PetMemory> {
        self.pet_memories
            .lock()
            .unwrap()
            .get(user_id)
            .cloned()
            .unwrap_or_default()
    }
}

/// 进度键：内存实现没有联合主键，用不可见分隔符拼 key。
fn progress_key(user_id: &str, game_id: &str, level_id: &str) -> String {
    format!("{user_id}\u{1}{game_id}\u{1}{level_id}")
}

#[async_trait]
impl GameRepo for MemoryRepo {
    async fn save_game_record(&self, record: &GameRecord) -> anyhow::Result<GameProgress> {
        let key = progress_key(&record.user_id, &record.game_id, &record.level_id);
        let progress = {
            let mut map = self.game_progress.lock().unwrap();
            let entry = map.entry(key).or_insert_with(|| GameProgress {
                user_id: record.user_id.clone(),
                game_id: record.game_id.clone(),
                level_id: record.level_id.clone(),
                best_score: 0,
                plays: 0,
                total_seconds: 0,
                cleared: false,
                updated_at: record.created_at,
            });
            // 与 PG 的 GREATEST / 累加语义保持一致
            entry.best_score = entry.best_score.max(record.score);
            entry.plays = entry.plays.saturating_add(1);
            entry.total_seconds = entry
                .total_seconds
                .saturating_add(record.duration_seconds.max(0));
            entry.cleared = entry.cleared || record.outcome == "won";
            entry.updated_at = entry.updated_at.max(record.created_at);
            entry.clone()
        };

        let mut store = self.game_records.lock().unwrap();
        let list = store.entry(record.user_id.clone()).or_default();
        list.push(record.clone());
        if list.len() > MAX_GAME_RECORDS {
            list.drain(0..list.len() - MAX_GAME_RECORDS);
        }
        Ok(progress)
    }

    async fn list_game_progress(&self, user_id: &str) -> Vec<GameProgress> {
        let mut list: Vec<GameProgress> = self
            .game_progress
            .lock()
            .unwrap()
            .values()
            .filter(|p| p.user_id == user_id)
            .cloned()
            .collect();
        list.sort_by_key(|p| std::cmp::Reverse(p.updated_at));
        list
    }

    async fn list_game_records(&self, user_id: &str, limit: usize) -> Vec<GameRecord> {
        let store = self.game_records.lock().unwrap();
        let Some(list) = store.get(user_id) else {
            return Vec::new();
        };
        // 内存里按写入顺序追加，倒序取最近 limit 条
        list.iter().rev().take(limit).cloned().collect()
    }
}

// ============================================================
// PostgreSQL 实现
// ============================================================

pub struct PgRepo {
    pool: PgPool,
}

impl PgRepo {
    pub fn new(pool: PgPool) -> Self {
        PgRepo { pool }
    }

    async fn count(&self, table: &str) -> usize {
        // table 只来自下面硬编码的常量，不接受外部输入，无 SQL 注入面
        let sql = format!("SELECT COUNT(*) FROM {table}");
        sqlx::query_scalar::<_, i64>(&sql)
            .fetch_one(&self.pool)
            .await
            .unwrap_or_else(|e| {
                tracing::warn!("PG 统计查询 {table} 失败，按 0 处理: {e}");
                0
            }) as usize
    }

    pub async fn stats(&self) -> RepoStats {
        RepoStats {
            users: self.count("users").await,
            assets: self.count("assets").await,
            orders: self.count("orders").await,
            licenses: self.count("licenses").await,
        }
    }
}

fn user_from_row(r: (String, String, String, String, String, i64)) -> User {
    User {
        id: r.0,
        email: r.1,
        nickname: r.2,
        password_hash: r.3,
        role: if r.4 == "admin" { UserRole::Admin } else { UserRole::User },
        created_at: r.5,
    }
}

#[async_trait]
impl UserRepo for PgRepo {
    async fn create(&self, user: &User) -> anyhow::Result<()> {
        let role = match user.role {
            UserRole::User => "user",
            UserRole::Admin => "admin",
        };
        sqlx::query(
            // $1 显式转 uuid：模型里 id 是 String，sqlx 会按 TEXT 绑定，
            // 而 users.id 是 UUID 列，PG 不做隐式转换 → 报
            // `column "id" is of type uuid but expression is of type text`。
            // 用 $1::uuid 让 PG 在服务端转换，比改模型类型影响面小得多。
            "INSERT INTO users (id, email, password_hash, nickname, role) VALUES ($1::uuid,$2,$3,$4,$5)
             ON CONFLICT (email) DO NOTHING",
        )
        .bind(&user.id)
        .bind(&user.email)
        .bind(&user.password_hash)
        .bind(&user.nickname)
        .bind(role)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<User> {
        sqlx::query_as::<_, (String, String, String, String, String, i64)>(
            "SELECT id::text, email, nickname, password_hash, role, created_at FROM users WHERE id = $1::uuid",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(user_from_row)
    }
    async fn find_by_email(&self, email: &str) -> Option<User> {
        sqlx::query_as::<_, (String, String, String, String, String, i64)>(
            "SELECT id::text, email, nickname, password_hash, role, created_at FROM users WHERE LOWER(email) = LOWER($1)",
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(user_from_row)
    }
    async fn list(&self) -> Vec<User> {
        sqlx::query_as::<_, (String, String, String, String, String, i64)>(
            "SELECT id::text, email, nickname, password_hash, role, created_at FROM users",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(user_from_row)
        .collect()
    }
    async fn upsert_admin(&self, user: &User) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO users (id, email, password_hash, nickname, role) VALUES ($1::uuid,$2,$3,$4,'admin')
             ON CONFLICT (email) DO UPDATE
             SET password_hash = EXCLUDED.password_hash,
                 nickname = EXCLUDED.nickname,
                 role = 'admin'",
        )
        .bind(&user.id)
        .bind(&user.email)
        .bind(&user.password_hash)
        .bind(&user.nickname)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

fn asset_from_row(r: (String, String, String, String, f64, String, i32)) -> Asset {
    Asset {
        id: r.0,
        name: r.1,
        asset_type: parse_type(&r.2),
        author_id: r.3,
        price: r.4,
        storage_key: r.5,
        version: r.6 as u32,
        approved: true,
    }
}

#[async_trait]
impl AssetRepo for PgRepo {
    async fn create(&self, asset: &Asset) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO assets (id, name, asset_type, author_id, price, storage_key, version, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'approved')",
        )
        .bind(&asset.id)
        .bind(&asset.name)
        .bind(type_str(asset.asset_type))
        .bind(&asset.author_id)
        .bind(asset.price)
        .bind(&asset.storage_key)
        .bind(asset.version as i32)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<Asset> {
        sqlx::query_as::<_, (String, String, String, String, f64, String, i32)>(
            "SELECT id::text, name, asset_type, author_id::text, price::float8, storage_key, version FROM assets WHERE id = $1::uuid",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(asset_from_row)
    }
    async fn list(&self) -> Vec<Asset> {
        sqlx::query_as::<_, (String, String, String, String, f64, String, i32)>(
            "SELECT id::text, name, asset_type, author_id::text, price::float8, storage_key, version FROM assets",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(asset_from_row)
        .collect()
    }
}

#[async_trait]
impl LicenseRepo for PgRepo {
    async fn create(&self, license: &License) -> anyhow::Result<()> {
        sqlx::query(
            // licenses.id 在模型层是 `lic_{user_id}_{asset_id}` 形式的**复合字符串**
            // （内存实现靠它保证同一用户对同一资产只有一条授权），但表上是 UUID 列，
            // 直接绑定会报 `invalid input syntax for type uuid`。
            // 这里让 PG 自己生成行 id（DEFAULT gen_random_uuid()），
            // 唯一性改由下面的 UNIQUE(user_id, asset_id) 约束保证 —— 语义等价，
            // 且 lic_* 这个模型层 id 仍然保留在内存实现里，不影响任何读取路径。
            // granted_at 是 TIMESTAMPTZ，模型里存 epoch 秒(i64)，用 to_timestamp 转换。
            "INSERT INTO licenses (user_id, asset_id, granted_at, source)
             VALUES ($1::uuid,$2::uuid,to_timestamp($3::double precision),'purchase')
             ON CONFLICT (user_id, asset_id) DO NOTHING",
        )
        .bind(&license.user_id)
        .bind(&license.asset_id)
        .bind(license.granted_at as f64)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn has(&self, user_id: &str, asset_id: &str) -> bool {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM licenses WHERE user_id = $1::uuid AND asset_id = $2::uuid",
        )
        .bind(user_id)
        .bind(asset_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or(0)
            > 0
    }
    async fn by_user(&self, user_id: &str) -> Vec<License> {
        sqlx::query_as::<_, (String, String, String, i64)>(
            "SELECT id::text, user_id::text, asset_id::text, granted_at FROM licenses WHERE user_id = $1::uuid",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(|r| License {
            id: r.0,
            user_id: r.1,
            asset_id: r.2,
            granted_at: r.3,
            expires_at: None,
        })
        .collect()
    }
    async fn revoke(&self, user_id: &str, asset_id: &str) -> anyhow::Result<()> {
        sqlx::query("DELETE FROM licenses WHERE user_id = $1::uuid AND asset_id = $2::uuid")
            .bind(user_id)
            .bind(asset_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

fn order_status_str(s: &OrderStatus) -> &'static str {
    match s {
        OrderStatus::Pending => "pending",
        OrderStatus::Paid => "paid",
        OrderStatus::Cancelled => "cancelled",
        OrderStatus::Refunded => "refunded",
    }
}

fn order_from_row(r: (String, String, String, f64, String, i64)) -> Order {
    Order {
        id: r.0,
        user_id: r.1,
        item: r.2,
        amount: r.3,
        status: match r.4.as_str() {
            "paid" => OrderStatus::Paid,
            "cancelled" => OrderStatus::Cancelled,
            "refunded" => OrderStatus::Refunded,
            _ => OrderStatus::Pending,
        },
        created_at: r.5,
    }
}

#[async_trait]
impl OrderRepo for PgRepo {
    async fn create(&self, order: &Order) -> anyhow::Result<()> {
        sqlx::query(
            // id/user_id 是 UUID 列；order_no 是 VARCHAR，绑定前文 id 字符串本身
            "INSERT INTO orders (id, user_id, order_no, item_type, item_id, amount, status)
             VALUES ($1::uuid,$2::uuid,$3,'asset',$4,$5,$6)",
        )
        .bind(&order.id)
        .bind(&order.user_id)
        .bind(&order.id)
        .bind(&order.item)
        .bind(order.amount)
        .bind(order_status_str(&order.status))
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<Order> {
        sqlx::query_as::<_, (String, String, String, f64, String, i64)>(
            "SELECT id::text, user_id::text, item_id, amount::float8, status, created_at FROM orders WHERE id = $1::uuid",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(order_from_row)
    }
    async fn by_user(&self, user_id: &str) -> Vec<Order> {
        sqlx::query_as::<_, (String, String, String, f64, String, i64)>(
            "SELECT id::text, user_id::text, item_id, amount::float8, status, created_at FROM orders WHERE user_id = $1::uuid",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(order_from_row)
        .collect()
    }
    async fn update_status(&self, id: &str, status: OrderStatus) -> anyhow::Result<()> {
        sqlx::query("UPDATE orders SET status = $2 WHERE id = $1::uuid")
            .bind(id)
            .bind(order_status_str(&status))
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

fn store_status_str(s: &StoreStatus) -> &'static str {
    match s {
        StoreStatus::Pending => "pending",
        StoreStatus::Approved => "approved",
        StoreStatus::Rejected => "rejected",
        StoreStatus::Offline => "offline",
    }
}

fn store_from_row(r: (String, String, String, String, String, f64, f64, String, i32, f64)) -> StoreItem {
    StoreItem {
        id: r.0,
        name: r.1,
        asset_type: parse_type(&r.2),
        author_id: r.3,
        author_name: String::new(),
        description: r.4,
        price: r.5,
        pack_data: serde_json::Value::Null,
        share_ratio: r.6,
        status: parse_store_status(&r.7),
        sales: r.8 as u32,
        revenue: r.9,
        created_at: 0,
    }
}

#[async_trait]
impl StoreRepo for PgRepo {
    async fn create(&self, item: &StoreItem) -> anyhow::Result<()> {
        sqlx::query(
            // id/author_id 是 UUID 列，显式转换（原因同 users.create）
            "INSERT INTO assets (id, name, asset_type, author_id, description, price, storage_key, status, share_ratio, metadata)
             VALUES ($1::uuid,$2,$3,$4::uuid,$5,$6,$7,$8,$9,$10)",
        )
        .bind(&item.id)
        .bind(&item.name)
        .bind(type_str(item.asset_type))
        .bind(&item.author_id)
        .bind(&item.description)
        .bind(item.price)
        .bind(format!("packs/{}", item.id))
        .bind(store_status_str(&item.status))
        .bind(item.share_ratio)
        .bind(sqlx::types::Json(&item.pack_data))
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn find_by_id(&self, id: &str) -> Option<StoreItem> {
        sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
            "SELECT id::text, name, asset_type, author_id::text, description, price::float8, share_ratio::float8, status, sales, revenue::float8 FROM assets WHERE id = $1::uuid",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(store_from_row)
    }
    async fn by_author(&self, author_id: &str) -> Vec<StoreItem> {
        sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
            "SELECT id::text, name, asset_type, author_id::text, description, price::float8, share_ratio::float8, status, sales, revenue::float8 FROM assets WHERE author_id = $1::uuid",
        )
        .bind(author_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(store_from_row)
        .collect()
    }
    async fn approved(&self, asset_type: Option<&str>) -> Vec<StoreItem> {
        let query = if let Some(t) = asset_type {
            sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
                "SELECT id::text, name, asset_type, author_id::text, description, price::float8, share_ratio::float8, status, sales, revenue::float8 FROM assets WHERE status='approved' AND asset_type=$1",
            )
            .bind(t)
            .fetch_all(&self.pool)
        } else {
            sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
                "SELECT id::text, name, asset_type, author_id::text, description, price::float8, share_ratio::float8, status, sales, revenue::float8 FROM assets WHERE status='approved'",
            )
            .fetch_all(&self.pool)
        };
        query
            .await
            .unwrap_or_else(|e| {
                tracing::warn!("PG 查询失败，降级为空结果: {e}");
                Default::default()
            })
            .into_iter()
            .map(store_from_row)
            .collect()
    }
    async fn pending(&self) -> Vec<StoreItem> {
        sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
            "SELECT id::text, name, asset_type, author_id::text, description, price::float8, share_ratio::float8, status, sales, revenue::float8 FROM assets WHERE status='pending'",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(store_from_row)
        .collect()
    }
    async fn update_status(&self, id: &str, status: StoreStatus) -> anyhow::Result<()> {
        sqlx::query("UPDATE assets SET status = $2 WHERE id = $1::uuid")
            .bind(id)
            .bind(store_status_str(&status))
            .execute(&self.pool)
            .await?;
        Ok(())
    }
    async fn record_sale(&self, id: &str, revenue: f64) -> anyhow::Result<()> {
        sqlx::query("UPDATE assets SET sales = sales + 1, revenue = revenue + $2 WHERE id = $1::uuid")
            .bind(id)
            .bind(revenue)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

// ---------- 宠物云记忆/数字遗产（PG） ----------

/// `pet_profiles.model_id` / `skin_id` 是 UUID 外键列。
///
/// 模型层这两个字段是自由字符串（纯内存演示模式下会是 `asset_1` 这类非 UUID 值），
/// 因此写入前做一次 UUID 解析：无法解析时写 NULL，避免 PG 报
/// `invalid input syntax for type uuid`。读取时 NULL 还原为空字符串，保持
/// 「空串 = 未设置」的既有语义。
fn parse_uuid_opt(s: &str) -> Option<uuid::Uuid> {
    if s.is_empty() {
        return None;
    }
    match uuid::Uuid::parse_str(s) {
        Ok(u) => Some(u),
        Err(_) => {
            tracing::warn!("pet profile 字段不是合法 UUID，按 NULL 落库: {s}");
            None
        }
    }
}

/// `pet_profiles` 查询行：user_id, pet_name, model_id, skin_id, state, config, updated_at
type PetProfileRow = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<sqlx::types::Json<serde_json::Value>>,
    Option<sqlx::types::Json<serde_json::Value>>,
    i64,
);

fn pet_profile_from_row(r: PetProfileRow) -> PetProfile {
    PetProfile {
        user_id: r.0,
        pet_name: r.1.unwrap_or_default(),
        model_id: r.2.unwrap_or_default(),
        skin_id: r.3.unwrap_or_default(),
        state: r.4.map(|j| j.0).unwrap_or_else(|| serde_json::json!({})),
        config: r.5.map(|j| j.0).unwrap_or_else(|| serde_json::json!({})),
        updated_at: r.6,
    }
}

#[async_trait]
impl PetRepo for PgRepo {
    async fn save_pet_profile(&self, profile: &PetProfile) -> anyhow::Result<()> {
        // UPSERT on user_id：与表上 UNIQUE(user_id) 约束一致
        sqlx::query(
            "INSERT INTO pet_profiles (user_id, pet_name, model_id, skin_id, state, config, updated_at)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, to_timestamp($7::double precision))
             ON CONFLICT (user_id) DO UPDATE SET
                pet_name   = EXCLUDED.pet_name,
                model_id   = EXCLUDED.model_id,
                skin_id    = EXCLUDED.skin_id,
                state      = EXCLUDED.state,
                config     = EXCLUDED.config,
                updated_at = EXCLUDED.updated_at",
        )
        .bind(&profile.user_id)
        .bind(&profile.pet_name)
        .bind(parse_uuid_opt(&profile.model_id))
        .bind(parse_uuid_opt(&profile.skin_id))
        .bind(sqlx::types::Json(&profile.state))
        .bind(sqlx::types::Json(&profile.config))
        .bind(profile.updated_at as f64)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn find_pet_profile(&self, user_id: &str) -> Option<PetProfile> {
        sqlx::query_as::<_, PetProfileRow>(
            "SELECT user_id::text, pet_name, model_id::text, skin_id::text, state, config,
                    EXTRACT(EPOCH FROM updated_at)::bigint
             FROM pet_profiles WHERE user_id = $1::uuid",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(pet_profile_from_row)
    }

    async fn save_pet_memory(&self, memory: &PetMemory) -> anyhow::Result<()> {
        // id 由调用方生成（UUID 字符串）；非法 id 兜底重新生成，避免整条记忆写不进去。
        let id = uuid::Uuid::parse_str(&memory.id).unwrap_or_else(|_| uuid::Uuid::new_v4());
        // pet_id 关联 pet_profiles(id)：PetProfile 模型不含 id 字段，改用子查询按 user_id 关联；
        // 用户尚未保存 profile 时子查询返回 NULL（列本身可空）。
        // embedding vector(1536) 未接入 pgvector（sqlx 无 vector 类型绑定），写 NULL。
        sqlx::query(
            "INSERT INTO pet_memories (id, user_id, pet_id, memory_type, content, embedding, importance, created_at)
             VALUES (
                $1, $2::uuid,
                (SELECT id FROM pet_profiles WHERE user_id = $2::uuid),
                $3, $4, NULL, $5, to_timestamp($6::double precision)
             )
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(id)
        .bind(&memory.user_id)
        .bind(&memory.memory_type)
        .bind(&memory.content)
        .bind(memory.importance as f32)
        .bind(memory.created_at as f64)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn list_pet_memories(&self, user_id: &str) -> Vec<PetMemory> {
        sqlx::query_as::<_, (String, String, String, String, f32, i64)>(
            "SELECT id::text, user_id::text, memory_type, content, importance,
                    EXTRACT(EPOCH FROM created_at)::bigint
             FROM pet_memories WHERE user_id = $1::uuid
             ORDER BY created_at ASC, id ASC
             LIMIT $2",
        )
        .bind(user_id)
        .bind(MAX_PET_MEMORIES as i64)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(|r| PetMemory {
            id: r.0,
            user_id: r.1,
            memory_type: r.2,
            content: r.3,
            importance: r.4 as f64,
            created_at: r.5,
        })
        .collect()
    }
}

#[async_trait]
impl GameRepo for PgRepo {
    async fn save_game_record(&self, record: &GameRecord) -> anyhow::Result<GameProgress> {
        // id 由调用方生成；非法 id 兜底重新生成，避免整局战绩写不进去
        let id = uuid::Uuid::parse_str(&record.id).unwrap_or_else(|_| uuid::Uuid::new_v4());

        sqlx::query(
            "INSERT INTO pet_game_records
                (id, user_id, game_id, level_id, mode, outcome, score, duration_seconds, created_at)
             VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, to_timestamp($9::double precision))
             ON CONFLICT (id) DO NOTHING",
        )
        .bind(id)
        .bind(&record.user_id)
        .bind(&record.game_id)
        .bind(&record.level_id)
        .bind(&record.mode)
        .bind(&record.outcome)
        .bind(record.score)
        .bind(record.duration_seconds)
        .bind(record.created_at as f64)
        .execute(&self.pool)
        .await?;

        // 进度累加与战绩写入放在同一请求里：一条 SQL 完成 UPSERT，
        // 避免「战绩写成功、进度没更新」的半成功状态。
        let row = sqlx::query_as::<_, (String, String, String, i64, i64, i64, bool, i64)>(
            "INSERT INTO pet_game_progress
                (user_id, game_id, level_id, best_score, plays, total_seconds, cleared, updated_at)
             VALUES ($1::uuid, $2, $3, $4, 1, $5, $6, to_timestamp($7::double precision))
             ON CONFLICT (user_id, game_id, level_id) DO UPDATE SET
                best_score    = GREATEST(pet_game_progress.best_score, EXCLUDED.best_score),
                plays         = pet_game_progress.plays + 1,
                total_seconds = pet_game_progress.total_seconds + EXCLUDED.total_seconds,
                cleared       = pet_game_progress.cleared OR EXCLUDED.cleared,
                updated_at    = GREATEST(pet_game_progress.updated_at, EXCLUDED.updated_at)
             RETURNING user_id::text, game_id, level_id, best_score, plays, total_seconds,
                       cleared, EXTRACT(EPOCH FROM updated_at)::bigint",
        )
        .bind(&record.user_id)
        .bind(&record.game_id)
        .bind(&record.level_id)
        .bind(record.score)
        .bind(record.duration_seconds.max(0))
        .bind(record.outcome == "won")
        .bind(record.created_at as f64)
        .fetch_one(&self.pool)
        .await?;

        Ok(GameProgress {
            user_id: row.0,
            game_id: row.1,
            level_id: row.2,
            best_score: row.3,
            plays: row.4.clamp(0, u32::MAX as i64) as u32,
            total_seconds: row.5,
            cleared: row.6,
            updated_at: row.7,
        })
    }

    async fn list_game_progress(&self, user_id: &str) -> Vec<GameProgress> {
        sqlx::query_as::<_, (String, String, String, i64, i64, i64, bool, i64)>(
            "SELECT user_id::text, game_id, level_id, best_score, plays, total_seconds,
                    cleared, EXTRACT(EPOCH FROM updated_at)::bigint
             FROM pet_game_progress
             WHERE user_id = $1::uuid
             ORDER BY updated_at DESC",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询游戏进度失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(|r| GameProgress {
            user_id: r.0,
            game_id: r.1,
            level_id: r.2,
            best_score: r.3,
            plays: r.4.clamp(0, u32::MAX as i64) as u32,
            total_seconds: r.5,
            cleared: r.6,
            updated_at: r.7,
        })
        .collect()
    }

    async fn list_game_records(&self, user_id: &str, limit: usize) -> Vec<GameRecord> {
        sqlx::query_as::<_, (String, String, String, String, String, String, i64, i64, i64)>(
            "SELECT id::text, user_id::text, game_id, level_id, mode, outcome, score,
                    duration_seconds, EXTRACT(EPOCH FROM created_at)::bigint
             FROM pet_game_records
             WHERE user_id = $1::uuid
             ORDER BY created_at DESC, id DESC
             LIMIT $2",
        )
        .bind(user_id)
        .bind(limit as i64)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_else(|e| {
            tracing::warn!("PG 查询游戏战绩失败，降级为空结果: {e}");
            Default::default()
        })
        .into_iter()
        .map(|r| GameRecord {
            id: r.0,
            user_id: r.1,
            game_id: r.2,
            level_id: r.3,
            mode: r.4,
            outcome: r.5,
            score: r.6,
            duration_seconds: r.7,
            created_at: r.8,
        })
        .collect()
    }
}

fn parse_type(s: &str) -> AssetType {    match s {
        "model" => AssetType::Model,
        "action" => AssetType::Action,
        "music" => AssetType::Music,
        _ => AssetType::Skin,
    }
}

fn parse_store_status(s: &str) -> StoreStatus {
    match s {
        "approved" => StoreStatus::Approved,
        "rejected" => StoreStatus::Rejected,
        "offline" => StoreStatus::Offline,
        _ => StoreStatus::Pending,
    }
}

fn type_str(t: AssetType) -> &'static str {
    use AssetType::*;
    match t {
        Model => "model",
        Action => "action",
        Music => "music",
        Skin => "skin",
    }
}

// ============================================================
// 统一 Repository 入口
// ============================================================

#[derive(Clone)]
pub enum RepoInner {
    Memory(Arc<MemoryRepo>),
    Pg(Arc<PgRepo>),
}

#[derive(Clone)]
pub struct Repo {
    inner: RepoInner,
}

impl Repo {
    pub fn from_database(db: &Database) -> Self {
        if let Some(pool) = db.pool() {
            tracing::info!("repository: PostgreSQL");
            Repo {
                inner: RepoInner::Pg(Arc::new(PgRepo::new(pool.clone()))),
            }
        } else {
            tracing::warn!("repository: in-memory (fallback)");
            Repo {
                inner: RepoInner::Memory(Arc::new(MemoryRepo::new())),
            }
        }
    }

    /// 内存实现引用（种子数据用）
    pub fn as_memory(&self) -> Option<Arc<MemoryRepo>> {
        match &self.inner {
            RepoInner::Memory(m) => Some(m.clone()),
            RepoInner::Pg(_) => None,
        }
    }

    pub fn is_pg(&self) -> bool {
        matches!(self.inner, RepoInner::Pg(_))
    }

    // ---------- 具体类型辅助方法（消除同名方法歧义） ----------

    /// 看板统计：PG 与内存实现都从这里读数，路由层不再直接碰 HashMap
    pub async fn stats(&self) -> RepoStats {
        match &self.inner {
            RepoInner::Pg(p) => p.stats().await,
            RepoInner::Memory(m) => m.stats().await,
        }
    }

    pub async fn list_users(&self) -> Vec<User> {
        UserRepo::list(self).await
    }

    pub async fn list_assets(&self) -> Vec<Asset> {
        AssetRepo::list(self).await
    }

    pub async fn find_user(&self, id: &str) -> Option<User> {
        UserRepo::find_by_id(self, id).await
    }

    pub async fn find_user_by_email(&self, email: &str) -> Option<User> {
        UserRepo::find_by_email(self, email).await
    }

    pub async fn create_user(&self, user: &User) -> anyhow::Result<()> {
        UserRepo::create(self, user).await
    }

    /// 管理员 seed：按 email UPSERT（覆盖迁移脚本里的占位口令）
    pub async fn upsert_admin_user(&self, user: &User) -> anyhow::Result<()> {
        UserRepo::upsert_admin(self, user).await
    }

    pub async fn create_store_item(&self, item: &StoreItem) -> anyhow::Result<()> {
        StoreRepo::create(self, item).await
    }

    pub async fn find_store_item(&self, id: &str) -> Option<StoreItem> {
        StoreRepo::find_by_id(self, id).await
    }

    pub async fn create_order(&self, order: &Order) -> anyhow::Result<()> {
        OrderRepo::create(self, order).await
    }

    pub async fn create_license(&self, license: &License) -> anyhow::Result<()> {
        LicenseRepo::create(self, license).await
    }

    pub async fn has_license(&self, user_id: &str, asset_id: &str) -> bool {
        LicenseRepo::has(self, user_id, asset_id).await
    }

    /// 收回授权（退款 / 风控）。PG 与内存实现均会真正删除记录。
    pub async fn revoke_license(&self, user_id: &str, asset_id: &str) -> anyhow::Result<()> {
        LicenseRepo::revoke(self, user_id, asset_id).await
    }

    /// 按 id 查内置资源（服务端定价用）
    pub async fn find_asset(&self, id: &str) -> Option<Asset> {
        AssetRepo::find_by_id(self, id).await
    }

    pub async fn approved_items(&self, asset_type: Option<&str>) -> Vec<StoreItem> {
        StoreRepo::approved(self, asset_type).await
    }

    pub async fn pending_items(&self) -> Vec<StoreItem> {
        StoreRepo::pending(self).await
    }

    pub async fn update_store_status(&self, id: &str, status: StoreStatus) -> anyhow::Result<()> {
        StoreRepo::update_status(self, id, status).await
    }

    pub async fn record_sale(&self, id: &str, revenue: f64) -> anyhow::Result<()> {
        StoreRepo::record_sale(self, id, revenue).await
    }

    pub async fn find_order(&self, id: &str) -> Option<Order> {
        OrderRepo::find_by_id(self, id).await
    }

    pub async fn update_order_status(&self, id: &str, status: OrderStatus) -> anyhow::Result<()> {
        OrderRepo::update_status(self, id, status).await
    }

    // ---------- 宠物云记忆/数字遗产 ----------

    pub async fn save_pet_profile(&self, profile: &PetProfile) -> anyhow::Result<()> {
        PetRepo::save_pet_profile(self, profile).await
    }

    pub async fn find_pet_profile(&self, user_id: &str) -> Option<PetProfile> {
        PetRepo::find_pet_profile(self, user_id).await
    }

    pub async fn save_pet_memory(&self, memory: &PetMemory) -> anyhow::Result<()> {
        PetRepo::save_pet_memory(self, memory).await
    }

    pub async fn list_pet_memories(&self, user_id: &str) -> Vec<PetMemory> {
        PetRepo::list_pet_memories(self, user_id).await
    }

    // ---------- 宠物游戏进度/战绩（L4） ----------

    pub async fn save_game_record(&self, record: &GameRecord) -> anyhow::Result<GameProgress> {
        GameRepo::save_game_record(self, record).await
    }

    pub async fn list_game_progress(&self, user_id: &str) -> Vec<GameProgress> {
        GameRepo::list_game_progress(self, user_id).await
    }

    pub async fn list_game_records(&self, user_id: &str, limit: usize) -> Vec<GameRecord> {
        GameRepo::list_game_records(self, user_id, limit).await
    }
}

macro_rules! impl_repo {
    ($trait:ident; $($method:ident($($arg:ident : $ty:ty),*) -> $ret:ty;)*) => {
        #[async_trait]
        impl $trait for Repo {
            $(async fn $method(&self, $($arg: $ty),*) -> $ret {
                match &self.inner {
                    RepoInner::Memory(m) => <MemoryRepo as $trait>::$method(m, $($arg),*).await,
                    RepoInner::Pg(p) => <PgRepo as $trait>::$method(p, $($arg),*).await,
                }
            })*
        }
    };
}

impl_repo!(UserRepo;
    create(user: &User) -> anyhow::Result<()>;
    find_by_id(id: &str) -> Option<User>;
    find_by_email(email: &str) -> Option<User>;
    list() -> Vec<User>;
    upsert_admin(user: &User) -> anyhow::Result<()>;
);

impl_repo!(AssetRepo;
    create(asset: &Asset) -> anyhow::Result<()>;
    find_by_id(id: &str) -> Option<Asset>;
    list() -> Vec<Asset>;
);

impl_repo!(LicenseRepo;
    create(license: &License) -> anyhow::Result<()>;
    has(user_id: &str, asset_id: &str) -> bool;
    by_user(user_id: &str) -> Vec<License>;
    revoke(user_id: &str, asset_id: &str) -> anyhow::Result<()>;
);

impl_repo!(OrderRepo;
    create(order: &Order) -> anyhow::Result<()>;
    find_by_id(id: &str) -> Option<Order>;
    by_user(user_id: &str) -> Vec<Order>;
    update_status(id: &str, status: OrderStatus) -> anyhow::Result<()>;
);

impl_repo!(StoreRepo;
    create(item: &StoreItem) -> anyhow::Result<()>;
    find_by_id(id: &str) -> Option<StoreItem>;
    by_author(author_id: &str) -> Vec<StoreItem>;
    approved(asset_type: Option<&str>) -> Vec<StoreItem>;
    pending() -> Vec<StoreItem>;
    update_status(id: &str, status: StoreStatus) -> anyhow::Result<()>;
    record_sale(id: &str, revenue: f64) -> anyhow::Result<()>;
);

impl_repo!(PetRepo;
    save_pet_profile(profile: &PetProfile) -> anyhow::Result<()>;
    find_pet_profile(user_id: &str) -> Option<PetProfile>;
    save_pet_memory(memory: &PetMemory) -> anyhow::Result<()>;
    list_pet_memories(user_id: &str) -> Vec<PetMemory>;
);

impl_repo!(GameRepo;
    save_game_record(record: &GameRecord) -> anyhow::Result<GameProgress>;
    list_game_progress(user_id: &str) -> Vec<GameProgress>;
    list_game_records(user_id: &str, limit: usize) -> Vec<GameRecord>;
);

impl Repository for Repo {}

#[cfg(test)]
impl Repo {
    /// 测试用：构造纯内存实现（不连 PG），用于验证「repo 存在」时的路由行为。
    pub fn memory_for_tests() -> Self {
        Repo {
            inner: RepoInner::Memory(Arc::new(MemoryRepo::new())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(user_id: &str, pet_name: &str) -> PetProfile {
        PetProfile {
            user_id: user_id.to_string(),
            pet_name: pet_name.to_string(),
            model_id: String::new(),
            skin_id: String::new(),
            state: serde_json::json!({}),
            config: serde_json::json!({}),
            updated_at: 1,
        }
    }

    fn memory(user_id: &str, content: &str, created_at: i64) -> PetMemory {
        PetMemory {
            id: uuid::Uuid::new_v4().to_string(),
            user_id: user_id.to_string(),
            memory_type: "fact".to_string(),
            content: content.to_string(),
            importance: 0.5,
            created_at,
        }
    }

    /// 内存实现：profile 以 user_id 为键 UPSERT，不产生重复记录
    #[tokio::test]
    async fn memory_repo_pet_profile_upsert_on_user_id() {
        let repo = MemoryRepo::new();
        repo.save_pet_profile(&profile("u1", "旧名字")).await.unwrap();
        repo.save_pet_profile(&profile("u1", "新名字")).await.unwrap();

        let got = repo.find_pet_profile("u1").await.unwrap();
        assert_eq!(got.pet_name, "新名字");
        assert!(repo.find_pet_profile("u2").await.is_none());
    }

    /// 内存实现：记忆按用户隔离，并按写入顺序返回
    #[tokio::test]
    async fn memory_repo_pet_memories_isolated_and_ordered() {
        let repo = MemoryRepo::new();
        repo.save_pet_memory(&memory("u1", "a", 1)).await.unwrap();
        repo.save_pet_memory(&memory("u1", "b", 2)).await.unwrap();
        repo.save_pet_memory(&memory("u2", "c", 3)).await.unwrap();

        let list = repo.list_pet_memories("u1").await;
        assert_eq!(
            list.iter().map(|m| m.content.as_str()).collect::<Vec<_>>(),
            vec!["a", "b"]
        );
        assert_eq!(repo.list_pet_memories("u2").await.len(), 1);
        assert!(repo.list_pet_memories("u3").await.is_empty());
    }

    /// 内存实现：超过上限裁剪最旧，保留最新 MAX_PET_MEMORIES 条
    #[tokio::test]
    async fn memory_repo_pet_memories_capped() {
        let repo = MemoryRepo::new();
        for i in 0..(MAX_PET_MEMORIES + 3) {
            repo.save_pet_memory(&memory("u1", &format!("m{i}"), i as i64))
                .await
                .unwrap();
        }
        let list = repo.list_pet_memories("u1").await;
        assert_eq!(list.len(), MAX_PET_MEMORIES);
        assert_eq!(list.last().unwrap().content, format!("m{}", MAX_PET_MEMORIES + 2));
    }

    /// 非 UUID 的 model_id/skin_id 在 PG 落库时应降级为 NULL（不 panic）
    #[test]
    fn parse_uuid_opt_accepts_only_valid_uuid() {
        assert!(parse_uuid_opt("").is_none());
        assert!(parse_uuid_opt("asset_1").is_none());
        assert!(parse_uuid_opt("6f1c4a1e-0f0e-4a5e-9a2e-1c2b3a4d5e6f").is_some());
    }

    /// Repo 组合层把 pet 方法转发到内存实现
    #[tokio::test]
    async fn repo_facade_forwards_pet_methods() {
        let repo = Repo {
            inner: RepoInner::Memory(Arc::new(MemoryRepo::new())),
        };
        repo.save_pet_profile(&profile("u1", "小宠")).await.unwrap();
        assert_eq!(repo.find_pet_profile("u1").await.unwrap().pet_name, "小宠");
        repo.save_pet_memory(&memory("u1", "x", 1)).await.unwrap();
        assert_eq!(repo.list_pet_memories("u1").await.len(), 1);
        assert!(!repo.is_pg());
    }

    fn license(user_id: &str, asset_id: &str) -> License {
        License {
            id: format!("lic_{user_id}_{asset_id}"),
            user_id: user_id.to_string(),
            asset_id: asset_id.to_string(),
            granted_at: 1,
            expires_at: None,
        }
    }

    /// 内存实现：revoke 必须真正删除授权，且不影响其他用户/资产
    #[tokio::test]
    async fn memory_repo_license_revoke_is_scoped() {
        let repo = MemoryRepo::new();
        LicenseRepo::create(&repo, &license("u1", "a1")).await.unwrap();
        LicenseRepo::create(&repo, &license("u1", "a2")).await.unwrap();
        LicenseRepo::create(&repo, &license("u2", "a1")).await.unwrap();

        LicenseRepo::revoke(&repo, "u1", "a1").await.unwrap();

        assert!(
            !LicenseRepo::has(&repo, "u1", "a1").await,
            "目标授权必须被收回"
        );
        assert!(
            LicenseRepo::has(&repo, "u1", "a2").await,
            "同用户其他资产不受影响"
        );
        assert!(
            LicenseRepo::has(&repo, "u2", "a1").await,
            "其他用户不受影响"
        );
        assert_eq!(LicenseRepo::by_user(&repo, "u1").await.len(), 1);
    }

    /// Repo 组合层转发 revoke（内存后端）
    #[tokio::test]
    async fn repo_facade_revoke_license_removes_record() {
        let repo = Repo::memory_for_tests();
        repo.create_license(&license("u1", "a1")).await.unwrap();
        assert!(repo.has_license("u1", "a1").await);
        repo.revoke_license("u1", "a1").await.unwrap();
        assert!(!repo.has_license("u1", "a1").await);
    }
}
