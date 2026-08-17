"""Studio 引擎测试：无 API Key 时的降级路径 + 校验器。"""

import os
import sys
from pathlib import Path

# 确保可导入 app 包
sys.path.insert(0, str(Path(__file__).parent.parent))

# 保证无线上 Key，走降级路径
os.environ.pop("AI_API_KEY", None)

from app.studio import StudioEngine  # noqa: E402
from app.validator import AssetValidator  # noqa: E402


def test_generate_pack_degrades_without_key():
    """无 API Key 时应自动降级生成完整资产包。"""
    engine = StudioEngine()
    result = engine.generate("一只会跳舞的粉色猫咪")
    manifest = result["manifest"]

    assert result["pack_id"].startswith("pack_")
    assert "model" in manifest["assets"]
    assert "actions" in manifest["assets"]
    assert "audio" in manifest["assets"]
    assert "interact" in manifest["assets"]
    # 至少有待机动作
    assert len(manifest["assets"]["actions"]) >= 1


def test_intent_parsing_rules():
    """规则降级解析应识别跳舞/开心。"""
    engine = StudioEngine()
    intent = engine._rule_intent("一只开心跳舞的小狗")
    assert "dance" in intent.get("actions", [])
    assert intent.get("emotion") == "happy"
    assert intent.get("species") == "dog"


def test_validator_rejects_invalid_joint():
    """校验器应识别非法关节。"""
    validator = AssetValidator()
    manifest = {
        "id": "pack_test",
        "assets": {
            "actions": [
                {
                    "name": "bad",
                    "duration_ms": 1000,
                    "frames": [
                        {"poses": [{"joint": "invalid_joint", "rotation": [0, 0, 0]}]}
                    ],
                }
            ],
            "audio": [{"kind": "voice", "text": "hi", "duration_ms": 500}],
        },
    }
    errors = validator.validate(manifest)
    assert any("invalid joint" in e for e in errors)


def test_validator_ok():
    """合法动作应通过校验。"""
    validator = AssetValidator()
    manifest = {
        "id": "pack_ok",
        "assets": {
            "actions": [
                {
                    "name": "dance",
                    "duration_ms": 2000,
                    "frames": [
                        {"poses": [{"joint": "head", "rotation": [0, 0.1, 0]}]}
                    ],
                }
            ],
            "audio": [{"kind": "voice", "text": "hello", "duration_ms": 800}],
        },
    }
    assert validator.validate(manifest) == []


def test_clean_invalid_normalizes():
    """不合规动作应被自动修正。"""
    engine = StudioEngine()
    manifest = {
        "id": "pack_clean",
        "assets": {
            "actions": [
                {
                    "name": "x",
                    "duration_ms": 0,
                    "frames": [
                        {"poses": [{"joint": "head", "rotation": [0, 0, 0]}]},
                        {"poses": [{"joint": "bad", "rotation": [0, 0, 0]}]},
                    ],
                }
            ],
            "audio": [{"kind": "voice", "text": "hi", "duration_ms": 0}],
        },
    }
    engine._clean_invalid(manifest, None, [], [])
    action = manifest["assets"]["actions"][0]
    # 时长被修正
    assert action["duration_ms"] == 1000
    # 非法关节帧被剔除
    assert len(action["frames"]) == 1
    # 音频时长被估算
    assert manifest["assets"]["audio"][0]["duration_ms"] > 0
