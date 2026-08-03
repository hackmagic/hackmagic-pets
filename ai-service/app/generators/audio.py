"""AI 声音生成器：语音/音效/背景音乐。

当前实现：参数化占位（元数据 + 合成指令），可接 TTS / 音效库。
"""

from __future__ import annotations

import hashlib
import time
from typing import Any

from pydantic import BaseModel


class AudioAsset(BaseModel):
    id: str
    kind: str  # 'voice' | 'sfx' | 'bgm'
    text: str
    voice: str | None = None
    emotion: str | None = None
    duration_ms: int = 0
    b64_audio: str | None = None
    placeholder_url: str = ""


class AudioGenerator:
    """声音生成器：优先真实 AI provider（TTS），缺失时降级为占位。"""

    domain = "audio"

    def __init__(self, registry=None, provider=None) -> None:
        self._provider = provider
        self._registry = registry

    def generate(
        self,
        text: str,
        kind: str = "voice",
        voice: str = "cute_female",
        emotion: str = "happy",
        duration_ms: int = 0,
    ) -> AudioAsset:
        params: dict[str, Any] = {
            "text": text,
            "kind": kind,
            "voice": voice,
            "emotion": emotion,
            "duration_ms": duration_ms,
        }
        result: Any = None
        provider = self._provider
        if provider is None and self._registry is not None:
            provider = self._registry.get("audio")
        if provider is not None:
            try:
                result = provider.generate(params)
            except Exception:
                result = None

        if result is not None and isinstance(result, dict):
            base = {
                "id": f"aud_{hashlib.md5(text.encode()).hexdigest()[:8]}_{int(time.time())}",
                "placeholder_url": "",
            }
            base.update(result)
            return AudioAsset(**base)

        seed = hashlib.md5(text.encode()).hexdigest()[:8]
        # 估算语音时长：中文约 4 字/秒
        est = duration_ms or (len(text) // 4 * 1000 + 400)
        return AudioAsset(
            id=f"aud_{seed}_{int(time.time())}",
            kind=kind,
            text=text,
            voice=voice,
            emotion=emotion,
            duration_ms=est,
        )
