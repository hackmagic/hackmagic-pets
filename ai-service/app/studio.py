"""Studio 生产引擎：一句话 → 任务规划 → 并行生成 → 打包。

为无状态演示，这里做同步流水线；可扩展为后台任务队列。
"""

from __future__ import annotations

import uuid
from typing import Any

from .generators import ActionGenerator, AudioGenerator, ImageGenerator, InteractCompiler
from .packager import AssetPackager
from .providers.registry import get_registry
from .validator import VALID_JOINTS, AssetValidator


class StudioEngine:
    """AI 宠物内容生产引擎。"""

    def __init__(self) -> None:
        registry = get_registry()
        self.image = ImageGenerator(registry=registry)
        self.audio = AudioGenerator(registry=registry)
        self.action = ActionGenerator()
        self.interact = InteractCompiler()
        self.packager = AssetPackager()
        self.validator = AssetValidator()
        self._library: dict[str, dict[str, Any]] = {}

    def _get_llm(self):
        """获取 LLM provider（测试/内部使用）。"""
        return get_registry().get("llm")

    def parse_intent(self, text: str) -> dict[str, Any]:
        """需求解析：优先用线上 LLM，缺失时规则降级。"""
        llm = get_registry().get("llm")
        if llm is not None:
            try:
                result = llm.generate({"prompt": text})
                result["raw"] = text
                result["_source"] = "llm"
                return result
            except Exception:
                pass
        return self._rule_intent(text)

    def _rule_intent(self, text: str) -> dict[str, Any]:
        """规则降级解析。"""
        low = text.lower()
        intent: dict[str, Any] = {"raw": text, "style": "cartoon", "actions": []}

        if "跳舞" in text or "dance" in low:
            intent["actions"].append("dance")
        if "音乐" in text or "music" in low:
            intent["actions"].append("music")
        if "生气" in text or "angry" in low:
            intent["emotion"] = "angry"
        if "开心" in text or "happy" in low:
            intent["emotion"] = "happy"
        if "猫" in text or "cat" in low:
            intent["species"] = "cat"
            intent.setdefault("colors", ["#ff8fb3", "#ff6b9d"])
        elif "狗" in text or "dog" in low:
            intent["species"] = "dog"
            intent.setdefault("colors", ["#a78bfa", "#c4b5fd"])
        if "粉" in text:
            intent["colors"] = ["#ff8fb3", "#ff6b9d"]
        if "安静" in text:
            intent["quiet"] = True
        return intent

    def _compile_interact(self, description: str) -> dict[str, Any]:
        """交互规则：优先线上 LLM，缺失时规则降级。"""
        llm = get_registry().get("llm")
        if llm is not None:
            try:
                result = llm.generate_interaction(description)
                if isinstance(result, dict) and (
                    "triggers" in result or "commands" in result
                ):
                    return result
            except Exception:
                pass
        return self.interact.compile(description).model_dump()

    def generate(self, description: str) -> dict[str, Any]:
        """完整流水线：解析 → 生成各素材 → 打包 → 入库。"""
        intent = self.parse_intent(description)

        # 各生成域并行（此处顺序执行，可改线程池）
        model = self.image.generate(
            prompt=description,
            kind="skin",
            style=intent.get("style", "cartoon"),
            colors=intent.get("colors"),
        )
        audio_assets = []
        if intent.get("emotion"):
            audio_assets.append(
                self.audio.generate(
                    text=f"哼！" if intent["emotion"] == "angry" else "哈哈哈！",
                    kind="voice",
                    emotion=intent["emotion"],
                )
            )
        if "music" in intent.get("actions", []):
            audio_assets.append(
                self.audio.generate(
                    text="happy bgm",
                    kind="bgm",
                    emotion=intent.get("emotion", "happy"),
                    duration_ms=8000,
                )
            )

        action_assets = []
        if "dance" in intent.get("actions", []):
            action_assets.append(
                self.action.generate(
                    prompt=description,
                    action_type="dance",
                    duration_ms=4000,
                    beat_sync=True,
                )
            )
        # 待机动作
        action_assets.append(
            self.action.generate(prompt="idle", action_type="idle", duration_ms=5000)
        )

        interact = self._compile_interact(description)

        manifest = self.packager.build(
            name=description[:30],
            model=model.model_dump(),
            skins=[model.model_dump()],
            actions=[a.model_dump() for a in action_assets],
            audio=[a.model_dump() for a in audio_assets],
            interact=interact,
        )

        # 质量校验（不合格则剔除问题素材并记录）
        manifest_dict = manifest.model_dump()
        self._clean_invalid(manifest_dict, model, action_assets, audio_assets)

        self._library[manifest.id] = {
            "manifest": manifest_dict,
            "intent": intent,
        }
        return {"pack_id": manifest.id, "manifest": manifest_dict, "intent": intent}

    def _clean_invalid(
        self,
        manifest_dict: dict[str, Any],
        model: Any,
        action_assets: list[Any],
        audio_assets: list[Any],
    ) -> None:
        """对不合规素材做降级修正，保证产物可加载。"""
        assets = manifest_dict.get("assets", {})
        # 动作：非法关节剔除该帧
        actions = assets.get("actions", [])
        for action in actions:
            if action.get("duration_ms", 0) <= 0:
                action["duration_ms"] = 1000
            valid_frames = []
            for frame in action.get("frames", []):
                valid = [
                    p
                    for p in frame.get("poses", [])
                    if p.get("joint") in VALID_JOINTS
                ]
                if valid:
                    frame["poses"] = valid
                    valid_frames.append(frame)
            action["frames"] = valid_frames
        # 音频：无时长则估算
        for audio in assets.get("audio", []):
            if audio.get("duration_ms", 0) <= 0:
                text = audio.get("text", "")
                audio["duration_ms"] = len(text) // 4 * 1000 + 400
        _ = model, action_assets, audio_assets

    def get_pack(self, pack_id: str) -> dict[str, Any] | None:
        return self._library.get(pack_id)

    def list_packs(self) -> list[str]:
        return list(self._library.keys())
