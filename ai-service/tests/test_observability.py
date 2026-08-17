"""可观测性测试：会话/链路/跨度查询与汇总。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))


def test_record_and_query_traces():
    """记录 Span → 查询 trace → 汇总。"""
    from app.quality.observability import get_store

    store = get_store()
    # 清空（避免测试间累积干扰）
    store._sessions.clear()
    store._traces.clear()

    from app.quality import Tracer

    tracer = Tracer()
    sid = tracer.begin_session(meta={"type": "generate"})
    with tracer.span("intent"):
        pass
    with tracer.span("image", meta={"model": "x"}) as sp:
        sp.meta["ok"] = True
    session = tracer.end_session()

    store.record_session(session)
    for tr in session.get("traces", []):
        for sp in tr.get("spans", []):
            store.record_trace(tr["trace_id"], sp)

    # 汇总
    summary = store.summary()
    assert summary["session_count"] == 1
    assert summary["span_count"] >= 2
    assert "by_span" in summary

    # 会话查询
    sessions = store.list_sessions()
    assert sessions[0]["id"] == sid


def test_observability_api():
    """可观测性 API 全流程。"""
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as client:
        # 记录
        r = client.post(
            "/observability/record",
            json=[
                {"name": "intent_parse", "meta": {"model": "llm"}},
                {"name": "image_gen", "meta": {"model": "gpt-image-1"}},
            ],
        )
        assert r.status_code == 200
        data = r.json()
        assert data["session_id"].startswith("ses_")
        assert data["trace_count"] >= 1

        # 汇总
        s = client.get("/observability/summary").json()
        assert "session_count" in s
        assert "error_rate" in s

        # 会话列表
        sl = client.get("/observability/sessions").json()
        assert sl["count"] >= 1

        # 导出
        e = client.get("/observability/export")
        assert e.status_code == 200
