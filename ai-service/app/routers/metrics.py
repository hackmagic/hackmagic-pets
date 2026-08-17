"""Prometheus 指标端点（AI 服务）。

轻量实现：自维护计数器，输出 Prometheus 文本格式。
"""

from __future__ import annotations

import threading

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse

router = APIRouter()

# 简单的计数器（进程内）
_lock = threading.Lock()
_counts = {
    "ai_generate_total": 0,
    "ai_generate_failed_total": 0,
    "http_requests_total": 0,
}

# 请求耗时（ms）累加，用于平均耗时
_timing = {"ai_generate_sum_ms": 0.0}


def inc(name: str) -> None:
    with _lock:
        _counts[name] = _counts.get(name, 0) + 1


def add_timing(ms: float) -> None:
    with _lock:
        _timing["ai_generate_sum_ms"] += ms


@router.get("/metrics")
async def metrics(request: Request) -> PlainTextResponse:
    with _lock:
        lines = [
            "# HELP ai_generate_total Total AI generations",
            "# TYPE ai_generate_total counter",
            f"ai_generate_total {_counts.get('ai_generate_total', 0)}",
            "# HELP ai_generate_failed_total Total failed AI generations",
            "# TYPE ai_generate_failed_total counter",
            f"ai_generate_failed_total {_counts.get('ai_generate_failed_total', 0)}",
            "# HELP http_requests_total Total HTTP requests",
            "# TYPE http_requests_total counter",
            f"http_requests_total{_counts.get('http_requests_total', 0)}",
            "# HELP ai_generate_sum_ms Cumulative AI generation ms",
            "# TYPE ai_generate_sum_ms gauge",
            f"ai_generate_sum_ms {_timing.get('ai_generate_sum_ms', 0):.2f}",
        ]
    return PlainTextResponse("\n".join(lines), media_type="text/plain")
