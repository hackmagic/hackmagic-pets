"""第三方线上模型统一配置。

所有 AI 能力通过 OpenAI 兼容接口接入第三方线上模型。
支持多家提供商（OpenAI / 硅基流动 / 智谱 / 通义 / 讯飞 / 腾讯混元 等），
统一使用 OpenAI 兼容协议，通过环境变量切换。

环境变量：
- AI_PROVIDER         提供商标识（auto/openai/siliconflow/zhipu/dashscope）
- AI_BASE_URL         OpenAI 兼容 API 基地址
- AI_API_KEY          API Key
- AI_IMAGE_MODEL      生图模型（默认 gpt-image-1）
- AI_TTS_MODEL        语音合成模型（默认 tts-1）
- AI_ASR_MODEL        语音识别模型（默认 whisper-1）
- AI_LLM_MODEL        文本模型（默认 gpt-4o-mini）
- AI_VISION_MODEL     视觉模型（默认 gpt-4o-mini）
- AI_3D_MODEL         3D 建模模型（默认 hunyuan3d / mesh-anything）

常用提供商 OpenAI 兼容地址：
- OpenAI:      https://api.openai.com/v1
- 硅基流动:     https://api.siliconflow.cn/v1
- 智谱:         https://open.bigmodel.cn/api/paas/v4
- 通义千问:     https://dashscope.aliyuncs.com/compatible-mode/v1
- 讯飞星火:     https://spark-api-open.xf-yun.com/v1
- 腾讯混元:     https://api.hunyuan.cloud.tencent.com/v1
"""

from __future__ import annotations

import os

# 内置提供商预设
PROVIDERS = {
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "image_model": "gpt-image-1",
        "tts_model": "tts-1",
        "asr_model": "whisper-1",
        "llm_model": "gpt-4o-mini",
        "vision_model": "gpt-4o-mini",
        "model3d": "gpt-image-1",
    },
    "siliconflow": {
        "base_url": "https://api.siliconflow.cn/v1",
        "image_model": "black-forest-labs/FLUX.1-schnell",
        "tts_model": "FunAudioLLM/CosyVoice2-0.5B",
        "asr_model": "FunAudioLLM/SenseVoiceSmall",
        "llm_model": "deepseek-ai/DeepSeek-V3",
        "vision_model": "Qwen/Qwen2.5-VL-72B-Instruct",
        "model3d": "black-forest-labs/FLUX.1-schnell",
    },
    "zhipu": {
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "image_model": "cogview-3-flash",
        "tts_model": "step-tts-mini",
        "asr_model": "whisper-1",
        "llm_model": "glm-4-flash",
        "vision_model": "glm-4v-flash",
        "model3d": "cogview-3-flash",
    },
    "dashscope": {
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "image_model": "wanx-v1",
        "tts_model": "cosyvoice-v1",
        "asr_model": "paraformer-realtime-v2",
        "llm_model": "qwen-plus",
        "vision_model": "qwen-vl-plus",
        "model3d": "wanx-v1",
    },
}


class AIModels:
    """第三方线上模型配置（读取环境变量）。"""

    def __init__(self) -> None:
        self.provider = os.environ.get("AI_PROVIDER", "openai")

        # 加载内置预设
        preset = PROVIDERS.get(self.provider, {})

        self.base_url = os.environ.get(
            "AI_BASE_URL", preset.get("base_url", "https://api.openai.com/v1")
        )
        self.api_key = os.environ.get("AI_API_KEY", "")

        self.image_model = os.environ.get("AI_IMAGE_MODEL", preset.get("image_model", "gpt-image-1"))
        self.tts_model = os.environ.get("AI_TTS_MODEL", preset.get("tts_model", "tts-1"))
        self.asr_model = os.environ.get("AI_ASR_MODEL", preset.get("asr_model", "whisper-1"))
        self.llm_model = os.environ.get("AI_LLM_MODEL", preset.get("llm_model", "gpt-4o-mini"))
        self.vision_model = os.environ.get("AI_VISION_MODEL", preset.get("vision_model", "gpt-4o-mini"))
        self.model3d = os.environ.get("AI_3D_MODEL", preset.get("model3d", "gpt-image-1"))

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
