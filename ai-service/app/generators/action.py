"""AI 动作生成器：从文字/音乐/视频生成骨骼动作脚本。

JOINTS 与前端 PetModel 对齐。
"""

from __future__ import annotations

import hashlib
import math
import time
from typing import Any

from pydantic import BaseModel

JOINTS = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"]


class BonePose(BaseModel):
    joint: str
    rotation: list[float]  # [x, y, z] 弧度


class KeyFrame(BaseModel):
    t_ms: int
    poses: list[BonePose]


class ActionAsset(BaseModel):
    id: str
    name: str
    frames: list[KeyFrame]
    duration_ms: int
    loops: int = 1
    beat_sync: bool = False
    source: str = "ai"


class ActionGenerator:
    """动作生成器：按需求类型生成骨骼动作脚本。"""

    domain = "action"

    def __init__(self, provider=None) -> None:
        self._provider = provider

    def generate(
        self,
        prompt: str,
        action_type: str = "dance",
        duration_ms: int = 3000,
        beat_sync: bool = False,
        fps: float = 20.0,
    ) -> ActionAsset:
        params: dict[str, Any] = {
            "prompt": prompt,
            "action_type": action_type,
            "duration_ms": duration_ms,
            "beat_sync": beat_sync,
        }
        result: Any = None
        if self._provider is not None:
            try:
                result = self._provider.generate(params)
            except Exception:
                result = None

        if result is not None and isinstance(result, dict):
            return ActionAsset(**result)

        # 参数化生成动作帧
        frames = self._synthesize_frames(action_type, duration_ms, fps)
        return ActionAsset(
            id=f"act_{hashlib.md5(prompt.encode()).hexdigest()[:8]}_{int(time.time())}",
            name=prompt,
            frames=frames,
            duration_ms=duration_ms,
            loops=1 if action_type != "idle" else -1,
            beat_sync=beat_sync,
        )

    def _synthesize_frames(
        self, action_type: str, duration_ms: int, fps: float
    ) -> list[KeyFrame]:
        n = max(4, int(duration_ms / 1000 * fps))
        result: list[KeyFrame] = []
        for i in range(n):
            t = i / max(1, n - 1)
            phase = t * 2 * math.pi
            # 各动作的关节曲线
            amp = {"dance": 0.8, "wave": 0.5, "jump": 0.9, "idle": 0.15}.get(
                action_type, 0.5
            )
            speed = {"dance": 2.0, "wave": 1.0, "jump": 1.5, "idle": 0.4}.get(
                action_type, 1.0
            )
            head_y = math.sin(phase * speed) * amp * 0.5
            arm_l = math.sin(phase * speed) * amp
            arm_r = -math.sin(phase * speed) * amp
            tail = math.sin(phase * speed * 1.5) * amp * 0.7
            body_y = (
                abs(math.sin(phase * speed)) * amp * 0.3
                if action_type == "jump"
                else 0.0
            )
            result.append(
                KeyFrame(
                    t_ms=int(i / max(1, n - 1) * duration_ms),
                    poses=[
                        BonePose(joint="head", rotation=[0.0, head_y, 0.0]),
                        BonePose(joint="arm_l", rotation=[0.0, 0.0, arm_l]),
                        BonePose(joint="arm_r", rotation=[0.0, 0.0, arm_r]),
                        BonePose(joint="tail", rotation=[0.0, tail, 0.0]),
                        BonePose(joint="body", rotation=[0.0, 0.0, 0.0]),
                    ],
                )
            )
        return result
