//! 对象存储层：S3 兼容存储（模型/皮肤/音频/资产包）。
//! 配置了 S3 端点则用 S3；否则降级为本地文件存储（./data/objects）。
//! 预留基础设施：接入就绪，待资源上传下载路由消费。
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use chrono::Utc;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use tracing::info;

type HmacSha256 = Hmac<Sha256>;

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

    /// 完整 AWS SigV4 签名头。
    ///
    /// 之前的「简化签名」只发了 x-amz-date，没有 Authorization 头，
    /// MinIO / AWS 一律返回 403——那不是接入，是假装接入。
    fn auth_headers(&self, method: &str, key: &str, date: &str, payload: &[u8]) -> Vec<(String, String)> {
        let url = self.object_url(key);
        let host = url
            .split("://")
            .nth(1)
            .unwrap_or("")
            .split('/')
            .next()
            .unwrap_or("")
            .to_string();
        let path = format!("/{}/{}", self.bucket, encode_s3_path(key));
        let payload_hash = hex_encode(&sha256(payload));
        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";
        let canonical_request = format!(
            "{method}\n{path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let datestamp = &date[..8];
        let scope = format!("{datestamp}/{}/s3/aws4_request", self.region);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{date}\n{scope}\n{}",
            hex_encode(&sha256(canonical_request.as_bytes()))
        );
        let signing_key = aws4_signing_key(&self.secret_key, datestamp, &self.region, "s3");
        let mut mac = HmacSha256::new_from_slice(&signing_key).expect("HMAC 接受任意长度密钥");
        mac.update(string_to_sign.as_bytes());
        let signature = hex_encode(&mac.finalize().into_bytes());
        let authorization = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key
        );
        vec![
            ("Authorization".to_string(), authorization),
            ("x-amz-content-sha256".to_string(), payload_hash),
            ("x-amz-date".to_string(), date.to_string()),
        ]
    }
}

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher.finalize().into()
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0xf) as usize] as char);
    }
    out
}

/// 路径编码：保留 `/`（S3 对象键的分隔符），其余按 RFC3986 编码。
fn encode_s3_path(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    for b in key.trim_start_matches('/').bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// AWS4 派生签名密钥（ AWS 官方文档中的示例可验证 ）
fn aws4_signing_key(secret: &str, date: &str, region: &str, service: &str) -> Vec<u8> {
    fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
        let mut mac = HmacSha256::new_from_slice(key).expect("HMAC 接受任意长度密钥");
        mac.update(data);
        mac.finalize().into_bytes().to_vec()
    }
    let k_date = hmac(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    let k_region = hmac(&k_date, region.as_bytes());
    let k_service = hmac(&k_region, service.as_bytes());
    hmac(&k_service, b"aws4_request")
}

#[async_trait::async_trait]
impl Storage for S3Storage {
    async fn put(&self, key: &str, data: &[u8], content_type: &str) -> std::io::Result<String> {
        let date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let headers = self.auth_headers("PUT", key, &date, data);
        let url = self.object_url(key);

        let mut req = self.client.put(&url).header("Content-Type", content_type);
        for (name, value) in headers {
            req = req.header(name, value);
        }
        let resp = req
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
        let date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let headers = self.auth_headers("GET", key, &date, b"");
        let mut req = self.client.get(self.object_url(key));
        for (name, value) in headers {
            req = req.header(name, value);
        }
        let resp = req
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

/// 创建存储：配置了 S3 端点 + 密钥就走真实 S3（本地 MinIO 也算），
/// 否则降级本地文件。
///
/// 注意：`localhost` 不再作为降级条件——开发环境用 MinIO 时端点就是 localhost，
/// 之前的实现会让「以为在测 S3，实际写进 ./data/objects」，验证结果全是假的。
pub fn create_storage(
    s3_endpoint: &str,
    s3_bucket: &str,
    access_key: &str,
    secret_key: &str,
    region: &str,
    cdn_base: &str,
) -> Box<dyn Storage> {
    let force_local = std::env::var("S3_FORCE_LOCAL")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    if force_local || s3_endpoint.trim().is_empty() || access_key.is_empty() || secret_key.is_empty() {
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
    fn aws4_signing_key_matches_official_vector() {
        // AWS 官方派生密钥示例：secret / 20120215 / us-east-1 / iam
        let key = aws4_signing_key(
            "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
            "20120215",
            "us-east-1",
            "iam",
        );
        assert_eq!(
            hex_encode(&key),
            "f4780e2d9f65fa895f9c67b32ce1baf0b0d8a43505a000a1a9e090d414db404d"
        );
    }

    #[test]
    fn s3_path_encoding_preserves_slashes() {
        assert_eq!(encode_s3_path("/packs/鲸鱼 套装.glb"), "packs/%E9%B2%B8%E9%B1%BC%20%E5%A5%97%E8%A3%85.glb");
    }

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
