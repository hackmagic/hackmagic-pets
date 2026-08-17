# AI 宠物 · 生产级工程化设计

> 版本：v1.0
> 目标：把当前内存单机演示升级为可上线的生产架构，覆盖
> 数据库、表设计、存储、缓存、并发、环境、测试、部署。

---

## 1. 总体架构

```
                      ┌─────────────┐
       用户 ─────────▶│   客户端     │  Tauri + React + Three.js
                      └──────┬──────┘
                             │ HTTPS / WSS
        ┌────────────────────┼────────────────────┐
        ▼                    ▼                    ▼
┌──────────────┐   ┌──────────────┐   ┌──────────────────┐
│  API 网关     │   │ WebSocket     │   │  CDN/对象存储      │
│ (Rust Axum)  │   │ (实时推送)     │   │  (模型/皮肤/音频)   │
└──────┬───────┘   └──────────────┘   └──────────────────┘
       │
       ├──────────────┬──────────────┬──────────────────┐
       ▼              ▼              ▼                  ▼
┌────────────┐ ┌────────────┐ ┌────────────┐ ┌──────────────────┐
│ PostgreSQL │ │  Redis      │ │ 消息队列    │ │ Python AI 微服务   │
│ 主库        │ │ 缓存/会话   │ │ (NATS)     │ │ (FastAPI, GPU)    │
└────────────┘ └────────────┘ └────────────┘ └──────────────────┘
       │              │
       ▼              ▼
┌────────────┐  ┌───────────┐
│ 只读副本    │  │ 向量库      │
│ (读写分离)  │  │ pgvector   │
└────────────┘  └───────────┘
```

---

## 2. 数据库选型

| 用途 | 选型 | 理由 |
|------|------|------|
| **主数据库** | PostgreSQL 16 | 事务、JSONB、成熟可靠 |
| **向量检索** | pgvector 扩展 | 宠物长期记忆/相似素材检索，避免引入独立向量库 |
| **缓存/会话** | Redis 7 | 会话、热点缓存、限流、排行榜 |
| **消息队列** | NATS 2 | 轻量高性能，AI 任务异步化 |
| **对象存储** | 兼容 S3（COS/OSS/MinIO） | 模型/皮肤/音频/视频等大文件 |
| **全文搜索** | PostgreSQL FTS / 对象存储索引 | 本地文件语义搜索可复用 |

**为什么 PostgreSQL 而非 MySQL**：
- JSONB 适合资产包 `pack_data`、配置这类半结构化数据
- pgvector 支持向量检索，宠物记忆/相似推荐不依赖额外组件
- 原生数组、递归 CTE，适合关系型 + 半结构混合场景

---

## 3. 表结构设计

### 3.1 用户域

```sql
-- 用户表
CREATE TABLE users (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email        VARCHAR(255) NOT NULL,
    password_hash TEXT        NOT NULL,
    nickname     VARCHAR(64)  NOT NULL,
    role         VARCHAR(16)  NOT NULL DEFAULT 'user', -- user/admin
    status       VARCHAR(16)  NOT NULL DEFAULT 'active', -- active/banned
    avatar_key   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_users_email ON users (LOWER(email));

-- 账号安全事件
CREATE TABLE user_login_log (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID REFERENCES users(id),
    ip         INET,
    user_agent TEXT,
    success    BOOLEAN,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- 第三方登录绑定
CREATE TABLE user_oauth (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    provider   VARCHAR(32) NOT NULL, -- wechat/google/apple
    open_id    VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (provider, open_id)
);
```

### 3.2 资产/商店域

```sql
-- 资产包（商店商品）
CREATE TABLE assets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(128) NOT NULL,
    asset_type  VARCHAR(16)  NOT NULL, -- model/action/music/skin/pack
    author_id   UUID REFERENCES users(id),
    description TEXT,
    price       NUMERIC(10,2) NOT NULL DEFAULT 0,
    storage_key TEXT         NOT NULL, -- 对象存储路径
    version     INTEGER      NOT NULL DEFAULT 1,
    status      VARCHAR(16)  NOT NULL DEFAULT 'pending', -- pending/approved/rejected/offline
    -- 创作者分成
    share_ratio NUMERIC(3,2) NOT NULL DEFAULT 0.70,
    sales       INTEGER      NOT NULL DEFAULT 0,
    revenue     NUMERIC(14,2) NOT NULL DEFAULT 0,
    metadata    JSONB,       -- 标签、封面、描述等
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_assets_type_status ON assets (asset_type, status);

-- 资产包版本记录
CREATE TABLE asset_versions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id    UUID REFERENCES assets(id),
    version     INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    changelog   TEXT,
    created_at  TIMESTAMPTZ DEFAULT now(),
    UNIQUE (asset_id, version)
);

-- 资产内容明细（manifest 拆解，便于客户端热加载）
CREATE TABLE asset_contents (
    id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id UUID REFERENCES assets(id),
    kind     VARCHAR(16) NOT NULL, -- model/skin/action/audio/interact
    data     JSONB NOT NULL,
    version  INTEGER NOT NULL DEFAULT 1
);
```

### 3.3 授权/订阅/收费域

```sql
-- 授权记录（谁拥有什么）
CREATE TABLE licenses (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    asset_id   UUID REFERENCES assets(id),
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ, -- NULL = 永久
    source     VARCHAR(16) NOT NULL, -- vip/monthly/purchase
    UNIQUE (user_id, asset_id)
);
CREATE INDEX idx_licenses_user ON licenses (user_id);

-- 订阅计划
CREATE TABLE subscriptions (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    plan       VARCHAR(16) NOT NULL, -- vip/monthly
    status     VARCHAR(16) NOT NULL, -- active/cancelled/expired
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

-- 订单
CREATE TABLE orders (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID REFERENCES users(id),
    order_no    VARCHAR(64) NOT NULL UNIQUE,
    item_type   VARCHAR(16) NOT NULL, -- vip/monthly/asset/credits
    item_id     VARCHAR(64),
    amount      NUMERIC(10,2) NOT NULL,
    currency    VARCHAR(8) NOT NULL DEFAULT 'CNY',
    status      VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending/paid/failed/cancelled/refunded
    provider    VARCHAR(32), -- 支付渠道 wechat/alipay/stripe
    provider_txn VARCHAR(128),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at     TIMESTAMPTZ
);
CREATE INDEX idx_orders_user ON orders (user_id);
CREATE INDEX idx_orders_status ON orders (status);

-- 分成结算流水
CREATE TABLE settlements (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id   UUID REFERENCES orders(id),
    asset_id   UUID REFERENCES assets(id),
    author_id  UUID REFERENCES users(id),
    amount     NUMERIC(10,2) NOT NULL,
    status     VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending/paid
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at    TIMESTAMPTZ
);
```

### 3.4 宠物记忆/云同步域

```sql
-- 宠物云同步（跨设备保持一致）
CREATE TABLE pet_profiles (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id) UNIQUE,
    pet_name   VARCHAR(64),
    model_id   UUID REFERENCES assets(id),
    skin_id    UUID REFERENCES assets(id),
    state      JSONB,       -- 行为/情绪/亲密度
    config     JSONB,       -- 命令/行为配置
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 宠物长期记忆（向量检索）
CREATE TABLE pet_memories (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    pet_id     UUID REFERENCES pet_profiles(id),
    memory_type VARCHAR(16) NOT NULL, -- fact/emotion/event
    content    TEXT NOT NULL,
    embedding  vector(1536), -- pgvector
    importance REAL NOT NULL DEFAULT 0.5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_memories_user ON pet_memories (user_id);
CREATE INDEX idx_memories_embedding ON pet_memories
    USING hnsw (embedding vector_cosine_ops);
```

### 3.5 系统/运维域

```sql
-- 管理员操作审计
CREATE TABLE audit_logs (
    id         BIGSERIAL PRIMARY KEY,
    admin_id   UUID REFERENCES users(id),
    action     VARCHAR(64) NOT NULL,
    target     VARCHAR(128),
    detail     JSONB,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- 任务队列（AI 生成任务等异步任务）
CREATE TABLE async_tasks (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind       VARCHAR(32) NOT NULL, -- ai_generate/import/export
    payload    JSONB,
    status     VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending/running/success/failed
    retry_count INTEGER NOT NULL DEFAULT 0,
    result     JSONB,
    error      TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_tasks_status ON async_tasks (status);
```

---

## 4. 存储设计

### 4.1 对象存储（S3 兼容）
| 目录 | 内容 | 访问 |
|------|------|------|
| `/models/` | 3D 模型 (.glb) | 公开读，签名上传 |
| `/skins/` | 皮肤贴图 | 公开读 |
| `/actions/` | 动作包 | 授权读 |
| `/audio/` | 音乐/音效 | 授权读 |
| `/packs/` | 完整资产包 | 授权读 |

- 上传：预签名 URL 直传对象存储，绕开应用服务器
- 下载：CDN 缓存 + 签名 URL
- 大文件分片、断点续传

### 4.2 缓存（Redis）
| Key | 用途 | TTL |
|-----|------|-----|
| `session:{token}` | 登录会话 | 7 天 |
| `store:list:{type}` | 商店列表缓存 | 60s |
| `rate:{ip}` | 接口限流计数 | 1s |
| `verify:email:{email}` | 邮件验证码 | 5min |
| `task:{id}` | 任务状态 | 与任务一致 |
| `pet:sync:{user}` | 宠物云同步缓存 | 5min |

### 4.3 消息队列（NATS）
- `ai.generate` — AI 素材生成任务（异步）
- `notify.pet` — 宠物主动行为推送
- `order.paid` — 支付成功事件（触发发授权/分成）
- `store.sync` — 商店缓存失效通知

---

## 5. 并发与分布式设计

### 5.1 并发控制
| 场景 | 方案 |
|------|------|
| 订单幂等 | `order_no` 唯一约束 + 幂等键 |
| 授权发放 | 事务：订单+授权+分成在同一事务 |
| 库存/销量 | Redis INCR 计数 + 定期落库 |
| 防止超卖 | 乐观锁 / 分布式锁（Redlock） |
| 宠物云同步冲突 | 版本号 + 最后写入优先 + 冲突合并 |

### 5.2 分布式要点
- **无状态服务**：Rust 服务多副本水平扩展，状态放 Redis/PG
- **读写分离**：主库写 + 只读副本读（列表/详情查询）
- **连接池**：sqlx 连接池，按环境调整
- **限流**：网关层 IP/用户双维度令牌桶
- **熔断**：AI 服务不可用时降级（已有 Provider 抽象）

### 5.3 AI 任务异步化
```
请求 ─▶ 创建 async_task(pending) ─▶ 入队 NATS
       ─▶ 返回 task_id（立即响应）
Worker 消费 ─▶ 调用线上模型 ─▶ 更新任务状态 + 结果
客户端 ─▶ 轮询/推送 任务进度
```

---

## 6. 环境管理（dev / uat / prod）

| 环境 | 配置源 | 数据库 | 特性 |
|------|--------|--------|------|
| **dev** | 本地 `.env.dev` | 本地 PG | 热重载、debug 日志、模拟支付 |
| **uat** | 测试服务器 `.env.uat` | 独立 UAT PG | 接近生产、真实支付沙箱、种子数据 |
| **prod** | 云端 Secret 管理 | 生产 PG 集群 | 最小日志、监控告警、真实支付 |

### 配置管理
- 12-factor：配置全部来自环境变量
- `.env.{env}` + 部署时注入真实 Secret
- 敏感信息（DB 密码/API Key）走 Secret 管理（Vault/云厂商 SecretManager），不入库不入 git

### 配置示例（`server/.env.example`）
```
APP_ENV=dev
DATABASE_URL=postgres://user:pass@localhost:5432/pets
REDIS_URL=redis://localhost:6379
NATS_URL=nats://localhost:4222
JWT_SECRET=xxx
S3_ENDPOINT=http://localhost:9000
S3_BUCKET=hackmagic-pets
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=xxx
```

---

## 7. 测试策略

### 测试金字塔
```
        ┌───────────┐
        │   E2E 少   │  Playwright（客户端）契约测试（API）
        ├───────────┤
        │  集成 中   │  DB 测试（sqlx testcontainers）、AI 降级测试
        ├───────────┤
        │  单元 多   │  Rust #[test]、Python pytest
        └───────────┘
```

### 分层测试
| 层 | 工具 | 覆盖 |
|----|------|------|
| 单元 | Rust `#[test]` / Python `pytest` | 业务逻辑、校验器、命令系统 |
| 集成 | `sqlx` testcontainers / FastAPI TestClient | DB 访问、接口、AI 降级 |
| 契约 | Rust `tower` tests / 快照 | API 契约稳定 |
| E2E | Playwright | 客户端核心流程（生成/购买/下载） |
| 性能 | k6 / wrk | 接口压测、并发下订单正确性 |

### 关键测试用例
- 订单幂等：重复下单只成功一次
- 并发购买：多用户同时买同一资产，销量正确
- 授权：未购买不可下载，VIP 全解锁
- AI 降级：无 Key 时 Studio 仍可用
- 分成结算：金额与比例正确

---

## 8. 部署设计

### 8.1 部署拓扑（Kubernetes）
```
                    ┌─────────── Ingress ───────────┐
                    ▼                               ▼
            ┌──────────────┐                ┌──────────────┐
            │ API 服务(POD)│  ×N            │ AI 服务(POD) │ ×M(GPU)
            │ Rust Axum    │                │ FastAPI      │
            └──────┬───────┘                └──────┬───────┘
                   ▼                               ▼
            ┌──────────────┐                ┌──────────────┐
            │ PostgreSQL   │  StatefulSet    │ Redis / NATS │
            │ 主 + 只读副本 │                └──────────────┘
            └──────────────┘
            + 对象存储 + CDN + 监控(Prometheus/Grafana)
```

### 8.2 基础设施
- **容器**：Dockerfile（server / ai-service / client）
- **编排**：Kubernetes / Docker Compose（小规模）
- **CI/CD**：GitHub Actions 或 腾讯云 CODING
- **日志**：结构化 JSON 日志 + Loki/ELK
- **监控**：Prometheus + Grafana（指标）/ Sentry（错误）
- **健康检查**：`/api/health` + 就绪探针

### 8.3 发布流程
```
commit ─▶ CI(构建+单测) ─▶ 镜像打包 ─▶ 推镜像仓库
        ─▶ CD 部署到 uat ─▶ 集成测试 ─▶ 审批
        ─▶ 部署 prod（蓝绿/滚动）─▶ 健康检查 ─▶ 完成
```

---

## 9. 落地优先级

| 阶段 | 内容 | 状态 |
|------|------|------|
| **D1** | PostgreSQL 接入 + sqlx + 迁移脚本，替换内存存储 | ✅ 表结构 + 迁移 + db 层 |
| **D2** | Redis 缓存/会话 + NATS 异步任务 | ✅ 已接入（可配置 + 降级） |
| **D3** | 对象存储 + CDN（模型/皮肤/音频上传下载） | ✅ 已接入（S3 + 本地降级） |
| **D4** | 环境配置 + Docker + CI/CD + 测试基建 | ✅ 已落地 |
| **D5** | 监控告警 + 读写分离 + 高可用 | ✅ 监控已接入（Prometheus） |

## 10. 已落地工程文件

| 文件 | 说明 |
|------|------|
| `server/migrations/001_init.sql` | 完整表结构 + 索引 + 种子数据 |
| `server/src/config.rs` | 12-factor 配置（.env + 环境变量） |
| `server/src/db.rs` | PostgreSQL 连接池（失败降级内存） |
| `server/src/cache.rs` | Redis 缓存/会话（失败降级内存缓存） |
| `server/src/messaging.rs` | NATS 异步任务（失败降级内存队列） |
| `server/src/storage.rs` | S3 对象存储（本地端点降级本地文件） |
| `server/src/payment.rs` | 支付渠道（微信/支付宝/Stripe/模拟） |
| `server/src/monitor.rs` | Prometheus 指标 + JSON 指标端点 |
| `server/.env.example` | 环境变量模板（含支付渠道） |
| `ai-service/.env.example` | AI 线上模型配置模板 |
| `client/.env.example` | 客户端环境配置模板 |
| `server/Dockerfile` | Rust 服务镜像（多阶段） |
| `ai-service/Dockerfile` | Python 服务镜像 |
| `docker-compose.yml` | PG + Redis + NATS + MinIO + 两服务 |
| `.github/workflows/ci.yml` | CI：三端编译/测试/lint |
| `.github/workflows/deploy.yml` | CD：镜像推送 + uat/prod 部署 |
| `server/src/jwt.rs` | 单元测试（3 用例） |
| `ai-service/tests/test_studio.py` | 集成测试（5 用例） |

## 11. 生产组件接入与降级策略

| 组件 | 真实实现 | 降级实现 | 触发条件 |
|------|----------|----------|----------|
| 数据库 | PostgreSQL（sqlx） | 进程内内存 | 连接失败 |
| 缓存 | Redis | 进程内内存缓存 | 连接失败 |
| 消息队列 | NATS | 进程内 tokio 通道 | 连接失败 |
| 对象存储 | S3（SigV4） | 本地 `./data/objects` | 本地端点/未配置 |
| 支付 | 微信/支付宝/Stripe | 模拟支付（立即成功） | 未配置渠道 |
| 监控 | Prometheus `/metrics` | 内置 JSON 指标 | 始终启用 |

> 所有组件采用**可配置 + 优雅降级**：生产配置真实基础设施，开发/演示自动降级，保证任何环境都能运行。

## 10. 已落地工程文件

| 文件 | 说明 |
|------|------|
| `server/migrations/001_init.sql` | 完整表结构 + 索引 + 种子数据 |
| `server/src/config.rs` | 12-factor 配置（.env + 环境变量） |
| `server/src/db.rs` | PostgreSQL 连接池（失败降级内存） |
| `server/.env.example` | 环境变量模板 |
| `ai-service/.env.example` | AI 线上模型配置模板 |
| `client/.env.example` | 客户端环境配置模板 |
| `server/Dockerfile` | Rust 服务镜像（多阶段） |
| `ai-service/Dockerfile` | Python 服务镜像 |
| `docker-compose.yml` | PG + Redis + NATS + MinIO + 两服务 |
| `.github/workflows/ci.yml` | CI：三端编译/测试/lint |
| `.github/workflows/deploy.yml` | CD：镜像推送 + uat/prod 部署 |
| `server/src/jwt.rs` | 单元测试（3 用例） |
| `ai-service/tests/test_studio.py` | 集成测试（5 用例） |

---

*本文档为生产级工程化设计，配合 `tech-architecture.md` 落地。*
