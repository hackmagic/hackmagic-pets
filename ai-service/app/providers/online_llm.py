"""第三方线上 LLM Provider（OpenAI 兼容 Chat Completions）。

用于：需求解析、交互规则生成、视频动作描述等。
未配置 API Key 时返回不可用，由本地规则降级。
"""

from __future__ import annotations

import json
from typing import Any

from .base import AIProvider
from .config import get_models


class OnlineLLMProvider(AIProvider[dict[str, Any]]):
    """通用 LLM 对话/结构化输出。"""

    name = "online-llm"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def chat(self, messages: list[dict[str, str]]) -> str:
        from openai import OpenAI  # 延迟导入

        models = get_models()
        client = OpenAI(base_url=models.base_url, api_key=models.api_key)
        resp = client.chat.completions.create(
            model=models.llm_model,
            messages=messages,
            temperature=0.4,
        )
        return resp.choices[0].message.content or ""

    def chat_json(self, messages: list[dict[str, str]]) -> dict[str, Any]:
        """要求模型返回 JSON 并解析。"""
        try:
            text = self.chat(messages)
            return json.loads(text)
        except Exception:
            # 尝试提取 ```json ... ``` 块
            import re

            m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
            if m:
                return json.loads(m.group(1))
            raise

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        """解析宠物需求 → 结构化意图。"""
        prompt = params.get("prompt", "")
        system = (
            "你是 AI 宠物创作助手。根据用户的宠物描述，输出严格 JSON：\n"
            "{\"species\":\"cat|dog|other\",\"colors\":[...],\"style\":\"cartoon\","
            "\"actions\":[\"dance\",...],\"emotion\":\"happy|angry|...\",\"quiet\":bool,"
            "\"sound\":\"...\",\"name\":\"...\"}\n"
            "只输出 JSON，不要其他文字。"
        )
        try:
            result = self.chat_json(
                [
                    {"role": "system", "content": system},
                    {"role": "user", "content": prompt},
                ]
            )
            return result
        except Exception:
            raise RuntimeError("LLM 解析失败")

    def generate_interaction(self, description: str) -> dict[str, Any]:
        """生成宠物交互规则（触发 + 命令）。"""
        system = (
            "你是 AI 宠物交互设计助手。根据宠物描述，输出严格 JSON：\n"
            "{\"triggers\":[{\"event\":\"emotion|idle_timeout|...\",\"condition\":{},\"behavior\":\"...\"}],"
            "\"commands\":[{\"name\":\"...\",\"keywords\":[\"...\"],\"action\":\"...\",\"interrupt\":{}}]}\n"
            "只输出 JSON。"
        )
        try:
            return self.chat_json(
                [
                    {"role": "system", "content": system},
                    {"role": "user", "content": description},
                ]
            )
        except Exception:
            raise RuntimeError("LLM 交互生成失败")

    def describe_video_actions(self, caption: str) -> list[str]:
        """根据视频字幕/描述生成动作类型序列。"""
        prompt = (
            f"根据以下宠物动作视频描述，列出 3-5 个连贯动作类型（dance/jump/wave/run/idle/spin/sit）：\n{caption}\n"
            "只输出 JSON 数组，如 [\"dance\",\"spin\",\"idle\"]"
        )
        try:
            import re

            text = self.chat([{"role": "user", "content": prompt}])
            m = re.search(r"\[[\s\S]*?\]", text)
            return json.loads(m.group(0)) if m else ["idle"]
        except Exception:
            return ["idle"]
