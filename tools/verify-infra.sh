#!/usr/bin/env bash
# 真基础设施验证：PG / Redis / NATS / MinIO(S3)
#
# 用法（项目根目录）：
#   bash tools/verify-infra.sh
#
# 会启动 compose 里的四个基础服务、创建测试 bucket，然后运行
# server/src/infra_smoke.rs 里的 #[ignore] 集成测试。
# 这些测试连的是真服务，不走任何内存降级路径。
set -euo pipefail

cd "$(dirname "$0")/.."

if ! docker info >/dev/null 2>&1; then
  echo "ERROR: Docker daemon 未运行。请启动 Docker Desktop 后重试。" >&2
  exit 2
fi

echo "==> 启动基础服务"
docker compose up -d postgres redis nats minio

wait_for() {
  local name="$1"; shift
  echo -n "==> 等待 $name "
  for _ in $(seq 1 40); do
    if "$@" >/dev/null 2>&1; then
      echo " OK"
      return 0
    fi
    echo -n "."
    sleep 2
  done
  echo " 超时" >&2
  return 1
}

wait_for postgres docker compose exec -T postgres pg_isready -U pets -d hackmagic_pets
wait_for redis    docker compose exec -T redis redis-cli ping
wait_for nats     curl -fsS http://localhost:8222/healthz
wait_for minio    curl -fsS http://localhost:9000/minio/health/live

echo "==> 创建 MinIO bucket（如不存在）"
NETWORK=$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{println $k}}{{end}}' pets-minio | head -1)
docker run --rm --network "$NETWORK" --entrypoint sh minio/mc -c \
  'mc alias set local http://minio:9000 minioadmin minioadmin && mc mb --ignore-existing local/hackmagic-pets'

echo "==> 运行真库集成测试"
DATABASE_URL="${DATABASE_URL:-postgres://pets:pets@localhost:5432/hackmagic_pets}" \
REDIS_URL="${REDIS_URL:-redis://localhost:6379}" \
NATS_URL="${NATS_URL:-nats://localhost:4222}" \
S3_ENDPOINT="${S3_ENDPOINT:-http://localhost:9000}" \
S3_BUCKET="${S3_BUCKET:-hackmagic-pets}" \
S3_ACCESS_KEY="${S3_ACCESS_KEY:-minioadmin}" \
S3_SECRET_KEY="${S3_SECRET_KEY:-minioadmin}" \
  cargo test --manifest-path server/Cargo.toml --bin hackmagic-pets-server -- --ignored --nocapture

echo "==> 基础设施验证通过"
