"""语音识别（ASR）链路测试：本地 VAD 切分片段 → `/ai/parse/voice`。

覆盖用例：
1. 线上 ASR（mock provider）→ 返回识别文本 + status=ok
2. 未配置 provider（无 AI_API_KEY）→ 明确降级 status=unavailable + reason，不抛异常
3. 空音频 → 400（避免无效上游调用）
4. provider 调用失败 → 降级 status=unavailable + reason=asr_provider_error
5. provider 返回空文本 → status=empty
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from mock_providers import MockASRProvider  # noqa: E402

AUDIO = b"\x1a\x45\xdf\xa3fake-webm-audio-bytes"


@pytest.fixture
def asr_env():
    """提供 (TestClient, registry)，测试后还原注册表，避免污染其它测试。"""
    from app.main import app
    from app.providers.registry import get_registry

    reg = get_registry()
    saved = {k: list(v) for k, v in reg._providers.items()}
    with TestClient(app) as client:
        yield client, reg
    reg._providers = saved


def _post(client: TestClient, data: bytes = AUDIO, language: str = "zh-CN"):
    return client.post(
        "/ai/parse/voice",
        files={"audio": ("voice.webm", data, "audio/webm")},
        data={"language": language},
    )


def test_voice_parse_with_online_asr(asr_env):
    """mock 线上 ASR → 识别文本回传（客户端 VAD 片段可直接识别）。"""
    client, reg = asr_env
    reg._providers["asr"] = [MockASRProvider()]

    resp = _post(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["text"] == "放一首开心的音乐"
    assert body["source"] == "online-asr"
    assert body["language"] == "zh-CN"
    assert body["filename"] == "voice.webm"


def test_voice_parse_without_provider_degrades(asr_env):
    """未配置 ASR provider → 不抛 500，返回明确降级原因。"""
    client, reg = asr_env
    reg._providers["asr"] = []

    resp = _post(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "unavailable"
    assert body["reason"] == "asr_provider_unconfigured"


def test_voice_parse_empty_audio_rejected(asr_env):
    """空音频 → 400（不在上游浪费调用）。"""
    client, reg = asr_env
    reg._providers["asr"] = [MockASRProvider()]

    resp = _post(client, data=b"")
    assert resp.status_code == 400


def test_voice_parse_provider_error_degrades(asr_env):
    """provider 抛异常 → 降级为 unavailable + asr_provider_error。"""

    class BoomASR(MockASRProvider):
        def generate(self, params):  # type: ignore[override]
            raise RuntimeError("upstream boom")

    client, reg = asr_env
    reg._providers["asr"] = [BoomASR()]

    resp = _post(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "unavailable"
    assert body["reason"] == "asr_provider_error"
    assert body["detail"] == "RuntimeError"


def test_voice_parse_empty_text_reports_empty(asr_env):
    """provider 正常但无文本 → status=empty（客户端提示重说）。"""

    class SilentASR(MockASRProvider):
        def generate(self, params):  # type: ignore[override]
            return {"text": "   "}

    client, reg = asr_env
    reg._providers["asr"] = [SilentASR()]

    resp = _post(client)
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "empty"
    assert body["reason"] == "asr_empty_text"
