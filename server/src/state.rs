use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use crate::models::{Asset, AssetType, License, Order, StoreItem, User};

/// 全局应用状态（内存存储，后续可替换为 PostgreSQL）
#[derive(Clone, Default)]
pub struct AppState {
    pub users: Arc<Mutex<HashMap<String, User>>>,
    pub email_index: Arc<Mutex<HashMap<String, String>>>, // email -> user_id
    pub assets: Arc<Mutex<HashMap<String, Asset>>>,
    pub licenses: Arc<Mutex<HashMap<String, License>>>, // user_id -> 授权
    pub orders: Arc<Mutex<HashMap<String, Order>>>,
    /// 商店发布项
    pub store_items: Arc<Mutex<HashMap<String, StoreItem>>>,
    /// 作者分成累计（author_id -> 待结算收入）
    pub settlements: Arc<Mutex<HashMap<String, f64>>>,
}

impl AppState {
    pub fn new() -> Self {
        let state = Self::default();
        // 预置演示资产
        state.seed_assets();
        // 预置管理员账号（用于管理后台/审核）
        state.seed_admin();
        state
    }

    /// 预置管理员账号 admin@hackmagic.com / admin123
    fn seed_admin(&self) {
        use argon2::{
            password_hash::{PasswordHasher, SaltString},
            Argon2,
        };
        use rand_core::OsRng;
        use uuid::Uuid;

        let email = "admin@hackmagic.com".to_string();
        if self.email_index.lock().unwrap().contains_key(&email) {
            return;
        }
        let salt = SaltString::generate(&mut OsRng);
        let argon2 = Argon2::default();
        let hash = argon2
            .hash_password(b"admin123", &salt)
            .map(|h| h.to_string())
            .unwrap_or_default();

        let user = crate::models::User {
            id: Uuid::new_v4().to_string(),
            email: email.clone(),
            nickname: "管理员".to_string(),
            password_hash: hash,
            role: crate::models::UserRole::Admin,
            created_at: chrono::Utc::now().timestamp(),
        };
        {
            let mut users = self.users.lock().unwrap();
            let mut email_index = self.email_index.lock().unwrap();
            users.insert(user.id.clone(), user.clone());
            email_index.insert(email.clone(), user.id.clone());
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
