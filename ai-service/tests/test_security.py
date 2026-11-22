"""AI 服务安全边界测试：CORS 白名单、服务间 token、上传体积上限。

这些用例不依赖真实模型 provider，可在无 API Key 环境下运行。
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import pytest
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture()
def client():
    from app.main import app

    with TestClient(app) as c:
        yield c


def test_allowed_origins_default_is_not_wildcard(monkeypatch):
    from app import main

    monkeypatch.delenv("CORS_ALLOWED_ORIGINS", raising=False)
    origins = main.allowed_origins()
    assert "*" not in origins, "AI 服务不得默认允许任意来源"
    assert "http://localhost:1420" in origins
    assert "tauri://localhost" in origins


def test_allowed_origins_env_override(monkeypatch):
    from app import main

    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", " https://pets.example.com , ,http://a.b ")
    assert main.allowed_origins() == ["https://pets.example.com", "http://a.b"]


def test_public_paths_are_limited():
    from app.main import is_public_path

    for path in ["/", "/health", "/metrics", "/docs", "/openapi.json"]:
        assert is_public_path(path), f"{path} 应免鉴权"
    for path in ["/ai/parse/voice", "/ai/video-to-action", "/studio/generate"]:
        assert not is_public_path(path), f"{path} 不应免鉴权"


def test_internal_token_required_when_configured(client, monkeypatch):
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "s3cret-token")

    assert client.get("/ai/health").status_code == 401
    assert (
        client.get("/ai/health", headers={"x-internal-token": "wrong"}).status_code
        == 401
    )
    ok = client.get("/ai/health", headers={"x-internal-token": "s3cret-token"})
    assert ok.status_code == 200

    # 健康检查/指标对内部监控开放，无需 token
    assert client.get("/").status_code == 200
    assert client.get("/metrics").status_code == 200


def test_no_token_required_when_unconfigured(client, monkeypatch):
    monkeypatch.delenv("AI_INTERNAL_TOKEN", raising=False)
    assert client.get("/ai/health").status_code == 200


def test_cors_uses_whitelist(client):
    from app.main import allowed_origins

    origin = allowed_origins()[0]
    resp = client.get("/", headers={"Origin": origin})
    assert resp.headers.get("access-control-allow-origin") == origin


def test_audio_upload_size_limit(client, monkeypatch):
    from app.routers import ai as ai_router

    monkeypatch.delenv("AI_INTERNAL_TOKEN", raising=False)
    monkeypatch.setattr(ai_router, "MAX_AUDIO_BYTES", 8)

    resp = client.post(
        "/ai/parse/voice",
        files={"audio": ("a.webm", b"x" * 64, "audio/webm")},
        data={"language": "zh-CN"},
    )
    assert resp.status_code == 413
    assert "too large" in resp.json()["detail"]
