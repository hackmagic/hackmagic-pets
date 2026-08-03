"""素材生成器集合：图片/声音/动作/动效/交互。

每个生成器负责一个生产域，接收参数，产出标准素材片段。
"""

from .image import ImageGenerator
from .audio import AudioGenerator
from .action import ActionGenerator
from .interact import InteractCompiler

__all__ = [
    "ImageGenerator",
    "AudioGenerator",
    "ActionGenerator",
    "InteractCompiler",
]
