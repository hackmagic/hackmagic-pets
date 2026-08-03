"""第三方线上视频→动作 Provider。

流程：本地抽帧 + 线上视觉 LLM 分析动作 → 生成骨骼动作脚本。
未配置 API Key 或视频解析失败时由本地降级。
"""

from __future__ import annotations

import base64
from typing import Any

from .base import AIProvider
from .config import get_models


class OnlineVideoActionProvider(AIProvider[dict[str, Any]]):
    """视频 → 动作脚本：抽帧送视觉模型生成动作序列。"""

    name = "online-video-action"
    priority = 100

    def available(self) -> bool:
        return get_models().configured

    def generate(self, params: dict[str, Any]) -> dict[str, Any]:
        video_bytes = params.get("video_bytes", b"")
        filename = params.get("filename", "video.mp4")

        # 本地抽帧（无 opencv 则跳过，用 LLM 描述兜底）
        frames_b64: list[str] = []
        try:
            import cv2  # type: ignore
            import numpy as np  # type: ignore

            arr = np.frombuffer(video_bytes, dtype=np.uint8)
            cap = cv2.VideoCapture(bytearray(arr))  # type: ignore
            total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))  # type: ignore
            fps = cap.get(cv2.CAP_PROP_FPS) or 24.0  # type: ignore
            duration_ms = int((total / fps) * 1000) if fps else 3000
            # 均匀抽 4 帧
            if total > 0:
                for i in range(4):
                    cap.set(cv2.CAP_PROP_POS_FRAMES, int(total * i / 4))  # type: ignore
                    ok, frame = cap.read()
                    if ok:
                        small = cv2.resize(frame, (256, 256))  # type: ignore
                        _, buf = cv2.imencode(".jpg", small)  # type: ignore
                        frames_b64.append(base64.b64encode(buf.tobytes()).decode())
            cap.release()
        except Exception:
            duration_ms = params.get("duration_ms", 3000)

        # 视觉 LLM 分析动作
        from openai import OpenAI

        models = get_models()
        client = OpenAI(base_url=models.base_url, api_key=models.api_key)

        content: list[Any] = [
            {
                "type": "text",
                "text": "分析这些宠物动作视频帧，输出 JSON 数组："
                "[{\"action\":\"dance|jump|spin|wave|idle\",\"t_ms\":0}] 覆盖整段视频，只输出数组。",
            }
        ]
        for fb in frames_b64:
            content.append(
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:image/jpeg;base64,{fb}"},
                }
            )

        resp = client.chat.completions.create(
            model=models.vision_model,
            messages=[{"role": "user", "content": content}],
        )
        text = resp.choices[0].message.content or "[]"
        try:
            import json
            import re

            m = re.search(r"\[[\s\S]*?\]", text)
            segments = json.loads(m.group(0)) if m else []
        except Exception:
            segments = []

        return {
            "name": filename,
            "segments": segments,
            "duration_ms": duration_ms,
            "source": "online-vision",
        }
