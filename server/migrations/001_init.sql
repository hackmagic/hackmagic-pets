-- hackmagic-pets 数据库初始化
-- PostgreSQL 16

-- 启用必要扩展
CREATE EXTENSION IF NOT EXISTS "pgcrypto";      -- gen_random_uuid
CREATE EXTENSION IF NOT EXISTS "vector";        -- pgvector

-- ==================== 用户域 ====================
CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         VARCHAR(255) NOT NULL,
    password_hash TEXT         NOT NULL,
    nickname      VARCHAR(64)  NOT NULL,
    role          VARCHAR(16)  NOT NULL DEFAULT 'user', -- user/admin
    status        VARCHAR(16)  NOT NULL DEFAULT 'active', -- active/banned
    avatar_key    TEXT,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS user_login_log (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID REFERENCES users(id),
    ip         INET,
    user_agent TEXT,
    success    BOOLEAN,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_oauth (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    provider   VARCHAR(32) NOT NULL, -- wechat/google/apple
    open_id    VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (provider, open_id)
);

-- ==================== 资产/商店域 ====================
CREATE TABLE IF NOT EXISTS assets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(128) NOT NULL,
    asset_type  VARCHAR(16)  NOT NULL, -- model/action/music/skin/pack
    author_id   UUID REFERENCES users(id),
    description TEXT,
    price       NUMERIC(10,2) NOT NULL DEFAULT 0,
    storage_key TEXT         NOT NULL,
    version     INTEGER      NOT NULL DEFAULT 1,
    status      VARCHAR(16)  NOT NULL DEFAULT 'pending', -- pending/approved/rejected/offline
    share_ratio NUMERIC(3,2) NOT NULL DEFAULT 0.70,
    sales       INTEGER      NOT NULL DEFAULT 0,
    revenue     NUMERIC(14,2) NOT NULL DEFAULT 0,
    metadata    JSONB,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assets_type_status ON assets (asset_type, status);

CREATE TABLE IF NOT EXISTS asset_versions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id    UUID REFERENCES assets(id),
    version     INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    changelog   TEXT,
    created_at  TIMESTAMPTZ DEFAULT now(),
    UNIQUE (asset_id, version)
);

CREATE TABLE IF NOT EXISTS asset_contents (
    id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id UUID REFERENCES assets(id),
    kind     VARCHAR(16) NOT NULL, -- model/skin/action/audio/interact
    data     JSONB NOT NULL,
    version  INTEGER NOT NULL DEFAULT 1
);

-- ==================== 授权/订阅/收费域 ====================
CREATE TABLE IF NOT EXISTS licenses (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    asset_id   UUID REFERENCES assets(id),
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ, -- NULL = 永久
    source     VARCHAR(16) NOT NULL, -- vip/monthly/purchase
    UNIQUE (user_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses (user_id);

CREATE TABLE IF NOT EXISTS subscriptions (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    plan       VARCHAR(16) NOT NULL, -- vip/monthly
    status     VARCHAR(16) NOT NULL, -- active/cancelled/expired
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID REFERENCES users(id),
    order_no    VARCHAR(64) NOT NULL UNIQUE,
    item_type   VARCHAR(16) NOT NULL, -- vip/monthly/asset/credits
    item_id     VARCHAR(64),
    amount      NUMERIC(10,2) NOT NULL,
    currency    VARCHAR(8) NOT NULL DEFAULT 'CNY',
    status      VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending/paid/failed/cancelled/refunded
    provider    VARCHAR(32),
    provider_txn VARCHAR(128),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);

CREATE TABLE IF NOT EXISTS settlements (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id   UUID REFERENCES orders(id),
    asset_id   UUID REFERENCES assets(id),
    author_id  UUID REFERENCES users(id),
    amount     NUMERIC(10,2) NOT NULL,
    status     VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending/paid
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at    TIMESTAMPTZ
);

-- ==================== 宠物记忆/云同步域 ====================
CREATE TABLE IF NOT EXISTS pet_profiles (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id) UNIQUE,
    pet_name   VARCHAR(64),
    model_id   UUID REFERENCES assets(id),
    skin_id    UUID REFERENCES assets(id),
    state      JSONB,
    config     JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pet_memories (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID REFERENCES users(id),
    pet_id     UUID REFERENCES pet_profiles(id),
    memory_type VARCHAR(16) NOT NULL, -- fact/emotion/event
    content    TEXT NOT NULL,
    embedding  vector(1536),          -- pgvector
    importance REAL NOT NULL DEFAULT 0.5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON pet_memories (user_id);
CREATE INDEX IF NOT EXISTS idx_memories_embedding ON pet_memories
    USING hnsw (embedding vector_cosine_ops);

-- ==================== 系统/运维域 ====================
CREATE TABLE IF NOT EXISTS audit_logs (
    id         BIGSERIAL PRIMARY KEY,
    admin_id   UUID REFERENCES users(id),
    action     VARCHAR(64) NOT NULL,
    target     VARCHAR(128),
    detail     JSONB,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS async_tasks (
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
CREATE INDEX IF NOT EXISTS idx_tasks_status ON async_tasks (status);

-- ==================== 种子数据 ====================
-- 预置管理员（密码需用应用加密后替换，此处为占位）
INSERT INTO users (email, password_hash, nickname, role)
VALUES ('admin@hackmagic.com', 'REPLACE_WITH_BCRYPT_HASH', '管理员', 'admin')
ON CONFLICT DO NOTHING;
