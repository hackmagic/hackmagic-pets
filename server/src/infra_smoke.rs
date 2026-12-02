//! 真基础设施冒烟测试。
//!
//! 默认不跑（`#[ignore]`）：需要 Docker Compose 起的 PG / Redis / NATS / MinIO。
//! 用法见 `scripts/verify-infra.sh`：
//!
//! ```text
//! cargo test --bin hackmagic-pets-server -- --ignored --nocapture
//! ```
//!
//! 为什么不用 mock：本项目已有的单测全部走内存降级路径，
//! 「S3 没签名」「Redis 没接线」这类问题在 mock 下全绿。
//! 这些测试直接连真实服务，验证的是部署后真正跑的那条链路。

use std::time::Duration;

use futures_util::StreamExt;
use sqlx::Row;

use crate::cache::create_cache;
use crate::messaging::Messaging;
use crate::storage::create_storage;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

#[tokio::test]
#[ignore = "需要 REDIS_URL 指向真实 Redis（见 scripts/verify-infra.sh）"]
async fn redis_cache_roundtrip() {
    let url = env("REDIS_URL").expect("未配置 REDIS_URL");
    let cache = create_cache(&url).await;
    assert!(cache.is_connected_real().await, "必须连上真实 Redis，而不是内存降级");
    let key = format!("pets:smoke:{}", std::process::id());
    cache.set(&key, "hello", Some(Duration::from_secs(30))).await;
    assert_eq!(cache.get(&key).await.as_deref(), Some("hello"));
    assert!(cache.del(&key).await);
    assert_eq!(cache.get(&key).await, None);
}

#[tokio::test]
#[ignore = "需要 NATS_URL 指向真实 NATS（见 scripts/verify-infra.sh）"]
async fn nats_publish_is_delivered() {
    let url = env("NATS_URL").expect("未配置 NATS_URL");
    let messaging = Messaging::connect(&url).await;
    assert!(messaging.use_nats, "必须连上真实 NATS，而不是内存降级");

    let client = async_nats::connect(&url).await.expect("NATS 连接失败");
    let subject = format!("pets.smoke.{}", std::process::id());
    let mut sub = client.subscribe(subject.clone()).await.expect("订阅失败");
    let (publisher, _) = messaging.split();
    publisher.publish(&subject, "ping").await;
    let msg = tokio::time::timeout(Duration::from_secs(5), sub.next())
        .await
        .expect("5s 内未收到消息")
        .expect("订阅通道关闭");
    assert_eq!(String::from_utf8_lossy(&msg.payload), "ping");
}

#[tokio::test]
#[ignore = "需要 S3_ENDPOINT / S3_ACCESS_KEY / S3_SECRET_KEY 指向真实 S3（见 scripts/verify-infra.sh）"]
async fn s3_put_and_get_roundtrip() {
    let endpoint = env("S3_ENDPOINT").expect("未配置 S3_ENDPOINT");
    let bucket = env("S3_BUCKET").unwrap_or_else(|| "hackmagic-pets".to_string());
    let access = env("S3_ACCESS_KEY").expect("未配置 S3_ACCESS_KEY");
    let secret = env("S3_SECRET_KEY").expect("未配置 S3_SECRET_KEY");
    let storage = create_storage(&endpoint, &bucket, &access, &secret, "auto", &endpoint);
    assert!(storage.is_connected(), "必须走真实 S3，而不是本地文件降级");

    let key = format!("smoke/{}.txt", std::process::id());
    let payload = b"hackmagic-pets infra smoke";
    storage.put(&key, payload, "text/plain").await.expect("S3 PUT 失败");
    let got = storage.get(&key).await.expect("S3 GET 失败");
    assert_eq!(got, payload);
}

#[tokio::test]
#[ignore = "需要 DATABASE_URL 指向已迁移的 PostgreSQL（见 scripts/verify-infra.sh）"]
async fn postgres_migrations_applied() {
    let url = env("DATABASE_URL").expect("未配置 DATABASE_URL");
    let pool = sqlx::PgPool::connect(&url).await.expect("PG 连接失败");
    let one: i32 = sqlx::query_scalar("SELECT 1")
        .fetch_one(&pool)
        .await
        .expect("SELECT 1 失败");
    assert_eq!(one, 1);
    let row = sqlx::query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tablename='users'",
    )
    .fetch_one(&pool)
    .await
    .expect("查询迁移表失败");
    let n: i32 = row.get("n");
    assert_eq!(n, 1, "users 表不存在：server/migrations 未挂载到 PG");
}
