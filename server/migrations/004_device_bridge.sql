-- 跨端 / 硬件桥接：移动 App 与桌面摆件共享同一份 L0 灵魂状态
CREATE TABLE IF NOT EXISTS assistant_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'paired',
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS assistant_device_state (
  device_id TEXT PRIMARY KEY REFERENCES assistant_devices(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assistant_device_commands (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES assistant_devices(id) ON DELETE CASCADE,
  command_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  acked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_user ON assistant_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_device_commands_pending ON assistant_device_commands(device_id, status);
