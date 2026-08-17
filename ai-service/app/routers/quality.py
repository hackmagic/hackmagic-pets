"""AI 质量工程 API：用例生成 / LLM 质量评估 / 性能压测 / 追踪。"""

from __future__ import annotations

import time

from fastapi import APIRouter
from pydantic import BaseModel

from ..providers.registry import get_registry
from ..quality import LLMPerfProbe, LLMQualityEvaluator, TestCaseGenerator, Tracer

router = APIRouter()


class GenerateTestsRequest(BaseModel):
    description: str
    framework: str = "pytest"


class QualityEvalRequest(BaseModel):
    question: str
    answer: str
    context: str | None = None
    threshold: float = 0.7


class PerfRequest(BaseModel):
    prompt: str = "介绍一下 AI 宠物"
    max_tokens: int = 128
    rounds: int = 1


@router.post("/gen-tests")
async def gen_tests(req: GenerateTestsRequest):
    """AI 生成测试用例。"""
    llm = get_registry().get("llm")
    gen = TestCaseGenerator(llm=llm)
    result = gen.generate(req.description, req.framework)
    pytest_code = gen.to_pytest_file(result)
    return {
        "module": result.module,
        "cases": [c.model_dump() for c in result.cases],
        "coverage_notes": result.coverage_notes,
        "pytest_code": pytest_code,
    }


@router.post("/quality-eval")
async def quality_eval(req: QualityEvalRequest):
    """LLM 回答质量评估（忠实度/相关性/完整性）。"""
    llm = get_registry().get("llm")
    evaluator = LLMQualityEvaluator(llm=llm)
    report = evaluator.evaluate(req.question, req.answer, req.context)
    return {
        "report": report.model_dump(),
        "pass_gate": evaluator.pass_gate(report, req.threshold),
        "threshold": req.threshold,
    }


@router.post("/perf")
async def llm_perf(req: PerfRequest):
    """LLM 性能压测（TTFT/TGS/吞吐量/端到端）。"""
    llm = get_registry().get("llm")
    probe = LLMPerfProbe(llm=llm)
    rounds = max(1, min(req.rounds, 10))
    results = []
    for _ in range(rounds):
        r = await probe.measure(req.prompt, req.max_tokens)
        results.append(r.to_dict())
    return {
        "rounds": rounds,
        "prompt": req.prompt,
        "results": results,
    }


@router.get("/trace")
async def tracing_demo():
    """全链路追踪演示：模拟一次完整 AI 生成会话的 Session/Trace/Span。"""
    tracer = Tracer()
    tracer.begin_session(meta={"type": "studio_generate", "user": "demo"})
    with tracer.span("intent_parse", meta={"model": "llm"}):
        time.sleep(0.01)
    with tracer.span("image_generate", meta={"model": "gpt-image-1"}):
        time.sleep(0.02)
    with tracer.span("audio_generate", meta={"model": "tts-1"}):
        time.sleep(0.015)
    with tracer.span("action_generate", meta={"model": "action-gen"}):
        time.sleep(0.01)
    with tracer.span("pack_validate"):
        time.sleep(0.005)
    tracer.end_session()
    return tracer.export()
