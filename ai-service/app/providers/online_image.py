"""第三方线上生图 Provider（OpenAI 兼容 Images API）。

支持任意兼容提供商（OpenAI / 硅基流动 / 智谱 / 通义等），通过环境变量配置。
未配置 API Key 时返回不可用，由本地降级。
"""

from __future__ import annotations

from typing import Any

from .base import AIProvider
from .config import get_models


class OnlineImageProvider(AIProvider[dict[str, Any]]):
    """text2image / image2image：调用线上 Images API。"""

    name = "online-image"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        import base64

        from openai import OpenAI  # 延迟导入

        models = get_models()
        client = OpenAI(base_url=models.base_url, api_key=models.api_key)
        prompt = params["prompt"]
        style = params.get("style", "cartoon")
        size = params.get("size", [512, 512])
        size_str = f"{size[0]}x{size[1]}"
        ref_image = params.get("ref_image")

        # image2image：带参考图时附上输入图
        image = None
        if ref_image:
            # 支持 dataURL 或 b64
            image = ref_image.split(",")[-1] if "," in ref_image else ref_image

        resp = client.images.generate(
            model=models.image_model,
            prompt=f"{style} style, cute pet: {prompt}",
            n=1,
            size=size_str,
            response_format="b64_json",
            **({"image": image} if image else {}),
        )
        b64 = resp.data[0].b64_json
        return {
            "kind": params.get("kind", "skin"),
            "prompt": prompt,
            "style": style,
            "size": size,
            "colors": params.get("colors", []),
            "ref_image": ref_image,
            "b64_image": b64,
            "placeholder_url": "",
        }
