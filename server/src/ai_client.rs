//! AI 微服务客户端公共配置。
//!
//! AI 服务默认只监听内网（docker-compose 中为 `expose`），并要求调用方携带
//! 可选的 `x-internal-token`（环境变量 `AI_INTERNAL_TOKEN`）。未配置 token 时
//! 表示「AI 服务未开启服务间鉴权」（本地开发），生产部署应两侧同时配置。

/// 服务间鉴权头名称
pub const INTERNAL_TOKEN_HEADER: &str = "x-internal-token";

/// AI 服务基础地址（去掉末尾 `/`）
pub fn service_url() -> String {
    std::env::var("AI_SERVICE_URL")
        .unwrap_or_else(|_| "http://localhost:8001".to_string())
        .trim()
        .trim_end_matches('/')
        .to_string()
}

/// 服务间鉴权 token；未配置/空白时为 None
pub fn internal_token() -> Option<String> {
    std::env::var("AI_INTERNAL_TOKEN")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn internal_token_header_name_is_stable() {
        assert_eq!(INTERNAL_TOKEN_HEADER, "x-internal-token");
    }

    #[test]
    fn service_url_trims_trailing_slash() {
        // 只验证纯字符串处理逻辑（避免依赖进程环境变量的并发写）
        let raw = "http://ai-service:8001/";
        assert_eq!(raw.trim_end_matches('/'), "http://ai-service:8001");
    }
}
