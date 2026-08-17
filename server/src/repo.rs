//! 持久化访问层（Repository）
//!
//! 统一抽象数据访问：业务路由通过 `AppState::repo()` 访问，
//! 内部自动选择 PostgreSQL 实现或内存降级实现。
//!
//! - PG 连接成功：读写 PostgreSQL
//! - PG 未连接：使用进程内内存存储（演示/开发）
//! 所有方法均为 async，避免阻塞 runtime。
//! 部分方法为渐进迁移预留，允许暂时未使用。
#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use sqlx::PgPool;

use crate::db::Database;
use crate::models::{
    Asset, AssetType, License, Order, OrderStatus, StoreItem, StoreStatus, User, UserRole,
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

// 组合 Repository（仅 Repo 实现，避免 blanket 冲突）
pub trait Repository: UserRepo + AssetRepo + LicenseRepo + OrderRepo + StoreRepo {}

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
            "INSERT INTO users (id, email, password_hash, nickname, role) VALUES ($1,$2,$3,$4,$5)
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
            "SELECT id, email, nickname, password_hash, role, created_at FROM users WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(user_from_row)
    }
    async fn find_by_email(&self, email: &str) -> Option<User> {
        sqlx::query_as::<_, (String, String, String, String, String, i64)>(
            "SELECT id, email, nickname, password_hash, role, created_at FROM users WHERE LOWER(email) = LOWER($1)",
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(user_from_row)
    }
    async fn list(&self) -> Vec<User> {
        sqlx::query_as::<_, (String, String, String, String, String, i64)>(
            "SELECT id, email, nickname, password_hash, role, created_at FROM users",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(user_from_row)
        .collect()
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
            "SELECT id, name, asset_type, author_id, price, storage_key, version FROM assets WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(asset_from_row)
    }
    async fn list(&self) -> Vec<Asset> {
        sqlx::query_as::<_, (String, String, String, String, f64, String, i32)>(
            "SELECT id, name, asset_type, author_id, price, storage_key, version FROM assets",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(asset_from_row)
        .collect()
    }
}

#[async_trait]
impl LicenseRepo for PgRepo {
    async fn create(&self, license: &License) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO licenses (id, user_id, asset_id, granted_at, source) VALUES ($1,$2,$3,$4,'purchase') ON CONFLICT DO NOTHING",
        )
        .bind(&license.id)
        .bind(&license.user_id)
        .bind(&license.asset_id)
        .bind(license.granted_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
    async fn has(&self, user_id: &str, asset_id: &str) -> bool {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM licenses WHERE user_id = $1 AND asset_id = $2",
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
            "SELECT id, user_id, asset_id, granted_at FROM licenses WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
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
            _ => OrderStatus::Pending,
        },
        created_at: r.5,
    }
}

#[async_trait]
impl OrderRepo for PgRepo {
    async fn create(&self, order: &Order) -> anyhow::Result<()> {
        sqlx::query(
            "INSERT INTO orders (id, user_id, order_no, item_type, item_id, amount, status)
             VALUES ($1,$2,$3,'asset',$4,$5,$6)",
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
            "SELECT id, user_id, item_id, amount, status, created_at FROM orders WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(order_from_row)
    }
    async fn by_user(&self, user_id: &str) -> Vec<Order> {
        sqlx::query_as::<_, (String, String, String, f64, String, i64)>(
            "SELECT id, user_id, item_id, amount, status, created_at FROM orders WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(order_from_row)
        .collect()
    }
    async fn update_status(&self, id: &str, status: OrderStatus) -> anyhow::Result<()> {
        sqlx::query("UPDATE orders SET status = $2 WHERE id = $1")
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
            "INSERT INTO assets (id, name, asset_type, author_id, description, price, storage_key, status, share_ratio, metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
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
            "SELECT id, name, asset_type, author_id, description, price, share_ratio, status, sales, revenue FROM assets WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .ok()?
        .map(store_from_row)
    }
    async fn by_author(&self, author_id: &str) -> Vec<StoreItem> {
        sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
            "SELECT id, name, asset_type, author_id, description, price, share_ratio, status, sales, revenue FROM assets WHERE author_id = $1",
        )
        .bind(author_id)
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(store_from_row)
        .collect()
    }
    async fn approved(&self, asset_type: Option<&str>) -> Vec<StoreItem> {
        let query = if let Some(t) = asset_type {
            sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
                "SELECT id, name, asset_type, author_id, description, price, share_ratio, status, sales, revenue FROM assets WHERE status='approved' AND asset_type=$1",
            )
            .bind(t)
            .fetch_all(&self.pool)
        } else {
            sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
                "SELECT id, name, asset_type, author_id, description, price, share_ratio, status, sales, revenue FROM assets WHERE status='approved'",
            )
            .fetch_all(&self.pool)
        };
        query.await
            .unwrap_or_default()
            .into_iter()
            .map(store_from_row)
            .collect()
    }
    async fn pending(&self) -> Vec<StoreItem> {
        sqlx::query_as::<_, (String, String, String, String, String, f64, f64, String, i32, f64)>(
            "SELECT id, name, asset_type, author_id, description, price, share_ratio, status, sales, revenue FROM assets WHERE status='pending'",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(store_from_row)
        .collect()
    }
    async fn update_status(&self, id: &str, status: StoreStatus) -> anyhow::Result<()> {
        sqlx::query("UPDATE assets SET status = $2 WHERE id = $1")
            .bind(id)
            .bind(store_status_str(&status))
            .execute(&self.pool)
            .await?;
        Ok(())
    }
    async fn record_sale(&self, id: &str, revenue: f64) -> anyhow::Result<()> {
        sqlx::query("UPDATE assets SET sales = sales + 1, revenue = revenue + $2 WHERE id = $1")
            .bind(id)
            .bind(revenue)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

fn parse_type(s: &str) -> AssetType {
    match s {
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

    pub async fn find_user(&self, id: &str) -> Option<User> {
        UserRepo::find_by_id(self, id).await
    }

    pub async fn find_user_by_email(&self, email: &str) -> Option<User> {
        UserRepo::find_by_email(self, email).await
    }

    pub async fn create_user(&self, user: &User) -> anyhow::Result<()> {
        UserRepo::create(self, user).await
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

impl Repository for Repo {}
