"""AI Provider 基类与注册表。

统一接口，支持云端/本地模型，缺失时降级。
"""

from abc import ABC, abstractmethod
from typing import Any, Generic, TypeVar

T = TypeVar("T")


class AIProvider(ABC, Generic[T]):
    """AI 能力提供方基类。"""

    name: str = "base"
    priority: int = 0  # 越大越优先

    @abstractmethod
    def available(self) -> bool:
        """是否可用（模型已安装/配置）。"""

    @abstractmethod
    def generate(self, params: dict[str, Any]) -> T:
        """执行生成。"""


class ProviderRegistry:
    """Provider 注册表：按能力域管理多个提供方，自动选择可用且优先级最高的。"""

    def __init__(self) -> None:
        self._providers: dict[str, list[AIProvider]] = {}

    def register(self, domain: str, provider: AIProvider) -> None:
        self._providers.setdefault(domain, []).append(provider)
        # 按优先级降序
        self._providers[domain].sort(key=lambda p: p.priority, reverse=True)

    def get(self, domain: str) -> AIProvider | None:
        """返回可用且优先级最高的 provider。"""
        for p in self._providers.get(domain, []):
            if p.available():
                return p
        return None

    def generate(self, domain: str, params: dict[str, Any]) -> Any:
        provider = self.get(domain)
        if provider is None:
            raise RuntimeError(f"no available provider for domain: {domain}")
        return provider.generate(params)
