# 跨端与硬件桥接协议 v1

> 适用范围：移动 App（RN）、桌面摆件（Android/Linux 固件）、可穿戴设备。
> 服务端实现：`server/src/routes/device.rs`；迁移：`server/migrations/004_device_bridge.sql`。
> 设计原则：`L0 灵魂在云端，载体只做展示与输入`。同一账号下所有载体共享一份宠物状态。

## 1. 配对

用户在主客户端（已登录 JWT）调用：

```http
POST /api/devices
Authorization: Bearer <JWT>
Content-Type: application/json

{"name": "客厅摆件", "kind": "desktop_figure"}
```

`kind` 只允许 `mobile` / `desktop_figure` / `wearable`。

响应：

```json
{"device_id": "uuid", "token": "仅此一次返回的长随机串"}
```

- 服务端只保存 `HMAC-SHA256(token)` 摘要，密钥来自 `DEVICE_TOKEN_SECRET`（回退 `JWT_SECRET`）；
- 设备必须把 token 存在安全存储（Keychain / Keystore），丢失后需重新配对；
- `GET /api/devices`（JWT）查看已配对设备，不含 token。

## 2. 认证

设备侧接口一律带：

```http
X-Device-Token: <pairing token>
```

用户态接口（读状态、下发指令）走 JWT；设备态接口（上报状态、拉指令、ACK）走设备 token。两条链路互不混用。

## 3. 状态同步

```http
POST /api/devices/:id/state     # 设备上行
GET  /api/devices/:id/state     # 用户/主客户端下行
```

上行 body：

```json
{
  "version": 17,
  "state": {
    "mood": "calm",
    "behavior": "idle",
    "level": 3,
    "trust": 55,
    "updated_by": "desktop_figure"
  }
}
```

- `version` 必须为正整数且**单调递增**；`version <= 服务端版本` 时返回 `{"accepted":false,"reason":"stale_version"}`，不覆盖；
- 冲突不做字段级合并（LWW），避免不同载体各自拼出一份“四不像”的性格；
- 状态字段复用前端 `PetState` 的语义（`mood/behavior/level/trust/...`），新增载体字段放 `custom` 子对象。

## 4. 指令下发

```http
POST /api/devices/:id/commands
Authorization: Bearer <JWT>

{
  "type": "pet_action",
  "payload": {"action": "dance"},
  "idempotency_key": "2026-12-02T10:00:00Z-dance"
}
```

`type` 白名单（`COMMAND_KINDS`）：

| type | payload 示例 | 硬件映射 |
|------|--------------|----------|
| `pet_action` | `{"action":"dance"}` | 动作 id → 舵机脚本（头/尾/耳） |
| `speak` | `{"text":"该休息了"}` | TTS → 喇叭 |
| `display_text` | `{"text":"今日 3 件事"}` | 屏幕文本 |
| `notify` | `{"text":"报表已生成"}` | 系统通知（移动端） |
| `sync_request` | `{"reason":"startup"}` | 立即上报当前状态 |

约束：

- `payload` 必须是对象，`text` ≤ 500 字；
- `idempotency_key` 1–128 字，重复键返回 400 —— 系统任务重启或网络重试不会下发两次；
- 不支持任意 shell / 文件路径 / URL，硬件固件不做通用计算。

设备拉取与确认：

```http
GET  /api/devices/:id/commands/pending
POST /api/devices/:id/commands/:cmd_id/ack
X-Device-Token: <token>

{"success": true}
```

ACK 把状态从 `pending` 改为 `done` / `failed`；重复 ACK 返回 404。

## 5. 硬件适配建议

固件侧把 `pet_action` 的 action id 映射到舵机脚本，至少支持：

| action | 舵机动作 | 超时 |
|--------|----------|------|
| `idle` | 头部 2° 缓慢摆动 | 常驻 |
| `dance` | 头 + 尾交替，幅度 ≤ 15° | 5s |
| `jump` | 尾部上扬 + 头部抬起 | 1s |
| `alert` | 头部转向声源 | 3s |

任何动作必须有机械限位与 3s 内可中断；固件执行失败不得重试超过 1 次，由服务端指令的失败 ACK 触发上层重新决策。

## 6. 隐私与降级

- 桥接只传聚合状态与短文本，不传原始采集数据、浏览器历史、文件路径；
- 设备解绑后 token 摘要仍在库中但 `status='revoked'`，所有设备接口立即拒绝；
- 未配置 PostgreSQL 时接口返回 503（`assistant_db_unavailable`），不退化成内存假状态——跨端一致性不能 mock。

## 7. 移动端（RN）复用清单

可直接复用 `client/src/` 的：`store/`、`command/`、`i18n/`、`pet/PetBehavior.ts`；
需要替换的载体层：Three.js 画布（`react-native-webgl`）、触摸/语音/推送原生模块。
同步入口即本文第 3、4 节，RN 侧不需要另写协议。
