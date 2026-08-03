"""交互编译器：自然语言规则 → 结构化触发/命令配置。

产出可被宠物客户端加载的 triggers.json / commands.json。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class TriggerRule(BaseModel):
    id: str
    event: str          # 'idle_timeout' | 'mouse_flick' | 'click_zone' | 'emotion'
    condition: dict[str, Any]
    behavior: str       # 'mischief' | 'quiet' | 'active' | 'dance' | ...
    priority: int = 0


class CommandRule(BaseModel):
    id: str
    name: str
    keywords: list[str]
    action: str
    interrupt: dict[str, Any] | None = None


class InteractionConfig(BaseModel):
    triggers: list[TriggerRule]
    commands: list[CommandRule]


class InteractCompiler:
    """把自然语言交互描述编译为结构化配置。"""

    domain = "interact"

    # 情绪规则：识别词 → (行为, 情绪标识)
    EMOTION_RULES: list[tuple[list[str], str, str]] = [
        (["生气", "气鼓鼓", "哼"], "angry", "angry"),
        (["开心", "高兴", "兴奋", "哈哈"], "excited", "happy"),
        (["困", "困了", "睡觉", "瞌睡"], "sleepy", "sleepy"),
        (["害羞", "躲起来", "躲"], "shy", "shy"),
    ]

    def compile(self, description: str) -> InteractionConfig:
        """从自然语言交互描述生成触发/命令配置。"""
        triggers: list[TriggerRule] = []
        commands: list[CommandRule] = []

        low = description.lower()

        # 情绪响应
        for keywords, behavior, emotion in self.EMOTION_RULES:
            if any(k in description or k in low for k in keywords):
                triggers.append(
                    TriggerRule(
                        id=f"t_emotion_{behavior}",
                        event="emotion",
                        condition={"emotion": emotion},
                        behavior=behavior,
                        priority=1,
                    )
                )
                break

        # 主动关怀
        if any(k in low for k in ["会提醒", "提醒休息", "关心", "提醒"]):
            triggers.append(
                TriggerRule(
                    id="t_idle_remind",
                    event="idle_timeout",
                    condition={"minutes": 60},
                    behavior="active",
                    priority=2,
                )
            )

        # 安静模式
        if "安静" in description or "不打扰" in description:
            commands.append(
                CommandRule(
                    id="c_quiet",
                    name="安静模式",
                    keywords=["安静", "别吵", "静音", "quiet"],
                    action="quiet_mode",
                    interrupt={"mode": "pause", "by": "all"},
                )
            )

        # 语音命令
        commands.append(
            CommandRule(
                id="c_dance",
                name="跳舞",
                keywords=["跳舞", "来一段", "dance"],
                action="dance",
                interrupt={"mode": "stop", "by": "type", "types": ["dance"]},
            )
        )
        commands.append(
            CommandRule(
                id="c_music",
                name="放音乐",
                keywords=["放音乐", "唱歌", "music"],
                action="music_play",
                interrupt={"mode": "pause", "by": "all"},
            )
        )

        return InteractionConfig(triggers=triggers, commands=commands)
