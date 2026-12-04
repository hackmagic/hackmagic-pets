# AI 宠物 · 实现记录

> 版本：v1.2 · 记录全部功能的实际实现状态与运行方式
> 最后核对：2026-12-04（逐条以当前工作区代码为准）

**状态图例**：✅ 已实现且当前可用 · 🟡 部分实现（引擎/接口真实，但缺 UI 入口、缺持久化或依赖外部配置）· ❌ 未实现

---

## 1. 实现总览

| 模块 | 状态 | 位置 |
|------|------|------|
| 宠物行为状态机 | ✅ 已实现 | `client/src/pet/PetBehavior.ts` |
| 宠物 3D 模型与关节 | ✅ 已实现 | `client/src/pet/PetModel.ts` |
| 3D 渲染场景 | ✅ 已实现 | `client/src/pet/PetScene.ts` |
| 动作系统 | ✅ 已实现 | `client/src/pet/action/*` |
| 音乐系统 | 🟡 引擎已实现，效果器/loop/pitch/trim 无 UI 入口 | `client/src/music/*` |
| 八音盒联动 | ✅ 已实现 | `client/src/music/MusicBox.ts` |
| 输入采集/解析 | ✅ 已实现 | `client/src/input/*` |
| 快速命令系统 | ✅ 已实现 | `client/src/command/*` |
| 多国 UI/语言适配 | ✅ 已实现（标准 i18next，13 语言） | `client/src/i18n/*` + `client/src/locales/*` |
| 语音识别 | ✅ 已实现 | `client/src/voice/*` |
| 本地文件搜索 | ✅ 已实现 | `client/src/system/LocalSearch.ts` |
| 安全监控 | ✅ 已实现 | `client/src/system/SecurityMonitor.ts` |
| 配置系统 | ✅ 已实现 | `client/src/system/ConfigSystem.ts` |
| 全局状态 | ✅ 已实现 | `client/src/store/petStore.ts` |
| 服务端用户系统 | ✅ 已实现 | `server/src/routes/auth.rs` |
| 服务端收费系统 | ✅ 已实现 | `server/src/routes/orders.rs` |
| 服务端授权校验 | ✅ 已实现 | `server/src/routes/licenses.rs` |
| 服务端资源系统 | ✅ 已实现 | `server/src/routes/assets.rs` |
| 服务端管理后台 | ✅ 已实现 | `server/src/routes/admin.rs` |
| AI 视频→动作 | ✅ 已实现 | `ai-service/app/routers/ai.py` |
| AI 建模 | ✅ 已实现 | `ai-service/app/routers/ai.py` |
| AI 多模态解析 | ✅ 已实现 | `ai-service/app/routers/ai.py` |
| Creator Studio 生产引擎 | ✅ 已实现 | `ai-service/app/studio.py` |
| 生图/声音/动作/交互生成器 | ✅ 已实现 | `ai-service/app/generators/*` |
| Provider 适配层（第三方线上模型） | ✅ 已实现 | `ai-service/app/providers/*` |
| 资产打包器 | ✅ 已实现 | `ai-service/app/packager/*` |
| 质量校验器 | ✅ 已实现 | `ai-service/app/validator.py` |
| 客户端 Studio 工作台 | ✅ 已实现 | `client/src/studio/*` |
| 本地真实素材生成（Canvas/WebSpeech/WebAudio） | ✅ 已实现 | `client/src/studio/Local*.ts` |
| 生成动作实时播放 | ✅ 已实现 | `client/src/pet/PetScene.ts` |
| 商店系统（发布/审核/购买/下载/分成） | ✅ 已实现 | `server/src/routes/store.rs` |
| 客户端商店 UI + API 客户端 | ✅ 已实现 | `client/src/ui/StorePanel.tsx`, `client/src/api/*` |
| Redis 缓存/会话 | ✅ 已接入 | `server/src/cache.rs`（可配置+降级） |
| NATS 异步任务 | ✅ 已接入 | `server/src/messaging.rs`（可配置+降级） |
| S3 对象存储 + CDN | ✅ 已接入 | `server/src/storage.rs`（可配置+降级） |
| 支付渠道（微信/支付宝/Stripe） | ✅ 已接入 | `server/src/payment.rs`（配置即启用） |
| Prometheus 监控 | ✅ 已接入 | `server/src/monitor.rs`（`/metrics`） |
| Repository 持久化层（PG+内存降级） | ✅ 已接入 | `server/src/repo.rs` |
| Redis 商店列表缓存 | ✅ 已消费 | `server/src/routes/store.rs` |
| NATS 任务异步化 | ✅ 已消费 | `server/src/worker.rs` + `routes/tasks.rs` |
| S3 资产包存储 | ✅ 已消费 | `server/src/routes/store.rs` |
| 支付 webhook | ✅ 已接入（HMAC-SHA256 验签 + 300s 防重放） | `server/src/routes/webhook.rs` |
| 限流中间件 | ✅ 已接入（真实 IP + 可信代理 CIDR + 分片锁） | `server/src/rate_limit.rs` |
| 宠物云记忆/云同步 | 🟡 接口已接入，**无持久化**（读写 `state.pet_*` HashMap，重启即丢） | `server/src/routes/pet_memory.rs` |
| 命令中断策略 | ✅ 已实现 | `client/src/command/CommandSystem.ts` |
| 动作图形化调节器 | ✅ 已实现 | `client/src/ui/ActionTweakPanel.tsx` |
| 音乐 reverb/淡入淡出/loop | ✅ 已实现（`MusicFxPanel.tsx` UI → `App.tsx:222-224` → `setEffects`/`setPitch`/`setRate`） | `client/src/music/MusicEngine.ts` + `client/src/ui/MusicFxPanel.tsx` |
| Studio 一键发布商店 | ✅ 已实现（`handlePublishToStore` → `api.publish` → `POST /api/store`） | `client/src/studio/StudioPanel.tsx` |
| AI 多提供商接入层 | ✅ 已升级 | `ai-service/app/providers/config.py` |
| text-to-3D 建模 | ✅ 已实现（线上 provider + 参数化降级） | `ai-service/app/providers/online_3d.py` |
| 数字遗产（打包/导入） | 🟡 接口已实现，**无持久化**（同云记忆，HashMap） | `server/src/routes/pet_memory.rs` |
| 多宠物切换 + 成长 | ✅ 已实现 | `client/src/ui/PetSelector.tsx` + `PetBehavior.ts` |
| 可观测性（会话/链路/跨度） | ✅ 已实现 | `ai-service/app/quality/observability.py` |
| 宠物对话系统 | ✅ 已实现 | `client/src/pet/PetDialogue.ts`（互动回应+语音朗读） |
| 宠物云同步客户端 | ✅ 已实现 | `client/src/system/CloudSync.ts`（状态/记忆上传） |
| 商店皮肤应用到宠物 | ✅ 已实现 | `client/src/App.tsx`（下载换肤） |
| 新命令（打招呼/睡觉/跳跃/清理） | ✅ 已实现 | `client/src/command/CommandSystem.ts` |
| 订单退款/取消/详情/超时 | ✅ 已实现 | `server/src/routes/orders.rs` |
| 文件上传接口 | ✅ 已实现 | `server/src/routes/upload.rs`（对象存储） |
| 宠物表情系统 | ✅ 已实现 | `client/src/pet/PetModel.ts`（情绪→表情+眨眼） |
| 商店评论/评分 | ✅ 已实现 | `server/src/routes/reviews.rs` + `client/src/ui/StorePanel.tsx` |
| 商店收藏/点赞 | 🟡 接口已实现，但列表恒为空（`favorites.rs:51` 读 `state.store_items`，无写入点；发布只写 repo） | `server/src/routes/favorites.rs` |
| 用户设置页 | ✅ 已实现（13 个 `settings.*` key 已补齐 13 语言） | `client/src/ui/SettingsPanel.tsx` |
| 宠物养成（喂食/抚摸/饱食度） | ✅ 已实现 | `client/src/pet/PetBehavior.ts` |
| 语音识别闭环（本地 VAD + 服务端 ASR） | ✅ 已实现 | `client/src/voice/*`（VAD/采集/编排）+ `server/src/routes/ai.rs` + `ai-service /ai/parse/voice` |
| 客户端单元测试（vitest） | ✅ 已建立（34 文件 / 455 用例全通过） | `client/src/**/*.test.ts(x)` |
| 多语言一致性校验 | ✅ 已建立（13 语言 × 240 key，missing=0 extra=0） | `client/scripts/check-i18n.mjs` |
| 关卡数据格式与校验 | ✅ 已建立（纯 JSON + 白名单校验；4 内置关卡） | `client/src/game/levels/` |
| 本地小游戏宿主（L0） | ✅ 已实现（GameHost + 契约 + 相机 + 输入上下文隔离 + 沙盒） | `client/src/game/runtime/*` + `client/src/pet/PetScene.ts` |
| 收集躲避玩法（L1） | ✅ 已实现（移动/收集/危险/生命/计时/结算/HUD/重开） | `client/src/game/runtime/CollectGame.ts` + `client/src/ui/GamePanel.tsx` |
| 按住持续移动 | ✅ 已实现（keyup/blur 清理 + 逐逻辑步合成意图） | `client/src/input/InputManager.ts` + `client/src/game/runtime/GameInput.ts` |
| 宠物自主游玩（L2） | ✅ 已实现（效用决策 seek/flee/rest/patrol/stuck + 行为状态机联动 + 双模式热切换） | `client/src/game/ai/PetAgent.ts` + `client/src/pet/PetScene.ts` |
| 接落物玩法（L3） | ✅ 已实现（左右移动、星/炸弹、漏接扣命、关卡参数映射） | `client/src/game/runtime/CatchGame.ts` + `client/src/game/levels/factory.ts` |
| 游戏进度/战绩持久化（L4） | ✅ 已实现（005 迁移 + GameRepo 内存/PG + 3 个鉴权接口 + 最高分只增不减） | `server/migrations/005_pet_game.sql` + `server/src/routes/game.rs` + `server/src/repo.rs` |
| 游戏进度客户端同步（L4） | ✅ 已实现（localStorage 优先、登录上传、离线待补队列、多端合并取 max） | `client/src/game/progress/GameProgressSync.ts` + `client/src/pet/PetScene.ts` |
| 游戏时长进习惯挖掘（L4） | ✅ 已实现（Tauri 命令按分钟写 `activity_minutes`，尊重采集授权） | `client/src-tauri/src/assistant/commands.rs` + `store.rs` + `client/src/game/progress/GameActivity.ts` |

---

## 2. 运行方式

### 2.1 前端（桌面客户端）
```bash
cd client
npm install          # 首次
npm run dev          # 开发预览 (http://localhost:1420)
npm test             # 单元测试（vitest，112 用例）
npm run test:i18n    # 语言包一致性校验（13 语言）
npm run build        # 生产构建
npm run tauri dev    # Tauri 桌面应用（需 WebView2）
```

### 2.2 服务端（Rust）
```bash
cd server
cargo run            # 监听 http://0.0.0.0:8080
cargo test           # 单元测试（104 passed / 4 ignored）
```

### 2.3 AI 微服务（Python）
```bash
# 必须用 requirements.txt 锁定环境（pydantic 2.10.4 / fastapi 0.115.6）
python -m venv .audit-venv
.audit-venv/Scripts/pip install -r ai-service/requirements.txt pytest httpx
cd ai-service
../.audit-venv/Scripts/python.exe -m uvicorn app.main:app --reload --port 8001
```

> 用 Anaconda 全局 Python（pydantic 2.8.2）会误报 `name 'Request' is not defined`，详见 `testing-guide.md` 6.3。

---

## 3. 服务端 API

| 方法 | 路径 | 说明 | 鉴权 |
|------|------|------|------|
| GET | `/api/health` | 健康检查 | - |
| POST | `/api/auth/register` | 注册 | - |
| POST | `/api/auth/login` | 登录 | - |
| GET | `/api/users/me` | 当前用户 | JWT |
| GET | `/api/assets` | 资源列表 | - |
| GET | `/api/assets/:id` | 资源详情 | - |
| GET | `/api/licenses/check/:asset_id` | 授权校验 | JWT |
| POST | `/api/orders` | 下单（VIP/月卡/按量/购买） | JWT |
| GET | `/api/orders` | 我的订单 | JWT |
| GET | `/api/admin/stats` | 统计 | JWT+Admin |
| GET | `/api/admin/users` | 用户列表 | JWT+Admin |
| GET | `/api/admin/assets` | 全部资源 | JWT+Admin |
| POST | `/api/store` | 发布资产包 | JWT |
| GET | `/api/store` | 商店列表（已上架） | - |
| GET | `/api/store/mine` | 我的发布 | JWT |
| GET | `/api/store/:id` | 详情 | - |
| POST | `/api/store/:id/purchase` | 购买（含分成结算） | JWT |
| GET | `/api/store/:id/download` | 下载资产包 | JWT+授权 |
| POST | `/api/admin/store/:id/approve` | 审核通过 | JWT+Admin |
| POST | `/api/admin/store/:id/reject` | 审核驳回 | JWT+Admin |
| GET | `/api/admin/store/pending` | 待审核列表 | JWT+Admin |
| GET | `/api/admin/settlements` | 分成结算总览 | JWT+Admin |
| POST | `/api/tasks/ai-generate` | 提交 AI 生成任务（异步） | JWT |
| GET | `/api/tasks/:id` | 查询任务状态 | JWT |
| POST | `/api/webhook/payment` | 支付回调 | 渠道签名 |
| POST | `/api/pay/mock/:order_no/notify` | Mock 支付通知 | - |
| GET/POST | `/api/pet/profile` | 宠物云档案 | JWT |
| GET/POST | `/api/pet/memories` | 宠物云记忆 | JWT |
| POST | `/api/pet/sync` | 宠物状态云同步 | JWT |
| GET | `/api/orders/:id` | 订单详情 | JWT |
| POST | `/api/orders/:id/refund` | 退款（仅管理员，收回授权） | JWT+Admin |
| POST | `/api/orders/:id/cancel` | 取消未支付订单 | JWT |
| POST | `/api/admin/orders/expire` | 超时关闭未支付订单 | JWT+Admin |
| POST | `/api/upload` | 文件上传（模型/皮肤/音频/动作/包） | JWT |
| POST | `/api/ai/voice-parse` | 语音识别（本地 VAD 片段 → AI 服务 ASR） | JWT |


### 预置账号
- **管理员**：无内置账号/口令。仅当部署环境显式设置 `ADMIN_EMAIL` 与 `ADMIN_PASSWORD` 且 `APP_ENV != prod` 时，启动阶段才会创建（PG 下 UPSERT 覆盖迁移脚本的占位哈希）。生产环境要求强口令（≥ 32 字符的 `JWT_SECRET`；`ADMIN_PASSWORD` 不得为 `admin123`/`password`），否则拒绝启动。
- 普通用户：通过 `/api/auth/register` 自助注册，密码 ≥ 6 位。

### 收费模式
- **VIP 套装**：`item="vip"` → 解锁全部资源（永久），固定 199 元
- **月卡**：`item="monthly"` → 30 天授权，固定 30 元
- **按量计费**：`item="pay_as_you_go"` → 充值授权，金额 1.0~10000.0 元
- **单资源购买**：`item="asset:{asset_id}"` → 按库内 `price` 计价
- **商店商品**：`item="store:{store_item_id}"` → 按库内 `price` 计价（需已审核上架）
- 除按量计费外，客户端传入的 `amount` 一律被忽略（服务端定价）

### AI 服务 API
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/ai/video-to-action` | 视频→动作脚本 |
| POST | `/ai/model-generate` | AI 建模 |
| POST | `/ai/parse/voice` | 语音解析 |
| POST | `/ai/parse/image` | 图像解析 |
| POST | `/ai/parse/video` | 视频解析 |
| GET | `/ai/health` | 健康检查 |
| POST | `/ai/model-generate` | AI 建模（text-to-3D，走真实 provider） |
| GET | `/observability/summary` | 可观测性汇总 |
| GET | `/observability/sessions` | 会话列表 |
| GET | `/observability/traces/:id` | 链路查询 |
| POST | `/observability/record` | 记录 Span 追踪 |
| GET | `/observability/export` | 导出全部追踪 |

### 第三方线上模型配置（环境变量）
所有 AI 能力通过 OpenAI 兼容接口接入第三方线上模型，支持任意兼容提供商。

| 环境变量 | 默认值 | 说明 |
|----------|--------|------|
| `AI_PROVIDER` | `openai` | 提供商标识（openai/siliconflow/zhipu/dashscope） |
| `AI_BASE_URL` | 按提供商 | API 基地址（可自定义覆盖） |
| `AI_API_KEY` | 空 | API Key（配置后激活线上模型） |
| `AI_IMAGE_MODEL` | 按提供商 | 生图模型 |
| `AI_TTS_MODEL` | 按提供商 | 语音合成模型 |
| `AI_ASR_MODEL` | 按提供商 | 语音识别模型 |
| `AI_LLM_MODEL` | 按提供商 | 需求解析/交互生成 |
| `AI_VISION_MODEL` | 按提供商 | 视频/图像解析 |
| `AI_3D_MODEL` | 按提供商 | 3D 建模模型 |

内置提供商预设（一键切换）：
- `openai`：OpenAI 官方
- `siliconflow`：硅基流动
- `zhipu`：智谱
- `dashscope`：通义千问

> 未配置 `AI_API_KEY` 时，各能力自动降级为本地规则/合成方案，服务始终可用。

### Creator Studio API
| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/studio/generate` | 一句话 → 完整资产包 |
| GET | `/studio/packs` | 资产包列表 |
| GET | `/studio/packs/{pack_id}` | 资产包详情 |
| GET | `/studio/intent` | 需求解析 |

---

## 4. 客户端快捷键

> 以 `client/src/input/InputParser.ts:86-103` 的 `parseKey()` 为唯一事实来源（当前映射 5 键）。

| 按键 | 功能 | 状态 |
|------|------|------|
| `D` | 跳舞 | ✅ 有效 |
| `S` | 音乐开关 | ✅ 有效 |
| `M` | 八音盒 | ✅ 有效 |
| `Q` | 安静模式 | ✅ 有效 |
| `I` | idle | 🟡 已映射，但 `dispatchCommand` 无 `idle` 分支 → 无实际效果 |
| 长按 | 打开命令菜单 | ✅ 有效（手势） |
| 快速甩动鼠标 | 吐图标 | ✅ 有效（手势） |
| 双击 | 旋转 | ✅ 有效（`InputManager.ts:98` 发 `doubleTap`，`PetScene.ts:288` 已按 `doubleTap` 判定并 `playById("spin")`） |

**未绑定的已注册命令**：`T` 调皮 / `H` 打招呼 / `Z` 睡觉 / `J` 跳跃 / `C` 清理图标 / `F` 喂食 / `P` 抚摸 —— 已在 `CommandSystem.ts:84-160` 注册为 `key` 触发器，但 `parseKey()` 未映射，键盘按下无响应。可通过命令面板（长按）或语音触发。

---

## 5. 关键技术说明

### 路径参数语法
本环境 axum 0.7.9 + matchit 0.7.3 实际使用 **`:param`** 语法（非官方文档的 `{param}`），路由定义已按此修正。

### AI 视频→动作
优先使用 OpenCV 抽帧分析；未安装 opencv 时自动降级为基于视频时长生成动作脚本，保证服务可运行。

### 八音盒联动
`PetScene.ts:181` 的 `case "rotate"` 把拖拽位移写入 `pet.group.rotation.y`；`PetScene.ts:418` 每帧 `musicBox.drive(rotation.y)` 读取角速度 → 线性映射到 `AudioBufferSourceNode.playbackRate`（0.5~2.3 倍速），转得越快音乐越快。

### 语音识别
基于 Web Speech API，支持唤醒词"小宠"；浏览器不支持时自动切换到「服务端 ASR」模式：
本地 VAD 静音切分（`client/src/voice/VAD.ts` + `VoiceCapture.ts`）→ `POST /api/ai/voice-parse`（JWT 鉴权）
→ AI 服务 `/ai/parse/voice` → 线上 ASR（Whisper / SenseVoice 等）。未配置 `AI_API_KEY` 时给出明确降级提示。

### 安全监控
浏览器环境模拟采样（CPU/内存/网络）；可注入真实系统告警（Tauri 扩展点）。

---

## 6. 待办 / 下一步

- [ ] Tauri 图标资源与完整桌面打包
- [x] ~~服务端接入 PostgreSQL~~ → `repo.rs` 已有 `PgRepo`（真实 sqlx 实现），auth/store/webhook/users/orders/licenses 均已走 repo（内存 HashMap 作降级镜像）；**但管理统计与宠物云记忆仍只读内存**，PG 模式下存在状态分叉（详见 `gap-analysis.md` 一.2）
- [x] ~~AI 服务接入真实模型~~ → 已接入第三方线上模型（OpenAI 兼容）
- [x] ~~前端与服务端联通~~ → 商店 API 已打通（登录/购买/下载/发布）
- [x] ~~AI 生成资产一键发布到商店~~ → `StudioPanel.tsx:142` `handlePublishToStore` 已实现（未登录自动注册体验账号 → `api.publish` → `POST /api/store`）
- [ ] 商店支付接入真实支付渠道（当前为模拟支付；webhook 验签已是真实 HMAC-SHA256，但渠道侧签名格式对接未做）
- [ ] 宠物云记忆/数字遗产落库（当前纯 HashMap，重启即丢，S 级）
- [ ] 收藏列表接 repo（`state.store_items` 无写入点，当前恒为空）
- [ ] 管理后台统计改读 repo（PG 模式下恒 0）
- [ ] 补 `record_request()` 调用点，恢复 `http_requests_total` 指标
- [ ] 键盘快捷键补齐（`InputParser.parseKey()` 当前仅 4 键有效，`CommandSystem` 已注册 7 个未绑定键）
