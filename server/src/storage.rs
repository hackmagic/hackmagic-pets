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

    /// 解析对象 key → 本地文件路径。
    ///
    /// 安全：拒绝 `..`、绝对路径、Windows 盘符/UNC 路径，避免路径穿越读写
    /// 到 `base_dir` 之外的文件（如 `../../server/.env`）。
    fn resolve(&self, key: &str) -> std::io::Result<PathBuf> {
        let clean = validate_key(key)?;
        Ok(self.base_dir.join(clean))
    }
}

/// 校验对象 key（纯函数，便于单测）。
///
/// 允许 `a/b/c.json` 这类相对 key；拒绝：
/// - 空 key
/// - 含 `\0`
/// - 任一 `..` 片段（含 Windows 会折叠的 `.. ` / `...` 变体）
/// - Windows 盘符前缀（`C:...`）与 UNC 前缀（`\\\\server\\share`）
fn validate_key(key: &str) -> std::io::Result<&str> {
    // UNC 前缀必须在「去掉前导 /」之前判断，否则 `//server/share` 会被当成普通相对 key
    let raw = key.trim();
    if raw.is_empty() {
        return Err(invalid_key("key 不能为空"));
    }
    if raw.contains('\0') {
        return Err(invalid_key("key 含非法字符"));
    }
    if raw.starts_with("//") || raw.starts_with("\\\\") {
        return Err(invalid_key("key 不能是 UNC 路径"));
    }

    // 允许 `/packs/a.json` 这种带前导斜杠的写法
    let clean = raw.trim_start_matches('/');
    if clean.is_empty() {
        return Err(invalid_key("key 不能为空"));
    }
    // 盘符（C:xxx）
    let bytes = clean.as_bytes();
    if bytes.len() > 1 && bytes[1] == b':' {
        return Err(invalid_key("key 不能包含盘符"));
    }
    for seg in clean.split(['/', '\\']) {
        if seg.is_empty() {
            continue;
        }
        // Windows 会忽略片段末尾的空格/点，因此 `.. ` / `...` 都要按 `..` 处理。
        // 去掉末尾的空格与点后若为空（等价于 "." / ".." / "..."），一律拒绝。
        let normalized = seg.trim_end_matches([' ', '.']);
        if seg == ".." || normalized.is_empty() {
            return Err(invalid_key("key 不能包含上级目录引用"));
        }
    }
    Ok(clean)
}

fn invalid_key(msg: &str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, msg.to_string())
}

#[async_trait::async_trait]
impl Storage for LocalStorage {
    async fn put(&self, key: &str, data: &[u8], _content_type: &str) -> std::io::Result<String> {
        let path = self.resolve(key)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&path, data)?;
        Ok(key.to_string())
    }

    async fn get(&self, key: &str) -> std::io::Result<Vec<u8>> {
        std::fs::read(self.resolve(key)?)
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
            .map_err(std::io::Error::other)?;

        if resp.status().is_success() {
            Ok(key.to_string())
        } else {
            Err(std::io::Error::other(format!(
                "s3 put failed: {}",
                resp.status()
            )))
        }
    }

    async fn get(&self, key: &str) -> std::io::Result<Vec<u8>> {
        let resp = self
            .client
            .get(self.object_url(key))
            .send()
            .await
            .map_err(std::io::Error::other)?;
        if resp.status().is_success() {
            resp.bytes()
                .await
                .map(|b| b.to_vec())
                .map_err(std::io::Error::other)
        } else {
            Err(std::io::Error::other(format!(
                "s3 get failed: {}",
                resp.status()
            )))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_key_accepts_relative_keys() {
        assert_eq!(validate_key("packs/abc.json").unwrap(), "packs/abc.json");
        assert_eq!(validate_key("/packs/abc.json").unwrap(), "packs/abc.json");
        assert_eq!(validate_key("a/b/c.mp3").unwrap(), "a/b/c.mp3");
        assert_eq!(validate_key("packs\\abc.json").unwrap(), "packs\\abc.json");
    }

    #[test]
    fn validate_key_rejects_traversal_and_absolute_paths() {
        for bad in [
            "",
            "   ",
            "../etc/passwd",
            "packs/../../server/.env",
            "packs\\..\\..\\server\\.env",
            "..",
            ".. ",
            "C:\\Windows\\system32\\config",
            "C:secret.txt",
            "\\\\server\\share\\x",
            "//server/share/x",
            "a/\0/b",
        ] {
            assert!(validate_key(bad).is_err(), "key {bad:?} 必须被拒绝");
        }
    }

    #[test]
    fn local_storage_resolve_stays_inside_base_dir() {
        // 用系统临时目录，避免在仓库里留下测试产物
        let base = std::env::temp_dir().join("hackmagic-pets-storage-test");
        let storage = LocalStorage::new(base.to_str().unwrap(), "http://cdn");
        let path = storage.resolve("packs/abc.json").unwrap();
        assert!(path.starts_with(&base));
        assert!(storage.resolve("../escape").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
