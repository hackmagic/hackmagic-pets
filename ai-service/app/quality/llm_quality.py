"""LLM 应用质量评估（RAGAS 思路的轻量实现）。

针对 LLM 应用的"专项质量门禁"，核心指标：
- 忠实度 (Faithfulness)：答案是否忠于给定上下文/参考，检测"幻觉"
- 答案相关性 (Answer Relevancy)：答案是否切题
- 答案一致性 (Consistency)：多次回答是否稳定
- 完整性 (Completeness)：是否覆盖需求要点

无参考评估：仅用 LLM 自身作为评判器（LLM-as-a-Judge）。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class QualityScore(BaseModel):
    dimension: str
    score: float  # 0-1
    rationale: str


class QualityReport(BaseModel):
    overall: float
    scores: list[QualityScore]


class LLMQualityEvaluator:
    """LLM 应用质量评估器。"""

    def __init__(self, llm=None) -> None:
        self._llm = llm

    def evaluate(
        self,
        question: str,
        answer: str,
        context: str | None = None,
    ) -> QualityReport:
        """评估一次 LLM 回答质量。"""
        if self._llm is not None:
            try:
                return self._llm_evaluate(question, answer, context)
            except Exception:
                pass
        return self._rule_evaluate(question, answer, context)

    def _llm_evaluate(self, question: str, answer: str, context: str | None) -> QualityReport:
        prompt = (
            "你是 LLM 质量评估专家。评估以下回答质量，输出严格 JSON：\n"
            "{\"scores\":[{\"dimension\":\"faithfulness\",\"score\":0-1,\"rationale\":\"...\"},"
            "{\"dimension\":\"relevancy\",\"score\":0-1,\"rationale\":\"...\"},"
            "{\"dimension\":\"completeness\",\"score\":0-1,\"rationale\":\"...\"}],"
            "\"overall\":0-1}\n"
            f"问题：{question}\n"
            f"回答：{answer}\n"
            + (f"参考上下文：{context}\n" if context else "")
            + "只输出 JSON。"
        )
        result = self._llm.chat_json([{"role": "user", "content": prompt}])
        scores = [
            QualityScore(dimension=s["dimension"], score=s["score"], rationale=s["rationale"])
            for s in result.get("scores", [])
        ]
        return QualityReport(
            overall=float(result.get("overall", 0)),
            scores=scores,
        )

    def _rule_evaluate(self, question: str, answer: str, context: str | None) -> QualityReport:
        """规则降级：基于答案与问题/上下文的文本重叠启发式。"""
        # 相关性：答案中是否出现问题关键词
        q_words = {w for w in question.lower().split() if len(w) > 1}
        a_low = answer.lower()
        hit = sum(1 for w in q_words if w in a_low) / max(1, len(q_words))
        relevancy = min(1.0, hit + 0.3)

        # 完整性：答案长度合理性
        completeness = min(1.0, max(0.2, len(answer) / 200.0))

        # 忠实度：有上下文时，看答案是否包含上下文关键词
        faithfulness = 0.6
        if context:
            c_words = {w for w in context.lower().split() if len(w) > 1}
            f_hit = sum(1 for w in c_words if w in a_low) / max(1, len(c_words))
            faithfulness = min(1.0, f_hit + 0.4)

        overall = (relevancy * 0.4 + completeness * 0.3 + faithfulness * 0.3)
        return QualityReport(
            overall=round(overall, 3),
            scores=[
                QualityScore(dimension="faithfulness", score=round(faithfulness, 3), rationale="规则降级评估"),
                QualityScore(dimension="relevancy", score=round(relevancy, 3), rationale="规则降级评估"),
                QualityScore(dimension="completeness", score=round(completeness, 3), rationale="规则降级评估"),
            ],
        )

    def pass_gate(self, report: QualityReport, threshold: float = 0.7) -> bool:
        """质量门禁：整体得分是否达标。"""
        return report.overall >= threshold
