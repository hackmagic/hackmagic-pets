"""可观测性 API：会话/链路/跨度查询 + 汇总 + 导出。"""

from __future__ import annotations

import time

from fastapi import APIRouter, Query
from pydantic import BaseModel

from ..quality import Tracer
from ..quality.observability import get_store

router = APIRouter()


class SpanRecord(BaseModel):
    name: str
    meta: dict | None = None


@router.get("/summary")
async def summary():
    """可观测性汇总（平均耗时/失败率/Span 分布）。"""
    return get_store().summary()


@router.get("/sessions")
async def sessions(limit: int = Query(20, ge=1, le=100)):
    """最近会话列表。"""
    return {"count": min(limit, len(get_store().list_sessions(limit))), "sessions": get_store().list_sessions(limit)}


@router.get("/traces/{trace_id}")
async def trace(trace_id: str):
    """按 trace 查询 Span 链。"""
    spans = get_store().get_trace(trace_id)
    if spans is None:
        return {"trace_id": trace_id, "spans": [], "found": False}
    return {"trace_id": trace_id, "spans": spans, "found": True}


@router.post("/record")
async def record_spans(span_records: list[SpanRecord]):
    """记录一次带多个 Span 的追踪（供业务调用）。"""
    tracer = Tracer()
    sid = tracer.begin_session(meta={"source": "api_record"})
    for rec in span_records:
        with tracer.span(rec.name, meta=rec.meta or {}):
            time.sleep(0.002)
    session = tracer.end_session()

    # 写入可观测性仓库
    store = get_store()
    store.record_session(session)
    for tr in session.get("traces", []):
        for sp in tr.get("spans", []):
            store.record_trace(tr["trace_id"], sp)

    return {"session_id": sid, "trace_count": len(session.get("traces", []))}


@router.get("/export")
async def export():
    """导出全部追踪数据（JSON）。"""
    from fastapi.responses import PlainTextResponse

    return PlainTextResponse(get_store().export_json(), media_type="application/json")
