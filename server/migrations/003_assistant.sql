-- AI 生活管家 M4：精选目录后台、托管代理配额、报告同步元数据
CREATE TABLE IF NOT EXISTS assistant_catalog_entries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  platforms_json TEXT NOT NULL DEFAULT '[]',
  license TEXT NOT NULL DEFAULT '',
  price_note TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  roles_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assistant_catalog_releases (
  version TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  signature TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assistant_catalog_audit (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  ts TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assistant_llm_usage (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS assistant_reports_meta (
  user_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  title TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_catalog_entries_status ON assistant_catalog_entries(status);
CREATE INDEX IF NOT EXISTS idx_catalog_audit_ts ON assistant_catalog_audit(ts);
