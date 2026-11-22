//! 限流中间件：基于缓存（Redis/内存）实现固定窗口 IP 限流。
//!
//! 使用方式：在 build_app 中 `.layer(RateLimitLayer::new(cache, 60, 100))`
//! 表示每 60 秒每 IP 最多 100 请求。
//!
//! ## 客户端 IP 识别（安全要点）
//!
//! - 真实来源 IP 取自 `ConnectInfo<SocketAddr>`；因此 `main.rs` 必须使用
//!   `axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())`，
//!   否则该扩展恒缺失，所有请求会退化到 `rl:unknown:*` 单桶（全站互相挤兑）。
//! - `x-forwarded-for` **仅在直连对端属于可信代理时才采信**。无条件信任 XFF 会让任意
//!   客户端通过伪造该头绕过限流。
//! - 可信代理默认 `127.0.0.1/32,::1/128`；生产部署在网关之后时，用环境变量
//!   `TRUSTED_PROXIES`（逗号分隔的 IP 或 CIDR）覆盖为真实网关地址段。
//! - 取不到对端地址时降级为 `unknown` 分桶并打 `tracing::warn`，不 panic。

use std::hash::{Hash, Hasher};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::Request;
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::cache::Cache;

/// 默认可信代理：本机回环（生产部署在网关后时用 TRUSTED_PROXIES 覆盖）
const DEFAULT_TRUSTED_PROXIES: &str = "127.0.0.1/32,::1/128";

/// 分片锁数量：固定大小，避免按 IP 建锁导致内存无限增长
const LOCK_SHARDS: usize = 64;

/// 单个 CIDR 网段（同时支持裸 IP，等价于 /32 或 /128）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct IpNet {
    addr: IpAddr,
    prefix: u8,
}

impl IpNet {
    /// 解析 `1.2.3.4`、`1.2.3.0/24`、`::1`、`2001:db8::/32`
    fn parse(raw: &str) -> Option<Self> {
        let s = raw.trim();
        if s.is_empty() {
            return None;
        }
        match s.split_once('/') {
            Some((ip, prefix)) => {
                let addr: IpAddr = ip.trim().parse().ok()?;
                let prefix: u8 = prefix.trim().parse().ok()?;
                if prefix > max_prefix_len(addr) {
                    return None;
                }
                Some(IpNet { addr, prefix })
            }
            None => {
                let addr: IpAddr = s.parse().ok()?;
                Some(IpNet {
                    addr,
                    prefix: max_prefix_len(addr),
                })
            }
        }
    }

    fn contains(&self, ip: IpAddr) -> bool {
        match (self.addr, ip) {
            (IpAddr::V4(net), IpAddr::V4(ip)) => {
                let mask = v4_mask(self.prefix);
                (u32::from(net) & mask) == (u32::from(ip) & mask)
            }
            (IpAddr::V6(net), IpAddr::V6(ip)) => {
                let mask = v6_mask(self.prefix);
                (u128::from(net) & mask) == (u128::from(ip) & mask)
            }
            _ => false,
        }
    }
}

fn max_prefix_len(addr: IpAddr) -> u8 {
    match addr {
        IpAddr::V4(_) => 32,
        IpAddr::V6(_) => 128,
    }
}

fn v4_mask(prefix: u8) -> u32 {
    if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - prefix)
    }
}

fn v6_mask(prefix: u8) -> u128 {
    if prefix == 0 {
        0
    } else {
        u128::MAX << (128 - prefix)
    }
}

/// 可信代理列表（只有来自这些地址的请求才允许用 XFF 指定客户端 IP）
#[derive(Debug, Clone)]
pub struct TrustedProxies {
    nets: Arc<Vec<IpNet>>,
}

impl TrustedProxies {
    /// 从环境变量 `TRUSTED_PROXIES` 读取；缺省或解析失败时回退到本机回环
    pub fn from_env() -> Self {
        let raw = std::env::var("TRUSTED_PROXIES")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_TRUSTED_PROXIES.to_string());
        Self::parse_list(&raw)
    }

    /// 解析逗号分隔的 IP/CIDR 列表
    pub fn parse_list(raw: &str) -> Self {
        let nets: Vec<IpNet> = raw.split(',').filter_map(IpNet::parse).collect();
        if nets.is_empty() {
            tracing::warn!(
                "TRUSTED_PROXIES 配置无法解析，回退到默认本机回环：{}",
                DEFAULT_TRUSTED_PROXIES
            );
            return TrustedProxies {
                nets: Arc::new(
                    DEFAULT_TRUSTED_PROXIES
                        .split(',')
                        .filter_map(IpNet::parse)
                        .collect(),
                ),
            };
        }
        TrustedProxies {
            nets: Arc::new(nets),
        }
    }

    fn contains(&self, ip: IpAddr) -> bool {
        self.nets.iter().any(|net| net.contains(ip))
    }
}

#[derive(Clone)]
pub struct RateLimitState {
    cache: Arc<dyn Cache>,
    window_secs: u64,
    max_requests: u64,
    trusted_proxies: TrustedProxies,
    /// 按 key 分片的异步锁：把 get → +1 → set 串行化（见中间件内「已知限制」）
    locks: Arc<Vec<tokio::sync::Mutex<()>>>,
}

/// 构建限流状态（供中间件使用）
pub fn rate_limit_state(
    cache: Arc<dyn Cache>,
    window_secs: u64,
    max_requests: u64,
) -> RateLimitState {
    let trusted_proxies = TrustedProxies::from_env();
    tracing::info!(
        "限流已启用：{}s / {} 请求每 IP，可信代理 {:?}",
        window_secs,
        max_requests,
        trusted_proxies
    );
    RateLimitState {
        cache,
        window_secs,
        max_requests,
        trusted_proxies,
        locks: Arc::new((0..LOCK_SHARDS).map(|_| tokio::sync::Mutex::new(())).collect()),
    }
}

/// 把 IPv4-mapped IPv6（如 Windows 双栈下的 `::ffff:127.0.0.1`）归一为 IPv4，
/// 保证同一客户端不会因为表示形式不同而落到两个限流桶。
fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        v4 => v4,
    }
}

/// 取 XFF 中最左侧（最初客户端）的合法 IP
fn forwarded_for_ip(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| raw.split(',').next())
        .and_then(|first| first.trim().parse::<IpAddr>().ok())
        .map(normalize_ip)
}

/// 解析客户端 IP：
/// - 对端是可信代理 → 采信 XFF（缺失或非法则退回对端地址）
/// - 对端不可信 → 一律使用对端地址，忽略 XFF（防伪造绕过）
/// - 无对端信息 → None（调用方降级为 unknown 并告警）
fn resolve_client_ip(
    headers: &HeaderMap,
    peer: Option<SocketAddr>,
    trusted: &TrustedProxies,
) -> Option<IpAddr> {
    match peer.map(|addr| normalize_ip(addr.ip())) {
        Some(peer_ip) if trusted.contains(peer_ip) => forwarded_for_ip(headers).or(Some(peer_ip)),
        Some(peer_ip) => Some(peer_ip),
        None => None,
    }
}

/// key → 固定分片下标
fn shard_for(key: &str) -> usize {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut hasher);
    (hasher.finish() as usize) % LOCK_SHARDS
}

/// 限流中间件
pub async fn rate_limit_middleware(
    axum::extract::State(state): axum::extract::State<RateLimitState>,
    request: Request,
    next: Next,
) -> Response {
    // 获取客户端 IP：ConnectInfo 由 into_make_service_with_connect_info 注入
    let peer = request
        .extensions()
        .get::<axum::extract::ConnectInfo<SocketAddr>>()
        .map(|c| c.0);

    let ip = match resolve_client_ip(request.headers(), peer, &state.trusted_proxies) {
        Some(ip) => ip.to_string(),
        None => {
            // 降级而非 panic：仍限流，但退化为共享桶
            tracing::warn!(
                "限流无法获取客户端 IP（缺少 ConnectInfo 或对端地址），降级为 unknown 分桶"
            );
            "unknown".to_string()
        }
    };

    let key = format!("rl:{ip}:{}", state.window_secs);
    let ttl = Duration::from_secs(state.window_secs);

    // 已知限制：Cache trait 没有原子自增（Redis INCR）接口，get → +1 → set 本身非原子。
    // 此处用固定分片的 tokio Mutex 把同一 key 的「读-改-写」串行化，单进程内计数准确；
    // 多实例部署时各实例仍会互相覆盖（如需严格分布式限流应给 Cache 增加 INCR 接口，
    // 但那会破坏现有 Redis/内存两套实现的契约，故本次不改 trait）。
    let guard = state.locks[shard_for(&key)].lock().await;
    let count: u64 = state
        .cache
        .get(&key)
        .await
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
        + 1;
    state
        .cache
        .set(&key, &count.to_string(), Some(ttl))
        .await;
    drop(guard);

    if count > state.max_requests {
        return (StatusCode::TOO_MANY_REQUESTS, "请求过于频繁").into_response();
    }

    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn headers_with_xff(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", value.parse().unwrap());
        headers
    }

    #[test]
    fn ipnet_parses_and_matches_ipv4_cidr() {
        let net = IpNet::parse("10.1.2.0/24").unwrap();
        assert!(net.contains(IpAddr::V4(Ipv4Addr::new(10, 1, 2, 200))));
        assert!(!net.contains(IpAddr::V4(Ipv4Addr::new(10, 1, 3, 1))));
    }

    #[test]
    fn ipnet_parses_bare_ip_and_ipv6() {
        let net = IpNet::parse("127.0.0.1").unwrap();
        assert!(net.contains(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        let v6 = IpNet::parse("::1/128").unwrap();
        assert!(v6.contains(IpAddr::V6(Ipv6Addr::LOCALHOST)));
    }

    #[test]
    fn untrusted_peer_ignores_spoofed_xff() {
        let trusted = TrustedProxies::parse_list("10.0.0.0/8");
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 5000)));
        let headers = headers_with_xff("1.2.3.4");
        assert_eq!(
            resolve_client_ip(&headers, peer, &trusted),
            Some(IpAddr::V4(Ipv4Addr::LOCALHOST))
        );
    }

    #[test]
    fn trusted_peer_honors_xff() {
        let trusted = TrustedProxies::parse_list("127.0.0.1/32");
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 5000)));
        let headers = headers_with_xff("1.2.3.4, 10.0.0.1");
        assert_eq!(
            resolve_client_ip(&headers, peer, &trusted),
            Some(IpAddr::V4(Ipv4Addr::new(1, 2, 3, 4)))
        );
    }

    #[test]
    fn trusted_peer_without_xff_falls_back_to_peer() {
        let trusted = TrustedProxies::parse_list("127.0.0.1/32");
        let peer = Some(SocketAddr::from((Ipv4Addr::LOCALHOST, 5000)));
        assert_eq!(
            resolve_client_ip(&HeaderMap::new(), peer, &trusted),
            Some(IpAddr::V4(Ipv4Addr::LOCALHOST))
        );
    }

    #[test]
    fn missing_peer_returns_none() {
        let trusted = TrustedProxies::parse_list(DEFAULT_TRUSTED_PROXIES);
        assert_eq!(resolve_client_ip(&HeaderMap::new(), None, &trusted), None);
    }

    #[test]
    fn ipv4_mapped_ipv6_is_normalized() {
        let mapped: IpAddr = "::ffff:127.0.0.1".parse().unwrap();
        assert_eq!(normalize_ip(mapped), IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
}
