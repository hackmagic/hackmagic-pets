-- 002: 宠物云记忆/数字遗产持久化补强
--
-- 背景：001_init.sql 已建 pet_profiles / pet_memories 表，但服务端代码此前只写内存
-- HashMap，重启即丢（S 级数据持久化缺陷）。本次把读写切到 repo 层（PetRepo），
-- 数据库侧补两处支撑：
--
-- 1) 记忆列表查询是 `WHERE user_id = $1 ORDER BY created_at ASC`，
--    001 只有单列 idx_memories_user，排序仍需额外 sort；补复合索引。
-- 2) pet_profiles 以 user_id 为业务唯一键，UPSERT（ON CONFLICT (user_id)）依赖
--    UNIQUE(user_id)。001 已声明 UNIQUE，这里做幂等兜底。
--
-- 幂等：全部 IF NOT EXISTS / 幂等 DO 块，可重复执行；表不存在时跳过而非报错。

DO $$
BEGIN
    IF to_regclass('public.pet_memories') IS NULL THEN
        RAISE NOTICE '002: pet_memories 不存在，跳过索引补强';
    ELSE
        EXECUTE 'CREATE INDEX IF NOT EXISTS idx_memories_user_created
                 ON pet_memories (user_id, created_at)';
    END IF;

    IF to_regclass('public.pet_profiles') IS NULL THEN
        RAISE NOTICE '002: pet_profiles 不存在，跳过唯一约束补强';
        RETURN;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'pet_profiles_user_id_key'
          AND conrelid = 'public.pet_profiles'::regclass
    ) THEN
        ALTER TABLE pet_profiles ADD CONSTRAINT pet_profiles_user_id_key UNIQUE (user_id);
    END IF;
END $$;
