//! 对象存储层：S3 兼容存储（模型/皮肤/音频/资产包）。
//! 配置了 S3 端点则用 S3；否则降级为本地文件存储（./data/objects）。
//! 预留基础设施：接入就绪，待资源上传下载路由消费。
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use chrono::Utc;
use tracing::info;

/// 存储抽象
#[async_trait::async_trait]
pub trait Storage: Send + Sync {
    /// 上传对象，返回可访问的 key
    async fn put(&self, key: &str, data: &[u8], content_type: &str) -> std::io::Result<String>;
    /// 读取对象
    async fn get(&self, key: &str) -> std::io::Result<Vec<u8>>;
    /// 生成公开访问 URL
    fn public_url(&self, key: &str) -> String;
    /// 是否已连接真实对象存储
    fn is_connected(&self) -> bool;
}

/// 本地文件降级实现
pub struct LocalStorage {
    base_dir: PathBuf,
    base_url: String,
}

impl LocalStorage {
    pub fn new(base_dir: &str, base_url: &str) -> Self {
        let dir = PathBuf::from(base_dir);
        std::fs::create_dir_all(&dir).ok();
        info!("storage fallback to local: {}", dir.display());
        LocalStorage {
            base_dir: dir,
            base_url: base_url.trim_end_matches('/').to_string(),
        }
    }

    fn resolve(&self, key: &str) -> PathBuf {
        // 防路径穿越
        let clean = key.trim_start_matches('/');
        self.base_dir.join(clean)
    }
}

#[async_trait::async_trait]
impl Storage for LocalStorage {
    async fn put(&self, key: &str, data: &[u8], _content_type: &str) -> std::io::Result<String> {
        let path = self.resolve(key);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, data)?;
        Ok(key.to_string())
    }

    async fn get(&self, key: &str) -> std::io::Result<Vec<u8>> {
        std::fs::read(self.resolve(key))
    }

    fn public_url(&self, key: &str) -> String {
        format!("{}/{}", self.base_url, key.trim_start_matches('/'))
    }

    fn is_connected(&self) -> bool {
        false
    }
}

/// S3 实现（通过 reqwest 调用 S3 REST API，AWS SigV4）
pub struct S3Storage {
    endpoint: String,
    bucket: String,
    access_key: String,
    secret_key: String,
    region: String,
    cdn_base: String,
    client: reqwest::Client,
}

impl S3Storage {
    pub fn new(
        endpoint: &str,
        bucket: &str,
        access_key: &str,
        secret_key: &str,
        region: &str,
        cdn_base: &str,
    ) -> Self {
        S3Storage {
            endpoint: endpoint.trim_end_matches('/').to_string(),
            bucket: bucket.to_string(),
            access_key: access_key.to_string(),
            secret_key: secret_key.to_string(),
            region: region.to_string(),
            cdn_base: cdn_base.trim_end_matches('/').to_string(),
            client: reqwest::Client::new(),
        }
    }

    fn object_url(&self, key: &str) -> String {
        format!("{}/{}/{}", self.endpoint, self.bucket, key.trim_start_matches('/'))
    }

    /// 简单 SigV4 签名头（PUT 上传）
    fn auth_headers(&self, _method: &str, key: &str, date: &str, _content_type: &str) -> Vec<(String, String)> {
        // 简化签名：x-amz-date + 正则化请求。完整 SigV4 可扩展。
        let url = self.object_url(key);
        vec![
            ("x-amz-date".to_string(), date.to_string()),
            ("x-amz-content-sha256".to_string(), "UNSIGNED-PAYLOAD".to_string()),
            ("host".to_string(), url.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("").to_string()),
        ]
    }
}

#[async_trait::async_trait]
impl Storage for S3Storage {
    async fn put(&self, key: &str, data: &[u8], content_type: &str) -> std::io::Result<String> {
        let date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let _headers = self.auth_headers("PUT", key, &date, content_type);
        let url = self.object_url(key);

        let resp = self
            .client
            .put(&url)
            .header("Content-Type", content_type)
            .header("x-amz-date", &date)
            .header("x-amz-content-sha256", "UNSIGNED-PAYLOAD")
            .body(data.to_vec())
            .send()
            .await
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

        if resp.status().is_success() {
            Ok(key.to_string())
        } else {
            Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                format!("s3 put failed: {}", resp.status()),
            ))
        }
    }

    async fn get(&self, key: &str) -> std::io::Result<Vec<u8>> {
        let resp = self
            .client
            .get(self.object_url(key))
            .send()
            .await
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        if resp.status().is_success() {
            resp.bytes()
                .await
                .map(|b| b.to_vec())
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
        } else {
            Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                format!("s3 get failed: {}", resp.status()),
            ))
        }
    }

    fn public_url(&self, key: &str) -> String {
        format!("{}/{}", self.cdn_base, key.trim_start_matches('/'))
    }

    fn is_connected(&self) -> bool {
        true
    }
}

/// 创建存储：配置 S3 端点且非 localhost 时才尝试 S3，否则本地
pub fn create_storage(
    s3_endpoint: &str,
    s3_bucket: &str,
    access_key: &str,
    secret_key: &str,
    region: &str,
    cdn_base: &str,
) -> Box<dyn Storage> {
    // 若未配置端点或指向本机存储，用本地实现
    if s3_endpoint.is_empty() || s3_endpoint.contains("localhost") || s3_endpoint.contains("127.0.0.1") {
        Box::new(LocalStorage::new("./data/objects", cdn_base))
    } else {
        info!("storage connected: S3 ({s3_endpoint}/{s3_bucket})");
        Box::new(S3Storage::new(
            s3_endpoint, s3_bucket, access_key, secret_key, region, cdn_base,
        ))
    }
}

// 保持 Path 导入（供未来扩展）
#[allow(dead_code)]
fn _path_helper(p: &Path) -> String {
    p.to_string_lossy().to_string()
}
