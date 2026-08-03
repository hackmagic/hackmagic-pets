"""AI 生图生成器：宠物外观/皮肤/表情包/场景。

当前实现：参数化占位 + Provider 通道（接入真实模型后替换）。
"""

from __future__ import annotations

import hashlib
import time
from typing import Any

from pydantic import BaseModel


class ImageAsset(BaseModel):
    id: str
    kind: str  # 'skin' | 'emotion' | 'scene'
    prompt: str
    style: str
    size: tuple[int, int]
    colors: list[str]
    ref_image: str | None = None
    b64_image: str | None = None
    placeholder_url: str = ""


class ImageGenerator:
    """生图生成器：优先真实 AI provider，缺失时降级为参数化占位。"""

    domain = "image"

    def __init__(self, registry=None, provider=None) -> None:
        self._provider = provider
        self._registry = registry

    def generate(
        self,
        prompt: str,
        kind: str = "skin",
        style: str = "cartoon",
        size: tuple[int, int] = (512, 512),
        colors: list[str] | None = None,
        ref_image: str | None = None,
    ) -> ImageAsset:
        params: dict[str, Any] = {
            "prompt": prompt,
            "kind": kind,
            "style": style,
            "size": list(size),
            "colors": colors or [],
            "ref_image": ref_image,
        }
        result: Any = None
        provider = self._provider
        if provider is None and self._registry is not None:
            provider = self._registry.get("image")
        if provider is not None:
            try:
                result = provider.generate(params)
            except Exception:
                result = None

        if result is not None and isinstance(result, dict):
            # 真实模型返回
            base = {
                "id": f"img_{hashlib.md5(prompt.encode()).hexdigest()[:8]}_{int(time.time())}",
                "placeholder_url": "",
            }
            base.update(result)
            base.setdefault("size", size)
            return ImageAsset(**base)

        # 参数化占位（无真实 provider）
        seed = hashlib.md5(prompt.encode()).hexdigest()[:8]
        return ImageAsset(
            id=f"img_{seed}_{int(time.time())}",
            kind=kind,
            prompt=prompt,
            style=style,
            size=size,
            colors=colors or ["#ff8fb3", "#ff6b9d"],
            ref_image=ref_image,
        )
