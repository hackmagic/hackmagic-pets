# AI 宠物 · 环境与部署指南

> 覆盖：环境管理、本地启动、Docker 部署、CI/CD、测试。

---

## 1. 环境管理

三个标准环境，配置全部来自环境变量（12-factor）：

| 环境 | 配置 | 数据库 | 特点 |
|------|------|--------|------|
| **dev** | `server/.env` | 本地 PostgreSQL | 热重载、debug 日志、模拟支付 |
| **uat** | 服务器 `.env.uat` | 独立 UAT PG | 接近生产、支付沙箱、种子数据 |
| **prod** | 云端 Secret 管理 | 生产 PG 集群 | 最小日志、监控、真实支付 |

> 敏感信息（DB 密码 / API Key / JWT 密钥）走 Secret 管理，**不入库、不进 git**。

---

## 2. 本地开发启动

### 2.1 依赖（Docker 一键起基础服务）
```bash
docker compose up -d postgres redis nats minio
```

### 2.2 服务端（Rust）
```bash
cd server
cp .env.example .env     # 按需修改
cargo run                # http://localhost:8080
cargo test               # 单元测试
```

### 2.3 AI 微服务（Python）
```bash
cd ai-service
cp .env.example .env     # 配置 AI_API_KEY（可选）
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8001
python -m pytest tests/  # 测试
```

### 2.4 客户端（Web 预览）
```bash
cd client
npm install
npm run dev              # http://localhost:1420
npm run build            # 生产构建
```

---

## 3. Docker 部署

### 3.1 一键部署全部服务
```bash
docker compose up -d --build
```
- 自动拉起：PostgreSQL（含迁移）、Redis、NATS、MinIO、server、ai-service
- server 自动执行 `server/migrations/*.sql`（挂载到 initdb）

### 3.2 指定生产配置
```bash
export AI_BASE_URL=https://api.openai.com/v1
export AI_API_KEY=sk-xxx
export JWT_SECRET=your-secret
docker compose up -d server ai-service
```

### 3.3 验证
```bash
curl http://localhost:8080/api/health   # server
curl http://localhost:8001/ai/health    # ai-service
```

---

## 4. CI/CD

### CI（`.github/workflows/ci.yml`）
每次 push/PR 自动执行：
- **server**：`cargo check` + `cargo test` + `cargo clippy -D warnings`
- **client**：`tsc --noEmit` + `npm run build`
- **ai-service**：语法检查 + 导入测试

### CD（`.github/workflows/deploy.yml`）
打 tag `v*` 触发：
1. 构建并推送 server / ai-service 镜像到 GHCR
2. 部署到 **uat**（SSH）
3. 部署到 **prod**（需人工审批，蓝绿/滚动）

---

## 5. 生产接入清单

| 项 | 状态 |
|----|------|
| PostgreSQL + 表结构 + 迁移 | ✅ 已接入（`migrations/001_init.sql` + `db.rs`） |
| Redis 缓存/会话 | ✅ 已接入（`cache.rs`，可配置+降级） |
| NATS 异步任务 | ✅ 已接入（`messaging.rs`，可配置+降级） |
| 对象存储（S3）+ CDN | ✅ 已接入（`storage.rs`，可配置+降级） |
| 真实支付渠道 | ✅ 已接入（`payment.rs`：微信/支付宝/Stripe，配置即启用） |
| 监控（Prometheus） | ✅ 已接入（`monitor.rs`：`/metrics` 端点） |
| 日志采集（Loki/ELK） | 规划中（结构化日志已就绪） |

---

## 6. 数据库连接降级策略

- 配置 `DATABASE_URL` 且 PG 可达 → 使用 PostgreSQL
- 未配置 / 连接失败 → **自动降级为内存模式**（演示/开发仍可运行）
- 生产环境应始终配置 DB，降级模式仅限 dev

---

*配合 `production-design.md` 使用。*
