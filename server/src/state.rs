use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use crate::cache::Cache;
use crate::config::Config;
use crate::db::Database;
use crate::jwt::JwtService;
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
    /// JWT 签发/校验服务（密钥来自配置，无硬编码默认值）
    pub jwt: Arc<JwtService>,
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
            jwt: Arc::new(JwtService::dev()),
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
        if let Some(user) = state.build_admin_user() {
            state.insert_user_mirror(&user);
        }
        state
    }

    /// 生产模式：携带配置 + 数据库连接
    ///
    /// 为 async：管理员 seed 需要写入仓储层（PG 模式下不再只写内存 HashMap）。
    pub async fn new_with_config(config: Config, database: Database) -> Self {
        let jwt = Arc::new(JwtService::from_config(&config));
        let mut state = AppState {
            config: Some(Arc::new(config)),
            database: Some(database),
            payment: Some(Arc::new(PaymentService::from_env())),
            jwt,
            ..Self::default()
        };
        // 创建统一持久化层（PG 或内存降级）
        let repo = Arc::new(Repo::from_database(
            state.database.as_ref().unwrap(),
        ));
        state.repo = Some(repo);

        // 未连接 DB 时预置演示资源（内存模式保证可运行）
        if !state.database.as_ref().map(|d| d.is_connected()).unwrap_or(false) {
            state.seed_assets();
        }

        // 管理员 seed：显式配置 ADMIN_PASSWORD 且非生产环境才创建
        if let Some(user) = state.build_admin_user() {
            if let Some(repo) = state.repo.as_ref() {
                if let Err(e) = repo.upsert_admin_user(&user).await {
                    tracing::warn!("管理员账号写入仓储失败: {e}");
                }
            }
            state.insert_user_mirror(&user);
        }

        // 种子数据同步到内存仓储（兼容现有 HashMap 路由）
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
        state
    }

    /// 数据库是否已连接
    #[allow(dead_code)]
    pub fn db_ready(&self) -> bool {
        self.database.as_ref().map(|d| d.is_connected()).unwrap_or(false)
    }

    /// 构造管理员账号（不落库）。
    ///
    /// 安全约束：
    /// - 只有显式配置了 `ADMIN_PASSWORD` 才会创建，源码里不存在默认口令；
    /// - 生产环境（`APP_ENV=prod`）永不自动创建，管理员必须在部署时手工开通。
    fn build_admin_user(&self) -> Option<User> {
        use argon2::{
            password_hash::{PasswordHasher, SaltString},
            Argon2,
        };
        use rand_core::OsRng;
        use uuid::Uuid;

        let config = self.config.as_ref()?;
        if config.is_prod() {
            return None;
        }
        let admin_password = config
            .admin_password
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())?;
        // 没配口令是「正常情况」（不创建管理员），不打 warning 噪音，改由启动日志提示
        let admin_email = config.admin_email.clone();
        if self
            .email_index
            .lock()
            .unwrap()
            .contains_key(&admin_email.to_lowercase())
        {
            return None;
        }

        let salt = SaltString::generate(&mut OsRng);
        let argon2 = Argon2::default();
        let hash = argon2
            .hash_password(admin_password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .unwrap_or_default();

        Some(User {
            id: Uuid::new_v4().to_string(),
            email: admin_email,
            nickname: "管理员".to_string(),
            password_hash: hash,
            role: crate::models::UserRole::Admin,
            created_at: chrono::Utc::now().timestamp(),
        })
    }

    /// 把用户镜像进内存 HashMap（旧路由读这里）
    fn insert_user_mirror(&self, user: &User) {
        let mut users = self.users.lock().unwrap();
        let mut email_index = self.email_index.lock().unwrap();
        users.insert(user.id.clone(), user.clone());
        email_index.insert(user.email.to_lowercase(), user.id.clone());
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
