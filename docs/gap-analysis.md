# AI 宠物 · 未完成/未完善项盘点（Gap Analysis）

> 版本：v1.3 · 对照所有设计文档（ai-pet-full-design / functional-design / production-design / creator-studio-design / tech-architecture）
> 最后核对：2026-10-19（逐条以当前工作区代码为准复核）
> 结论：**P0/P1 主体已落地；P2 生产加固基本完成；剩余 2 项 S 级缺口（宠物云记忆无持久化、收藏恒为空）与少量 UI 入口/键盘绑定问题。**

**状态图例**

| 标记 | 含义 |
|------|------|
| ✅ | 已实现且当前可用（有代码 + 有入口 + 有测试或实测） |
| 🟡 | 部分实现：引擎/接口真实，但缺 UI 入口、缺持久化或依赖外部配置 |
| ❌ | 未实现或不可用 |

> 本文档所有结论均以**当前工作区代码**为准。同一功能在全文只保留一种状态，不再出现「头部 ✅ / 后文 ❌」的矛盾。

---

## 一、服务端

### 1.1 已接入并被业务消费的基础设施

| 项 | 状态 | 证据 |
|----|------|------|
| Repository 持久化层（内存 + PG 双实现） | ✅ | `server/src/repo.rs`：`MemoryRepo` + `PgRepo`（真实 sqlx SQL），`state.rs:108` 注入 |
| 业务路由接入 Repository | ✅ | `auth.rs`（repo 为唯一事实来源 + 无条件镜像内存）、`store.rs`（发布/审核/购买/下载）、`users.rs`（repo 优先 + HashMap 降级）、`orders.rs`（写 repo + 镜像内存）、`webhook.rs` |
| auth 反向条件缺陷 | ✅ 已修 | 原 `if !repo.is_pg()` 跳过 PG 镜像 → 现「无论哪种后端都镜像」，`/api/users/me` 不再 404 |
| Redis 缓存消费 | ✅ | `store.rs:117,130,226,282`：商店列表 60s TTL + 购买/审核后失效 |
| NATS 任务异步化 | ✅ | `tasks.rs:71` 发布 `ai.generate` → `worker.rs:22` 消费 → 调 AI 服务或降级 → 回写任务状态 |
| S3 对象存储消费 | ✅ | `store.rs:96,254` 资产包读写对象存储；`upload.rs:78` 上传 |
| 限流中间件 | ✅ | `main.rs:120` 挂载；`main.rs:87` 使用 `into_make_service_with_connect_info` 取真实 IP；`rate_limit.rs` 真实 IP 分桶 + 可信代理 CIDR（`TRUSTED_PROXIES`，默认仅回环）+ 64 分片锁；单测覆盖 `untrusted_peer_ignores_spoofed_xff` |
| 支付 webhook 验签 | ✅ | `webhook.rs`：HMAC-SHA256 + `{order_no}.{paid}.{timestamp}` 规范串 + 常量时间比较 + 300s 防重放；`PAYMENT_WEBHOOK_SECRET` 未配置时 **503 拒绝**（不放行）；7 条单测覆盖正确/错误/篡改/过期/未来/缺密钥/前缀签名 |
| 授权校验统一 repo | ✅ 已修 | `licenses.rs:47` 以 `repo.has_license` 为准，内存 HashMap 仅降级；与 `store.rs` 购买写入同源；单测覆盖永久/过期授权 |
| 订单退款/取消/超时关闭 | ✅ | `orders.rs:21-23` 路由 + `refund_order`（退款并收回授权）/`cancel_order`/`expire_pending` |
| 服务端单元测试 | ✅ | `cargo test` **29 passed**（jwt / webhook 7 条 / licenses 2 条 / rate_limit / routes::ai 等） |

### 1.2 仍走进程内内存、未接入 Repository 的路由

| 项 | 状态 | 未完成 |
|----|------|--------|
| 管理后台统计 | 🟡 | `admin.rs:25-28` 仍读 `state.users/assets/orders/licenses` HashMap 计数 → PG 模式下统计恒 0 |
| 我的收藏 | ❌ | `favorites.rs:51` 读 `state.store_items`，但 `store.rs` 发布时只写 `repo`，**全仓无 `state.store_items` 写入点** → 收藏列表恒为空 |
| 宠物云记忆/云同步 | ❌ | `pet_memory.rs` 全部读写 `state.pet_*` HashMap（9 处），`repo.rs` 中 grep `pet` **零命中**；`migrations/001_init.sql:128,139` 建了表却无代码写入 → **重启即丢（S 级）** |
| 监控请求指标 | 🟡 | `monitor.rs:116` `record_request()` **全仓无调用点** → `http_requests_total` 恒 0（订单/AI/商店购买/语音 ASR 计数有调用点，正常） |

**优先级：最高**。上述 4 项是「看起来生产化、实际未生产化」的剩余部分。

---

## 二、客户端功能深度

### 1. 动作系统
| 项 | 状态 |
|----|------|
| 快捷脚本/预设动作 | ✅ 已实现（`client/src/pet/action/PresetActions`） |
| 关节控制 | ✅ 已实现（`PetModel.setJointRotation`） |
| 图形化调节器（幅度/速度滑块 + 实时生效） | ✅ 已实现（`client/src/ui/ActionTweakPanel.tsx`，经 `ControlBar.tsx:98` → `App.tsx:298` → `ActionSystem.setTweaks`） |
| 动作↔音乐节拍对齐 | ❌ 仅数据结构，未实现 |
| AI 解析视频→动作脚本的客户端调用 | ❌ 服务端有接口，客户端未接 |

### 2. 音乐系统
| 项 | 状态 |
|----|------|
| 导入/播放/音高/速率/裁剪/EQ/压缩 | ✅ 引擎已实现（`MusicEngine.ts` 真实 Web Audio：效果器链含 reverb、`loop` 区间、`stopWithFade` 淡出、`setPitch`/`setRate`/`setTrim`/`setEffects`） |
| 效果器/loop/pitch 的 UI 入口 | ✅ 已实现（`client/src/ui/MusicFxPanel.tsx`，经 `ControlBar.tsx:99` 渲染 → `App.tsx:222-224` 调 `setEffects`/`setPitch`；`buildEffects` 组装效果器链） |
| 八音盒旋转联动 | ✅ 已实现（`PetScene.ts:181` `case "rotate"` 写 `pet.group.rotation.y`；`:418` `musicBox.drive(rotation.y)` 读取 → 0.5~2.3 倍速） |
| 链接/录音导入 | ❌ 仅本地文件 |

### 3. 输入系统
| 项 | 状态 |
|----|------|
| 鼠标/点击/键盘手势 | ✅ 已实现（单击/双击/长按/拖拽/甩动） |
| 手势名一致性 | ✅ 已修（`InputManager.ts:98` 发 `tap`/`doubleTap`，`PetScene.ts:287-288` 已按同名判定并 `playById("spin")`） |
| **键盘快捷键覆盖** | 🟡 `InputParser.ts:86-103` 仅映射 `d/s/m/q/i` 5 键（其中 `i`→`idle` 在 `dispatchCommand` 无分支，实际无效）；`CommandSystem` 已注册 `t/h/z/j/c/f/p` 7 个命令但**键盘未绑定** → 只能从命令面板或语音触发 |
| 触摸专用逻辑 | ❌ 仅类型声明，无独立实现 |
| 鼠标轨迹→情绪/注意力推断 | ❌ 只算 speed |
| 图片/视频输入采集（抽帧/上传） | ❌ 完全缺失 |
| 3D 热区真实投影命中 | ❌ 纯坐标简化分区 |

### 4. 快速命令系统
| 项 | 状态 |
|----|------|
| 命令注册/匹配/执行 | ✅ 已实现（10 条单测覆盖） |
| 中断策略（stop/pause + 按类型/状态/全部） | ✅ 已实现（`CommandSystem.ts:223-227` `applyInterrupt` → `PetScene.ts:66-79` 注入真实 `stopByTypes`/`stopAll`/`pause`） |
| 拖拽文件触发 / 触摸触发 | ❌ trigger 类型有，未接入分发 |

### 5. 宠物行为
| 项 | 状态 |
|----|------|
| 待机/主动/兴奋/安静状态机 | ✅ 已实现（13 条单测） |
| 调皮捣蛋模式 | ✅ 已实现（`PetBehavior.ts:186-187` mischief 阈值切换 + `PetScene.ts` `set_mischief` 分支） |
| 偷吃图标 | ✅ 已实现（`onEatIcon` 事件 → `PetScene.ts:82` 吐出一串图标） |
| 吐图标（连点/甩动） | ✅ 已实现（`flick` → `throw_icons`） |
| 无聊度→主动行为细化 | 🟡 有基础版（`updateCare` + `onCareReminder`），无更细的主动关怀策略 |
| 勿扰时段 / 主动节流 | ❌ 缺失 |

### 6. 语音
| 项 | 状态 |
|----|------|
| 唤醒词 + 语音转文本 | ✅ 已实现（Web Speech） |
| VAD 静音切分 / 本地初筛 | ✅ 已实现（`client/src/voice/VAD.ts` + `VoiceCapture.ts`，RMS 能量 + 起止/静音/最长/最短判定） |
| 服务端 ASR 接入 | ✅ 已实现（`POST /api/ai/voice-parse` 代理 → `/ai/parse/voice`，未配置 `AI_API_KEY` 时明确降级提示；E2E 8/8） |

### 7. 系统功能
| 项 | 状态 |
|----|------|
| 本地文件搜索 | ✅ 已实现（浏览器 FS API） |
| 安全监控 | 🟡 模拟采样，未接 Tauri 系统钩子 |
| 配置系统 | ✅ 已实现 |
| 系统功能指引（新手引导/情境提示） | ❌ 缺失 |

### 8. 多国 UI
| 项 | 状态 |
|----|------|
| 13 语言资源 + i18next 动态绑定 | ✅ 已实现（`client/src/locales/` 下 13 个语言包，**每个 185 key**，相对 zh-CN 缺失 0 / 多余 0；42 条 i18n 单测 + `npm run test:i18n` 校验脚本） |
| 设置面板文案 | ✅ 已补齐（13 个 `settings.*` key 已加入全部 13 个语言包，每个语言包 `settings.*` 计数 = 13） |
| 唯一绑定模式的交互 | 🟡 有字段，UI 切换不完整 |

### 9. 多宠物 / 成长
| 项 | 状态 |
|----|------|
| 多宠物切换 + 换肤 | ✅ 已实现（`PetSelector.tsx` + `App.tsx` 下载换肤） |
| 成长等级/信任度数据 | 🟡 切换真实，但 `petCollectionStore.ts:22-47` 的 level 3/1/2、trust 55/10/30 是**硬编码假数据**，与 `PetBehavior.gainTrust/computeLevel` 无同步 |

### 10. 宠物动作日志
| 项 | 状态 |
|----|------|
| 记录 / 查询 / 过滤 / TXT+JSON 导出 | ✅ 已实现（13 条单测） |
| 目录配置接线 | ✅ 已修（`App.tsx:317` `onSetLogDir={(dir) => actionLog.setLogDir(dir)}`，按钮不再空操作） |
| 真实文件系统落盘 | 🟡 `PetActionLog.persist()` 批量写 **浏览器 `localStorage`**（`STORAGE_KEY`），非真实文件系统；Tauri/Node 的 fs 写入未接入 |

---

## 三、AI 服务

| 项 | 现状 |
|----|------|
| Studio 一句话生成资产包 | ✅ 完整流水线（解析/生成/打包/校验） |
| 线上模型真实接入 | 🟡 Provider 已写好，需 `AI_API_KEY` 才激活；默认走降级 |
| 视频→动作 | 🟡 OpenCV 抽帧 + 视觉 LLM，依赖 opencv 未装则简化 |
| AI 建模（文本→3D 模型） | 🟡 `online_3d.py` 真实 provider（多视角图/3D 接口 + 参数化降级），配 Key 才走线上 |
| 语音 ASR 客户端链路 | ✅ 已实现（客户端 `/api/ai/voice-parse` 代理 → `/ai/parse/voice`，支持降级提示） |
| AI 生成资产一键发布商店 | ✅ 已实现（`StudioPanel.tsx` `handlePublishToStore` → `api.publish` → `POST /api/store`） |
| `/metrics` 端点 | ✅ 已修复（`metrics.py` 无参数 `async def metrics()`，不再 422） |
| 可观测性（Session/Trace/Span） | ✅ 已实现（`/observability/*` 路由已挂载） |

---

## 四、生产级缺口

| 项 | 现状 |
|----|------|
| Docker / CI / CD | ✅ 已就绪（`docker-compose.yml`、`.github/workflows/ci.yml` + `deploy.yml`） |
| 监控告警规则 | ✅ 已就绪（`server/monitoring/alerts.yml` 含 ServerDown/HighErrorRate/OrderDrop/ActiveUsersAbnormal/HighAIGenFailure/StorePurchaseDrop；`grafana-dashboard.json` 6 面板；已挂入 `prometheus.yml` `rule_files` 与 docker-compose） |
| **指标写入源完整性** | 🟡 `http_requests_total` 无调用点恒 0；`active_users` 无更新点 → 依赖这些指标的告警面板数据为空 |
| 日志采集（Loki/ELK） | ❌ 只有 tracing 结构化日志 |
| 真实支付渠道 | 🟡 抽象已有，微信/支付宝/Stripe 均为占位返回（`payment.rs`） |
| 支付回调 webhook | ✅ 验签为真实 HMAC-SHA256 + 防重放 + 缺密钥 503；渠道侧签名格式对接与真实渠道联调未做 |
| 读写分离 | ❌ 未实现 |
| 可观测性对接（trace 上屏/采集器） | 🟡 Tracer 有，未接 Opentelemetry 采集器 |
| 客户端安全（CSP/签名/更新） | ❌ 未完善 |
| **客户端自动化测试** | ✅ 已建立（`vitest run`，**7 个测试文件 / 112 用例全通过**：`InputParser` 17、`locales` 42、`PetBehavior` 13、`PetActionLog` 13、`PetDialogue` 13、`CommandSystem` 10、`StudioPanel` 4；另有 `test:i18n` 语言包一致性校验脚本） |
| 性能基线/回归 | ❌ 未建立 |

---

## 五、产品/体验级缺口

| 项 | 现状 |
|----|------|
| **宠物云记忆/跨设备同步** | ❌ **S 级**：表设计有（`pet_memories`/`pet_profiles`）、接口有，但服务端纯 HashMap 无持久化 → 重启即丢 |
| 数字遗产/传承 | 🟡 接口已实现（`/api/pet/legacy` + `/legacy/import`），但底层同为 HashMap，重启即丢 |
| 情感/成长系统（信任度/亲密度） | 🟡 `PetBehavior` 有真实 gainTrust/computeLevel，但多宠物列表数据未同步（见二.9） |
| 多宠物/宠物社交 | 🟡 切换与换肤真实，成长数据硬编码；无社交能力 |
| 移动端/实体硬件 | ❌ 未规划 |
| 付费墙接入客户端 | ❌ 商店购买是模拟支付，客户端无订阅状态管理 |

---

## 六、优先级建议（按价值/成本）

### P0（必须先做——消除 S 级数据丢失）
1. **宠物云记忆/数字遗产接 repo + `001_init.sql` 已有表**，做真实落库
2. **收藏列表接 repo**：`favorites.rs` 改读 `repo`（`state.store_items` 无写入点，恒为空）
3. **管理后台统计改读 repo**（PG 模式下不再恒 0）
4. **补 `record_request()` 调用点**（中间件层），恢复 `http_requests_total`

### P1（体验闭环）
5. 快捷键：把 `CommandSystem` 已注册的 7 个命令在 `InputParser.parseKey()` 补齐（或明确只保留 4 键并同步文档）
6. 多宠物成长数据与 `PetBehavior` 打通（`petCollectionStore` 硬编码假数据）
7. 动作日志 `persist()` 接 Tauri/FS 真实写入（当前为 localStorage）
8. 唯一绑定模式的 UI 切换补全

### P2（生产加固）
9. 支付渠道真实签名格式对接与联调（微信/支付宝/Stripe）
10. AI 真实模型接入线上密钥验证（text-to-3D / 语音 ASR）
11. E2E 补 webhook / 订单 / `/api/users/me` / `/api/licenses/check` 四段
12. 客户端测试覆盖率提升（当前 112 用例已覆盖核心纯函数）

### P3（愿景）
13. 移动端 / 实体硬件
14. Opentelemetry 采集器对接
15. 性能基线 + 回归

---

*本盘点为后续迭代的依据，按 P0→P3 逐项推进。状态以当前工作区代码为准，代码修复后请同步更新本表。*
