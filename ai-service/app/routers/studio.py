"""Studio 生产引擎路由：一句话 → 资产包。"""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..studio import StudioEngine

router = APIRouter()

# 全局引擎实例（可替换为注入）
engine = StudioEngine()


class GenerateRequest(BaseModel):
    description: str
    price: float = 0.0


class PackRequest(BaseModel):
    pack_id: str


@router.post("/generate")
async def generate(req: GenerateRequest):
    """一句话 → 生成完整资产包。"""
    if not req.description.strip():
        raise HTTPException(status_code=400, detail="description is required")
    result = engine.generate(req.description)
    result["manifest"]["price"] = req.price
    return result


@router.get("/packs")
async def list_packs():
    return {"packs": engine.list_packs()}


@router.get("/packs/{pack_id}")
async def get_pack(pack_id: str):
    pack = engine.get_pack(pack_id)
    if pack is None:
        raise HTTPException(status_code=404, detail="pack not found")
    return pack


@router.get("/intent")
async def parse_intent(text: str):
    return engine.parse_intent(text)


@router.post("/validate")
async def validate_pack(req: PackRequest):
    """校验已生成的资产包。"""
    pack = engine.get_pack(req.pack_id)
    if pack is None:
        raise HTTPException(status_code=404, detail="pack not found")
    report = engine.validator.check(pack["manifest"])
    return report
