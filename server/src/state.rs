use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use crate::cache::Cache;
use crate::config::Config;
use crate::db::Database;
use crate::messaging::SharedPublisher;
use crate::models::{Asset, AssetType, License, Order, PetMemory, PetProfile, StoreItem, Task, User};
use crate::payment::PaymentService;
use crate::repo::Repo;
use crate::storage::Storage;

/// 全局应用状态
/// - `database` 连接后走 PostgreSQL；未连接时用内存存储（演示/开发）
/// - `cache` 连接后走 Redis；否则内存缓存
/// - `storage` 连接后走 S3；否则本地文件
/// - `payment` 配置后走真实支付；否则模拟
#[derive(Clone)]
pub struct AppState {
    pub config: Option<Arc<Config>>,
    pub database: Option<Database>,
    pub cache: Option<Arc<dyn Cache>>,
    pub publisher: Option<SharedPublisher>,
    pub storage: Option<Arc<dyn Storage>>,
    pub payment: Option<Arc<PaymentService>>,
    /// 统一持久化访问层（PG 或内存）
    pub repo: Option<Arc<Repo>>,
    pub users: Arc<Mutex<HashMap<String, User>>>,
    pub email_index: Arc<Mutex<HashMap<String, String>>>, // email -> user_id
    pub assets: Arc<Mutex<HashMap<String, Asset>>>,
    pub licenses: Arc<Mutex<HashMap<String, License>>>, // user_id -> 授权
    pub orders: Arc<Mutex<HashMap<String, Order>>>,
    /// 商店发布项
    pub store_items: Arc<Mutex<HashMap<String, StoreItem>>>,
    /// 作者分成累计（author_id -> 待结算收入）
    pub settlements: Arc<Mutex<HashMap<String, f64>>>,
    /// 异步任务表
    pub tasks: Arc<Mutex<HashMap<String, Task>>>,
    /// 宠物云档案（user_id -> profile）
    pub pet_profiles: Arc<Mutex<HashMap<String, PetProfile>>>,
    /// 宠物云记忆（user_id -> memories）
    pub pet_memories: Arc<Mutex<HashMap<String, Vec<PetMemory>>>>,
    /// 商店评论（asset_id -> reviews）
    pub reviews: Arc<Mutex<HashMap<String, Vec<crate::models::Review>>>>,
    /// 收藏（user_id -> set of asset_id）
    pub favorites: Arc<Mutex<HashMap<String, std::collections::HashSet<String>>>>,
}

impl Default for AppState {
    fn default() -> Self {
        AppState {
            config: None,
            database: None,
            cache: None,
            publisher: None,
            storage: None,
            payment: None,
            repo: None,
            users: Arc::new(Mutex::new(HashMap::new())),
            email_index: Arc::new(Mutex::new(HashMap::new())),
            assets: Arc::new(Mutex::new(HashMap::new())),
            licenses: Arc::new(Mutex::new(HashMap::new())),
            orders: Arc::new(Mutex::new(HashMap::new())),
            store_items: Arc::new(Mutex::new(HashMap::new())),
            settlements: Arc::new(Mutex::new(HashMap::new())),
            tasks: Arc::new(Mutex::new(HashMap::new())),
            pet_profiles: Arc::new(Mutex::new(HashMap::new())),
            pet_memories: Arc::new(Mutex::new(HashMap::new())),
            reviews: Arc::new(Mutex::new(HashMap::new())),
            favorites: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

impl AppState {
    /// 纯内存模式（演示）
    #[allow(dead_code)]
    pub fn new() -> Self {
        let state = Self::default();
        state.seed_assets();
        state.seed_admin();
        state
    }

    /// 生产模式：携带配置 + 数据库连接
    pub fn new_with_config(config: Config, database: Database) -> Self {
        let mut state = Self::default();
        state.config = Some(Arc::new(config));
        state.database = Some(database);
        state.payment = Some(Arc::new(PaymentService::from_env()));
        // 创建统一持久化层（PG 或内存降级）
        let repo = Arc::new(Repo::from_database(
            state.database.as_ref().unwrap(),
        ));
        // 内存模式：把种子数据灌入 repo（兼容现有 HashMap 路由）
        if let Some(mem) = repo.as_memory() {
            let users: Vec<User> = {
                let map = state.users.lock().unwrap();
                map.values().cloned().collect()
            };
            let assets: Vec<Asset> = {
                let map = state.assets.lock().unwrap();
                map.values().cloned().collect()
            };
            mem.seed(users, assets);
        }
        state.repo = Some(repo);
        // 未连接 DB 时仍预置内存数据保证可运行
        if !state.database.as_ref().map(|d| d.is_connected()).unwrap_or(false) {
            state.seed_assets();
            state.seed_admin();
            // 种子后同步到 repo
            if let Some(mem) = state.repo.as_ref().and_then(|r| r.as_memory()) {
                let users: Vec<User> = {
                    let map = state.users.lock().unwrap();
                    map.values().cloned().collect()
                };
                let assets: Vec<Asset> = {
                    let map = state.assets.lock().unwrap();
                    map.values().cloned().collect()
                };
                mem.seed(users, assets);
            }
        }
        state
    }

    /// 数据库是否已连接
    #[allow(dead_code)]
    pub fn db_ready(&self) -> bool {
        self.database.as_ref().map(|d| d.is_connected()).unwrap_or(false)
    }

    /// 预置管理员账号 admin@hackmagic.com / admin123
    fn seed_admin(&self) {
        use argon2::{
            password_hash::{PasswordHasher, SaltString},
            Argon2,
        };
        use rand_core::OsRng;
        use uuid::Uuid;

        // 从配置读取管理员账号，缺省用默认值
        let admin_email = self
            .config
            .as_ref()
            .map(|c| c.admin_email.clone())
            .unwrap_or_else(|| "admin@hackmagic.com".to_string());
        let admin_password = self
            .config
            .as_ref()
            .map(|c| c.admin_password.clone())
            .unwrap_or_else(|| "admin123".to_string());

        if self.email_index.lock().unwrap().contains_key(&admin_email) {
            return;
        }
        let salt = SaltString::generate(&mut OsRng);
        let argon2 = Argon2::default();
        let hash = argon2
            .hash_password(admin_password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .unwrap_or_default();

        let user = crate::models::User {
            id: Uuid::new_v4().to_string(),
            email: admin_email.clone(),
            nickname: "管理员".to_string(),
            password_hash: hash,
            role: crate::models::UserRole::Admin,
            created_at: chrono::Utc::now().timestamp(),
        };
        {
            let mut users = self.users.lock().unwrap();
            let mut email_index = self.email_index.lock().unwrap();
            users.insert(user.id.clone(), user.clone());
            email_index.insert(admin_email.clone(), user.id.clone());
        }
    }

    /// 预置一些演示资源
    fn seed_assets(&self) {
        let mut assets = self.assets.lock().unwrap();
        let mut id = 0u32;
        for (t, name) in [
            (AssetType::Model, "默认小宠"),
            (AssetType::Action, "跳舞动作包"),
            (AssetType::Music, "八音盒音乐"),
            (AssetType::Skin, "星空皮肤"),
        ] {
            id += 1;
            let asset = Asset {
                id: format!("asset_{id}"),
                name: name.to_string(),
                asset_type: t,
                author_id: "admin".to_string(),
                price: if id == 1 { 0.0 } else { 12.9 },
                storage_key: format!("assets/{id}.bin"),
                version: 1,
                approved: true,
            };
            assets.insert(asset.id.clone(), asset);
        }
    }
}
