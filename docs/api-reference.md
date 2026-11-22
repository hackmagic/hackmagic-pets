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

*本文档覆盖全部已实现接口，随迭代更新。*
