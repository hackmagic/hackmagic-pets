"""Mock 线上模型 Provider（用于测试 AI 全链路，无需真实 API Key）。

模拟第三方线上模型的行为，注入 registry 后测试整条 AI 流水线。
"""

from __future__ import annotations

import json
from typing import Any

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from app.providers.base import AIProvider  # noqa: E402


class MockLLMProvider(AIProvider[dict[str, Any]]):
    """模拟线上 LLM：解析宠物描述、生成交互规则。"""

    name = "mock-llm"
    priority = 100

    def available(self) -> bool:
        return True

    def chat(self, messages: list[dict[str, str]]) -> str:
        # 从 user 消息提取描述
        user_text = next(
            (m["content"] for m in messages if m["role"] == "user"), ""
        )
        # 交互规则生成（system 含 triggers）
        if "triggers" in messages[0]["content"]:
            return json.dumps(
                {
                    "triggers": [
                        {"event": "emotion", "condition": {"emotion": "happy"}, "behavior": "excited"}
                    ],
                    "commands": [
                        {"name": "跳舞", "keywords": ["跳舞"], "action": "dance"}
                    ],
                },
                ensure_ascii=False,
            )
        # 意图解析（system 含 species/actions）
        return json.dumps(
            {
                "species": "cat" if "猫" in user_text or "cat" in user_text.lower() else "dog",
                "colors": ["#ff8fb3", "#ff6b9d"],
                "style": "cartoon",
                "actions": ["dance"] if "跳舞" in user_text or "dance" in user_text.lower() else [],
                "emotion": "happy" if "开心" in user_text else "angry" if "生气" in user_text else "neutral",
                "quiet": "安静" in user_text,
                "name": "测试宠物",
            },
            ensure_ascii=False,
        )

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        prompt = params["prompt"]
        return json.loads(
            self.chat(
                [
                    {"role": "system", "content": '输出 JSON 含 species/actions/emotion'},
                    {"role": "user", "content": prompt},
                ]
            )
        )

    def generate_interaction(self, description: str) -> dict[str, Any]:
        sys_prompt = '输出严格 JSON 包含 "triggers" 和 "commands"'
        return json.loads(
            self.chat(
                [
                    {"role": "system", "content": sys_prompt},
                    {"role": "user", "content": description},
                ]
            )
        )


class MockImageProvider(AIProvider[dict[str, Any]]):
    """模拟线上生图：返回占位 b64 图片。"""

    name = "mock-image"
    priority = 100

    def available(self) -> bool:
        return True

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        return {
            "kind": params.get("kind", "skin"),
            "prompt": params["prompt"],
            "style": params.get("style", "cartoon"),
            "size": params.get("size", [512, 512]),
            "colors": params.get("colors", []),
            "ref_image": params.get("ref_image"),
            # 1x1 透明 PNG 的 base64（模拟真实返回）
            "b64_image": (
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk"
                "YPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
            ),
            "placeholder_url": "",
        }


class MockTTSProvider(AIProvider[dict[str, Any]]):
    """模拟线上 TTS：返回占位音频 b64。"""

    name = "mock-tts"
    priority = 100

    def available(self) -> bool:
        return True

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        return {
            "kind": params.get("kind", "voice"),
            "text": params["text"],
            "voice": params.get("voice", "alloy"),
            "emotion": params.get("emotion"),
            "duration_ms": params.get("duration_ms", 0) or max(500, len(params["text"]) * 250),
            "b64_audio": "UklGRiQAAABXQVZFZm10IBAAAAABAAEAgL4AAIC9AAACABAAZGF0YQAAAAA=",
            "placeholder_url": "",
        }


class MockASRProvider(AIProvider[dict[str, Any]]):
    """模拟线上 ASR：返回预设文本。"""

    name = "mock-asr"
    priority = 100

    def available(self) -> bool:
        return True

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        return {"text": "放一首开心的音乐"}


class Mock3DProvider(AIProvider[dict[str, Any]]):
    """模拟线上 3D 建模：返回参数化模型 + 占位贴图。"""

    name = "mock-3d"
    priority = 100

    def available(self) -> bool:
        return True

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        colors = params.get("colors", ["#ff8fb3", "#ff6b9d"])
        return {
            "id": f"model_mock_{int(__import__('time').time())}",
            "name": params["prompt"],
            "style": params.get("style", "cartoon"),
            "colors": colors,
            "joints": ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"],
            "format": "parametric",
            "species": "cat",
            "texture_b64": None,
            "source": "mock",
        }

    def to_client_model(self, result: dict[str, Any]) -> dict[str, Any]:
        colors = result.get("colors", ["#ff8fb3", "#ff6b9d"])
        return {
            "id": result.get("id"),
            "name": result.get("name"),
            "style": result.get("style", "cartoon"),
            "colors": colors,
            "body_color": colors[0],
            "accent_color": colors[1] if len(colors) > 1 else colors[0],
            "joints": result.get("joints", []),
            "format": result.get("format", "parametric"),
            "species": result.get("species", "cat"),
            "texture_b64": result.get("texture_b64"),
        }


def install_mock_providers(registry) -> None:
    """把 mock provider 注册到给定 registry（覆盖线上 provider）。"""
    registry._providers["image"] = [MockImageProvider()]
    registry._providers["audio"] = [MockTTSProvider()]
    registry._providers["asr"] = [MockASRProvider()]
    registry._providers["llm"] = [MockLLMProvider()]
    registry._providers["model3d"] = [Mock3DProvider()]
