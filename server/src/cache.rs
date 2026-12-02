//! 缓存层：Redis 缓存/会话。
//! 配置了 REDIS_URL 则用 Redis；否则降级为内存缓存（进程内 HashMap）。
//! 预留基础设施：接入就绪，待业务路由消费。
#![allow(dead_code)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use redis::AsyncCommands;

/// 缓存接口抽象
#[async_trait::async_trait]
pub trait Cache: Send + Sync {
    async fn get(&self, key: &str) -> Option<String>;
    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>);
    async fn del(&self, key: &str) -> bool;
    /// 是否连接真实后端（false = 内存降级）。健康检查和真库验证都要读它。
    async fn is_connected_real(&self) -> bool {
        false
    }
}

/// Redis 实现
pub struct RedisCache {
    client: redis::Client,
}

#[async_trait::async_trait]
impl Cache for RedisCache {
    async fn is_connected_real(&self) -> bool {
        true
    }

    async fn get(&self, key: &str) -> Option<String> {
        let mut conn = self.client.get_multiplexed_async_connection().await.ok()?;
        conn.get::<_, Option<String>>(key).await.ok().flatten()
    }

    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>) {
        let mut conn = match self.client.get_multiplexed_async_connection().await {
            Ok(c) => c,
            Err(_) => return,
        };
        let _ = match ttl {
            Some(t) => conn.set_ex::<_, _, ()>(key, value, t.as_secs()).await,
            None => conn.set::<_, _, ()>(key, value).await,
        };
    }

    async fn del(&self, key: &str) -> bool {
        let mut conn = match self.client.get_multiplexed_async_connection().await {
            Ok(c) => c,
            Err(_) => return false,
        };
        conn.del::<_, i64>(key).await.map(|n| n > 0).unwrap_or(false)
    }
}

/// 内存降级实现（进程内）
struct Entry {
    value: String,
    expire_at: Option<Instant>,
}

pub struct MemoryCache {
    store: Arc<Mutex<HashMap<String, Entry>>>,
}

impl MemoryCache {
    pub fn new() -> Self {
        MemoryCache {
            store: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

#[async_trait::async_trait]
impl Cache for MemoryCache {
    async fn get(&self, key: &str) -> Option<String> {
        let mut store = self.store.lock().unwrap();
        if let Some(e) = store.get(key) {
            if let Some(exp) = e.expire_at {
                if exp < Instant::now() {
                    store.remove(key);
                    return None;
                }
            }
            return Some(e.value.clone());
        }
        None
    }

    async fn set(&self, key: &str, value: &str, ttl: Option<Duration>) {
        let mut store = self.store.lock().unwrap();
        store.insert(
            key.to_string(),
            Entry {
                value: value.to_string(),
                expire_at: ttl.map(|t| Instant::now() + t),
            },
        );
    }

    async fn del(&self, key: &str) -> bool {
        self.store.lock().unwrap().remove(key).is_some()
    }
}

/// 创建缓存：优先 Redis，失败降级内存
pub async fn create_cache(redis_url: &str) -> Box<dyn Cache> {
    match redis::Client::open(redis_url.to_string()) {
        Ok(client) => match client.get_multiplexed_async_connection().await {
            Ok(_) => {
                tracing::info!("cache connected: Redis");
                Box::new(RedisCache { client })
            }
            Err(e) => {
                tracing::warn!("redis unavailable, fallback to memory cache: {e}");
                Box::new(MemoryCache::new())
            }
        },
        Err(e) => {
            tracing::warn!("invalid redis url, fallback to memory cache: {e}");
            Box::new(MemoryCache::new())
        }
    }
}
