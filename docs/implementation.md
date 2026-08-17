# AI 宠物 · 实现记录

> 版本：v1.0 · 记录全部功能的实际实现状态与运行方式

---

## 1. 实现总览

| 模块 | 状态 | 位置 |
|------|------|------|
| 宠物行为状态机 | ✅ 已实现 | `client/src/pet/PetBehavior.ts` |
| 宠物 3D 模型与关节 | ✅ 已实现 | `client/src/pet/PetModel.ts` |
| 3D 渲染场景 | ✅ 已实现 | `client/src/pet/PetScene.ts` |
| 动作系统 | ✅ 已实现 | `client/src/pet/action/*` |
| 音乐系统 | ✅ 已实现 | `client/src/music/*` |
| 八音盒联动 | ✅ 已实现 | `client/src/music/MusicBox.ts` |
| 输入采集/解析 | ✅ 已实现 | `client/src/input/*` |
| 快速命令系统 | ✅ 已实现 | `client/src/command/*` |
| 多国 UI/语言适配 | ✅ 已实现（标准 i18next，9 语言） | `client/src/i18n/*` + `client/src/locales/*` |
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
| 支付 webhook | ✅ 已接入 | `server/src/routes/webhook.rs` |
| 限流中间件 | ✅ 已接入 | `server/src/rate_limit.rs` |
| 宠物云记忆/云同步 | ✅ 已接入 | `server/src/routes/pet_memory.rs` |
| 命令中断策略 | ✅ 已实现 | `client/src/command/CommandSystem.ts` |
| 动作图形化调节器 | ✅ 已实现 | `client/src/ui/ActionTweakPanel.tsx` |
| 音乐 reverb/淡入淡出/loop | ✅ 已实现 | `client/src/music/MusicEngine.ts` |
| Studio 一键发布商店 | ✅ 已实现 | `client/src/studio/StudioPanel.tsx` |
| AI 多提供商接入层 | ✅ 已升级 | `ai-service/app/providers/config.py` |
| text-to-3D 建模 | ✅ 已实现 | `ai-service/app/providers/online_3d.py` |
| 数字遗产（打包/导入） | ✅ 已实现 | `server/src/routes/pet_memory.rs` |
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
| 商店收藏/点赞 | ✅ 已实现 | `server/src/routes/favorites.rs` |
| 用户设置页 | ✅ 已实现 | `client/src/ui/SettingsPanel.tsx` |
| 宠物养成（喂食/抚摸/饱食度） | ✅ 已实现 | `client/src/pet/PetBehavior.ts` |

---

## 2. 运行方式

### 2.1 前端（桌面客户端）
```bash
cd client
npm install          # 首次
npm run dev          # 开发预览 (http://localhost:1420)
npm run build        # 生产构建
npm run tauri dev    # Tauri 桌面应用（需 WebView2）
```

### 2.2 服务端（Rust）
```bash
cd server
cargo run            # 监听 http://0.0.0.0:8080
```

### 2.3 AI 微服务（Python）
```bash
cd ai-service
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8001
```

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
| POST | `/api/orders/:id/refund` | 退款（收回授权） | JWT |
| POST | `/api/orders/:id/cancel` | 取消未支付订单 | JWT |
| POST | `/api/admin/orders/expire` | 超时关闭未支付订单 | JWT+Admin |
| POST | `/api/upload` | 文件上传（模型/皮肤/音频/动作/包） | JWT |

### 预置账号
- **管理员**：`admin@hackmagic.com` / `admin123`（用于审核/管理后台）

### 收费模式
- **VIP 套装**：`item="vip"` → 解锁全部资源（永久）
- **月卡**：`item="monthly"` → 30 天授权
- **按量计费**：`item="pay_as_you_go"` → 充值授权
- **单资源购买**：`item="asset:{asset_id}"`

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

| 按键 | 功能 |
|------|------|
| `D` | 跳舞 |
| `S` | 音乐开关 |
| `M` | 八音盒 |
| `Q` | 安静模式 |
| 长按 | 打开命令菜单 |
| 快速甩动鼠标 | 吐图标 |
| 双击 | 旋转 |

---

## 5. 关键技术说明

### 路径参数语法
本环境 axum 0.7.9 + matchit 0.7.3 实际使用 **`:param`** 语法（非官方文档的 `{param}`），路由定义已按此修正。

### AI 视频→动作
优先使用 OpenCV 抽帧分析；未安装 opencv 时自动降级为基于视频时长生成动作脚本，保证服务可运行。

### 八音盒联动
旋转角速度 → `AudioBufferSourceNode.playbackRate` 线性映射（0.5~2.3 倍速），转得越快音乐越快。

### 语音识别
基于 Web Speech API，支持唤醒词"小宠"；浏览器不支持时按钮给出提示。

### 安全监控
浏览器环境模拟采样（CPU/内存/网络）；可注入真实系统告警（Tauri 扩展点）。

---

## 6. 待办 / 下一步

- [ ] Tauri 图标资源与完整桌面打包
- [ ] 服务端接入 PostgreSQL（当前为内存存储）
- [x] ~~AI 服务接入真实模型~~ → 已接入第三方线上模型（OpenAI 兼容）
- [x] ~~前端与服务端联通~~ → 商店 API 已打通（登录/购买/下载/发布）
- [ ] 商店支付接入真实支付渠道（当前为模拟支付）
- [ ] AI 生成资产一键发布到商店（从 Studio 直接上架）
