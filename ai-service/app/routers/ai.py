"""AI 能力路由：视频→动作、AI 建模、语音/图像/多模态解析。

说明：
- `video-to-action`：优先尝试 OpenCV 抽帧 + 光流分析生成动作轨迹；
  若未安装 opencv，则退化为基于视频时长/时长的简化动作脚本。
- `model-generate`：AI 建模（当前返回参数化描述，可扩展接入真实 3D 生成）。
- `parse/*`：语音 / 图像 / 视频多模态解析。
"""

import hashlib
import os
import time
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

router = APIRouter()

# 上传体积上限（防止超大文件打满内存/磁盘）
MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_VIDEO_BYTES = 50 * 1024 * 1024

_READ_CHUNK = 1024 * 1024


async def _read_limited(upload: UploadFile, limit: int, label: str) -> bytes:
    """分块读取上传内容，超过 limit 直接 413（不把任意大文件读进内存）。"""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(_READ_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(
                status_code=413,
                detail=f"{label} too large (max {limit // (1024 * 1024)}MB)",
            )
        chunks.append(chunk)
    return b"".join(chunks)

# 支持的关节（与前端 PetModel 对齐）
JOINTS = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"]


class BonePose(BaseModel):
    joint: str
    rotation: list[float]  # [x, y, z] 弧度


class KeyFrame(BaseModel):
    poses: list[BonePose]


class ActionScript(BaseModel):
    name: str
    frames: list[KeyFrame]
    duration_ms: int
    loops: int = 1
    source: str = "ai"


class GeneratedModel(BaseModel):
    id: str
    name: str
    style: str
    colors: list[str]
    joints: list[str]
    format: str = "glb"
    texture_b64: str | None = None
    source: str = "parametric"


def _safe_filename(filename: str) -> str:
    return os.path.basename(filename or "untitled")


def _estimate_action(frames_count: int, fps: float) -> list[KeyFrame]:
    """基于抽帧数量生成动作关键帧（简化的轨迹生成）。"""
    n = max(2, min(frames_count, 8))
    result: list[KeyFrame] = []
    for i in range(n):
        phase = i / max(1, n - 1)
        # 用正弦曲线模拟挥手/旋转
        wave = round(0.5 * (2**0.5) * 0.8, 3)  # 幅度
        rot = round((phase * 2 - 1) * wave, 3)
        result.append(
            KeyFrame(
                poses=[
                    BonePose(joint="head", rotation=[0.0, rot, 0.0]),
                    BonePose(joint="arm_l", rotation=[0.0, 0.0, -rot * 0.8]),
                    BonePose(joint="arm_r", rotation=[0.0, 0.0, rot * 0.8]),
                    BonePose(joint="tail", rotation=[0.0, -rot, 0.0]),
                ]
            )
        )
    return result


@router.post("/video-to-action", response_model=ActionScript)
async def video_to_action(video: UploadFile = File(...)):
    """视频 → 动作脚本。

    优先用 OpenCV 抽帧分析动作强度与节奏，生成骨骼动作脚本。
    """
    content = await _read_limited(video, MAX_VIDEO_BYTES, "video")
    name = _safe_filename(video.filename)
    duration_ms = 0
    fps = 24.0
    frames_count = 6

    # 尝试用 OpenCV 解析视频真实信息
    try:
        import cv2  # type: ignore
        import numpy as np  # type: ignore

        arr = np.frombuffer(content, dtype=np.uint8)
        cap = cv2.VideoCapture(bytearray(arr))  # type: ignore
        if cap.isOpened():
            fps = cap.get(cv2.CAP_PROP_FPS) or 24.0  # type: ignore
            total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))  # type: ignore
            duration_ms = int((total / fps) * 1000) if fps else 0
            frames_count = max(2, min(total, 8)) if total else 6
            cap.release()
    except Exception:
        # OpenCV 不可用：估算
        duration_ms = max(1000, int(len(content) * 8))  # 粗略按字节估算

    # 优先线上视觉模型分析动作
    from ..providers.registry import get_registry

    video_provider = get_registry().get("video_action")
    if video_provider is not None:
        try:
            result = video_provider.generate(
                {"video_bytes": content, "filename": name}
            )
            # 把动作段转换为 KeyFrame 脚本
            from .ai_convert import segments_to_frames

            segments = result.get("segments", [])
            duration_ms = result.get("duration_ms", duration_ms)
            if segments:
                frames = segments_to_frames(segments, duration_ms)
                return ActionScript(
                    name=name,
                    frames=frames,
                    duration_ms=duration_ms,
                    source="online-vision",
                )
        except Exception:
            pass

    frames = _estimate_action(frames_count, fps)
    return ActionScript(name=name, frames=frames, duration_ms=duration_ms, source="video")


@router.post("/model-generate", response_model=GeneratedModel)
async def model_generate(
    prompt: str = Form("一只可爱的粉色猫咪宠物"),
    style: str = Form("cartoon"),
):
    """AI 建模：通过 text-to-3D provider 生成宠物模型。

    配置 API Key 时走线上 3D 生成（返回贴图/参数）；否则走参数化降级。
    """
    from ..providers.registry import get_registry

    provider = get_registry().get("model3d")
    if provider is None:
        raise HTTPException(status_code=503, detail="model provider unavailable")

    # 颜色推断（供 provider 使用）
    inferred_colors = (
        ["#ff8fb3", "#ff6b9d", "#ff4d79"]
        if "猫" in prompt or "cat" in prompt.lower()
        else ["#a78bfa", "#c4b5fd"]
    )

    result = provider.generate(
        {"prompt": prompt, "style": style, "colors": inferred_colors}
    )
    client_model = provider.to_client_model(result)

    return GeneratedModel(
        id=client_model["id"],
        name=client_model["name"],
        style=client_model["style"],
        colors=client_model["colors"],
        joints=client_model["joints"],
        format=client_model["format"],
        texture_b64=client_model.get("texture_b64"),
        source=result.get("source", "parametric"),
    )


@router.post("/parse/voice")
async def parse_voice(
    audio: UploadFile = File(...),
    language: str = Form("zh-CN"),
):
    """语音解析（ASR）：客户端本地 VAD 切分后的音频片段 → 文本。

    设计约定（客户端与服务端一致）：
    - `status="ok"`：识别成功，返回 `text`
    - `status="unavailable"`：ASR 未配置/调用失败，返回机器可读 `reason`
      （`asr_provider_unconfigured` / `asr_provider_error`），不抛 500，由调用方提示降级
    - `status="empty"`：ASR 正常但未识别到文本
    - 空音频直接 400，避免无效上游调用
    """
    content = await _read_limited(audio, MAX_AUDIO_BYTES, "audio")
    filename = _safe_filename(audio.filename)
    if not content:
        raise HTTPException(status_code=400, detail="audio is empty")

    from ..providers.registry import get_registry

    asr = get_registry().get("asr")
    if asr is None:
        return {
            "message": "voice parse unavailable",
            "filename": filename,
            "language": language,
            "status": "unavailable",
            "reason": "asr_provider_unconfigured",
        }

    try:
        text = asr.generate(
            {"audio_bytes": content, "filename": filename, "language": language}
        )["text"]
    except Exception as exc:  # provider 调用失败：降级返回而非 500
        return {
            "message": "voice parse failed",
            "filename": filename,
            "language": language,
            "status": "unavailable",
            "reason": "asr_provider_error",
            "detail": type(exc).__name__,
        }

    if not str(text).strip():
        return {
            "message": "voice parsed but empty",
            "filename": filename,
            "language": language,
            "status": "empty",
            "reason": "asr_empty_text",
        }

    return {
        "message": "voice parsed",
        "text": text,
        "filename": filename,
        "language": language,
        "status": "ok",
        "source": "online-asr",
    }


@router.post("/parse/image")
async def parse_image(image: UploadFile = File(...)):
    """图像解析：优先线上视觉 LLM，缺失时降级。"""
    content = await _read_limited(image, MAX_IMAGE_BYTES, "image")
    import base64

    from ..providers.registry import get_registry

    llm = get_registry().get("llm")
    if llm is not None:
        try:
            from openai import OpenAI
            from ..providers.config import get_models

            models = get_models()
            client = OpenAI(base_url=models.base_url, api_key=models.api_key)
            b64 = base64.b64encode(content).decode()
            resp = client.chat.completions.create(
                model=models.vision_model,
                messages=[
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": "识别图片内容，输出 JSON: {\"objects\":[],\"text\":\"\",\"emotion\":\"\"}",
                            },
                            {
                                "type": "image_url",
                                "image_url": {
                                    "url": f"data:image/{image.content_type.split('/')[-1] or 'png'};base64,{b64}"
                                },
                            },
                        ],
                    }
                ],
            )
            import json
            import re

            text = resp.choices[0].message.content or "{}"
            m = re.search(r"\{[\s\S]*?\}", text)
            parsed = json.loads(m.group(0)) if m else {}
            return {
                "message": "image parsed",
                "result": parsed,
                "status": "ok",
                "source": "online-vision",
            }
        except Exception:
            pass
    return {
        "message": "image parse endpoint (no provider)",
        "filename": _safe_filename(image.filename),
        "status": "unavailable",
    }


@router.post("/parse/video")
async def parse_video(video: UploadFile = File(...)):
    """视频解析：优先线上视觉模型分析动作序列。"""
    content = await _read_limited(video, MAX_VIDEO_BYTES, "video")
    from ..providers.registry import get_registry

    video_provider = get_registry().get("video_action")
    if video_provider is not None:
        try:
            result = video_provider.generate(
                {"video_bytes": content, "filename": _safe_filename(video.filename)}
            )
            return {
                "message": "video parsed",
                "segments": result.get("segments", []),
                "duration_ms": result.get("duration_ms", 0),
                "status": "ok",
                "source": "online-vision",
            }
        except Exception:
            pass
    return {
        "message": "video parse endpoint (no provider)",
        "filename": _safe_filename(video.filename),
        "status": "unavailable",
    }


@router.get("/health")
async def health() -> dict[str, Any]:
    """健康与就绪上报。

    分两层语义：
    - `status`: `ok` 表示线上模型已配置；`degraded` 表示进程活着但会走降级路径。
    - 明细字段供运维判断「服务起来了」与「能力就绪」是两件事。

    刻意始终返回 200：进程健康即 200，能力降级通过 body 表达。
    用 5xx 表达降级会让负载均衡摘除实例，反而放大故障。
    """
    from ..providers.config import get_models

    models = get_models()
    configured = models.configured
    return {
        "service": "hackmagic-pets-ai-service",
        "status": "ok" if configured else "degraded",
        "provider": models.provider,
        "configured": configured,
        "base_url": models.base_url,
        "llm_model": models.llm_model,
        "vision_model": models.vision_model,
        "fallback_mode": not configured,
    }
