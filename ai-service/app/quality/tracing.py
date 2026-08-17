"""AI 全链路追踪（白盒视角）。

将 AI 应用执行过程划分为三层：
- Session（会话层）：一次完整的用户交互（如"生成一只猫"）
- Trace（链路层）：会话内一次任务执行（如"调用线上生图"）
- Span（跨度层）：最小可观测单元（如"LLM 调用""图片生成"）

提供上下文管理器记录耗时/元数据，并导出结构化追踪。
"""

from __future__ import annotations

import json
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Span:
    id: str
    name: str
    parent_id: str | None
    trace_id: str
    start_ms: float = 0.0
    duration_ms: float = 0.0
    status: str = "ok"
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "span_id": self.id,
            "name": self.name,
            "parent_id": self.parent_id,
            "trace_id": self.trace_id,
            "duration_ms": round(self.duration_ms, 2),
            "status": self.status,
            "meta": self.meta,
        }


@dataclass
class Trace:
    id: str
    name: str
    session_id: str
    spans: list[Span] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "trace_id": self.id,
            "name": self.name,
            "session_id": self.session_id,
            "span_count": len(self.spans),
            "spans": [s.to_dict() for s in self.spans],
        }


class Tracer:
    """全链路追踪器。"""

    def __init__(self) -> None:
        self._session: dict[str, Any] = {}
        self._traces: list[Trace] = []

    def begin_session(self, session_id: str | None = None, meta: dict | None = None) -> str:
        sid = session_id or f"ses_{uuid.uuid4().hex[:8]}"
        self._session = {"id": sid, "start_ms": time.time() * 1000, "meta": meta or {}}
        return sid

    def end_session(self) -> dict:
        self._session["end_ms"] = time.time() * 1000
        self._session["duration_ms"] = round(
            self._session["end_ms"] - self._session["start_ms"], 2
        )
        self._session["traces"] = [t.to_dict() for t in self._traces]
        return self._session

    @contextmanager
    def span(self, name: str, trace_id: str | None = None, meta: dict | None = None):
        """记录一个跨度（Span）的耗时。"""
        span = Span(
            id=f"sp_{uuid.uuid4().hex[:8]}",
            name=name,
            parent_id=None,
            trace_id=trace_id or f"tr_{uuid.uuid4().hex[:8]}",
            start_ms=time.time() * 1000,
            meta=meta or {},
        )
        start = time.perf_counter()
        try:
            yield span
            span.status = "ok"
        except Exception as e:
            span.status = "error"
            span.meta["error"] = str(e)
            raise
        finally:
            span.duration_ms = (time.perf_counter() - start) * 1000
            self._record(span)

    def _record(self, span: Span) -> None:
        # 找到对应 trace 并追加
        for tr in self._traces:
            if tr.id == span.trace_id:
                tr.spans.append(span)
                return
        # 未找到则新建 trace 并追加 span
        new_trace = Trace(id=span.trace_id, name=span.name, session_id=self._session.get("id", ""))
        new_trace.spans.append(span)
        self._traces.append(new_trace)

    def export(self) -> dict:
        return {
            "session": self._session,
            "traces": [t.to_dict() for t in self._traces],
        }

    def export_json(self) -> str:
        return json.dumps(self.export(), ensure_ascii=False, indent=2)
