"""资产打包器：把生成的素材组装为标准 AssetBundle。"""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

from pydantic import BaseModel


class Manifest(BaseModel):
    id: str
    name: str
    version: str
    created_by: str
    created_at: int
    assets: dict[str, Any]
    license: str
    price: float


class AssetPackager:
    """将各生成器的产出打包为 AssetBundle。"""

    def __init__(self, output_dir: str = "bundles") -> None:
        self._output_dir = Path(output_dir)
        self._output_dir.mkdir(parents=True, exist_ok=True)

    def build(
        self,
        name: str,
        model: dict | None = None,
        skins: list[dict] | None = None,
        actions: list[dict] | None = None,
        audio: list[dict] | None = None,
        interact: dict | None = None,
        price: float = 0.0,
        license: str = "gpl-3.0",
    ) -> Manifest:
        """组装资产清单（素材内容由生成器持久化到 storage）。"""
        pid = hashlib.md5(f"{name}{time.time()}".encode()).hexdigest()[:8]
        manifest = Manifest(
            id=f"pack_{pid}",
            name=name,
            version="1.0.0",
            created_by="studio",
            created_at=int(time.time()),
            assets={
                "model": model or {},
                "skins": skins or [],
                "actions": actions or [],
                "audio": audio or [],
                "interact": interact or {},
            },
            license=license,
            price=price,
        )
        self._write(manifest)
        return manifest

    def _write(self, manifest: Manifest) -> None:
        path = self._output_dir / f"{manifest.id}.json"
        path.write_text(
            json.dumps(manifest.model_dump(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def locate(self, pack_id: str) -> Path | None:
        path = self._output_dir / f"{pack_id}.json"
        return path if path.exists() else None
