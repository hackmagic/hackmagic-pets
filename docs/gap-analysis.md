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

## 2026-12-02 复核更新（以本节为准）

> 下方正文保留 2026-10-19 的历史盘点；本轮按用户要求把剩余开发项批量推进后，以下条目的状态已变化。

| 条目 | 原状态 | 现状态 | 证据 |
|------|--------|--------|------|
| 真实支付渠道 | 🟡 全部占位 | 🟡 Stripe 已接入 | `payment.rs` 真实 Checkout Session + `webhook.rs` Stripe-Signature 验签；微信/支付宝仍显式未实现（需商户证书） |
| PR-4 省电 UI / dpr 自适应 | 🟡 待做 | ✅ 已实现 | `AdaptiveDpr.ts` + 设置面板三档 + 系统面板性能分区 |
| S3 真库 | 🟡 localhost 假降级 | 🟡 代码已修、真库未跑 | 完整 AWS4 签名 + 密钥接线；`tools/verify-infra.sh` 与 4 个 `#[ignore]` 测试；本机 Docker daemon 未运行 |
| 计划任务真实落盘 | ❌ | ❌ 未变 | `scheduler.rs` 仍只校验参数并返回平台不支持，M2 自动化执行器已落库但系统计划任务未接 |
| 习惯总结与自动化建议 | ❌ | ✅ 已实现 | `assistant/automation.rs`：习惯挖掘 + CRUD + 白名单执行 + 审计 + 防重入 |
| 记忆分层与 Agent Pack | ❌ | ✅ 已实现 | `assistant/memory.rs`：候选确认、检索、默认拒绝规则、导出（敏感默认排除） |
| 托管代理与配额计费 | ❌ | 🟡 已实现接口 | `routes/assistant.rs`；需 PG + `AI_API_KEY`；目录签名仍为 HMAC，正式上线需非对称 |
| macOS / Linux 采集 | 🟡 | 🟡 macOS 骨架 | `collectors/macos.rs` 条件编译实现 mdfind 应用采集与 Safari 路径推导；Safari 解析仍标记 partial |
| 移动端 / 实体硬件 | ❌ 未规划 | 🟡 桥接契约已实现 | `routes/device.rs` + `docs/device-bridge-protocol.md`；RN App 与固件本体未开发 |

**仍未完成**：微信/支付宝真实渠道、系统计划任务落盘、目录非对称签名、RN App / 固件、真库实测（需启动 Docker）、S 级第二人复核签字（按用户要求跳过门禁）。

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
| 管理后台统计 | ✅ 已修（2026-12-02） | 新增 `Repo::stats()`；`admin.rs` 统计/用户/资源列表统一 repo 优先，PG 模式读真实表 |
| 我的收藏 | ❌ | `favorites.rs:51` 读 `state.store_items`，但 `store.rs` 发布时只写 `repo`，**全仓无 `state.store_items` 写入点** → 收藏列表恒为空 |
| 宠物云记忆/云同步 | ❌ | `pet_memory.rs` 全部读写 `state.pet_*` HashMap（9 处），`repo.rs` 中 grep `pet` **零命中**；`migrations/001_init.sql:128,139` 建了表却无代码写入 → **重启即丢（S 级）** |
| 监控请求指标 | 🟡 | `monitor.rs:116` `record_request()` **全仓无调用点** → `http_requests_total` 恒 0（订单/AI/商店购买/语音 ASR 计数有调用点，正常） |

**优先级：最高**。上述 4 项是「看起来生产化、实际未生产化」的剩余部分。

---

## 二、客户端功能深度

### 0. 宠物形象（2026-11-30 新增，优先级 P1）
| 项 | 状态 | 说明 |
|----|------|------|
| 默认形象「鲸鱼娘」几何 | ✅ 已实现 | 2026-11-30 用 `WhaleGirlBlueprint` 15 件Q版重绘（曾一度 ❌：原 2026-11-26 记录声称的重写从未进入任何分支，已在该记录加更正声明） |
| 冷调布光 / setSkin 回退色 | ✅ 已实现 | `PetScene.ts` 灯光与 `setSkin` 回退色为鲸鱼娘配色 |
| 参考截图 | ✅ 已对齐 | `docs/evidence/2026-11-30-whale-girl-toon.png` 为当前真实渲染结果 |

**2026-11-30 决策与进展：选路线 1（程序化重绘），已全部完成。**
> - **步骤 1（✅）部件蓝图**：`PetModel` 的几何构建抽为 `PetBlueprint` 声明式数据，改形象=改数据。结构快照比对证明重构前后视觉零变化。
> - **步骤 2（✅）卡通着色**：`MeshToonMaterial` + 三阶渐变贴图，亮度直方图判定已从「像写实」转为「像卡通」。
> - **步骤 3（✅）Q 版形象**：15 件蓝图、7 关节全覆盖、draw call ≤16、色板扩展 5 个可选键。
>
> **剩余（可选，非阻塞）**：
> - **步骤 4**：用 Canvas 渐变贴图替代部分几何件（眼睛的瞳仁/高光多层），可把 draw call 进一步压到 12 以内并提升近看质量。当前眼睛是纯色球，近看无神。
> - **步骤 5**：若新增关节（如裙摆摆动、发丝次级运动），需同步 4 处：`PresetActions` / `PetBehavior` / `packAdapter` / `online_3d.py` 的 `JOINTS`。**风险：`JOINT_MAP` 对未知关节静默忽略，写错不会报错**，届时应先补测试锁死（可参考 `WhaleGirlBlueprint.test.ts` 的做法）。
>
> **2026-11-30 二次决策：用户选定路线 B（glTF），PR-2 已恢复并完成「管线」部分。**
> - `GltfPetRuntime` 已实现 `PetRuntime` 接口，与几何体实现可互换；
> - 骨骼名归一化、超限校验、尺寸归一化、AnimationMixer、dispose 全链路真机验证通过；
> - **真实模型资产已接入并默认启用（2026-12-02）**：`client/public/models/whale-girl.glb`
>   （27988 面 / 7 骨骼 / 7 个动作 clip / 3 张贴图），`resolveGltfUrl()` 内置默认地址，
>   加载失败自动降级几何体；`test-pet.glb` 仅作程序化测试 fixture。
>   如需关闭：`VITE_PET_GLTF=none` 或 `?gltf=none`。
>
> 原路线 1（程序化几何体）的成果保留：卡通着色、环境贴图、相机与色调映射、帧率调度均与运行时实现无关，
> 两种实现共用。几何体形象（`WhaleGirlBlueprint`）继续作为 **glTF 缺失时的兜底**。
>
> 因选路线 1 时的以下说明**已过时**，保留作为决策历史：：`GLTFLoader`/Draco/meshopt/`AnimationMixer` 全部不引入，`client/public/models/` 继续留空。仅当将来要上移动端/硬件端做大尺寸展示，或要接入社区现成角色模型时再启用。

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
| **键盘快捷键覆盖** | ✅ 已修（2026-12-02）：`InputParser.parseKey()` 覆盖全部 12 个键（`d/s/m/q/i/t/h/z/j/c/f/p`），`CommandSystem` 新增 `idle` 命令，`PetScene.dispatchCommand()` 补齐 `idle` 分支；`q` 的 action 名统一为 `set_quiet` |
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
| 成长等级/信任度数据 | ✅ 已修（2026-12-02）：去掉硬编码假数据，`PetBehavior.onGrowth` → `petCollectionStore.updateGrowth`（localStorage 持久化），切换宠物和 glTF 升级时恢复；等级按信任阈值重算 |

### 10. 宠物动作日志
| 项 | 状态 |
|----|------|
| 记录 / 查询 / 过滤 / TXT+JSON 导出 | ✅ 已实现（13 条单测） |
| 目录配置接线 | ✅ 已修（`App.tsx:317` `onSetLogDir={(dir) => actionLog.setLogDir(dir)}`，按钮不再空操作） |
| 真实文件系统落盘 | ✅ 已修（2026-12-02）：新增 Tauri 命令 `pet_log_read` / `pet_log_write`，固定写入应用数据目录 `pet-logs/actions.json`（临时文件 + 原子替换，前端不能指定路径）；浏览器仍写 localStorage |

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
| 多宠物/宠物社交 | 🟡 切换/换肤/成长数据已打通；无社交能力 |
| 移动端/实体硬件 | ❌ 未规划 |
| 付费墙接入客户端 | ❌ 商店购买是模拟支付，客户端无订阅状态管理 |

---

## 六、优先级建议（按价值/成本）

### P0（必须先做——消除 S 级数据丢失）
1. **宠物云记忆/数字遗产接 repo + `001_init.sql` 已有表**，做真实落库
2. **收藏列表接 repo**：`favorites.rs` 改读 `repo`（`state.store_items` 无写入点，恒为空）
3. ~~管理后台统计改读 repo~~ ✅ 2026-12-02 完成（PG 模式下不再恒 0）
4. **补 `record_request()` 调用点**（中间件层），恢复 `http_requests_total`

### P1（体验闭环）
5. ~~快捷键：把 7 个命令在 `InputParser.parseKey()` 补齐~~ ✅ 2026-12-02 完成（含 `idle` 命令与分发分支）
6. ~~多宠物成长数据与 `PetBehavior` 打通~~ ✅ 2026-12-02 完成（含 localStorage 持久化）
7. ~~动作日志 `persist()` 接 Tauri/FS 真实写入~~ ✅ 2026-12-02 完成
8. 唯一绑定模式的 UI 切换补全（仍未做）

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

## 五、AI 生活管家（M0 已完成，后续按 PRD 里程碑推进）

> 依据 [ai-life-assistant-prd.md](ai-life-assistant-prd.md) v1.2。M0 交付引导、档案、授权、钥匙串、Provider 配置、宠物事件桥、本地库骨架；采集与自动化只到「契约 + 门禁 + 占位返回」，属**有意为之的分期**，已在此登记。

| 项 | 状态 | 说明与优先级 |
|----|------|--------------|
| 四类采集器真实实现（软件清单/浏览器/使用活动/最近文件） | 🟡 | 软件清单（Windows 注册表）、浏览器（Chromium 系 + Firefox 的域名聚合与书签统计）、前台使用活动（30 秒采样 + 空闲检测 + 小时聚合）、最近文件扩展名统计；真机：软件 226 条 / 62ms，Edge 30 天 7110 次访问 / 200 个域名（`domains_truncated`）、书签 3346 条，活动 6 条分钟记录 → 1 个小时桶（`top_apps` 含 5 分钟 / 6 次会话）；最近文件（Windows Recent 下的快捷方式，只出数量与扩展名分布）已接通，本机最近列表为空故条目为 0（限制码 `recent_list_empty`），内置精选目录与推荐打分已同批交付，见下一行 |
| 内置精选目录与推荐排序 | 🟡 | 内置目录 24 条（软件 12/资源 7/课程 3/模板 2）与打分已接通：`catalog/seed.json` + `catalog/mod.rs`，命令 `assistant_catalog_info` / `assistant_recommend` / `assistant_recommend_act`，面板收尾页可「换一批/打开/不感兴趣」；真机 6 条混合结果（resource/software/template），忽略即持久化。书签**三态**已接通：面板按授权情况先取软件清单与书签域名，`match_state` 输出 `installed`/`bookmarked`/`not_bookmarked`/`unknown`，未授权则保持「未判断」；真机 `sw.deepl`、`sw.figma` 判为已安装，`tpl.*` 因 github.com 已收藏判为已收藏。**剩余**：目录条目规模与签名/远端更新按 Q1/M2 |
| 报告生成（日报/周报/月报） | 🟡 | 引擎与界面已完成：`report.rs` 真实指标（活跃/空闲/专注块/最长连续/切换/深夜/应用分布/24 小时/每日趋势）+ 三维评分 + headline + 洞察 + 建议 + 同比，落库与 Markdown 导出已通；真机周报验证通过并修掉 4 个数据一致性缺陷。**剩余**：建议里的「开始专注」「做自动化」在 M1 只提示不可执行（属 M2）；报告文案是模板拼装，模型改写留到接上 Provider 之后 |
| 计划任务真实落盘（`schtasks` / `launchd` / `systemd`） | ❌ | M0 仅校验 cron/timezone/argv 后返回 `ASSIST_UNSUPPORTED_PLATFORM`；M2 P1 |
| 习惯总结与自动化建议 | ❌ | 依赖 M1 采集；M2 P1 |
| 记忆分层与 Agent Pack 导出 | ❌ | 表结构已建，逻辑未写；M3 P2 |
| 托管代理与配额计费 | ❌ | M4 P2，默认走自带 Key 直连 |
| 跨设备同步 | ❌ | 未排期（PRD 14.2 Q2 待定） |
| 宠物提醒事件 | 🟡 | 已接 `consent_needed`、`collect_done`、`collect_unsupported`、`profile_saved`、`error` 五类与节流/勿扰策略；真实采集事件要等 M1 才会触发 |
| macOS / Linux 采集 | 🟡 | 平台能力表已声明，实际采集 M2/M4 |
| K12 兜底（学生-小学/初中默认关闭历史与活动采集与消费类推荐） | ✅ | `Profile::k12_guard_active()` + `defaultConsentChoices()` 已生效并有单测 |

---

*本盘点为后续迭代的依据，按 P0→P3 逐项推进。状态以当前工作区代码为准，代码修复后请同步更新本表。*
