#!/usr/bin/env python3
"""语音识别「成功通路」实测：本地 VAD 片段 → 服务端代理 → AI 服务 ASR → 文本。

无需真实 AI_API_KEY：
  1. 拉起 ASR 桩服务（`asr_stub_server.py`，默认 8002）模拟线上识别结果
  2. 拉起独立服务端实例（默认 8081，`AI_SERVICE_URL` 指向桩服务）
  3. 注册用户 → multipart 上传音频片段 → 断言 200 且返回桩文本
  4. 未认证请求 → 断言 401（鉴权边界）；空音频 → 400
  5. 断言 `voice_asr_total` 指标已记录，并关闭全部子进程

用法：
    cd server && cargo build            # 先编译出可执行文件
    python tests/e2e/voice_asr_ok_path.py
"""

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]
E2E_DIR = Path(__file__).resolve().parent

STUB_PORT = int(os.environ.get("STUB_PORT", "8002"))
SERVER_PORT = int(os.environ.get("VOICE_TEST_SERVER_PORT", "8081"))
STUB_BASE = f"http://127.0.0.1:{STUB_PORT}"
SERVER = f"http://127.0.0.1:{SERVER_PORT}"

PASS = 0
FAIL = 0


def check(name: str, ok: bool, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  OK   {name}")
    else:
        FAIL += 1
        print(f"  FAIL {name} {detail}")


def server_binary() -> Path:
    name = "hackmagic-pets-server.exe" if os.name == "nt" else "hackmagic-pets-server"
    return ROOT / "server" / "target" / "debug" / name


def http(method, url, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = resp.read().decode()
            return resp.status, json.loads(payload) if payload else {}
    except urllib.error.HTTPError as e:
        payload = e.read().decode()
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"error": payload}


def http_multipart(url, filename, data, content_type, token=None, language=None):
    boundary = "----voiceokpath7d1"
    parts = [
        f"--{boundary}\r\n".encode(),
        f'Content-Disposition: form-data; name="audio"; filename="{filename}"\r\n'.encode(),
        f"Content-Type: {content_type}\r\n\r\n".encode(),
        data,
        b"\r\n",
    ]
    if language:
        parts += [
            f"--{boundary}\r\n".encode(),
            b'Content-Disposition: form-data; name="language"\r\n\r\n',
            language.encode(),
            b"\r\n",
        ]
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(url, data=b"".join(parts), method="POST")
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


def wait_health(url, tries=40) -> bool:
    for _ in range(tries):
        try:
            code, _ = http("GET", url)
            if code == 200:
                return True
        except Exception:
            pass
        time.sleep(0.5)
    return False


def main() -> int:
    print("=" * 60)
    print("语音识别成功通路实测（服务端代理 → ASR 桩服务）")
    print("=" * 60)

    binary = server_binary()
    if not binary.exists():
        print(f"  FAIL 未找到服务端可执行文件：{binary}（请先 cd server && cargo build）")
        return 1

    procs: list = []
    try:
        # 1. ASR 桩服务
        stub = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "asr_stub_server:app",
                "--port",
                str(STUB_PORT),
                "--log-level",
                "warning",
            ],
            cwd=str(E2E_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        procs.append(stub)
        check("ASR 桩服务已启动", wait_health(f"{STUB_BASE}/ai/health"), STUB_BASE)

        # 2. 服务端实例（AI_SERVICE_URL 指向桩服务；PG/Redis/NATS 不可达→内存降级）
        env = dict(os.environ)
        env.update(
            {
                "APP_PORT": str(SERVER_PORT),
                "APP_ENV": "test",
                "AI_SERVICE_URL": STUB_BASE,
                "DATABASE_URL": "postgres://invalid:invalid@127.0.0.1:1/never",
                "REDIS_URL": "redis://127.0.0.1:1",
                "NATS_URL": "nats://127.0.0.1:1",
            }
        )
        srv = subprocess.Popen(
            [str(binary)],
            cwd=str(ROOT / "server"),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        procs.append(srv)
        check("服务端实例已启动", wait_health(f"{SERVER}/api/health"), SERVER)

        # 3. 注册实测账号
        email = f"voice_{int(time.time())}@okpath.com"
        code, reg = http(
            "POST",
            f"{SERVER}/api/auth/register",
            {"email": email, "password": os.environ.get("E2E_USER_PASSWORD", "e2e-user-pass"), "nickname": "语音实测"},
        )
        token = reg.get("token") if code == 200 else None
        check("注册实测账号", bool(token), str(reg))

        audio = b"\x1a\x45\xdf\xa3" + b"\x00" * 8192

        # 4. 未认证上传 → 401
        code, body = http_multipart(
            f"{SERVER}/api/ai/voice-parse", "voice.webm", audio, "audio/webm"
        )
        check("未认证语音请求被拒(401)", code == 401, f"(code={code}, body={body})")

        # 5. 认证上传 → 200 + 桩文本
        if token:
            code, body = http_multipart(
                f"{SERVER}/api/ai/voice-parse",
                "voice.webm",
                audio,
                "audio/webm",
                token=token,
                language="zh-CN",
            )
            check(
                "语音识别成功返回文本",
                code == 200 and body.get("text") == "跳舞",
                f"(code={code}, body={body})",
            )
            check(
                "响应含语言与来源",
                body.get("language") == "zh-CN" and body.get("source") == "online-asr",
                str(body),
            )

            # 6. 空音频 → 400
            code, body = http_multipart(
                f"{SERVER}/api/ai/voice-parse", "voice.webm", b"", "audio/webm", token=token
            )
            check("空音频被拒(400)", code == 400, f"(code={code}, body={body})")

        # 7. 指标已记录
        code, metrics = http("GET", f"{SERVER}/api/metrics")
        check(
            "voice_asr_total 指标已记录",
            code == 200 and metrics.get("voice_asr_total", 0) >= 1,
            str(metrics),
        )
    finally:
        for p in reversed(procs):
            p.terminate()
        for p in reversed(procs):
            try:
                p.wait(timeout=10)
            except Exception:
                p.kill()

    print("-" * 60)
    print(f"结果: {PASS} 通过, {FAIL} 失败")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())

