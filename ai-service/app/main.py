"""hackmagic-pets AI 微服务（Python / FastAPI）
承载：视频→动作脚本、AI 建模、语音/图像/多模态解析。

安全约定：
- 服务只应部署在内网（docker-compose 使用 `expose` 而非 `ports`），由 Rust 核心服务反向代理；
- 可选服务间鉴权：配置 `AI_INTERNAL_TOKEN` 后，除健康检查/指标外所有接口都要求
  `x-internal-token` 头匹配（`hmac.compare_digest` 常量时间比较）；
- CORS 默认只允许本地客户端与 Tauri 源，可用 `CORS_ALLOWED_ORIGINS` 覆盖。
"""

import hmac
import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .routers import ai, metrics, observability, quality, studio

# 开发/桌面客户端默认允许的跨域来源（与 Rust 服务保持一致）
DEFAULT_CORS_ORIGINS = (
    "http://localhost:1420,"
    "tauri://localhost,"
    "http://tauri.localhost,"
    "https://tauri.localhost"
)

# 无需服务间 token 的路径（健康检查 / 指标 / 文档）
PUBLIC_PATHS = frozenset(
    {"/", "/health", "/metrics", "/docs", "/redoc", "/openapi.json"}
)


def allowed_origins() -> list[str]:
    """解析 CORS 白名单（逗号分隔，忽略空白项）。"""
    raw = os.getenv("CORS_ALLOWED_ORIGINS", DEFAULT_CORS_ORIGINS)
    return [item.strip() for item in raw.split(",") if item.strip()]


def internal_token() -> str:
    """服务间鉴权 token；空字符串表示未启用鉴权（本地开发）。"""
    return os.getenv("AI_INTERNAL_TOKEN", "").strip()


def is_public_path(path: str) -> bool:
    """健康检查/指标/文档路径无需 token。"""
    if path in PUBLIC_PATHS:
        return True
    return path.startswith(("/docs/", "/redoc/"))


app = FastAPI(
    title="hackmagic-pets AI Service",
    version="0.1.0",
    description="AI 宠物智能能力微服务（含创作者工厂 Studio）",
)

app.include_router(ai.router, prefix="/ai", tags=["ai"])
app.include_router(studio.router, prefix="/studio", tags=["studio"])
app.include_router(quality.router, prefix="/quality", tags=["quality"])
app.include_router(observability.router, prefix="/observability", tags=["observability"])
app.include_router(metrics.router, tags=["metrics"])


@app.middleware("http")
async def count_requests(request: Request, call_next):
    from .routers import metrics as _m

    _m.inc("http_requests_total")
    return await call_next(request)


@app.middleware("http")
async def require_internal_token(request: Request, call_next):
    token = internal_token()
    if token and not is_public_path(request.url.path):
        provided = request.headers.get("x-internal-token", "")
        if not hmac.compare_digest(provided, token):
            return JSONResponse(
                status_code=401,
                content={"detail": "invalid or missing x-internal-token"},
            )
    return await call_next(request)


# CORS 最后注册 → 位于中间件最外层，保证 401 响应也带正确的 CORS 头
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "x-internal-token"],
)


@app.get("/", tags=["health"])
def root():
    return {"service": "hackmagic-pets-ai-service", "status": "ok"}
