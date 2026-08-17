"""hackmagic-pets AI 微服务（Python / FastAPI）
承载：视频→动作脚本、AI 建模、语音/图像/多模态解析。
"""

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from .routers import ai, metrics, observability, quality, studio

app = FastAPI(
    title="hackmagic-pets AI Service",
    version="0.1.0",
    description="AI 宠物智能能力微服务（含创作者工厂 Studio）",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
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


@app.get("/", tags=["health"])
def root():
    return {"service": "hackmagic-pets-ai-service", "status": "ok"}
