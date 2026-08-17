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
{ "email": "user@test.com", "password": "secret123", "nickname": "小粉" }
// 响应
{ "token": "eyJ...", "user": { "id": "...", "email": "...", "nickname": "小粉", "role": "user" } }
```

**登录**
`POST /api/auth/login`
```json
{ "email": "user@test.com", "password": "secret123" }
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

### 1.5 订单/收费

**创建订单**（VIP/月卡/按量/单资源）
`POST /api/orders` 🔒
```json
// 请求
{ "item": "vip" }
// 可选 item: vip / monthly / pay_as_you_go / asset:{id}
// 响应
{
  "order": { "id": "...", "item": "vip", "amount": 199, "status": "paid" },
  "pay_url": null, "provider": "mock",
  "message": "支付成功，已发放授权"
}
```

**我的订单**
`GET /api/orders` 🔒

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
{ "order_no": "...", "paid": true, "provider": "mock", "provider_txn": "...", "signature": "" }
// 响应：{ "message": "ok", "order_no": "...", "paid": true }
```

**Mock 支付通知**
`POST /api/pay/mock/:order_no/notify`

### 1.10 管理后台（需 admin）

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

### 1.11 监控
`GET /metrics`（Prometheus 格式）
`GET /api/metrics`（JSON 格式）

---

## 2. AI 服务接口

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
`POST /ai/parse/voice`（multipart `audio`）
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
| 403 | 无权限（含未购买） |
| 404 | 资源不存在 |
| 429 | 请求过于频繁（限流） |
| 500 | 服务器错误 |

---

*本文档覆盖全部已实现接口，随迭代更新。*
