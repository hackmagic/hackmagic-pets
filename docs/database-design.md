# AI 宠物 · 数据库设计文档

> 版本：v1.0 · 基于 PostgreSQL 16 + pgvector
> 迁移文件：`server/migrations/001_init.sql`
> 当前状态：迁移就绪，本地默认内存（需连接 PG 生效）

---

## 1. 设计原则

| 原则 | 说明 |
|------|------|
| **UUID 主键** | 全局唯一，避免自增泄露数量 |
| **JSONB 半结构化** | 资产包、配置、状态等用 JSONB，灵活 |
| **pgvector** | 宠物记忆向量检索（HNSW 索引） |
| **软状态字段** | 每张表含 status/created_at/updated_at |
| **唯一约束** | email、order_no、license(user+asset) 防重复 |

---

## 2. 表结构总览

| 域 | 表 |
|----|-----|
| 用户 | `users`、`user_login_log`、`user_oauth` |
| 资产/商店 | `assets`、`asset_versions`、`asset_contents` |
| 授权/收费 | `licenses`、`subscriptions`、`orders`、`settlements` |
| 宠物记忆 | `pet_profiles`、`pet_memories` |
| 系统/运维 | `audit_logs`、`async_tasks` |

---

## 3. 表详解

### 3.1 users（用户）
```sql
id            UUID PK            # 用户 ID
email         VARCHAR(255) UNIQUE # 邮箱（唯一）
password_hash TEXT               # argon2 哈希
nickname      VARCHAR(64)        # 昵称
role          VARCHAR(16)        # user / admin
status        VARCHAR(16)        # active / banned
avatar_key    TEXT               # 头像对象存储路径
created_at    TIMESTAMPTZ
updated_at    TIMESTAMPTZ
```
**索引**：`uq_users_email`（LOWER(email) 唯一）

### 3.2 user_oauth（第三方登录）
```sql
id, user_id FK, provider(wechat/google/apple), open_id
UNIQUE(provider, open_id)
```

### 3.3 assets（资产/商店商品）
```sql
id            UUID PK
name          VARCHAR(128)
asset_type    VARCHAR(16)   # model/action/music/skin/pack
author_id     UUID FK        # 创作者
price         NUMERIC(10,2)
storage_key   TEXT           # 对象存储路径
version       INT
status        VARCHAR(16)   # pending/approved/rejected/offline
share_ratio   NUMERIC(3,2)  # 创作者分成比例
sales         INT
revenue       NUMERIC(14,2) # 累计分成
metadata      JSONB         # 标签/封面
created_at / updated_at
```
**索引**：`idx_assets_type_status`

### 3.4 asset_versions / asset_contents
- `asset_versions`：版本记录（`UNIQUE(asset_id, version)`）
- `asset_contents`：manifest 拆解明细（kind: model/skin/action/audio/interact）

### 3.5 licenses（授权）
```sql
id, user_id FK, asset_id FK, granted_at, expires_at(NULL=永久), source(vip/monthly/purchase)
UNIQUE(user_id, asset_id)
```
**索引**：`idx_licenses_user`

### 3.6 subscriptions（订阅）
```sql
id, user_id FK, plan(vip/monthly), status(active/cancelled/expired),
started_at, expires_at
```

### 3.7 orders（订单）
```sql
id            UUID PK
user_id       UUID FK
order_no      VARCHAR(64) UNIQUE  # 幂等键
item_type     VARCHAR(16)  # vip/monthly/asset/credits
item_id       VARCHAR(64)
amount        NUMERIC(10,2)
currency      VARCHAR(8)  # CNY
status        VARCHAR(16)  # pending/paid/failed/cancelled/refunded
provider      VARCHAR(32)  # wechat/alipay/stripe
provider_txn  VARCHAR(128)
created_at / paid_at
```
**索引**：`idx_orders_user`、`idx_orders_status`

### 3.8 settlements（分成结算）
```sql
id, order_id FK, asset_id FK, author_id FK,
amount NUMERIC, status(pending/paid), created_at, paid_at
```

### 3.9 pet_profiles（宠物云档案）
```sql
id, user_id FK UNIQUE,
pet_name, model_id FK, skin_id FK,
state JSONB,      # 情绪/行为/成长
config JSONB,     # 命令/行为配置
updated_at
```

### 3.10 pet_memories（宠物长期记忆，pgvector）
```sql
id, user_id FK, pet_id FK,
memory_type VARCHAR(16)  # fact/emotion/event
content    TEXT
embedding  vector(1536)  # 向量
importance REAL
created_at
```
**索引**：
- `idx_memories_user`
- `idx_memories_embedding`（HNSW 余弦）

### 3.11 audit_logs（审计）
```sql
id BIGSERIAL, admin_id FK, action, target, detail JSONB, created_at
```

### 3.12 async_tasks（异步任务）
```sql
id UUID PK, kind(ai_generate/import/export), payload JSONB,
status(pending/running/success/failed), retry_count, result JSONB, error TEXT,
created_at, updated_at
```
**索引**：`idx_tasks_status`

---

## 4. 关键设计说明

### 4.1 订单幂等
`order_no` 唯一约束 + 幂等键，防止重复支付/重复授权。

### 4.2 授权与订单一致性
支付成功 → 同一事务内：更新订单 + 创建授权 + 记录分成。

### 4.3 宠物记忆向量检索
`embedding vector(1536)` + HNSW 索引，用于：
- 宠物"记得你"（长期记忆）
- 相似素材推荐

### 4.4 内存降级
未连接 PG 时，服务端用进程内 HashMap 模拟，接口行为一致（演示/开发）。

---

## 5. 常用查询示例

```sql
-- 商店已上架资产
SELECT * FROM assets WHERE status = 'approved' ORDER BY created_at DESC;

-- 用户拥有的授权
SELECT a.* FROM licenses l JOIN assets a ON l.asset_id = a.id
WHERE l.user_id = :uid AND (l.expires_at IS NULL OR l.expires_at > now());

-- 用户活跃度（登录数）
SELECT user_id, COUNT(*) FROM user_login_log
WHERE created_at > now() - interval '7 days' GROUP BY user_id;

-- 宠物最近记忆（按重要性）
SELECT * FROM pet_memories WHERE user_id = :uid
ORDER BY importance DESC, created_at DESC LIMIT 20;

-- 向量检索相似记忆
SELECT content, 1 - (embedding <=> :query_vec) AS similarity
FROM pet_memories ORDER BY embedding <=> :query_vec LIMIT 5;

-- 作者分成待结算
SELECT author_id, SUM(amount) FROM settlements
WHERE status = 'pending' GROUP BY author_id;
```

---

## 6. 迁移管理

```bash
# 首次初始化（docker-compose 自动挂载）
docker compose up -d postgres

# 手动执行
psql -U pets -d hackmagic_pets -f server/migrations/001_init.sql
```

生产环境建议用 sqlx migrate（`sqlx migrate run`）管理版本化迁移。

---

*本文档与 `server/migrations/001_init.sql` 一致。*
