"""全局 Provider 注册表：集中注册各能力域的第三方线上模型通道。

所有 AI 能力均通过 OpenAI 兼容接口接入第三方线上模型。
未配置 API Key 时对应 provider 不可用，生成器自动降级为本地方案。
"""

from __future__ import annotations

from .base import ProviderRegistry
from .online_3d import Online3DProvider, Parametric3DProvider
from .online_image import OnlineImageProvider
from .online_audio import OnlineASRProvider, OnlineTTSProvider
from .online_llm import OnlineLLMProvider
from .online_video import OnlineVideoActionProvider

_registry: ProviderRegistry | None = None


def get_registry() -> ProviderRegistry:
    """获取全局注册表（懒加载）。"""
    global _registry
    if _registry is None:
        _registry = ProviderRegistry()
        # 3D 建模：线上优先，参数化降级
        _registry.register("model3d", Online3DProvider())
        _registry.register("model3d", Parametric3DProvider())
        _registry.register("image", OnlineImageProvider())
        _registry.register("audio", OnlineTTSProvider())
        _registry.register("asr", OnlineASRProvider())
        _registry.register("llm", OnlineLLMProvider())
        _registry.register("video_action", OnlineVideoActionProvider())
    return _registry
