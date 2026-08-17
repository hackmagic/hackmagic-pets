"""OpenTelemetry 标准导出器（OTLP JSON over HTTP）。

将 AI 追踪（Span/Trace）导出到标准 OTel Collector / Jaeger / 云可观测平台。
- 配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 后启用导出
- 未配置时仅保留内存可观测性（不影响功能）

OTLP JSON 协议：POST {endpoint}/v1/traces，Content-Type: application/json。
"""

from __future__ import annotations

import os
import time
import urllib.request
from typing import Any


def _trace_id_to_hex(s: str) -> str:
    """把内部 trace_id 转成 32 位十六进制 OTLP traceId。"""
    import hashlib

    return hashlib.md5(s.encode()).hexdigest()


def _span_to_otlp(span: dict[str, Any], span_id: int, trace_id: str) -> dict[str, Any]:
    """把内部 Span 转成 OTLP Span 结构。"""
    attrs = []
    for k, v in span.get("meta", {}).items():
        attrs.append(
            {
                "key": k,
                "value": {"stringValue": str(v)},
            }
        )
    attrs.append({"key": "status", "value": {"stringValue": span.get("status", "ok")}})

    status = (
        {"code": 2, "message": span.get("meta", {}).get("error", "error")}
        if span.get("status") == "error"
        else {"code": 1}
    )

    return {
        "traceId": _trace_id_to_hex(trace_id),
        "spanId": _trace_id_to_hex(span.get("id", f"sp_{span_id}"))[:16],
        "parentSpanId": "",
        "name": span.get("name", "span"),
        "kind": 2,  # SERVER
        "startTimeUnixNano": int(
            (span.get("start_ms", 0) * 1_000_000) or time.time() * 1e9
        ),
        "endTimeUnixNano": int(
            (span.get("start_ms", 0) + span.get("duration_ms", 0)) * 1_000_000
        ),
        "attributes": attrs,
        "status": status,
    }


class OtelExporter:
    """OTLP 导出器：把追踪发送到 OTel Collector。"""

    def __init__(self, endpoint: str | None = None, service_name: str = "ai-service") -> None:
        self.endpoint = (endpoint or os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT", "")).rstrip("/")
        self.service_name = service_name

    @property
    def enabled(self) -> bool:
        return bool(self.endpoint)

    def export_traces(self, traces: list[dict[str, Any]]) -> bool:
        """导出一批 Trace（含其 Spans）。"""
        if not self.enabled:
            return False

        resource_spans = []
        span_id = 0
        for tr in traces:
            otlp_spans = []
            trace_id = tr.get("trace_id", tr.get("id", "unknown"))
            for sp in tr.get("spans", []):
                otlp_spans.append(_span_to_otlp(sp, span_id, trace_id))
                span_id += 1
            if otlp_spans:
                resource_spans.append(
                    {
                        "resource": {
                            "attributes": [
                                {"key": "service.name", "value": {"stringValue": self.service_name}},
                                {"key": "telemetry.sdk.language", "value": {"stringValue": "python"}},
                            ]
                        },
                        "scopeSpans": [
                            {"scope": {"name": "hackmagic-pets"}, "spans": otlp_spans}
                        ],
                    }
                )

        if not resource_spans:
            return False

        payload = {"resourceSpans": resource_spans}
        url = f"{self.endpoint}/v1/traces"
        try:
            req = urllib.request.Request(
                url,
                data=__import__("json").dumps(payload).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status < 300
        except Exception:
            # 导出失败不影响业务（异步降级）
            return False


# 全局单例
_exporter: OtelExporter | None = None


def get_exporter() -> OtelExporter:
    global _exporter
    if _exporter is None:
        _exporter = OtelExporter()
    return _exporter
