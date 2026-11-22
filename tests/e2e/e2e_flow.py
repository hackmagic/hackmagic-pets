#!/usr/bin/env python3
"""AI 全链路 E2E 测试：端到端业务闭环。

链路：
  一句话 → AI 生成素材包 → 打包 → 商店发布 → 管理员审核
  → 买家购买 → 授权发放 → 下载资产 → 客户端加载

依赖：
  - 服务端已运行（http://localhost:8080）
  - AI 服务已运行（http://localhost:8001）或使用本地降级生成

用法：
  python tests/e2e/e2e_flow.py
  或用环境变量覆盖：SERVER_BASE / AI_BASE
"""

import os
import sys
import time
from pathlib import Path

# Windows 控制台 UTF-8 输出（emoji 兼容）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import urllib.request
import urllib.error
import json

SERVER = os.environ.get("SERVER_BASE", "http://localhost:8080")
AI_BASE = os.environ.get("AI_BASE", "http://localhost:8001")

# E2E 凭据一律走环境变量，不在脚本里写死 admin123 / secret123
ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "admin@hackmagic.com")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "e2e-admin-pass")
USER_PASSWORD = os.environ.get("E2E_USER_PASSWORD", "e2e-user-pass")

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "ai-service"))

PASS = 0
FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  ✅ {name}")
    else:
        FAIL += 1
        print(f"  ❌ {name} {detail}")


def http(method, url, body=None, token=None, expect=200):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            code = resp.status
            payload = resp.read().decode()
            return code, json.loads(payload) if payload else {}
    except urllib.error.HTTPError as e:
        payload = e.read().decode()
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"error": payload}


def wait_server(url, tries=10):
    for _ in range(tries):
        try:
            code, _ = http("GET", url)
            if code == 200:
                return True
        except Exception:
            pass
        time.sleep(1)
    return False


def http_multipart(url, field, filename, data, content_type, token=None):
    """multipart/form-data 上传（语音片段等二进制体）"""
    boundary = "----e2eflow7d1"
    body = b"".join(
        [
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'.encode(),
            f"Content-Type: {content_type}\r\n\r\n".encode(),
            data,
            f"\r\n--{boundary}--\r\n".encode(),
        ]
    )
    req = urllib.request.Request(url, data=body, method="POST")
    req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            payload = resp.read().decode()
            return resp.status, json.loads(payload) if payload else {}
    except urllib.error.HTTPError as e:
        payload = e.read().decode()
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"error": payload}


def main():
    print("=" * 60)
    print("AI 宠物 · 全链路 E2E 测试")
    print("=" * 60)

    # 0. 服务可用性
    print("\n[0] 服务可用性")
    if not wait_server(f"{SERVER}/api/health"):
        print("  ❌ 服务端未运行，请先启动 server (cargo run)")
        sys.exit(1)
    check("服务端健康检查", True)
    code, _ = http("GET", f"{AI_BASE}/ai/health")
    check("AI 服务健康检查", code == 200, f"(code={code})")

    # 1. AI 生成资产包
    print("\n[1] AI 素材生成")
    code, data = http("POST", f"{AI_BASE}/studio/generate", {"description": "一只会跳舞的粉色猫咪，生气时会哼"})
    if code == 200 and "pack_id" in data:
        pack_id = data["pack_id"]
        manifest = data["manifest"]
        check("Studio 生成资产包", True, pack_id)
        check("包含模型", "model" in manifest["assets"])
        check("包含动作", len(manifest["assets"]["actions"]) >= 1)
        check("包含音频", len(manifest["assets"]["audio"]) >= 1)
        check("包含交互规则", "interact" in manifest["assets"])
        # 校验
        code, vr = http("POST", f"{AI_BASE}/studio/validate", {"pack_id": pack_id})
        check("资产包质量校验通过", code == 200 and vr.get("ok") is True, str(vr))
    else:
        pack_id = None
        check("Studio 生成资产包", False, str(data))
        # 降级为本地生成（AI 服务未启动时）
        print("  ℹ️  尝试本地生成...")
        from app.studio import StudioEngine
        engine = StudioEngine()
        result = engine.generate("一只会跳舞的粉色猫咪")
        pack_id = result["pack_id"]
        manifest = result["manifest"]
        check("本地降级生成资产包", True, pack_id)

    # 2. 创作者注册/登录
    print("\n[2] 用户认证")
    creator_email = f"creator_{int(time.time())}@e2e.com"
    code, reg = http("POST", f"{SERVER}/api/auth/register", {
        "email": creator_email, "password": USER_PASSWORD, "nickname": "E2E创作者"
    })
    if code == 200:
        creator_token = reg["token"]
        check("创作者注册", True)
    else:
        creator_token = None
        check("创作者注册", False, str(reg))

    # 3. 商店发布
    print("\n[3] 商店发布")
    if creator_token and pack_id:
        code, pub = http("POST", f"{SERVER}/api/store", {
            "name": "E2E跳舞猫",
            "asset_type": "pack",
            "price": 19.9,
            "description": "AI全链路测试",
            "share_ratio": 0.7,
            "pack_data": {"manifest": manifest if "manifest" in dir() else {"id": pack_id}},
        }, token=creator_token)
        if code == 200:
            item_id = pub["item"]["id"]
            check("发布资产包", True, item_id)
            check("初始状态待审核", pub["item"]["status"] == "pending")
        else:
            item_id = None
            check("发布资产包", False, str(pub))
    else:
        item_id = None
        check("发布资产包", False, "无创作者token或pack_id")

    # 4. 管理员审核
    print("\n[4] 管理员审核")
    code, login = http("POST", f"{SERVER}/api/auth/login", {
        "email": ADMIN_EMAIL,
        "password": ADMIN_PASSWORD,
    })
    admin_token = login.get("token") if code == 200 else None
    check("管理员登录", bool(admin_token))
    if admin_token and item_id:
        code, _ = http("POST", f"{SERVER}/api/admin/store/{item_id}/approve", token=admin_token)
        check("审核通过", code == 200, f"(code={code})")

    # 5. 商店列表
    print("\n[5] 商店列表")
    if item_id:
        code, listing = http("GET", f"{SERVER}/api/store")
        names = [i["name"] for i in listing.get("items", [])]
        check("商品已上架可见", "E2E跳舞猫" in names)

    # 6. 买家购买 + 下载
    print("\n[6] 购买与下载")
    if item_id:
        buyer_email = f"buyer_{int(time.time())}@e2e.com"
        code, b_reg = http("POST", f"{SERVER}/api/auth/register", {
            "email": buyer_email, "password": USER_PASSWORD, "nickname": "E2E买家"
        })
        buyer_token = b_reg.get("token") if code == 200 else None
        check("买家注册", bool(buyer_token))
        if buyer_token:
            code, buy = http("POST", f"{SERVER}/api/store/{item_id}/purchase", token=buyer_token)
            check("买家购买成功", code == 200, str(buy))
            code, dl = http("GET", f"{SERVER}/api/store/{item_id}/download", token=buyer_token)
            check("下载资产包", code == 200 and "pack" in dl, f"(code={code})")
            # 未授权者下载应被拒
            code, _ = http("GET", f"{SERVER}/api/store/{item_id}/download", token=creator_token)
            check("未授权者被拒", code == 403, f"(code={code})")

    # 7. 分成结算
    print("\n[7] 分成结算")
    if admin_token:
        code, st = http("GET", f"{SERVER}/api/admin/settlements", token=admin_token)
        if code == 200 and st.get("count", 0) > 0:
            check("作者分成已记录", True, f"{st['settlements'][0]['author_name']} ¥{st['settlements'][0]['amount']}")
        else:
            check("作者分成已记录", st.get("count", 0) > 0, str(st))

    # 8. 语音识别链路（客户端本地 VAD 片段 → 服务端代理 → AI 服务 ASR）
    print("\n[8] 语音识别链路")
    if creator_token:
        fake_audio = b"\x1a\x45\xdf\xa3" + b"\x00" * 4096
        code, body = http_multipart(
            f"{SERVER}/api/ai/voice-parse",
            "audio",
            "voice.webm",
            fake_audio,
            "audio/webm",
            token=creator_token,
        )
        if code == 200:
            check("语音识别返回文本", bool(body.get("text")), str(body))
        else:
            # 默认环境未配置 AI_API_KEY：应为 503 + 机器可读 reason（明确降级，非 500）
            check(
                "语音识别降级提示明确",
                code == 503 and bool(body.get("error")) and bool(body.get("reason")),
                f"(code={code}, body={body})",
            )
        code, _ = http_multipart(
            f"{SERVER}/api/ai/voice-parse", "audio", "voice.webm", fake_audio, "audio/webm"
        )
        check("未认证语音请求被拒", code == 401, f"(code={code})")

    # 汇总
    print("\n" + "=" * 60)
    print(f"E2E 结果: {PASS} 通过, {FAIL} 失败")
    print("=" * 60)
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
