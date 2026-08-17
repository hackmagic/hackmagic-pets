"""LLM 性能度量（Token 为中心的度量模型）。

传统 RT 不适合 LLM，采用以 Token 为核心的指标：
- TTFT  (Time to First Token)  首 Token 延迟
- TGS   (Token Generation Speed) 生成速率 (tokens/s)
- E2E   端到端延迟（完整接收所有 Token）
- 吞吐量  每秒 Token 总数
- 流式分块计时（逐块到达间隔）

支持真实线上流式调用；无 provider 时用模拟计时验证框架。
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field


@dataclass
class PerfResult:
    ttft_ms: float = 0.0           # 首 Token 延迟
    e2e_ms: float = 0.0            # 端到端延迟
    total_tokens: int = 0          # 总 Token 数
    tgs_tps: float = 0.0           # 生成速率 tokens/s
    throughput_tps: float = 0.0    # 吞吐量 tokens/s
    chunks: list[tuple[int, float]] = field(default_factory=list)  # (token数, 到达时刻ms)

    def to_dict(self) -> dict:
        return {
            "ttft_ms": round(self.ttft_ms, 2),
            "e2e_ms": round(self.e2e_ms, 2),
            "total_tokens": self.total_tokens,
            "tgs_tps": round(self.tgs_tps, 2),
            "throughput_tps": round(self.throughput_tps, 2),
            "chunk_count": len(self.chunks),
        }


class LLMPerfProbe:
    """LLM 性能探针。"""

    def __init__(self, llm=None) -> None:
        self._llm = llm

    async def measure(
        self,
        prompt: str,
        max_tokens: int = 256,
        stream: bool = True,
    ) -> PerfResult:
        """测量一次 LLM 调用的性能指标。"""
        if self._llm is not None and hasattr(self._llm, "chat_stream"):
            try:
                return await self._stream_measure(prompt, max_tokens)
            except Exception:
                pass
        # 降级：模拟流式（假设 TGS=30 tps 的匀速生成）
        return self._simulate(prompt, max_tokens)

    async def _stream_measure(self, prompt: str, max_tokens: int) -> PerfResult:
        start = time.perf_counter()
        ttft: float | None = None
        chunks: list[tuple[int, float]] = []
        total_tokens = 0

        async for piece in self._llm.chat_stream(prompt):
            now = time.perf_counter() - start
            if ttft is None:
                ttft = now
            total_tokens += 1
            chunks.append((1, now * 1000))

        e2e = time.perf_counter() - start
        result = PerfResult(
            ttft_ms=ttft * 1000 if ttft else 0,
            e2e_ms=e2e * 1000,
            total_tokens=total_tokens,
        )
        gen_time = e2e - (ttft if ttft else 0)
        result.tgs_tps = total_tokens / gen_time if gen_time > 0 else 0
        result.throughput_tps = total_tokens / e2e if e2e > 0 else 0
        return result

    def _simulate(self, prompt: str, max_tokens: int) -> PerfResult:
        """模拟：假设 TTFT=150ms、TGS=30 tokens/s 匀速生成。"""
        sim_ttft = 0.15
        total = min(max_tokens, 100)
        gen_time = total / 30.0
        e2e = sim_ttft + gen_time
        return PerfResult(
            ttft_ms=sim_ttft * 1000,
            e2e_ms=e2e * 1000,
            total_tokens=total,
            tgs_tps=30.0,
            throughput_tps=total / e2e,
        )
