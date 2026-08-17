"""AI 驱动用例生成器。

用 LLM 从功能描述/需求自动生成 pytest 测试用例（多智能体思路的简化版）：
1. 需求解析 → 场景拆解（正常/边界/异常）
2. 生成 pytest 测试代码
3. 返回结构化用例 + 代码

可配合 mock provider 在无真实 API Key 时测试生成流程。
"""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel


class TestCase(BaseModel):
    id: str
    title: str
    scenario: str  # normal / boundary / abnormal
    code: str
    description: str


class GeneratedTests(BaseModel):
    module: str
    cases: list[TestCase]
    coverage_notes: str


class TestCaseGenerator:
    """AI 驱动测试用例生成器。"""

    def __init__(self, llm=None) -> None:
        self._llm = llm

    def generate(self, description: str, framework: str = "pytest") -> GeneratedTests:
        """根据需求描述生成测试用例。"""
        if self._llm is not None:
            try:
                return self._llm_generate(description, framework)
            except Exception:
                pass
        return self._rule_generate(description, framework)

    def _llm_generate(self, description: str, framework: str) -> GeneratedTests:
        prompt = (
            f"你是资深测试工程师。根据以下功能需求，生成 {framework} 测试用例。\n"
            "需求：" + description + "\n"
            "输出严格 JSON：{\"module\":\"模块名\","
            "\"cases\":[{\"title\":\"用例名\",\"scenario\":\"normal|boundary|abnormal\","
            "\"description\":\"测试点\",\"code\":\"完整测试函数代码\"}],"
            "\"coverage_notes\":\"覆盖说明\"}\n"
            "code 字段包含可直接运行的测试函数（含 import），只输出 JSON。"
        )
        result = self._llm.chat_json([{"role": "user", "content": prompt}])
        cases = [
            TestCase(
                id=f"tc_{i}",
                title=c["title"],
                scenario=c.get("scenario", "normal"),
                code=c["code"],
                description=c.get("description", ""),
            )
            for i, c in enumerate(result.get("cases", []))
        ]
        return GeneratedTests(
            module=result.get("module", "generated"),
            cases=cases,
            coverage_notes=result.get("coverage_notes", ""),
        )

    def _rule_generate(self, description: str, framework: str) -> GeneratedTests:
        """规则降级：从描述提取关键词生成基础用例。"""
        low = description.lower()
        scenarios: list[dict[str, str]] = []

        # 正常路径
        scenarios.append(
            {
                "scenario": "normal",
                "title": f"正常执行：{description[:20]}",
                "desc": "验证核心功能正常执行",
            }
        )
        # 空输入/边界
        if any(k in low for k in ["宠物", "pet", "generate", "生成"]):
            scenarios.append(
                {
                    "scenario": "boundary",
                    "title": "边界：空描述",
                    "desc": "验证空描述被拒绝",
                }
            )
        # 异常输入
        scenarios.append(
            {
                "scenario": "abnormal",
                "title": "异常：非法输入",
                "desc": "验证非法输入返回错误",
            }
        )

        module = "generated_" + ("".join(c for c in description[:8] if c.isalnum()) or "module")
        func_name = "test_" + ("".join(c for c in description[:12] if c.isalnum()) or "generated")

        cases: list[TestCase] = []
        for i, s in enumerate(scenarios):
            code = self._render_code(func_name, i, s["desc"], framework)
            cases.append(
                TestCase(
                    id=f"tc_{i}",
                    title=s["title"],
                    scenario=s["scenario"],
                    code=code,
                    description=s["desc"],
                )
            )
        return GeneratedTests(
            module=module,
            cases=cases,
            coverage_notes="基于关键词的规则降级生成，建议接入线上 LLM 获取更全面覆盖",
        )

    def _render_code(self, func: str, idx: int, desc: str, _framework: str) -> str:
        # pytest 模板
        return f'''"""AI 生成用例：{desc}"""
def {func}_{idx}():
    """{desc}"""
    # TODO: 根据实际接口实现断言
    assert True  # 占位断言，AI 生成后需人工确认
'''

    def to_pytest_file(self, gen: GeneratedTests) -> str:
        """把生成结果输出为一个 pytest 文件内容。"""
        lines = [
            '"""AI 生成测试套件（自动生成）。"""',
            "import pytest",
            "",
        ]
        for i, c in enumerate(gen.cases):
            lines.append(f"# === {c.title} ({c.scenario}) ===")
            lines.append(c.code)
            lines.append("")
        return "\n".join(lines)
