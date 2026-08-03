"""第三方线上模型统一配置。

所有 AI 能力通过 OpenAI 兼容接口接入第三方线上模型。
可通过环境变量配置任意兼容提供商（如：OpenAI / 硅基流动 / 智谱 / 通义等）。

环境变量：
- AI_BASE_URL   OpenAI 兼容 API 基地址（默认 https://api.openai.com/v1）
- AI_API_KEY    API Key
- AI_IMAGE_MODEL    生图模型（默认 gpt-image-1 / dall-e-3）
- AI_TTS_MODEL      语音合成模型（默认 tts-1）
- AI_ASR_MODEL      语音识别模型（默认 whisper-1）
- AI_LLM_MODEL      文本模型（默认 gpt-4o-mini）
- AI_VISION_MODEL   视觉模型（默认 gpt-4o-mini）
"""

from __future__ import annotations

import os


class AIModels:
    """第三方线上模型配置（读取环境变量）。"""

    def __init__(self) -> None:
        self.base_url = os.environ.get("AI_BASE_URL", "https://api.openai.com/v1")
        self.api_key = os.environ.get("AI_API_KEY", "")

        self.image_model = os.environ.get("AI_IMAGE_MODEL", "gpt-image-1")
        self.tts_model = os.environ.get("AI_TTS_MODEL", "tts-1")
        self.asr_model = os.environ.get("AI_ASR_MODEL", "whisper-1")
        self.llm_model = os.environ.get("AI_LLM_MODEL", "gpt-4o-mini")
        self.vision_model = os.environ.get("AI_VISION_MODEL", "gpt-4o-mini")

    @property
    def configured(self) -> bool:
        return bool(self.api_key)

    def client(self):
        """创建 OpenAI 兼容客户端（延迟导入）。"""
        from openai import OpenAI

        return OpenAI(base_url=self.base_url, api_key=self.api_key)


# 全局单例
_models: AIModels | None = None


def get_models() -> AIModels:
    global _models
    if _models is None:
        _models = AIModels()
    return _models
