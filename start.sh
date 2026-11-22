#!/usr/bin/env bash
# ============================================================
# hackmagic-pets 本地一键启动脚本 (Linux/macOS)
# 功能：环境检查 / 端口冲突检测(自动换端口) / 编译检查 / 启动前后端
#
# 用法：
#   ./start.sh            # 完整启动
#   ./start.sh --check    # 只做检查
#   ./start.sh --skip-init
# ============================================================

set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"

# 默认端口
PORT_BACKEND=8080
PORT_FRONTEND=1420
PORT_AI=8001

CHECK=false
SKIP_INIT=false
NO_FRONTEND=false
NO_BACKEND=false
NO_AI=false

for arg in "$@"; do
  case "$arg" in
    --check) CHECK=true ;;
    --skip-init) SKIP_INIT=true ;;
    --no-frontend) NO_FRONTEND=true ;;
    --no-backend) NO_BACKEND=true ;;
    --no-ai) NO_AI=true ;;
  esac
done

step() { echo -e "\n==> $1"; }
ok() { echo -e "  [OK] $1"; }
warn() { echo -e "  [WARN] $1"; }
err() { echo -e "  [ERROR] $1"; }

# 端口检测：被占用则自动+1（兼容 ss / lsof / netstat）
port_in_use() {
  local port=$1
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -q ":$port "
  elif command -v lsof >/dev/null 2>&1; then
    lsof -i :$port -sTCP:LISTEN >/dev/null 2>&1
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | grep -q ":$port "
  fi
}

get_free_port() {
  local prefer=$1 service=$2 port=$1
  while port_in_use "$port"; do
    port=$((port + 1))
  done
  if [ "$port" != "$prefer" ]; then
    warn "$service 默认端口 $prefer 被占用，自动切换到 $port"
  fi
  echo "$port"
}

# 1. 环境检查
step "检查开发环境"
ENV_OK=true
command -v cargo >/dev/null 2>&1 && ok "Rust $(cargo --version 2>/dev/null | awk '{print $2}')" || { err "Rust 未安装"; ENV_OK=false; }
command -v node >/dev/null 2>&1 && ok "Node $(node --version 2>/dev/null)" || { err "Node 未安装"; ENV_OK=false; }
command -v python3 >/dev/null 2>&1 && ok "Python $(python3 --version 2>/dev/null)" || { err "Python 未安装"; ENV_OK=false; }
[ "$ENV_OK" = false ] && { err "请先安装依赖"; exit 1; }

# 1.1 生产凭据就绪检查（只警告，不阻塞开发）
#
# 服务端已不再提供默认管理员口令：未显式配置 ADMIN_PASSWORD 时不会创建管理员账号，
# 客户端的管理后台将无法登录。这不是故障，但必须让使用者知道。
if [ -z "${ADMIN_PASSWORD:-}" ]; then
  warn "ADMIN_PASSWORD 未配置：不会创建管理员账号，管理后台将无法登录"
fi
if [ -z "${JWT_SECRET:-}" ]; then
  warn "JWT_SECRET 未配置：使用开发默认值，生产环境必须替换"
fi
if [ -z "${PAYMENT_WEBHOOK_SECRET:-}" ]; then
  warn "PAYMENT_WEBHOOK_SECRET 未配置：支付回调将被拒绝（503），这是预期的安全默认"
fi
if [ -z "${AI_API_KEY:-}" ]; then
  warn "AI_API_KEY 未配置：线上 AI 能力将回退到本地/模拟生成（/ai/health 会报 degraded）"
fi
if [ -z "${STRIPE_SECRET_KEY:-}" ] && [ -z "${ALIPAY_APP_ID:-}" ] && [ -z "${WECHAT_MCH_ID:-}" ]; then
  warn "未检测到真实支付渠道：支付走 mock，仅适合本地演示"
fi

# 2. 端口检测
step "端口冲突检测（自动更换）"
PORT_BACKEND=$(get_free_port $PORT_BACKEND "后端")
PORT_FRONTEND=$(get_free_port $PORT_FRONTEND "前端")
PORT_AI=$(get_free_port $PORT_AI "AI服务")
ok "端口: 后端=$PORT_BACKEND 前端=$PORT_FRONTEND AI=$PORT_AI"

# 3. 初始化
if [ "$SKIP_INIT" = false ]; then
  step "初始化依赖"
  echo "  前端 npm install..."
  (cd "$ROOT/client" && npm install >/dev/null 2>&1 || warn "前端依赖安装有警告")
  echo "  AI 服务 pip install..."
  (cd "$ROOT/ai-service" && python3 -m pip install -r requirements.txt >/dev/null 2>&1 || warn "AI 依赖安装失败，将降级运行")
  ok "依赖安装完成"
fi

# 4. 编译检查
step "编译检查"
BUILD_OK=true
echo "  后端 cargo check..."
(cd "$ROOT/server" && cargo check >/dev/null 2>&1) && ok "后端编译通过" || { err "后端编译失败"; BUILD_OK=false; }
echo "  前端 tsc..."
(cd "$ROOT/client" && npx tsc --noEmit >/dev/null 2>&1) && ok "前端类型通过" || { err "前端类型失败"; BUILD_OK=false; }
echo "  AI 服务语法..."
(cd "$ROOT/ai-service" && python3 -m py_compile app/main.py app/studio.py >/dev/null 2>&1) && ok "AI 语法通过" || { err "AI 语法失败"; BUILD_OK=false; }

if [ "$CHECK" = true ]; then
  step "检查完成"
  echo -e "  环境: OK | 端口: 后端=$PORT_BACKEND 前端=$PORT_FRONTEND AI=$PORT_AI | 编译: $([ $BUILD_OK = true ] && echo 通过 || echo 失败)"
  [ "$BUILD_OK" = true ] || exit 1
  exit 0
fi

# 5. 启动服务
step "启动服务"
[ "$NO_BACKEND" = false ] && {
  echo "  启动后端 @ $PORT_BACKEND ..."
  (cd "$ROOT/server" && APP_PORT=$PORT_BACKEND cargo run &) 
  sleep 8
  port_in_use "$PORT_BACKEND" && ok "后端 http://localhost:$PORT_BACKEND" || warn "后端启动中（首次编译需等待）"
}

[ "$NO_AI" = false ] && {
  echo "  启动 AI 服务 @ $PORT_AI ..."
  (cd "$ROOT/ai-service" && python3 -m uvicorn app.main:app --host 0.0.0.0 --port $PORT_AI &)
  sleep 4
  port_in_use "$PORT_AI" && ok "AI 服务 http://localhost:$PORT_AI" || warn "AI 服务启动中"
}

[ "$NO_FRONTEND" = false ] && {
  echo "  启动前端 @ $PORT_FRONTEND ..."
  (cd "$ROOT/client" && npm run dev &)
  sleep 5
  port_in_use "$PORT_FRONTEND" && ok "前端 http://localhost:$PORT_FRONTEND" || warn "前端启动中"
}

step "一键启动完成"
echo ""
echo "  🌐 前端 (Web):   http://localhost:$PORT_FRONTEND"
echo "  🔌 后端 (API):   http://localhost:$PORT_BACKEND"
echo "  🤖 AI 服务:      http://localhost:$PORT_AI"
echo ""
echo "  Ctrl+C 停止"
