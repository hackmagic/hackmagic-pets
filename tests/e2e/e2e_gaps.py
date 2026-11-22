#!/usr/bin/env python3
"""服务端缺陷修复的 E2E 覆盖（回归防护）。

覆盖此前缺失/坏掉的四条链路：

  1. 收藏恒为空：`GET /api/store/favorites` 曾经从 `state.store_items` 读商品，
     而该 HashMap 全仓无写入点 → 收藏列表永远为空。修复后应以仓储层为准。
  2. 指标无写入源：`http_requests_total` 曾经恒为 0（`record_request()` 无调用点）。
     修复后 `http_requests_total` 随任意请求增长。
  3. 支付占位：Stripe / 微信 / 支付宝 未接入时必须返回「显式未实现」
     （`paid=false` + `reason=channel_not_implemented`），而不是伪装成
     「待支付」并给出后端并不存在的 pay_url。
  4. 支付回调验签三态：未配置密钥 → 503；配置了但签名错 → 403；签名正确 → 200。

脚本自带两个服务端实例（纯内存、独立端口），跑完自动清理：

  A 实例（端口 18093）：未配置 PAYMENT_WEBHOOK_SECRET / 支付渠道 → Mock
  B 实例（端口 18094）：配置 PAYMENT_WEBHOOK_SECRET + WECHAT_MCH_ID

用法：
  .audit-venv/Scripts/python.exe tests/e2e/e2e_gaps.py
  （若二进制不存在会先执行 cargo build）
"""

import hashlib
import hmac
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

# Windows 控制台 UTF-8 输出（emoji 兼容）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]
SERVER_DIR = ROOT / "server"
EXE_NAME = (
    "hackmagic-pets-server.exe" if os.name == "nt" else "hackmagic-pets-server"
)
# 主 target 目录可能被「正在运行的 server 进程」占用（Windows 无法覆盖已加载的 exe），
# 因此额外支持一个独立 target 目录作为兜底。
EXE_CANDIDATES = [
    SERVER_DIR / "target" / "debug" / EXE_NAME,
    SERVER_DIR / "target-e2e" / "debug" / EXE_NAME,
]
EXE = EXE_CANDIDATES[0]

PORT_A = 18093
PORT_B = 18094
BASE_A = f"http://127.0.0.1:{PORT_A}"
BASE_B = f"http://127.0.0.1:{PORT_B}"

WEBHOOK_SECRET = "e2e-webhook-secret-do-not-use-in-prod"
TIMESTAMP_TOLERANCE_SECS = 300

# E2E 专用凭据：不再把 admin123 / secret123 这类口令写死在脚本里
ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "admin@hackmagic.com")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "e2e-admin-pass")
USER_PASSWORD = os.environ.get("E2E_USER_PASSWORD", "e2e-user-pass")

PASS = 0
FAIL = 0
FAILED_NAMES = []


def check(name, ok, detail=""):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"  ✅ {name}")
    else:
        FAIL += 1
        FAILED_NAMES.append(name)
        print(f"  ❌ {name} {detail}")


def http(method, url, body=None, token=None):
    """返回 (status, json)。HTTPError 也解析 JSON，绝不抛异常。"""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            payload = resp.read().decode()
            return resp.status, (json.loads(payload) if payload else {})
    except urllib.error.HTTPError as e:
        payload = e.read().decode()
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"error": payload}
    except Exception as e:  # 连接失败等
        return 0, {"error": str(e)}


def wait_server(base, tries=30):
    for _ in range(tries):
        code, _ = http("GET", f"{base}/api/health")
        if code == 200:
            return True
        time.sleep(0.5)
    return False


def sign(order_no, paid, timestamp, secret=WEBHOOK_SECRET):
    """渠道签名契约：hex(HMAC-SHA256(secret, "{order_no}.{paid}.{timestamp}"))"""
    payload = f"{order_no}.{'true' if paid else 'false'}.{timestamp}"
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


def base_env(port):
    """干净环境：强制纯内存 + 明确的端口，屏蔽外部基础设施干扰。"""
    env = dict(os.environ)
    for key in (
        "PAYMENT_WEBHOOK_SECRET",
        "STRIPE_SECRET_KEY",
        "ALIPAY_APP_ID",
        "WECHAT_MCH_ID",
        "APP_ENV",
        "APP_PORT",
        "APP_HOST",
    ):
        env.pop(key, None)
    env.update(
        {
            "APP_PORT": str(port),
            "APP_HOST": "127.0.0.1",
            "APP_ENV": "dev",
            # 全部指向不可达端口 → 仓储/缓存/队列/存储均降级为内存实现
            "DATABASE_URL": "postgres://pets:pets@127.0.0.1:1/hackmagic_pets_e2e",
            "REDIS_URL": "redis://127.0.0.1:1",
            "NATS_URL": "nats://127.0.0.1:1",
            "S3_ENDPOINT": "http://127.0.0.1:1",
            "JWT_SECRET": "e2e-gaps-secret",
            # 管理员 seed 需要显式口令（服务端已无默认口令）
            "ADMIN_EMAIL": ADMIN_EMAIL,
            "ADMIN_PASSWORD": ADMIN_PASSWORD,
            "RUST_LOG": "warn",
        }
    )
    return env


def ensure_binary():
    if EXE.exists():
        return True
    print(f"  ℹ️  未找到 {EXE}，执行 cargo build ...")
    proc = subprocess.run(
        ["cargo", "build"], cwd=str(SERVER_DIR), capture_output=True, text=True
    )
    if proc.returncode != 0:
        print(proc.stdout[-3000:])
        print(proc.stderr[-3000:])
    return EXE.exists()


class Server:
    """一个受管子进程；退出时保证杀掉。"""

    def __init__(self, port, extra_env=None, label=""):
        self.port = port
        self.label = label or f"port{port}"
        self.log = tempfile.NamedTemporaryFile(
            mode="w+", encoding="utf-8", errors="replace", suffix=f".{port}.log", delete=False
        )
        env = base_env(port)
        if extra_env:
            env.update(extra_env)
        self.proc = subprocess.Popen(
            [str(EXE)],
            cwd=str(SERVER_DIR),
            env=env,
            stdout=self.log,
            stderr=subprocess.STDOUT,
            # Windows: 独立进程组，便于整组终止
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
        )

    def log_tail(self, lines=40):
        try:
            self.log.flush()
            with open(self.log.name, encoding="utf-8", errors="replace") as f:
                return "".join(f.readlines()[-lines:])
        except Exception:
            return "<日志不可读>"

    def stop(self):
        if self.proc.poll() is None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=8)
            except Exception:
                try:
                    self.proc.kill()
                    self.proc.wait(timeout=5)
                except Exception:
                    pass
        try:
            self.log.close()
        except Exception:
            pass


def register(base, nickname):
    email = f"{nickname}_{int(time.time() * 1000)}@e2e-gaps.com"
    code, body = http(
        "POST",
        f"{base}/api/auth/register",
        {"email": email, "password": USER_PASSWORD, "nickname": nickname},
    )
    return (body.get("token") if code == 200 else None), code, body


def publish_and_approve(base):
    """创建者发布资产包 + 管理员审核通过，返回 item_id。"""
    creator_token, code, body = register(base, "GapCreator")
    if not creator_token:
        return None, None, f"创作者注册失败 code={code} body={body}"
    code, pub = http(
        "POST",
        f"{base}/api/store",
        {
            "name": "E2E缺口商品",
            "asset_type": "pack",
            "price": 9.9,
            "description": "e2e_gaps 覆盖用",
            "share_ratio": 0.7,
            "pack_data": {"manifest": {"assets": {"model": "m1"}}},
        },
        token=creator_token,
    )
    if code != 200:
        return creator_token, None, f"发布失败 code={code} body={pub}"
    item_id = pub["item"]["id"]

    code, login = http(
        "POST",
        f"{base}/api/auth/login",
        {"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD},
    )
    if code != 200:
        return creator_token, item_id, f"管理员登录失败 code={code} body={login}"
    admin_token = login["token"]
    code, appr = http(
        "POST", f"{base}/api/admin/store/{item_id}/approve", token=admin_token
    )
    if code != 200:
        return creator_token, item_id, f"审核失败 code={code} body={appr}"
    return creator_token, item_id, None


# ============================================================
# 用例分组
# ============================================================


def case_favorites(base):
    """缺陷 1：收藏列表恒为空。"""
    print("\n[1] 收藏列表（缺陷：恒为空）")
    creator_token, item_id, err = publish_and_approve(base)
    if err or not item_id:
        check("前置：发布并上架商品", False, str(err))
        return
    check("前置：发布并上架商品", True, item_id)

    buyer_token, code, body = register(base, "GapBuyer")
    check("买家注册", bool(buyer_token), f"(code={code}, body={body})")
    if not buyer_token:
        return

    code, fav = http(
        "POST", f"{base}/api/store/{item_id}/favorite", token=buyer_token
    )
    check(
        "收藏商品成功",
        code == 200 and fav.get("favorited") is True,
        f"(code={code}, body={fav})",
    )

    code, mine = http("GET", f"{base}/api/store/favorites", token=buyer_token)
    items = mine.get("items", []) if isinstance(mine, dict) else []
    ids = [i.get("id") for i in items]
    # 这是本缺陷的核心断言：收藏前 count 恒为 0
    check(
        "我的收藏非空（回归：曾恒为 0）",
        code == 200 and mine.get("count") == 1 and ids == [item_id],
        f"(code={code}, body={mine})",
    )
    check(
        "收藏项含完整商品信息",
        bool(items) and items[0].get("name") == "E2E缺口商品",
        f"(items={items})",
    )

    # 取消收藏后应为空
    code, unfav = http(
        "POST", f"{base}/api/store/{item_id}/favorite", token=buyer_token
    )
    check(
        "取消收藏成功",
        code == 200 and unfav.get("favorited") is False,
        f"(code={code}, body={unfav})",
    )
    code, mine2 = http("GET", f"{base}/api/store/favorites", token=buyer_token)
    check(
        "取消后收藏列表为空",
        code == 200 and mine2.get("count") == 0,
        f"(code={code}, body={mine2})",
    )

    # 未认证必须拒绝
    code, _ = http("GET", f"{base}/api/store/favorites")
    check("未认证访问收藏列表被拒", code == 401, f"(code={code})")

    # 收藏不存在的商品：列表不报错、只跳过（不产生脏数据）
    code, _ = http(
        "POST", f"{base}/api/store/not-exist-id/favorite", token=buyer_token
    )
    code2, ghost = http("GET", f"{base}/api/store/favorites", token=buyer_token)
    check(
        "收藏不存在商品不会污染列表",
        code == 200 and code2 == 200 and ghost.get("count") == 0,
        f"(code={code}, code2={code2}, body={ghost})",
    )


def case_metrics(base):
    """缺陷 2：http_requests_total 无写入源（恒为 0）。"""
    print("\n[2] 请求指标（缺陷：http_requests_total 恒为 0）")
    # 先打几个请求，确保计数来自真实流量
    for _ in range(2):
        http("GET", f"{base}/api/health")

    code, metrics = http("GET", f"{base}/api/metrics")
    total = metrics.get("http_requests", -1) if isinstance(metrics, dict) else -1
    check(
        "/api/metrics 的 http_requests > 0",
        code == 200 and isinstance(total, int) and total > 0,
        f"(code={code}, http_requests={total})",
    )

    # Prometheus 文本格式必须包含该指标且值 > 0
    req = urllib.request.Request(f"{base}/metrics")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            text = resp.read().decode()
            text_code = resp.status
    except Exception as e:  # pragma: no cover
        text, text_code = "", 0
        print(f"    /metrics 读取失败: {e}")

    line = next(
        (ln for ln in text.splitlines() if ln.startswith("http_requests_total")),
        "",
    )
    value = -1
    if line:
        try:
            value = int(float(line.split()[-1]))
        except Exception:
            value = -1
    check(
        "/metrics 暴露 http_requests_total 且 > 0",
        text_code == 200 and value > 0,
        f"(code={text_code}, line={line!r})",
    )


def case_payment_placeholder():
    """缺陷 3：支付占位渠道的诚实语义。"""
    print("\n[3] 支付占位渠道（缺陷：伪装成待支付）")
    # B 实例配置了 WECHAT_MCH_ID → 走「微信渠道（未实现）」
    code, order = http(
        "POST",
        f"{BASE_B}/api/orders",
        {"item": "monthly"},
        token=_token_b,
    )
    check(
        "未实现渠道下单返回 503 + reason（不落单）",
        code == 503 and order.get("reason") == "channel_not_implemented",
        f"(code={code}, body={order})",
    )
    check(
        "未实现渠道不返回虚假 pay_url（且未创建订单）",
        order.get("pay_url") is None and order.get("order") is None,
        f"(body={order})",
    )

    # 商店购买：未实现渠道必须 503 + 机器可读 reason，而不是「支付未完成」400
    code, buy = http(
        "POST", f"{BASE_B}/api/store/{_item_b}/purchase", token=_buyer_b
    )
    check(
        "未实现渠道购买返回 503 + reason",
        code == 503
        and buy.get("reason") == "channel_not_implemented",
        f"(code={code}, body={buy})",
    )
    check(
        "未实现渠道购买不会误发授权",
        http("GET", f"{BASE_B}/api/store/{_item_b}/download", token=_buyer_b)[0]
        == 403,
        "（购买失败后仍不应可下载）",
    )


def case_webhook():
    """缺陷 4：支付回调验签三态。"""
    print("\n[4] 支付回调验签（未配置 503 / 签名错 403 / 正确 200）")

    # --- A 实例：未配置 PAYMENT_WEBHOOK_SECRET ---
    order_no = "gap_order_unconfigured"
    ts = int(time.time())
    code, body = http(
        "POST",
        f"{BASE_A}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": True,
            "provider": "wechat",
            "provider_txn": "txn_x",
            "signature": sign(order_no, True, ts),
            "timestamp": ts,
        },
    )
    check(
        "未配置密钥 → 503 + webhook_secret_unconfigured",
        code == 503 and body.get("reason") == "webhook_secret_unconfigured",
        f"(code={code}, body={body})",
    )

    # --- B 实例：已配置密钥 ---
    order_no = "gap_order_configured"
    ts = int(time.time())
    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": True,
            "provider": "wechat",
            "provider_txn": "txn_y",
            "signature": "0" * 64,
            "timestamp": ts,
        },
    )
    check(
        "错误签名 → 403",
        code == 403 and "签名" in str(body.get("error", "")),
        f"(code={code}, body={body})",
    )

    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": True,
            "provider": "wechat",
            "signature": sign(order_no, True, ts),
        },
    )
    check(
        "缺少 timestamp → 400",
        code == 400,
        f"(code={code}, body={body})",
    )

    stale = ts - (TIMESTAMP_TOLERANCE_SECS + 60)
    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": True,
            "provider": "wechat",
            "signature": sign(order_no, True, stale),
            "timestamp": stale,
        },
    )
    check(
        "过期时间戳 → 403（防重放）",
        code == 403,
        f"(code={code}, body={body})",
    )

    # 篡改金额/支付状态：用 paid=true 的签名去发 paid=false → 必须 403
    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": False,
            "provider": "wechat",
            "signature": sign(order_no, True, ts),
            "timestamp": ts,
        },
    )
    check(
        "篡改 paid 字段 → 403",
        code == 403,
        f"(code={code}, body={body})",
    )

    ts = int(time.time())
    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {
            "order_no": order_no,
            "paid": True,
            "provider": "wechat",
            "provider_txn": "txn_ok",
            "signature": "sha256=" + sign(order_no, True, ts),
            "timestamp": ts,
        },
    )
    check(
        "正确签名（带 sha256= 前缀）→ 200",
        code == 200
        and body.get("message") == "ok"
        and body.get("order_no") == order_no,
        f"(code={code}, body={body})",
    )

    # mock 渠道在非 prod 环境免验签（演示链路不能被打断）
    code, body = http(
        "POST",
        f"{BASE_B}/api/webhook/payment",
        {"order_no": "gap_mock_order", "paid": True, "provider": "mock"},
    )
    check(
        "mock 渠道非 prod 免验签 → 200",
        code == 200,
        f"(code={code}, body={body})",
    )


def case_identity_and_licenses(base):
    """缺口 5：/api/users/me、/api/licenses/check、订单列表在 e2e_flow 中完全未覆盖。"""
    print("\n[5] 身份 / 授权 / 订单（e2e_flow 未覆盖的接口）")

    # --- /api/users/me ---
    email = f"gapme_{int(time.time() * 1000)}@e2e-gaps.com"
    code, reg = http(
        "POST",
        f"{base}/api/auth/register",
        {"email": email, "password": USER_PASSWORD, "nickname": "GapMe"},
    )
    me_token = reg.get("token") if code == 200 else None
    check("注册（用于 /api/users/me）", bool(me_token), f"(code={code}, body={reg})")
    if not me_token:
        return

    code, me = http("GET", f"{base}/api/users/me", token=me_token)
    check(
        "GET /api/users/me 返回 200",
        code == 200,
        f"(code={code}, body={me})",
    )
    check(
        "/api/users/me 字段正确（email/nickname/role/id）",
        code == 200
        and me.get("email") == email
        and me.get("nickname") == "GapMe"
        and me.get("role") == "user"
        and bool(me.get("id")),
        f"(body={me})",
    )
    check(
        "未认证访问 /api/users/me 被拒",
        http("GET", f"{base}/api/users/me")[0] == 401,
        "",
    )

    # --- 发布 → 审核 → 购买 → licenses/check 与 download 结论一致 ---
    creator_token, item_id, err = publish_and_approve(base)
    if err or not item_id:
        check("前置：授权用例商品上架", False, str(err))
        return
    check("前置：授权用例商品上架", True, item_id)

    buyer_token, code, body = register(base, "GapLicBuyer")
    check("授权用例买家注册", bool(buyer_token), f"(code={code}, body={body})")
    if not buyer_token:
        return

    # 购买前：owned=false 且 download 403（两者结论一致）
    code, lic = http(
        "GET", f"{base}/api/licenses/check/{item_id}", token=buyer_token
    )
    code_dl = http("GET", f"{base}/api/store/{item_id}/download", token=buyer_token)[0]
    check(
        "未购买时 licenses/check owned=false",
        code == 200 and lic.get("owned") is False,
        f"(code={code}, body={lic})",
    )
    check(
        "未购买时 download 403 且与 licenses/check 一致",
        code_dl == 403 and lic.get("owned") is False,
        f"(download_code={code_dl}, owned={lic.get('owned')})",
    )

    code, buy = http("POST", f"{base}/api/store/{item_id}/purchase", token=buyer_token)
    check("Mock 渠道购买成功", code == 200, f"(code={code}, body={buy})")

    code, lic2 = http(
        "GET", f"{base}/api/licenses/check/{item_id}", token=buyer_token
    )
    code_dl2 = http("GET", f"{base}/api/store/{item_id}/download", token=buyer_token)[0]
    check(
        "购买后 licenses/check owned=true",
        code == 200 and lic2.get("owned") is True,
        f"(code={code}, body={lic2})",
    )
    check(
        "购买后 download 200 且与 licenses/check 一致",
        code_dl2 == 200 and lic2.get("owned") is True,
        f"(download_code={code_dl2}, owned={lic2.get('owned')})",
    )

    # --- 订单：创建 → 列表 → 详情 ---
    code, created = http(
        "POST", f"{base}/api/orders", {"item": "monthly"}, token=buyer_token
    )
    order_id = (created.get("order") or {}).get("id") if code == 200 else None
    check(
        "创建订单成功（Mock 渠道即时 paid）",
        code == 200 and bool(order_id),
        f"(code={code}, body={created})",
    )

    code, orders = http("GET", f"{base}/api/orders", token=buyer_token)
    listed = orders.get("orders", []) if isinstance(orders, dict) else []
    check(
        "订单列表包含刚创建的订单",
        code == 200
        and isinstance(orders.get("count"), int)
        and orders["count"] >= 1
        and any(o.get("id") == order_id for o in listed),
        f"(code={code}, count={orders.get('count')})",
    )

    code, detail = http("GET", f"{base}/api/orders/{order_id}", token=buyer_token)
    check(
        "订单详情可查询且状态为 paid",
        code == 200
        and (detail.get("order") or {}).get("id") == order_id
        and (detail.get("order") or {}).get("status") == "paid",
        f"(code={code}, body={detail})",
    )

    # 越权：他人不能查看该订单
    other_token, _, _ = register(base, "GapOther")
    if other_token:
        check(
            "越权查询他人订单被拒",
            http("GET", f"{base}/api/orders/{order_id}", token=other_token)[0]
            in (403, 404),
            "",
        )


_token_b = None
_item_b = None
_buyer_b = None


def main():
    global _token_b, _item_b, _buyer_b

    print("=" * 60)
    print("服务端缺陷修复 · E2E 缺口覆盖")
    print("=" * 60)

    if not ensure_binary():
        print(f"❌ 无法获得服务端二进制：{EXE}")
        sys.exit(1)

    servers = []
    try:
        print(f"\n[0] 启动服务端实例（{BASE_A} / {BASE_B}）")
        servers.append(Server(PORT_A, label="A"))
        servers.append(
            Server(
                PORT_B,
                extra_env={
                    "PAYMENT_WEBHOOK_SECRET": WEBHOOK_SECRET,
                    "WECHAT_MCH_ID": "e2e_mch_001",
                },
                label="B",
            )
        )
        ok_a = wait_server(BASE_A)
        ok_b = wait_server(BASE_B)
        check("A 实例（无密钥 / Mock 支付）就绪", ok_a, servers[0].log_tail(20))
        check("B 实例（有密钥 / 微信渠道）就绪", ok_b, servers[1].log_tail(20))
        if not (ok_a and ok_b):
            print("\n❌ 服务端未能启动，输出日志尾部：")
            for s in servers:
                print(f"--- {s.label} ---\n{s.log_tail()}")
            return

        case_favorites(BASE_A)
        case_metrics(BASE_A)
        case_identity_and_licenses(BASE_A)

        # 支付占位用例需要 B 实例上的一个已上架商品 + 买家
        _token_b, item_b, err = publish_and_approve(BASE_B)
        _item_b = item_b
        buyer_token, _, _ = register(BASE_B, "GapBuyerWechat")
        _buyer_b = buyer_token
        if err:
            check("前置：B 实例发布并上架商品", False, str(err))
        else:
            check("前置：B 实例发布并上架商品", True, str(item_b))
            case_payment_placeholder()

        case_webhook()

    finally:
        for s in servers:
            s.stop()
        # 汇总
        print("\n" + "=" * 60)
        print(f"E2E 缺口覆盖结果: {PASS} 通过, {FAIL} 失败")
        if FAILED_NAMES:
            print("失败用例: " + ", ".join(FAILED_NAMES))
        print("=" * 60)

    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
