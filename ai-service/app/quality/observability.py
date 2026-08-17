"""可观测性：集中收集 Session / Trace / Span，提供查询与导出。

对标 OTel 的会话层/链路层/跨度层，提供：
- 记录一次完整 AI 生成会话（含各 Span 耗时/状态/元数据）
- 按 session/trace 查询
- 汇总指标（平均耗时、失败率、Span 分布）
"""

from __future__ import annotations

import time
import uuid
from collections import defaultdict
from threading import Lock
from typing import Any


class ObservableStore:
    """内存可观测性仓库（可替换为 OTLP 导出）。"""

    def __init__(self) -> None:
        self._lock = Lock()
        self._sessions: dict[str, dict[str, Any]] = {}
        self._traces: dict[str, list[dict[str, Any]]] = {}  # trace_id -> spans

    def record_session(self, session: dict[str, Any]) -> None:
        with self._lock:
            sid = session.get("id", f"ses_{uuid.uuid4().hex[:8]}")
            self._sessions[sid] = session
        # 若配置了 OTel Collector，异步导出该会话的所有 trace
        try:
            from .otel import get_exporter

            exporter = get_exporter()
            if exporter.enabled:
                for tr in session.get("traces", []):
                    exporter.export_traces([tr])
        except Exception:
            pass

    def record_trace(self, trace_id: str, span: dict[str, Any]) -> None:
        with self._lock:
            self._traces.setdefault(trace_id, []).append(span)

    def list_sessions(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            sessions = sorted(
                self._sessions.values(),
                key=lambda s: s.get("start_ms", 0),
                reverse=True,
            )
            return sessions[:limit]

    def get_trace(self, trace_id: str) -> list[dict[str, Any]] | None:
        with self._lock:
            spans = self._traces.get(trace_id)
            return list(spans) if spans else None

    def summary(self) -> dict[str, Any]:
        with self._lock:
            spans = [s for lst in self._traces.values() for s in lst]
            total = len(spans)
            errors = sum(1 for s in spans if s.get("status") == "error")
            avg_dur = (
                sum(s.get("duration_ms", 0) for s in spans) / total if total else 0
            )
            # 按名称统计耗时分布
            by_name: dict[str, dict[str, float]] = defaultdict(
                lambda: {"count": 0, "total_ms": 0.0}
            )
            for s in spans:
                n = s.get("name", "?")
                by_name[n]["count"] += 1
                by_name[n]["total_ms"] += s.get("duration_ms", 0)
            return {
                "session_count": len(self._sessions),
                "trace_count": len(self._traces),
                "span_count": total,
                "error_count": errors,
                "error_rate": round(errors / total, 4) if total else 0,
                "avg_span_ms": round(avg_dur, 2),
                "by_span": {
                    k: {
                        "count": v["count"],
                        "avg_ms": round(v["total_ms"] / v["count"], 2),
                    }
                    for k, v in by_name.items()
                },
            }

    def export_json(self) -> str:
        import json

        return json.dumps(
            {"sessions": list(self._sessions.values()), "traces": self._traces},
            ensure_ascii=False,
            indent=2,
        )


# 全局单例
_store: ObservableStore | None = None


def get_store() -> ObservableStore:
    global _store
    if _store is None:
        _store = ObservableStore()
    return _store
