#!/usr/bin/env python3
"""ASR 桩服务：本地/CI 无 AI_API_KEY 时验证「服务端语音代理 → AI 服务」的成功通路。

真实线上 ASR 需要密钥；本桩服务模拟 AI 服务 `/ai/parse/voice` 的成功响应，
用于验证服务端代理（multipart 转发、响应解析、指标记录）是否真实工作。

启动：
    cd tests/e2e && python -m uvicorn asr_stub_server:app --port 8002

配合 `tests/e2e/voice_asr_ok_path.py` 使用（该脚本会自动拉起本桩服务）。
"""

from fastapi import FastAPI, File, Form, UploadFile

app = FastAPI(title="hackmagic-pets-asr-stub")

#: 桩服务固定返回的识别文本（供断言使用）
EXPECTED_TEXT = "跳舞"


@app.get("/ai/health")
def health() -> dict[str, str]:
    return {"service": "asr-stub", "status": "ok"}


@app.post("/ai/parse/voice")
async def parse_voice(audio: UploadFile = File(...), language: str = Form("zh-CN")):
    content = await audio.read()
    if not content:
        return {"status": "empty", "reason": "asr_empty_text"}
    return {
        "message": "voice parsed",
        "text": EXPECTED_TEXT,
        "filename": audio.filename,
        "language": language,
        "status": "ok",
        "source": "stub-asr",
    }
