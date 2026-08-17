"""AI 质量工程测试：用例生成 / LLM 质量评估 / 性能 / 追踪。

使用 mock LLM provider（无需真实 API Key）验证各质量能力。
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent))

import pytest

from mock_providers import install_mock_providers, MockLLMProvider  # noqa: E402

os.environ.pop("AI_API_KEY", None)


@pytest.fixture(scope="module")
def llm():
    from app.providers.base import ProviderRegistry
    from app.providers.registry import get_registry

    reg = get_registry()
    install_mock_providers(reg)
    return MockLLMProvider()


# ============ 1. AI 驱动用例生成 ============
def test_generate_test_cases(llm):
    """从需求描述生成测试用例（mock LLM）。"""
    from app.quality import TestCaseGenerator

    gen = TestCaseGenerator(llm=llm)
    result = gen.generate("宠物商店支持发布资产包，购买后生成授权")
    assert result.module
    assert len(result.cases) >= 1
    # 生成可运行的 pytest 代码
    code = gen.to_pytest_file(result)
    assert "def test" in code
    assert "import pytest" in code


def test_gen_tests_degrades():
    """无 LLM 时规则降级生成。"""
    from app.quality import TestCaseGenerator

    gen = TestCaseGenerator(llm=None)
    result = gen.generate("一只会跳舞的猫咪")
    assert len(result.cases) >= 1
    # 覆盖正常/边界/异常
    scenarios = {c.scenario for c in result.cases}
    assert "normal" in scenarios


# ============ 2. LLM 质量评估 ============
def test_llm_quality_eval(llm):
    """LLM 回答质量评估（忠实度/相关性/完整性）。"""
    from app.quality import LLMQualityEvaluator

    eval = LLMQualityEvaluator(llm=llm)
    report = eval.evaluate(
        question="宠物如何跳舞？",
        answer="宠物可以通过播放舞蹈动作脚本来跳舞",
        context="宠物支持动作脚本系统",
    )
    assert report.overall >= 0
    assert any(s.dimension == "relevancy" for s in report.scores)


def test_quality_gate(llm):
    """质量门禁判定。"""
    from app.quality import LLMQualityEvaluator

    eval = LLMQualityEvaluator(llm=llm)
    report = eval.evaluate(
        question="你好", answer="你好，我是你的 AI 宠物！很高兴认识你。"
    )
    # 规则降级下完整答案应通过门禁
    passed = eval.pass_gate(report, threshold=0.3)
    assert passed


# ============ 3. LLM 性能度量 ============
def test_llm_perf_measure():
    """性能探针：模拟返回 TTFT/TGS/吞吐量。"""
    import asyncio
    from app.quality import LLMPerfProbe

    probe = LLMPerfProbe(llm=None)
    r = asyncio.run(probe.measure("测试", max_tokens=100))
    assert r.ttft_ms > 0
    assert r.total_tokens > 0
    assert r.tgs_tps > 0
    d = r.to_dict()
    assert "ttft_ms" in d
    assert "throughput_tps" in d


# ============ 4. 全链路追踪 ============
def test_tracing_session_trace_span():
    """Session/Trace/Span 三层追踪。"""
    from app.quality import Tracer

    tracer = Tracer()
    sid = tracer.begin_session(meta={"type": "generate"})
    with tracer.span("intent"):
        pass
    with tracer.span("image"):
        pass
    tracer.end_session()

    data = tracer.export()
    assert data["session"]["id"] == sid
    # 2 个 span，1 个 trace（同 session）
    assert len(data["traces"]) >= 1
    # 所有 span 归到 1 个 trace（无 trace_id 时各自新建，演示各1个）
    total_spans = sum(t["span_count"] for t in data["traces"])
    assert total_spans >= 2


# ============ 5. 质量 API ============
def test_quality_api(llm):
    """质量 API 全流程。"""
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as client:
        # 用例生成
        r = client.post("/quality/gen-tests", json={"description": "商店购买资产"})
        assert r.status_code == 200
        assert r.json()["module"]
        # 质量评估
        r2 = client.post(
            "/quality/quality-eval",
            json={"question": "宠物能做什么", "answer": "宠物能跳舞和放音乐"},
        )
        assert r2.status_code == 200
        assert "report" in r2.json()
        # 性能
        r3 = client.post("/quality/perf", json={"max_tokens": 32})
        assert r3.status_code == 200
        assert r3.json()["results"]
        # 追踪
        r4 = client.get("/quality/trace")
        assert r4.status_code == 200
        assert "traces" in r4.json()
