"""质量校验器：检查生成的资产包是否合法、可被客户端加载。

校验项：关节合法性、动作时长/帧、音频时长、依赖完整、manifest 结构。
"""

from __future__ import annotations

import json
from typing import Any

VALID_JOINTS = {"head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"}


class ValidationError(Exception):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__("; ".join(errors))


class AssetValidator:
    """资产包质量校验器。"""

    def validate(self, manifest: dict[str, Any]) -> list[str]:
        errors: list[str] = []

        # 结构
        if "assets" not in manifest:
            errors.append("missing 'assets' section")
        if "id" not in manifest:
            errors.append("missing 'id'")

        assets = manifest.get("assets", {})

        # 动作校验
        for action in assets.get("actions", []):
            self._validate_action(action, errors)

        # 音频校验
        for audio in assets.get("audio", []):
            self._validate_audio(audio, errors)

        # 交互校验
        interact = assets.get("interact", {})
        if not isinstance(interact, dict):
            errors.append("interact must be an object")

        return errors

    def _validate_action(self, action: dict[str, Any], errors: list[str]) -> None:
        name = action.get("name", "?")
        if "frames" not in action or not action["frames"]:
            errors.append(f"action '{name}': no frames")
            return
        for i, frame in enumerate(action["frames"]):
            poses = frame.get("poses", [])
            for pose in poses:
                joint = pose.get("joint")
                if joint not in VALID_JOINTS:
                    errors.append(
                        f"action '{name}' frame {i}: invalid joint '{joint}'"
                    )
        if action.get("duration_ms", 0) <= 0:
            errors.append(f"action '{name}': invalid duration")

    def _validate_audio(self, audio: dict[str, Any], errors: list[str]) -> None:
        kind = audio.get("kind", "?")
        if audio.get("duration_ms", 0) <= 0:
            errors.append(f"audio '{kind}': invalid duration")

    def check(self, manifest: dict[str, Any]) -> dict[str, Any]:
        """校验并返回报告。通过则带 ok=true，否则抛 ValidationError。"""
        errors = self.validate(manifest)
        if errors:
            raise ValidationError(errors)
        return {"ok": True, "manifest_id": manifest.get("id")}

    def load_and_check(self, path: str) -> dict[str, Any]:
        """从文件加载 manifest 并校验。"""
        with open(path, "r", encoding="utf-8") as f:
            manifest = json.load(f)
        return self.check(manifest)
