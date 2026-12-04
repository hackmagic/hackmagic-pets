# AI 宠物 · API 参考文档

> 版本：v1.0 · 覆盖服务端（Rust）与 AI 服务（Python）全部接口。
> Base URL：后端 `http://localhost:8080`，AI 服务 `http://localhost:8001`
> 鉴权：除标注外，均需 `Authorization: Bearer <token>`（注册/登录后获取）

---

## 1. 服务端接口（`/api`）

### 1.1 健康检查
`GET /api/health`
```json
{ "status": "ok", "service": "hackmagic-pets-server", "version": "0.1.0" }
```

### 1.2 用户认证

**注册**
`POST /api/auth/register`
```json
// 请求
{ "email": "user@test.com", "password": "<至少 6 位的强口令>", "nickname": "小粉" }
// 响应
{ "token": "eyJ...", "user": { "id": "...", "email": "...", "nickname": "小粉", "role": "user" } }
```

**登录**
`POST /api/auth/login`
```json
{ "email": "user@test.com", "password": "<注册时使用的口令>" }
// 同注册响应结构
```

**当前用户**
`GET /api/users/me` 🔒
```json
{ "id": "...", "email": "...", "nickname": "小粉", "role": "user" }
```

### 1.3 资产资源

**资源列表**
`GET /api/assets?type=model`
```json
{ "count": 3, "assets": [{ "id": "...", "name": "...", "asset_type": "model", "price": 0 }] }
```

**资源详情**
`GET /api/assets/:id`
```json
{ "id": "...", "name": "...", "asset_type": "model", "price": 0 }
```

### 1.4 授权

**校验授权**
`GET /api/licenses/check/:asset_id` 🔒
```json
{ "asset_id": "...", "owned": true }
```
> 授权唯一事实来源为 `licenses`（PG）或内存镜像；退款会删除对应记录，`owned` 立即变 `false`。

### 1.5 订单/收费

**创建订单**（VIP/月卡/按量/单资源/商店商品）
`POST /api/orders` 🔒
```json
// 请求
{ "item": "vip" }
// item 取值：
//   vip | monthly | pay_as_you_go
//   asset:{asset_id}   —— 购买平台资源
//   store:{store_item_id} —— 购买商店商品（必须已审核上架）
// 响应
{
  "order": { "id": "...", "item": "VIP 套装", "amount": 199, "status": "paid" },
  "pay_url": null, "provider": "mock",
  "message": "支付成功，已发放授权"
}
```

**服务端定价（S 级，2026-10 加固）**

| item | 金额来源 |
|------|----------|
| `vip` / `monthly` | 服务端固定价（199 / 30），客户端 `amount` 被忽略 |
| `pay_as_you_go` | 采纳客户端 `amount`，限定 `1.0 ~ 10000.0`，四舍五入到分 |
| `asset:{id}` | 按 `assets.price` 查库取价，客户端 `amount` 被忽略 |
| `store:{id}` | 按 `store_items.price` 查库取价；未审核/已下架返回 400，客户端 `amount` 被忽略 |

> 客户端只需传 `item`，**不要**再传价格。历史版本可直接传 `amount: 0.01` 买走 199 元 VIP，该缺陷已修复并有单测 `fixed_price_items_ignore_client_amount` 覆盖。

| 状态 | reason | 触发条件 |
|------|--------|----------|
| 200 | - | 下单成功（`status=paid` 或 `pending`） |
| 400 | - | 商品不存在 / 未上架 / 按量金额越界 |
| 503 | `payment_unconfigured` | 生产环境未配置任何支付渠道，**不落单** |
| 503 | `channel_not_implemented` | 渠道为占位实现（wechat/alipay 等），**不落单** |

**我的订单**
`GET /api/orders` 🔒

**订单详情**
`GET /api/orders/:id` 🔒（仅本人或管理员）

**退款**（仅管理员）
`POST /api/orders/:id/refund` 🔒🔑
```json
// 响应
{
  "message": "退款成功，已收回授权",
  "order_id": "...",
  "refunded_amount": 9.9,
  "revoked_assets": ["<asset_id>"]
}
```
- 普通用户调用返回 **403**（S 级：退款属资损操作）。
- 退款会同步删除 `licenses` 记录：`VIP 套装` 收回该用户全部授权；`购买资源 {id}` 收回单个资产。
- 非已支付订单返回 400；订单不存在返回 404。

### 1.6 商店

**发布资产包**
`POST /api/store` 🔒
```json
{
  "name": "会跳舞的紫色小兔",
  "asset_type": "pack",
  "price": 19.9,
  "description": "...",
  "share_ratio": 0.7,
  "pack_data": { "manifest": { "id": "...", "name": "..." } }
}
// 响应：{ "message": "发布成功，等待审核", "item": {...} }
```

**商店列表**（已上架）
`GET /api/store?type=pack`
```json
{ "count": 1, "items": [{ "id": "...", "name": "...", "price": 19.9, "author_name": "..." }] }
```

**我的发布**
`GET /api/store/mine` 🔒

**详情**
`GET /api/store/:id`

**付费内容保护（S 级，2026-10 加固）**

- `GET /api/store`、`GET /api/store/:id`、收藏列表等**公开接口一律不返回 `pack_data`**（资产包本体），只有 `GET /api/store/:id/download` 且持有授权时才可取到内容。
- 未审核 / 已驳回 / 已下架的条目仅**作者本人与管理员**可见；其他访问者统一得到 **404**（不泄露条目是否存在），作者/管理员才看得到含 `pack_data` 的完整对象。
- 资产包本体是付费内容，客户端不应展示或缓存 `pack_data`。

**购买**
`POST /api/store/:id/purchase` 🔒
```json
{ "message": "购买成功", "order_id": "...", "amount": 19.9, "author_share": 13.93 }
```

**下载资产包**（需授权）
`GET /api/store/:id/download` 🔒
```json
{ "item_id": "...", "name": "...", "pack": { ... } }
```

### 1.7 宠物云记忆/云同步

**宠物档案**
`GET /api/pet/profile` 🔒 → `POST /api/pet/profile` 🔒
```json
// POST 请求
{ "pet_name": "小粉", "model_id": "m1", "state": { "mood": "happy" }, "config": { "lang": "zh" } }
```

**宠物记忆**
`GET /api/pet/memories` 🔒 → `POST /api/pet/memories` 🔒
```json
// POST 请求
{ "memory_type": "fact", "content": "主人喜欢粉色", "importance": 0.8 }
```

**宠物状态云同步**
`POST /api/pet/sync` 🔒
```json
{ "mood": "happy", "level": 3, "trust": 55 }
```

**数字遗产创建**
`POST /api/pet/legacy` 🔒
```json
// 请求
{ "pet_name": "小粉" }
// 响应
{
  "message": "已生成宠物数字遗产",
  "legacy": { "pet_name": "小粉", "summary": { "memory_count": 5, "memories": [...] } },
  "legacy_key": "..."
}
```

**数字遗产导入**
`POST /api/pet/legacy/import` 🔒
```json
{ "legacy": { "summary": { "memories": [...] } } }
// 响应：{ "message": "遗产导入成功", "imported": 5 }
```

**游戏进度（L4）**
`GET /api/pet/games/progress` 🔒
```json
// 响应
{
  "count": 1,
  "progress": [{
    "user_id": "…", "game_id": "collect", "level_id": "collect-01",
    "best_score": 90, "plays": 4, "total_seconds": 79, "cleared": true, "updated_at": 1796348411
  }]
}
```

**写入一局战绩（L4，同时累加进度）**
`POST /api/pet/games/records` 🔒
```json
// 请求（只传汇总，不传逐帧事件）
{
  "game_id": "collect", "level_id": "collect-01",
  "mode": "player", "outcome": "won", "score": 90, "duration_seconds": 42
}
// 响应
{ "message": "已记录", "record": { … }, "progress": { "best_score": 90, "plays": 5, … } }
```
约束：`mode ∈ {player, auto}`、`outcome ∈ {won, lost}`、`score ∈ [0, 1000000]`、
`duration_seconds ∈ [0, 86400]`、`game_id` 仅允许字母/数字/`-`/`_`（≤64 字符）。
`user_id` 与 `id`、`created_at` 由服务端生成，请求体中的值会被覆盖。
最高分由仓储层 `GREATEST` 合并，只增不减。

**读取最近战绩（L4）**
`GET /api/pet/games/records?limit=20` 🔒 → `{ "count": n, "records": [...] }`
`limit` 默认 20，最大 500。

### 1.8 异步任务

**提交 AI 生成任务**
`POST /api/tasks/ai-generate` 🔒
```json
{ "description": "会跳舞的粉色猫咪" }
// 响应：{ "task_id": "...", "status": "pending" }
```

**查询任务状态**
`GET /api/tasks/:id` 🔒
```json
{ "task_id": "...", "status": "success", "result": {...} }
```

### 1.9 支付 Webhook

**支付回调**
`POST /api/webhook/payment`
```json
{ "order_no": "...", "paid": true, "provider": "mock", "provider_txn": "...", "signature": "", "timestamp": 1730000000 }
// 响应：{ "message": "ok", "order_no": "...", "provider_txn": "...", "paid": true }
```

**验签规则**（S 级安全，2026-10 加固）

| 字段 | 必填 | 说明 |
|------|------|------|
| `provider` | 否 | `mock` 且非 prod 环境才可跳过验签 |
| `signature` | 真实渠道必填 | HMAC-SHA256 小写 hex（可带 `sha256=` 前缀） |
| `timestamp` | 真实渠道必填 | Unix 秒；与服务器偏差 > 300s 判定为过期/重放 |

待签名串为 `{order_no}.{paid}.{timestamp}`，字段用单个英文句点连接，不排序、不 URL 编码、不追加换行：

```
payload   = "order_123.true.1730000000"
signature = hex(HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, payload))
```

服务端用 `hmac` crate 的 `verify_slice` 做常量时间比较，避免时序侧信道。

| 状态 | reason / 说明 | 触发条件 |
|------|---------------|----------|
| 200 | `{"message":"ok"}` | 验签通过（或非 prod 的 mock 渠道） |
| 503 | `webhook_secret_unconfigured` | 未配置 `PAYMENT_WEBHOOK_SECRET`，**拒绝处理而非放行** |
| 400 | `缺少 timestamp，无法做重放防护` | 真实渠道未带 `timestamp` |
| 403 | `回调时间戳超出允许窗口（±300 秒）` | 时间戳过期或来自未来，疑似重放 |
| 403 | `签名校验失败` | 签名格式非法或不匹配 |

> ⚠️ 破坏性变更：旧版仅校验 `signature` 非空、且 `provider == "mock"` 时完全跳过验签，任何人可伪造支付成功回调。现在 `provider == "mock"` 只在 `APP_ENV != prod` 时豁免，生产环境必须真实签名。渠道对接方需同步改造签名逻辑。

**Mock 支付通知**
`POST /api/pay/mock/:order_no/notify`

演示用：按 `order_no` 查订单 → 标记已支付 → 补单统一走 `orders::grant_for_order`（仅 `paid=true` 才发授权），若 `order.item` 形如 `购买资源 {asset_id}` 则发放对应授权。订单不存在返回 404。

> **生产环境该端点直接 404**（`mock_notify_enabled` 仅 `APP_ENV != prod` 为真），避免任何人用 mock 通知伪造到账。

### 1.10 文件上传（通用）

`POST /api/upload` 🔒（multipart：`type` 为用途，`file` 为文件）

| `type` | 存储前缀 | 允许扩展名 | 单文件上限 |
|--------|----------|------------|------------|
| `model` | `models/` | `glb` `gltf` | 50 MB |
| `skin` | `skins/` | `png` `jpg` `jpeg` `webp` | 10 MB |
| `audio` | `audio/` | `mp3` `wav` `ogg` `m4a` | 30 MB |
| `action` | `actions/` | `json` | 5 MB |
| `pack` | `packs/` | `json` | 10 MB |

```json
// 响应
{ "key": "models/<uuid>/evil.glb", "url": "http://...", "size": 7, "usage": "model" }
```

- 存储 key 固定为 `<prefix>/<用户 UUID>/<清洗后的文件名>`，用户无法指定路径。
- 文件名只保留 ASCII 字母数字与 `._-`，目录部分被丢弃（`../../evil.glb` → `evil.glb`）。
- 未知 `type`、非白名单扩展名、空文件、超过上限均返回 **400**；请求体整体超过 50 MB 由 `DefaultBodyLimit` 直接拒绝。

### 1.11 AI 能力代理（语音 ASR）

**语音识别**（客户端本地 VAD 静音切分后的片段 → AI 服务 `/ai/parse/voice`）
`POST /api/ai/voice-parse` 🔒（multipart：字段 `audio` 为音频 Blob，可选 `language` 如 `zh-CN`）
```json
// 成功
{ "message": "ok", "text": "跳舞", "language": "zh-CN", "source": "online-asr", "status": "ok" }
// 降级（503，机器可读 reason，供客户端本地化提示，不抛 500）
{ "error": "服务端语音识别不可用（未配置 AI_API_KEY）", "code": 503, "reason": "asr_unavailable" }
```
| 状态 | reason | 含义 |
|------|--------|------|
| 200 | - | 识别成功，`text` 非空 |
| 503 | `asr_unavailable` | AI 服务在线，但未配置 `AI_API_KEY` / 调用失败 |
| 503 | `ai_service_down` | AI 服务未启动 / 网络不通 / 返回非 2xx |
| 503 | `asr_empty` | ASR 正常但未识别到文本 |
| 400 | - | 空音频 / 超限（>10MB）/ 非音频类型 |
| 401 | - | 未认证 |

### 1.12 管理后台（需 admin）

**统计**
`GET /api/admin/stats` 🔒🔑

**用户列表**
`GET /api/admin/users` 🔒🔑

**资源列表**
`GET /api/admin/assets` 🔒🔑

**商店审核**
`POST /api/admin/store/:id/approve` 🔒🔑
`POST /api/admin/store/:id/reject` 🔒🔑
`GET /api/admin/store/pending` 🔒🔑

**分成结算**
`GET /api/admin/settlements` 🔒🔑

### 1.13 DSH 插件接口（插件宿主侧，非 `/api`）

这些路由由 **`plugin/host/index.js`（dsh-hackmagic-pets 插件）** 提供，不是 Rust 服务端。
全部**仅回环可访问**：`Host` 头不是 `127.0.0.1` / `localhost` / `::1` 时返回 `403`。

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/dsh-pets/meta.json` | 插件名、版本、配置文件路径 |
| `GET` | `/dsh-pets/config.json` | 当前配置（不含令牌明文，只回 `backendTokenConfigured`） |
| `PUT` | `/dsh-pets/config.json` | 合并局部配置；宿主逐字段净化 |
| `GET` | `/dsh-pets/health.json` | 插件状态 + 后端连通性探测 |
| `ANY` | `/dsh-pets/api/*` | 反代到配置的 hackmagic-pets 后端；未配置返回 `503 backend_not_configured` |
| `GET` | `/dsh-pets/gate/signals.json` | 反代 AgentGate bridge 的 `/v1/signals/pending` |
| `POST` | `/dsh-pets/gate/respond.json` | `{signal_id, action_id}` → 反代到 bridge |

#### AgentGate 接入（AI 引导）

宠物可以作为 **AgentGate 策略引擎的具身呈现层**：策略下发 `GateSignal`，宠物用 3D 动作
和气泡把它呈现出来，用户点击后只回传 `action_id`，**不执行任何动作**。

配置（写入 `$DSH_HOME/.dsh-hackmagic-pets.json`，或在插件设置卡片里填）：

```json
{ "gateBridgeBase": "http://127.0.0.1:3778", "gatePollIntervalMs": 1000 }
```

`gateBridgeBase` **默认为空**是有意的：bridge 会下发审批请求，一个猜端口的适配器
会和碰巧监听在那儿的其它进程对话。

信号形状（上游契约，`bubble_text` 与 `actions` 原样呈现，宿主与客户端都不改写）：

```json
{
  "id": "uuid",
  "policy_id": "morning-focus-protection",
  "decision": "require_approval",
  "presentation": {
    "animation_hint": "alert",
    "bubble_text": "进入 50 分钟专注？",
    "actions": [
      { "label": "批准", "action_id": "approve" },
      { "label": "忽略", "action_id": "dismiss" },
      { "label": "静音 1 小时", "action_id": "mute_1h" }
    ]
  }
}
```

| 字段 | 约束 |
|------|------|
| `presentation.bubble_text` | ≤30 码点，**必须原样呈现**（可审计性依赖此点） |
| `presentation.animation_hint` | 只接受 `idle_shift` / `stretch` / `alert` / `thinking`；未知值降级为待机 |
| `presentation.actions[].action_id` | 只接受 `approve` / `dismiss` / `mute_1h`，其余在宿主层被拒（400） |
| `decision: require_approval` | 必须至少有一个非 `approve` 动作（必须能拒绝） |

错误码：

| 状态 | 场景 |
|------|------|
| `403` | 非回环 Host（fail-closed） |
| `400` | `missing_signal_id` / `invalid_action_id` |
| `405` | `respond.json` 非 POST |
| `409` | 插件总开关 `enabled: false` |
| `503` | `bridge_not_configured`（未填 `gateBridgeBase`） |

> **关闭插件即拔掉审批面**：`enabled: false` 时 `gate/signals.json` 返回空数组，
> 任何页面都无法回答审批请求。

### 1.13 监控
`GET /metrics`（Prometheus 格式）
`GET /api/metrics`（JSON 格式）

---

## 2. AI 服务接口

> **鉴权**：AI 服务不对公网开放（Docker 中仅 `expose 8001`，不映射宿主机端口）。
> 配置了 `AI_INTERNAL_TOKEN` 时，除 `GET /ai/health` 与 `GET /metrics` 外的所有接口都必须带
> `X-Internal-Token: <AI_INTERNAL_TOKEN>`，缺失或错误返回 **401**（常量时间比较）。
> 服务端调用 AI 服务时自动携带该头。
>
> **CORS**：仅允许 `CORS_ALLOWED_ORIGINS` 白名单（默认本地客户端 / Tauri 源，与服务端同名变量），不返回通配符。
> **请求体**：解析类接口分块读取并限制体积，超限返回 **413**。

### 2.1 基础
`GET /ai/health` → `{ "service": "hackmagic-pets-ai-service", "status": "ok" }`

### 2.2 AI 素材生成

**视频→动作**
`POST /ai/video-to-action`（multipart，字段 `video`）
```json
{ "name": "a.mp4", "frames": [...], "duration_ms": 3000, "loops": 1, "source": "video" }
```

**AI 建模（text-to-3D）**
`POST /ai/model-generate`（form：`prompt`, `style`）
```json
{
  "id": "model_...", "name": "...", "style": "cartoon",
  "colors": ["#ff8fb3","#ff6b9d"], "joints": ["head","tail",...],
  "format": "glb", "texture_b64": null, "source": "parametric"
}
```

### 2.3 Studio 创作工厂
**一句话生成资产包**
`POST /studio/generate`
```json
{ "description": "会跳舞的粉色猫咪", "price": 19.9 }
// 响应：{ "pack_id": "...", "manifest": {...}, "intent": {...} }
```

**资产包列表**
`GET /studio/packs`

**资产包详情**
`GET /studio/packs/:pack_id`

**需求解析**
`GET /studio/intent?text=...`

**质量校验**
`POST /studio/validate` → `{ "pack_id": "..." }`

### 2.4 AI 质量工程
**用例生成**
`POST /quality/gen-tests`
```json
{ "description": "商店购买资产", "framework": "pytest" }
```

**LLM 质量评估**
`POST /quality/quality-eval`
```json
{ "question": "...", "answer": "...", "context": "...", "threshold": 0.7 }
```

**性能压测**
`POST /quality/perf`
```json
{ "prompt": "...", "max_tokens": 128, "rounds": 1 }
// 响应：{ "results": [{ "ttft_ms": 150, "tgs_tps": 30, "throughput_tps": 20 }] }
```

**追踪演示**
`GET /quality/trace`

### 2.5 可观测性
`GET /observability/summary`
`GET /observability/sessions?limit=20`
`GET /observability/traces/:trace_id`
`POST /observability/record`
`GET /observability/export`

### 2.6 解析
`POST /ai/parse/voice`（multipart `audio` + 可选 `language`）：ASR；空音频 400；未配置 `AI_API_KEY` 返回 `status=unavailable + reason`（不抛 500）；识别为空 `status=empty`
`POST /ai/parse/image`（multipart `image`）
`POST /ai/parse/video`（multipart `video`）

### 2.7 指标
`GET /metrics`（Prometheus 格式）

---

## 3. 通用约定

| 项 | 约定 |
|----|------|
| 认证 | `Authorization: Bearer <JWT>` |
| 内容类型 | `application/json`（文件上传用 multipart） |
| 错误 | `{ "error": "错误信息" }`，状态码 4xx/5xx |
| 分页 | `?limit=`、`?offset=`（部分接口） |

### 错误码
| 状态码 | 含义 |
|--------|------|
| 400 | 参数错误 |
| 401 | 未认证/token 无效 |
| 403 | 无权限（含未购买、非管理员退款） |
| 404 | 资源不存在（含未审核商店条目对非作者隐藏） |
| 413 | 请求体/上传文件超限 |
| 429 | 请求过于频繁（限流） |
| 500 | 服务器错误 |
| 503 | 依赖不可用；带机器可读 `reason`（`payment_unconfigured` / `channel_not_implemented` / `asr_unavailable` / `ai_service_down` / `webhook_secret_unconfigured` 等） |

---

## 8. 桌面客户端 Tauri 命令（AI 生活管家）

由 `client/src-tauri` 实现，前端通过 `@tauri-apps/api` 的 `invoke` 调用，命令注册见 `client/src-tauri/src/assistant/commands.rs`。

- 入参用 camelCase（如 `windowDays`），返回值用 snake_case（与 PRD 7.x 表字段一致）。
- 自定义命令不需要在 `capabilities` 中声明权限；只有插件命令（如 `opener`）需要。
- 所有命令不 panic：参数在 Rust 侧二次校验，错误统一为 `{ code, message, hint }` 结构。
- 采集类命令单次预算 10s，计划任务 5s，钥匙串 3s。

### 8.1 命令表

| 命令 | 入参 | 返回 | 说明 |
|------|------|------|------|
| `assistant_collect_software` | 无 | `CollectorResult<SoftwareItem>` | 读注册表 Uninstall 键，Windows 已实现 |
| `assistant_collect_browsers` | `windowDays?`、`includeHistory`、`includeBookmarks` | `BrowserCollection` | Chromium 系与 Firefox 的域名聚合与书签统计 |
| `assistant_collect_activity` | `start?`、`end?` | `CollectorResult<ActivityBucket>` | 前台活动采样，M0 起为占位 |
| `assistant_collect_recent_files` | `windowDays?` | `CollectorResult<RecentFileStats>` | 最近文件类型统计（Windows：读 Recent 下的快捷方式，只出数量与扩展名分布） |
| `assistant_record_game_play` | `seconds` | `boolean` | 游戏时长按分钟写入 `activity_minutes`（app=`pet-game`）；未授权采集返回 `false`，不报错 |
| `assistant_consent_grant` | `purpose`、`scope?` | `{ ok }` | 记录授权，同告知版本幂等 |
| `assistant_consent_revoke` | `purpose` | `{ ok }` | 撤销授权 |
| `assistant_consent_list` | 无 | `ConsentList` | 当前有效授权与告知版本 |
| `assistant_profile_get` | 无 | `Profile \| null` | 单行档案，未建立时返回 `null` |
| `assistant_profile_save` | `profile` | `Profile` | 校验后写入，版本号自增 |
| `assistant_settings_get` | `key` | `{ value }` | 读设置，键名受限 |
| `assistant_settings_set` | `key`、`value` | `{ ok }` | 写设置，拒绝密钥类键名 |
| `assistant_purge_all` | 无 | `PurgeReport` | 清除本地数据，仅保留匿名审计 |
| `assistant_secret_set` | `id`、`value` | `{ ok }` | 写系统钥匙串，单条 ≤ 4096 字符 |
| `assistant_secret_status` | `id` | `{ configured }` | 只返回是否已配置，不回显值 |
| `assistant_secret_delete` | `id` | `{ ok }` | 删除钥匙串条目 |
| `assistant_scheduler_upsert` | `automationId`、`cron`、`timezone`、`argv` | `{ osTaskId, nextRun }` | M0 只校验参数 |
| `assistant_scheduler_remove` | `osTaskId` | `{ ok }` | M0 只校验参数 |
| `assistant_scheduler_list` | 无 | `{ tasks }` | M0 返回空数组 |
| `assistant_paths_info` | 无 | `{ dataDir, reportDir }` | 数据与报告目录 |
| `assistant_export_file` | `suggestedName`、`content`、`mime` | `{ path }` | 只写报告目录，单次 ≤ 5 MiB |
| `assistant_open_url` | `url` | `{ ok }` | 只接受 http/https |
| `assistant_open_path` | `path` | `{ ok }` | 只接受报告目录内已存在文件 |
| `assistant_catalog_info` | 无 | `{ version, updated_at, count, source }` | 内置精选目录信息 |
| `assistant_recommend` | `request`（`limit`、`installed`、`bookmarkedDomains`） | `{ items, catalog_version, generated_at, limitations }` | 需已保存档案；结果写库 |
| `assistant_recommend_act` | `id`、`status`（`accepted`/`dismissed`/`installed`） | `{ ok }` | 采纳、忽略、标记已安装 |
| `assistant_report_generate` | `kind`（`daily`/`weekly`/`monthly`）、`endDate?` | `ReportDetail` | 按本机采样生成并落库；需已完成引导 |
| `assistant_report_list` | — | `ReportSummary[]` | 历史报告（不含正文） |
| `assistant_report_get` | `id` | `ReportDetail \| null` | 含结构化指标与 Markdown 正文 |
| `assistant_report_delete` | `id` | `{ ok }` | 删除不存在时报参数错误 |
| `assistant_report_export` | `id` | `{ path }` | 写报告目录，文件名 `{kind}-{period_end}.md` || `assistant_platform_info` | 无 | `{ os, version, arch, capabilities }` | 能力表用于前端降级 |
| `pet_window_info` | — | `PetWindowInfo` | 桌面宠物窗状态（可见/置顶/穿透/缩放/位置） |
| `pet_window_set_visible` | `visible` | `PetWindowInfo` | 显示或隐藏独立宠物窗 |
| `pet_window_set_always_on_top` | `enabled` | `PetWindowInfo` | 置顶，持久化 |
| `pet_window_set_click_through` | `enabled` | `PetWindowInfo` | 鼠标穿透；**不跨重启恢复** |
| `pet_window_set_scale` | `scale` | `PetWindowInfo` | 0.6–1.8，非法值退回 1.0 |
| `pet_window_start_drag` | — | — | 拖动整窗（无标题栏） |
| `pet_window_reset_position` | — | `PetWindowInfo` | 挪回主屏右下角 |
| `pet_window_move_to` | `x`、`y`（逻辑像素） | `PetWindowInfo` | 移到指定坐标，用于找回宠物 |
| `pet_window_show_console` | — | — | 显示并聚焦控制台窗 |
### 8.2 行为约束

- 采集类命令先过授权门禁：未授权返回 `ASSIST_CONSENT_MISSING`，并写一条拒绝审计。
- 采集状态分三档：未授权返回错误；已实现但有局限时 `status` 为 `ok` 或 `partial` 并带稳定 `limitations`；尚未实现的采集器返回 `status: "unsupported"` + `limitations: ["not_implemented_m0"]`。
- 采集结果不含绝对路径与完整 URL：软件清单剥掉盘符与 UNC 路径，浏览器只输出域名统计。
- 浏览器读取走「复制到临时目录再打开」：副本用完即删，原文件不会被写入。
- 推荐只来自内置精选目录（`catalog/seed.json`），模型不得新增条目；同一类别单次最多 2 条，已忽略的条目不再出现；打分因子不含付费或推广权重。
- 计划任务在 M0 只做参数校验（cron 5 段或 `@daily` 等宏、IANA 时区、argv 限长），随后返回 `ASSIST_UNSUPPORTED_PLATFORM`。
- 密钥只进系统钥匙串（Windows 凭据管理器）；`settings` 拒绝任何含 `secret`/`token`/`password`/`api_key` 的键名。

### 8.3 采集器限制代码

`limitations` 中出现的稳定机器码，由前端本地化，不随迭代改变含义。

| 代码 | 含义 |
|------|------|
| `portable_apps_not_covered` | 便携软件、绿色版不在注册表，未覆盖 |
| `store_apps_not_covered` | Windows Store 应用（Appx）尚未接入 |
| `registry_read_partial` | 部分注册表分支读取失败，结果为残缺 |
| `items_truncated` | 超过 2000 条上限被截断 |
| `budget_exceeded` | 采集超过 10s 预算，提前结束 |
| `platform_not_supported` | 当前平台尚未实现该采集器 |
| `not_implemented_m0` | M0 占位实现，功能尚未接入 |
| `browser_not_installed` | 未发现受支持的浏览器或配置档 |
| `profile_locked` | 配置档数据文件被占用，复制失败 |
| `database_read_failed` | 历史或书签库读取失败，结果为残缺 |
| `history_not_requested` | 本次未请求历史，结果中无访问记录 |
| `bookmarks_not_requested` | 本次未请求书签，结果中无书签统计 |
| `sampling_only_while_running` | 活动采样只在客户端运行时进行，关闭期间没有数据 |
| `coarse_sampling` | 活动按 30 秒采样、分钟聚合，分钟数为近似值 |
| `link_files_only` | 最近文件只统计快捷方式，不读文件本体 |
| `extension_from_link_heuristic` | 扩展名由快捷方式内容推断，可能缺失 |
| `names_not_collected` | 不采集文件名与完整路径 |
| `recent_list_empty` | 系统最近列表为空（被关闭或已清理） |
| `domains_truncated` | 域名统计超过 200 条上限被截断 |
| `bookmarks_parse_failed` | 书签文件解析失败 |
| `install_state_unknown` | 未提供已安装清单，安装/未安装未判断 |
| `bookmark_state_unknown` | 未提供书签域名，收藏/未收藏未判断 |
| `no_data_days` | 周期内部分日期没有采样，趋势不完整 |
| `no_baseline` | 上一周期没有数据，不做同比 |
### 8.4 错误码

共 17 个：后端 16 个，另加前端桥接自用的 `ASSIST_BRIDGE_UNAVAILABLE`（不在 Tauri 运行时里调用时返回）。

| 错误码 | 含义 | 建议处理 |
|--------|------|----------|
| `ASSIST_CONSENT_MISSING` | 缺少对应授权 | 引导到隐私面板开启 |
| `ASSIST_SOURCE_UNAVAILABLE` | 数据源不可用 | 展示降级说明，不影响其他来源 |
| `ASSIST_BROWSER_LOCKED` | 浏览器数据文件被占用 | 提示关闭浏览器或稍后重试 |
| `ASSIST_PERMISSION_DENIED` | 系统拒绝访问 | 给出对应系统的授权路径 |
| `ASSIST_PROVIDER_UNCONFIGURED` | 未配置模型供应商 | 打开 AI 配置 |
| `ASSIST_PROVIDER_AUTH` | 供应商鉴权失败 | 重新填写并测试 |
| `ASSIST_RATE_LIMITED` | 触发限流 | 指数退避，提示稍后 |
| `ASSIST_SCHEMA_INVALID` | 模型输出不符合结构 | 重试一次后降级模板 |
| `ASSIST_BUDGET_EXCEEDED` | 超出调用预算 | 暂停自动分析，保留手动 |
| `ASSIST_QUOTA_EXCEEDED` | 托管模式配额用尽 | 提示充值或切回自带 Key 直连 |
| `ASSIST_AUTOMATION_CONFLICT` | 计划任务冲突 | 展示冲突任务，不重复创建 |
| `ASSIST_PATH_NOT_ALLOWED` | 路径越界 | 拒绝并记录审计 |
| `ASSIST_UNSUPPORTED_PLATFORM` | 当前平台未实现 | 展示替代方案 |
| `ASSIST_DELETE_INCOMPLETE` | 删除未完成 | 指出残留项，允许重试 |
| `ASSIST_INVALID_ARGUMENT` | 参数不合法 | 高亮出错字段并说明原因 |
| `ASSIST_INTERNAL` | 内部错误 | 记录日志，提示重试 |
| `ASSIST_BRIDGE_UNAVAILABLE` | 不在 Tauri 环境 | 提示只能在桌面客户端使用 |

---

*本文档覆盖全部已实现接口，随迭代更新。*
