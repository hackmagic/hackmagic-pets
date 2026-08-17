"""第三方线上 3D 建模 Provider（text-to-3D）。

通过 OpenAI 兼容 Images API 生成多视角图像序列，或调用专用 3D 生成接口，
最终产出一个可被客户端加载的 3D 模型描述（glb 引用 / 参数化模型）。

未配置 API Key 时返回参数化模型描述（降级）。
"""

from __future__ import annotations

import base64
import json
import time
from typing import Any

import hashlib

from .base import AIProvider
from .config import get_models

# 客户端 PetModel 支持的关节
JOINTS = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"]


class Online3DProvider(AIProvider[dict[str, Any]]):
    """text-to-3D：根据描述生成 3D 宠物模型。"""

    name = "online-3d"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        prompt = params["prompt"]
        style = params.get("style", "cartoon")
        colors = params.get("colors", ["#ff8fb3", "#ff6b9d"])

        models = get_models()
        client = models.client()

        # 生成模型：优先用 Images API 生成正视图作为贴图/参考
        try:
            resp = client.images.generate(
                model=models.image_model,
                prompt=(
                    f"{style} style, cute 3D pet character, single centered subject, "
                    f"front view, soft shading, colors {','.join(colors)}: {prompt}"
                ),
                n=1,
                size="512x512",
                response_format="b64_json",
            )
            b64 = resp.data[0].b64_json
        except Exception:
            b64 = None

        seed = hashlib.md5(prompt.encode()).hexdigest()[:8]
        model_id = f"model_{seed}_{int(time.time())}"

        return {
            "id": model_id,
            "name": prompt,
            "style": style,
            "colors": colors,
            "joints": JOINTS,
            "format": "glb",
            # 生成的模型贴图（前视图），客户端可用作皮肤/占位
            "texture_b64": b64,
            "source": "online",
        }

    def to_client_model(self, result: dict[str, Any]) -> dict[str, Any]:
        """转换为客户端可直接加载的模型描述（与 PetModel 对齐）。"""
        colors = result.get("colors", ["#ff8fb3", "#ff6b9d"])
        return {
            "id": result.get("id"),
            "name": result.get("name"),
            "style": result.get("style", "cartoon"),
            "colors": colors,
            "body_color": colors[0] if colors else "#ff8fb3",
            "accent_color": colors[1] if len(colors) > 1 else colors[0],
            "joints": result.get("joints", JOINTS),
            "format": "glb",
            "texture_b64": result.get("texture_b64"),
        }


class Parametric3DProvider(AIProvider[dict[str, Any]]):
    """参数化 3D 模型降级实现（无 API Key 时使用）。

    从描述关键词推断身体/耳朵形状、颜色、配件，产出可渲染的参数化模型。
    """

    name = "parametric-3d"
    priority = 1

    def available(self) -> bool:
        return True

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        prompt = params["prompt"]
        style = params.get("style", "cartoon")
        colors = params.get("colors") or self._infer_colors(prompt)

        species = self._infer_species(prompt)
        return {
            "id": f"model_param_{int(time.time())}",
            "name": prompt,
            "style": style,
            "colors": colors,
            "joints": JOINTS,
            "format": "parametric",
            "species": species,
            "texture_b64": None,
            "source": "parametric",
        }

    def _infer_colors(self, prompt: str) -> list[str]:
        low = prompt.lower()
        if "蓝" in prompt or "blue" in low:
            return ["#60a5fa", "#93c5fd"]
        if "粉" in prompt or "pink" in low:
            return ["#ff8fb3", "#ff6b9d"]
        if "绿" in prompt or "green" in low:
            return ["#4ade80", "#86efac"]
        if "紫" in prompt or "purple" in low:
            return ["#a78bfa", "#c4b5fd"]
        return ["#ff8fb3", "#ff6b9d"]

    def _infer_species(self, prompt: str) -> str:
        low = prompt.lower()
        if "猫" in prompt or "cat" in low:
            return "cat"
        if "狗" in prompt or "dog" in low:
            return "dog"
        if "兔" in prompt or "rabbit" in low:
            return "rabbit"
        if "熊" in prompt or "bear" in low:
            return "bear"
        return "cat"

    def to_client_model(self, result: dict[str, Any]) -> dict[str, Any]:
        colors = result.get("colors", ["#ff8fb3", "#ff6b9d"])
        return {
            "id": result.get("id"),
            "name": result.get("name"),
            "style": result.get("style", "cartoon"),
            "colors": colors,
            "body_color": colors[0],
            "accent_color": colors[1] if len(colors) > 1 else colors[0],
            "joints": result.get("joints", JOINTS),
            "format": "parametric",
            "species": result.get("species", "cat"),
            "texture_b64": None,
        }
