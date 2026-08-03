"""第三方线上语音 Provider（OpenAI 兼容 Speech / Audio API）。

TTS：文字 → 语音；ASR：语音 → 文字。
未配置 API Key 时返回不可用，由本地降级。
"""

from __future__ import annotations

import base64
from typing import Any

from .base import AIProvider
from .config import get_models


class OnlineTTSProvider(AIProvider[dict[str, Any]]):
    """语音合成。"""

    name = "online-tts"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        from openai import OpenAI  # 延迟导入

        models = get_models()
        client = OpenAI(base_url=models.base_url, api_key=models.api_key)
        text = params["text"]
        voice = params.get("voice", "alloy")
        resp = client.audio.speech.create(
            model=models.tts_model,
            voice=voice,
            input=text,
            response_format="mp3",
        )
        b64 = base64.b64encode(resp.content).decode()
        return {
            "kind": params.get("kind", "voice"),
            "text": text,
            "voice": voice,
            "emotion": params.get("emotion"),
            "duration_ms": params.get("duration_ms", 0),
            "b64_audio": b64,
            "placeholder_url": "",
        }


class OnlineASRProvider(AIProvider[dict[str, Any]]):
    """语音识别（Whisper）。"""

    name = "online-asr"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def transcribe(self, audio_bytes: bytes, filename: str = "audio.mp3") -> str:
        from openai import OpenAI  # 延迟导入

        models = get_models()
        client = OpenAI(base_url=models.base_url, api_key=models.api_key)
        resp = client.audio.transcriptions.create(
            model=models.asr_model,
            file=(filename, audio_bytes),
        )
        return resp.text

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        audio_bytes = params.get("audio_bytes", b"")
        filename = params.get("filename", "audio.mp3")
        text = self.transcribe(audio_bytes, filename)
        return {"text": text}
