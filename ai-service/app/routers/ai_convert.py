"""AI 解析结果 → 动作脚本 转换工具。"""

from __future__ import annotations

import math

from pydantic import BaseModel


class BonePose(BaseModel):
    joint: str
    rotation: list[float]


class KeyFrame(BaseModel):
    t_ms: int
    poses: list[BonePose]


# 各动作的关节曲线幅度（头部/手臂/尾巴）
ACTION_CURVES = {
    "dance": {"amp": 0.8, "speed": 2.0},
    "jump": {"amp": 0.9, "speed": 1.5},
    "spin": {"amp": 0.7, "speed": 2.5},
    "wave": {"amp": 0.5, "speed": 1.0},
    "run": {"amp": 0.6, "speed": 3.0},
    "sit": {"amp": 0.15, "speed": 0.4},
    "idle": {"amp": 0.15, "speed": 0.6},
}


def segments_to_frames(
    segments: list[dict], duration_ms: int, fps: float = 20.0
) -> list[KeyFrame]:
    """把视频动作段（[{action, t_ms}]）转换为骨骼关键帧序列。"""
    if not segments:
        return []

    # 补全每个动作的持续时长
    segs: list[tuple[str, int, int]] = []
    for i, seg in enumerate(segments):
        action = str(seg.get("action", "idle"))
        start = int(seg.get("t_ms", 0))
        end = (
            int(segments[i + 1].get("t_ms", duration_ms))
            if i + 1 < len(segments)
            else duration_ms
        )
        segs.append((action, start, max(end, start + 200)))

    frames: list[KeyFrame] = []
    for action, start, end in segs:
        n = max(2, int((end - start) / 1000 * fps))
        curve = ACTION_CURVES.get(action, ACTION_CURVES["idle"])
        for i in range(n):
            phase = (i / max(1, n - 1)) * 2 * math.pi * curve["speed"]
            amp = curve["amp"]
            head_y = math.sin(phase) * amp * 0.5
            arm_l = math.sin(phase) * amp
            arm_r = -math.sin(phase) * amp
            tail = math.sin(phase * 1.5) * amp * 0.7
            body_y = abs(math.sin(phase)) * amp * 0.3 if action == "jump" else 0.0
            frames.append(
                KeyFrame(
                    t_ms=start + int(i / max(1, n - 1) * (end - start)),
                    poses=[
                        BonePose(joint="head", rotation=[0.0, head_y, 0.0]),
                        BonePose(joint="arm_l", rotation=[0.0, 0.0, arm_l]),
                        BonePose(joint="arm_r", rotation=[0.0, 0.0, arm_r]),
                        BonePose(joint="tail", rotation=[0.0, tail, 0.0]),
                        BonePose(joint="body", rotation=[0.0, 0.0, body_y]),
                    ],
                )
            )
    return frames
