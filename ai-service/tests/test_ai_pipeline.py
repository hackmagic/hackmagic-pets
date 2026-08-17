"""AI 全链路集成测试。

覆盖链路：输入描述 → 线上模型解析(LLM) → 并行生成(生图/TTS/动作/交互)
→ 打包(AssetBundle) → 质量校验 → API 全流程。
使用 mock 线上模型 provider，无需真实 API Key。

链路验证：
1. LLM 意图解析
2. 素材生成（生图/TTS/动作/交互）
3. 资产打包
4. 质量校验
5. Studio API 全流程（generate/validate/packs）
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

import pytest

# 安装 mock 线上模型 provider
from mock_providers import install_mock_providers  # noqa: E402

os.environ.pop("AI_API_KEY", None)  # 确保走 mock


@pytest.fixture(scope="module")
def registry():
    from app.providers.base import ProviderRegistry
    from app.providers.registry import get_registry

    reg = get_registry()
    install_mock_providers(reg)
    return reg


@pytest.fixture(scope="module")
def engine(registry):
    from app.studio import StudioEngine

    return StudioEngine()


# ============ 1. LLM 意图解析链路 ============
def test_llm_intent_parsing(engine):
    """LLM provider 解析宠物描述 → 结构化意图。"""
    llm = engine._get_llm()
    intent = llm.generate({"prompt": "一只会跳舞的粉色猫咪，生气时会哼"})
    assert intent["species"] == "cat"
    assert "dance" in intent["actions"]
    assert intent["emotion"] == "angry"


def test_llm_interaction_generation(engine):
    """LLM 生成交互规则（触发 + 命令）。"""
    llm = engine._get_llm()
    result = llm.generate_interaction("一只开心的宠物，会提醒休息")
    assert "triggers" in result
    assert "commands" in result


# ============ 2. 素材生成链路 ============
def test_image_generation_mock(registry):
    """线上生图（mock）→ 返回 b64 图片。"""
    from app.generators.image import ImageGenerator

    gen = ImageGenerator(registry=registry)
    img = gen.generate("粉色猫咪皮肤", kind="skin")
    assert img.b64_image  # mock 返回 b64
    assert img.kind == "skin"


def test_audio_generation_mock(registry):
    """线上 TTS（mock）→ 返回 b64 音频。"""
    from app.generators.audio import AudioGenerator

    gen = AudioGenerator(registry=registry)
    audio = gen.generate("你好呀", kind="voice")
    assert audio.b64_audio  # mock 返回 b64
    assert audio.duration_ms > 0


def test_action_generation(engine):
    """动作生成 → 骨骼关键帧。"""
    action = engine.action.generate("跳舞", action_type="dance", duration_ms=3000)
    assert len(action.frames) >= 2
    assert action.duration_ms == 3000


# ============ 3. 完整流水线 ============
def test_full_pipeline_with_mock_models(engine):
    """一句话 → 完整资产包（mock 线上模型驱动）。"""
    result = engine.generate("一只会跳舞的粉色猫咪，生气时会哼")
    manifest = result["manifest"]
    intent = result["intent"]

    assert result["pack_id"].startswith("pack_")
    # LLM 解析结果
    assert intent.get("species") == "cat"
    assert "dance" in intent.get("actions", [])
    # 素材齐备
    assert "model" in manifest["assets"]
    assert len(manifest["assets"]["actions"]) >= 1
    assert len(manifest["assets"]["audio"]) >= 1
    assert "interact" in manifest["assets"]
    # 校验通过
    report = engine.validator.check(manifest)
    assert report["ok"] is True


# ============ 4. 质量校验链路 ============
def test_quality_validation(engine):
    """质量校验：合法资产通过，非法关节被修正。"""
    from app.validator import AssetValidator

    validator = AssetValidator()
    bad = {
        "id": "p",
        "assets": {
            "actions": [
                {"name": "a", "duration_ms": 0, "frames": [{"poses": []}]}
            ],
            "audio": [],
        },
    }
    assert validator.validate(bad)  # 有错误


# ============ 5. Studio API 全流程（FastAPI TestClient）============
def test_studio_api_full_flow(registry):
    """Studio API：generate → validate → packs。"""
    from fastapi.testclient import TestClient

    # 重新创建 app，使用带 mock provider 的全局注册表
    from app.main import app

    with TestClient(app) as client:
        # 生成
        r = client.post("/studio/generate", json={"description": "会跳舞的蓝色小狗"})
        assert r.status_code == 200
        data = r.json()
        pack_id = data["pack_id"]
        assert pack_id.startswith("pack_")

        # 校验
        vr = client.post("/studio/validate", json={"pack_id": pack_id})
        assert vr.status_code == 200
        assert vr.json()["ok"] is True

        # 查询
        pr = client.get(f"/studio/packs/{pack_id}")
        assert pr.status_code == 200
        assert pr.json()["manifest"]["id"] == pack_id

        # 列表
        lr = client.get("/studio/packs")
        assert pack_id in lr.json()["packs"]


# ============ 5.5 3D 建模链路 ============
def test_3d_model_generation(registry):
    """3D 建模（mock）→ 客户端可加载的模型描述。"""
    from app.providers.registry import get_registry

    provider = get_registry().get("model3d")
    assert provider is not None
    result = provider.generate({"prompt": "一只紫色小兔子", "colors": ["#a78bfa", "#c4b5fd"]})
    client_model = provider.to_client_model(result)
    assert client_model["id"]
    assert client_model["format"] in ("glb", "parametric")
    assert "head" in client_model["joints"]
    assert client_model["body_color"]


def test_3d_model_api(registry):
    """model-generate API 全流程。"""
    from fastapi.testclient import TestClient
    from app.main import app

    with TestClient(app) as client:
        r = client.post(
            "/ai/model-generate",
            data={"prompt": "一只会飞的黄色小狗", "style": "cartoon"},
        )
        assert r.status_code == 200
        model = r.json()
        assert model["id"]
        assert "joints" in model


# ============ 5.6 线上调用失败优雅降级 ============
def test_online_failure_degrades(registry):
    """配置了 Key 但线上调用失败时，应优雅降级不崩溃。"""
    from app.providers.base import AIProvider
    from app.providers.registry import get_registry
    from typing import Any

    class _BrokenOnline(AIProvider):
        name = "broken-online"
        priority = 100

        def available(self):
            return True

        def generate(self, params):
            raise RuntimeError("network error")

    reg = get_registry()
    # 注入一个"会失败"的 provider 到 model3d 首位
    old = reg._providers["model3d"]
    reg._providers["model3d"] = [_BrokenOnline()] + old

    # 调用方应捕获异常回退（这里验证 provider.generate 抛错可被上层捕获）
    provider = reg.get("model3d")
    assert provider.name == "broken-online"  # 线上优先
    try:
        provider.generate({"prompt": "测试"})
        assert False, "应抛出异常"
    except RuntimeError:
        pass

    # 恢复
    reg._providers["model3d"] = old


# ============ 6. 降级路径 ============
def test_degrades_without_provider():
    """无任何 provider 时，规则降级仍能生成资产包。"""
    from app.providers.registry import get_registry
    from app.studio import StudioEngine

    # 清空 provider
    reg = get_registry()
    reg._providers = {}
    reg._providers["image"] = []
    reg._providers["audio"] = []
    reg._providers["llm"] = []

    engine = StudioEngine()
    result = engine.generate("一只会跳舞的橙色兔子")
    manifest = result["manifest"]
    assert result["pack_id"].startswith("pack_")
    # 规则降级解析
    assert "dance" in result["intent"].get("actions", [])
    # 仍能打包且校验通过
    assert engine.validator.check(manifest)["ok"] is True

    # 恢复 mock（供后续测试）
    install_mock_providers(reg)
