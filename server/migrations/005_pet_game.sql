-- 005: 宠物游戏进度与战绩持久化（PRD §6.2 / L4）
--
-- 设计约束：
-- 1) 进度按「用户 × 玩法 × 关卡」唯一，UPSERT 即可断点续玩；
-- 2) 战绩只存**每局汇总**（得分/时长/胜负），不存逐帧事件——
--    跨端同步时逐帧数据会让体积失控（PRD §6.2 明确要求）；
-- 3) best_score 用 GREATEST 合并：多端离线游玩后回传不会把最高分改小；
-- 4) 全部 IF NOT EXISTS，可重复执行。

CREATE TABLE IF NOT EXISTS pet_game_progress (
  user_id       UUID        NOT NULL,
  game_id       TEXT        NOT NULL,
  level_id      TEXT        NOT NULL DEFAULT '',
  best_score    BIGINT      NOT NULL DEFAULT 0,
  plays         BIGINT      NOT NULL DEFAULT 0,
  total_seconds BIGINT      NOT NULL DEFAULT 0,
  cleared       BOOLEAN     NOT NULL DEFAULT FALSE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, game_id, level_id)
);

CREATE TABLE IF NOT EXISTS pet_game_records (
  id               UUID        PRIMARY KEY,
  user_id          UUID        NOT NULL,
  game_id          TEXT        NOT NULL,
  level_id         TEXT        NOT NULL DEFAULT '',
  mode             TEXT        NOT NULL DEFAULT 'player',
  outcome          TEXT        NOT NULL DEFAULT 'lost',
  score            BIGINT      NOT NULL DEFAULT 0,
  duration_seconds BIGINT      NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 战绩列表固定按「用户 + 时间倒序」查询
CREATE INDEX IF NOT EXISTS idx_game_records_user_time
  ON pet_game_records (user_id, created_at DESC);

-- 习惯挖掘要按玩法聚合游玩时长
CREATE INDEX IF NOT EXISTS idx_game_progress_user_game
  ON pet_game_progress (user_id, game_id);
