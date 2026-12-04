# AI 宠物 · 实际进度报告

> 版本：v3.0 · 2026-10-19 修复后复核（基于真实代码 + 实跑验证，非文档宣称）
> 评定标准（按 [acceptance.md](acceptance.md) 门禁）：
> - ✅ **完成**：代码真实可运行，**走完 6 步验收流程**并在 [acceptance-log.md](acceptance-log.md) 留有证据
> - 🟡 **半成品**：有实现，但依赖外部条件、未完全接线、或用户不可达
> - ❌ **未完成**：只有骨架/占位/TODO，或存在阻断性缺陷
>
> ⚠️ **v3.0 修订说明**：v2.0 记录的 11 项 S 级/P0/P1 缺陷已在 v3.0 全部修复并实跑验证。
> 本版状态由 Lead 逐条复跑确认，不是转述他人报告。v2.0 的核查证据见
> [status-audit-2026-10-19.md](status-audit-2026-10-19.md)（该文件记录的是**修复前**状态，保留作历史）。

---

## 2026-12-04 本地小游戏 L4（数据打通：进度/战绩持久化 + 跨端同步 + 习惯挖掘）

> 按 `docs/acceptance.md` 六步流程验收，记录见 `docs/acceptance-log.md`。

| 项目 | 状态 | 落地位置 / 证据 |
|------|------|----------------|
| 服务端表结构 | ✅ 完成 | `server/migrations/005_pet_game.sql`：`pet_game_progress`（user×game×level 主键、最高分/次数/累计时长/通关标记）、`pet_game_records`（单局汇总）；两个索引；幂等 DDL |
| 仓储层 | ✅ 完成 | `GameRepo`（内存 + PG 双实现）：一局写入同时 UPSERT 进度，`GREATEST` 保证最高分只增不减；单用户战绩上限 500 条 |
| 服务端 API | ✅ 完成 | `GET /api/pet/games/progress`、`GET/POST /api/pet/games/records`；`user_id` 一律取 token，入参白名单校验（mode/outcome/分值/时长/非法字符）；6 例路由测试 |
| 客户端同步 | ✅ 完成 | `game/progress/GameProgressSync.ts`：localStorage 先写、登录后上传、失败进待补队列（上限 50）、多端合并取 max 不重复计数；8 例单测 |
| 结算上报 | ✅ 完成 | `PetScene.detectGameOutcome()`：玩家/自主两种模式都在结算帧上报（含模式、胜负、得分、时长）；中途退出不产生战绩 |
| 面板展示 | ✅ 完成 | `GamePanel` 显示「最高分 N · 已玩 M 次」，结算面板显示最高分；打开面板即拉取服务端进度（换设备无需先玩一局）；13 语言 +2 key |
| 习惯挖掘 | ✅ 完成（桌面端未实机） | Tauri `assistant_record_game_play` → `Store::record_game_play()` 按分钟摊入 `activity_minutes`（app=`pet-game`，尊重采集授权）；2 例单测 |

**验证**：客户端 34 文件 / **455 通过**、`tsc --noEmit` 0 错误、13 语言 × 240 key 一致、`npm run build` 成功；服务端 **104 通过**（+4 ignored）、clippy 零告警；Tauri **136 通过**、clippy 零告警；AI 服务 38 通过。

**浏览器实测（真实登录 + 真实服务端）**：超时判负写入 `plays=1/total=28s`；自主通关写入 `won/90 分/cleared=true`；中途退出不新增战绩；清空本地缓存（模拟新设备）后打开面板从服务端恢复「已玩 3 次」；登出后完成一局进入待补队列，重新登录打开面板自动补传（`pending=[]`，服务端 `plays=3`）；接落物与收集躲避进度分别计数；未带 token 访问返回 401。截图：`docs/evidence/2026-12-04-l4-progress-sync.png`、`2026-12-04-l4-victory-record.png`。

**已知限制**：习惯挖掘命令只在 Tauri 桌面端生效，本次仅在单元测试层验证（未启动桌面壳实机游玩）；浏览器预览下静默跳过。

---

## 2026-12-03 本地小游戏 L3（玩法扩展 + 关卡数据 + 编辑器）

> 按 `docs/acceptance.md` 六步流程验收，记录见 `docs/acceptance-log.md`。

| 项目 | 状态 | 落地位置 / 证据 |
|------|------|----------------|
| 接落物玩法 | ✅ 完成 | `client/src/game/runtime/CatchGame.ts`：底部左右移动、星星/炸弹、接住计分、漏接扣命、胜负结算；12 例单测；自主实测通关 100 分 |
| 关卡数据格式 | ✅ 完成 | `game/levels/types.ts`（纯 JSON + 上限）、`validate.ts`（白名单校验，拒绝未知 key/原型污染/越界，19 例）、`presets.ts`（4 内置关卡启动即校验） |
| 关卡编辑器 | ✅ 完成 | `GamePanel` 玩法 tab + 关卡选择 + 生命/时限/目标数编辑，实时校验、非法参数禁用开始；13 语言 +14 key |
| 玩法可插拔验证 | ✅ 完成 | 同一宿主跑 2 个玩法零改动；`CollectGame` 也接入关卡数据（+2 例）；`factory.ts` 关卡 → 工厂 |
| 跨玩法 AI 迁移 | ✅ 完成 | `GameSnapshot.constraints.horizontalOnly` + PetAgent `patrol` 模式；实测发现并修复 3 个适配缺陷（待机超时/dy 误判/高空炸弹逼墙角） |

**验证**：客户端 33 文件 / **447 通过**、`tsc --noEmit` 0 错误、13 语言 × 238 key 一致、`npm run build` 成功；浏览器实测两玩法均可通关、编辑器参数真实生效、非法输入被拦截；截图 `docs/evidence/2026-12-03-l3-catch-autonomous-victory.png`。

---

## 2026-12-03 本地小游戏 L2（宠物自主游玩）

> 按 `docs/acceptance.md` 六步流程验收，记录见 `docs/acceptance-log.md`。

| 项目 | 状态 | 落地位置 / 证据 |
|------|------|----------------|
| PetAgent 效用决策 | ✅ 完成 | `client/src/game/ai/PetAgent.ts`：避险 > 脱困 > 休息 > 收集的优先级；价值/距离/风险/无聊探索/疲惫惩罚；目标锁定防抖动；17 例单测 |
| 行为状态机联动 | ✅ 完成 | `PetBehavior.state.energy/boredom/satiety` 直接喂入决策；低能量/低饱食触发休息（带冷却），无聊时偏好远处目标探索 |
| 玩家/自主双模式 | ✅ 完成 | `gameStore.mode` + `PetScene.setGameMode()`；两条模式共用同一 `applyIntent` 通路，**切换不重开局**，分数/生命/时间保留；游戏中可随时接管 |
| 成长反哺 | ✅ 完成 | 自主通关经 `behavior.gainTrust()` → `onGrowth` → `petCollectionStore` 回写；实测 trust 0→2、interactions 0→1 |
| UI 与文案 | ✅ 完成 | `GamePanel` 模式切换 + 决策形态标签（找金币/躲危险/歇一会儿/脱困中）；13 语言同步 +9 key |

**验证**：客户端 31 文件 / **412 通过**、`tsc --noEmit` 0 错误、13 语言 × 224 key 一致、`npm run build` 成功；浏览器实测自主收齐 9 金币通关（分数 10→90）、观察到 `flee` 9 次且生命保持 3、玩家接管后按键生效、退出后相机/位置/模式完整还原；截图 `docs/evidence/2026-12-03-l2-autonomous-victory.png`。

---

## 2026-12-03 本地小游戏 L1（收集躲避）

> 按 `docs/acceptance.md` 六步流程验收，记录见 `docs/acceptance-log.md`。

| 项目 | 状态 | 落地位置 / 证据 |
|------|------|----------------|
| L1 收集躲避玩法 | ✅ 完成 | `client/src/game/runtime/CollectGame.ts`：9 金币 / 3 巡逻危险物 / 3 命 / 60 秒 / 碰撞与无敌 / 胜负结算；12 例单测 |
| 按住持续移动 | ✅ 完成 | `GameInput.gameMoveIntent()` + `InputManager` keyup/blur + `PetScene` 逐逻辑步合成意图；修掉 L0「按一次走一次」限制 |
| 玩法相机提示 | ✅ 完成 | `GameController.camera` 可选字段（不破坏 L0 契约）；`CollectGame` 声明高位跟随机位，场地可见 |
| 游戏 HUD / 结算 / 重开 | ✅ 完成 | `gameStore.timeLeft` + `GamePanel` 分数/生命/时间、胜负面板与「再来一局」；13 语言同步 +8 key |
| 浏览器主流程实测 | ✅ 完成 | 进入→移动→收集→受击→超时失败→重开→收齐获胜→Esc 退出还原；截图见 `docs/evidence/2026-12-03-l1-*.png` |

**验证**：客户端 30 文件 / **395 通过**、`tsc --noEmit` 0 错误、13 语言 × 215 key 一致、`npm run build` 成功；服务端 / Tauri / AI 服务回归结果见本文件末与验收记录。

---

## 2026-12-02 第二批补齐（按用户要求推进剩余项）

> 门禁流程按用户要求跳过：本节只记录**代码实装与编译/测试结果**，不代表已走完 `acceptance.md` 六步验收。

| 项目 | 状态 | 落地位置 / 证据 |
|------|------|----------------|
| PR-4 省电与性能面板 | ✅ 实现 | `client/src/pet/AdaptiveDpr.ts`（2s 慢帧降档 / 5s 快帧升档，含滞回）、`PetScene.applyDprLevel`（saver 锁 DPR 1 + 关阴影）、`ConfigSystem.powerMode`、`SettingsPanel` 三档选择、`SystemPanel` 性能分区；新增 6 例单测 |
| 真实支付（Stripe） | ✅ 实现 | `server/src/payment.rs` 真实 Checkout Session；`webhook.rs` `/api/webhook/stripe` 验签 `t=<秒>,v1=<hex>` + 300s 防重放；订单在 `reason != null` 时一律 503 不落单；微信/支付宝仍为显式未实现 |
| 基础设施真库验证 | 🟡 脚本就绪、本机未跑 | S3 密钥接线 + 完整 AWS4 签名（官方向量单测）；`tools/verify-infra.sh` 一键起 PG/Redis/NATS/MinIO 并跑 `server/src/infra_smoke.rs` 四个 `#[ignore]` 测试；**本机 Docker daemon 未运行，未执行真库验证** |
| AI 管家 M2 | ✅ 实现 | `client/src-tauri/src/assistant/automation.rs`：习惯挖掘、自动化 CRUD、白名单执行、试运行、幂等、失败自动停用、全局急停、审计；8 例测试 |
| AI 管家 M3 | ✅ 实现 | `assistant/memory.rs`：候选确认、记忆检索、默认拒绝安全规则、Agent Pack 导出（敏感默认排除）；6 例测试 |
| AI 管家 M4 | 🟡 部分实现 | 服务端 `routes/assistant.rs`（托管代理配额/目录后台/ETag/报告元数据）与 macOS 采集骨架已实现；**目录签名为 HMAC 对称密钥，正式上线需换非对称签名**；无 PG 时端点返回 503（不 mock） |
| 移动端/硬件桥接 | ✅ 协议与接口 | `server/src/routes/device.rs` + `migrations/004_device_bridge.sql` + `docs/device-bridge-protocol.md`；RN App 与固件本体尚未开发 |

**全量验证**：客户端 `npm test` 332/332、`tsc --noEmit` 0 错误、`npm run build` 成功、13 语言 × 200 key 一致；服务端 `cargo test --all-targets` 98 passed / 4 ignored、`cargo clippy -D warnings` 零告警；Tauri `cargo test --all-targets` 134 passed、`cargo clippy -D warnings` 零告警。

---

## 一、完成度总览

| 模块 | 完成度 | 说明 |
|------|--------|------|
| **服务端核心**（用户/鉴权/商店/订单/授权/分成） | ✅ 90% | 全链路实测通过；授权校验与下载鉴权结论已统一；auth 反向条件已修；2026-10 完成 JWT/定价/退款/脱敏加固 |
| **管理后台**（审核/看板/用户/结算） | 🟡 88% | 统计/用户/资源列表已改读 Repository（2026-12-02）；`isAdmin` 仅在模块加载时求值一次，账号切换不同步 |
| **Repository 持久化** | ✅ 90% | PG 双通道；宠物云记忆/数字遗产已接入 repo；订单/授权双写 |
| **缓存/队列/存储接入** | 🟡 75% | 实现真实，本地默认降级（需 docker 才激活）；2026-12-02 补 S3 密钥接线 + 完整 AWS4 签名 + 真库验证脚本（本机 Docker 未运行，未实测） |
| **支付** | 🟡 75% | Stripe Checkout 真实下单 + 官方签名验签已接入（2026-12-02）；mock 仅非 prod；服务端定价 + 仅管理员退款；微信/支付宝仍显式未实现 |
| **AI 线上模型** | 🟡 60% | Provider 真实，默认走降级（需 API Key） |
| **客户端宠物**（渲染/行为/动作/成长） | ✅ 90% | 核心可玩、语音闭环真实、手势已对齐；成长数据已与行为系统打通并持久化；PR-4 省电档与 DPR 自适应已接入 |
| **客户端音乐** | ✅ 85% | Web Audio 引擎真实 + `MusicFxPanel` 已接入 UI；八音盒联动已修复 |
| **AI 全链路测试** | ✅ 90% | mock 模型驱动，pytest 38/38 通过 |
| **监控告警** | ✅ 80% | 告警规则/看板就绪；`record_request()` 已接入中间件，`http_requests_total` 真实增长；AI `/metrics` 已修 |
| **一键启动/日志** | ✅ 85% | 动作日志批量落盘；Tauri 下真实写入应用数据目录（原子替换），浏览器保留 localStorage 兜底 |
| **AI 生活管家（M0–M4 代码）** | 🟡 M0 已验收；M2/M3 已实装；M4 部分 | 引导/档案/授权/钥匙串/Provider/宠物提醒/本地库（M0）；习惯挖掘 + 自动化执行审计（M2）；记忆分层 + 安全规则 + Agent Pack（M3）；托管代理配额 + 目录后台 + macOS 骨架（M4，需 PG 与真实签名）；第二人复核签字按用户要求暂不处理 |
| **本地小游戏（宠物 × 游戏）** | ✅ L0 宿主骨架 + L1 收集躲避 + L2 自主游玩 + L3 玩法扩展 + L4 数据打通已验收 | 目标与架构见 `docs/pet-game-prd.md` v2.0：游戏内置客户端本地运行，宠物为玩家角色，支持玩家操控与宠物自主游玩双模式。**2026-12-03 完成 L0**：`GameHost` + `GameController` 契约 + 游戏相机 + 输入上下文隔离 + 沙盒占位玩法 + 游戏面板（复用现有 glb / `PetRuntime` / 动作库 / 行为状态机，零新资产）。**同日完成 L1**：`CollectGame` 收集躲避（按住持续移动、自动/空格拾取、巡逻危险物、生命/无敌、计时、胜负结算、HUD 与重开），12 例单测；浏览器实测按住 D 移动 x 0→2.24、收集金币得分 0→10、碰危险物掉命 3→2、超时判负、收齐 9 金币得分 90 判胜、重开重置、Esc 退出后相机/位置还原、失焦不卡键、桌宠/游戏快捷键隔离（clip idle↔dance）。验收记录：`docs/acceptance-log.md`「L1 收集躲避玩法」；截图 `docs/evidence/2026-12-03-l1-collect-gameplay.png`、`2026-12-03-l1-collect-victory.png`。**同日完成 L2**：`PetAgent` 效用决策（避险/脱困/休息/收集四级优先级）+ 行为状态机联动 + 玩家/自主双模式随时切换不重开局 + 自主通关成长反哺；17 例单测；浏览器实测自主收齐 9 金币通关、避险 9 次生命不掉、玩家接管按键生效、退出完整还原。验收记录：`docs/acceptance-log.md`「L2 宠物自主游玩」；截图 `docs/evidence/2026-12-03-l2-autonomous-victory.png`。**同日完成 L3**：接落物第二玩法 + 关卡纯数据格式与白名单校验 + 关卡编辑器；两个玩法共用宿主零改动（验证可插拔）；跨玩法 AI 迁移中发现并修复 3 个真实适配缺陷。35 例新增单测；浏览器实测两玩法通关、编辑器参数生效、非法输入拦截。验收记录：`docs/acceptance-log.md`「L3 玩法扩展」；截图 `docs/evidence/2026-12-03-l3-catch-autonomous-victory.png`。**2026-12-04 完成 L4**：服务端 `pet_game_progress`/`pet_game_records` 表 + `GameRepo`（内存/PG）+ 3 个鉴权接口；客户端本地缓存 + 登录同步 + 离线待补队列 + 多端合并取 max；面板展示最高分/次数；Tauri 游戏时长进 `activity_minutes`。实测跨设备恢复、离线补传、按玩法分离计数。验收记录：`docs/acceptance-log.md`「L4 数据打通」；截图 `docs/evidence/2026-12-04-l4-progress-sync.png`、`2026-12-04-l4-victory-record.png` |

---

## 二、逐模块诚实评估

### 服务端（Rust）

| 功能 | 状态 | 证据 |
|------|------|------|
| 注册/登录/鉴权（argon2+JWT） | ✅ 完成 | 实测返回 token；`cargo test` 78 通过 |
| 商店发布/审核/购买/下载/分成 | ✅ 完成 | E2E 21/21 实测全流程（含作者分成） |
| VIP/月卡/按量订单 | ✅ 完成 | 订单与授权双写 repo；VIP 下单后 4 个 asset 授权全部 `owned:true` |
| 支付 webhook 验签 | ✅ 完成 | **S 级已修**：真实 HMAC-SHA256 + 300s 防重放 + 常量时间比较；实测未配置 503 / 错签名 403 / 过期 403 / 篡改 403 / 正确签名 200 |
| 限流中间件 | ✅ 完成 | **S 级已修**：`into_make_service_with_connect_info::<SocketAddr>` + 可信代理 CIDR；实测 IP A 105 次 → 200×100/429×5，IP B 不受影响；伪造 XFF 无法绕过 |
| 宠物云记忆/云同步/数字遗产 | ✅ 完成 | **S 级已修**：新增 `PetRepo` trait（4 方法）+ PG/内存双实现；实测 29 项持久化断言通过 |
| 授权校验 | ✅ 完成 | **S 级已修**：`/api/licenses/check` 改 repo 优先；实测购买后 `owned:true` 且与 `download` 结论一致 |
| 我的收藏 | ✅ 完成 | 已修：`my_favorites` 改从 repo 查商品；实测收藏→列表非空 |
| PostgreSQL 落库 | 🟡 半成品 | `repo.rs` 双通道；**本地默认走内存**，PG 路径因环境无 PG 未做真库 round-trip |
| Redis/NATS/S3 消费 | 🟡 半成品 | 实现真实，**本地默认降级**，需 docker compose |
| 监控指标写入 | ✅ 完成 | 已修：`monitor::track_requests` 中间件挂在最外层；实测 `http_requests_total` 2 → 12 → 15 真实增长 |
| 管理后台统计 | ✅ 完成 | 2026-12-02 改读 Repository：`Repo::stats()` 对 PG 走 4 条 COUNT，对内存走 MemoryRepo；用户/资源列表同样 repo 优先，无 repo 时降级内存镜像 |

**诚实说明**：业务逻辑已全部接到 Repository 层，**但当前本地运行用的是内存实现**，不是真实 PG。真实 PG/Redis/S3 需启动 docker-compose 才生效。这是"可切换但默认演示"的状态。

### 客户端（React+TS+Three.js）

| 功能 | 状态 | 证据 |
|------|------|------|
| 3D 宠物渲染 + 关节 | ✅ 完成 | **默认形象为真实 glb 鲸鱼娘**（2026-11-30 接入）：`client/public/models/whale-girl.glb`，1.90 MB / 27988 面 / 7 骨骼 / **7 个动作 clip**（idle·dance·jump·spin·greet·alert·thinking，真机逐个验证可播）/ 3 张贴图；真机加载 **120ms**，7 个关节**全命中**；蒙皮为高斯平滑权重（2-3 骨骼影响，非刚性分区）；截图 `docs/evidence/2026-11-30-whale-girl-glb.png`。资产由 Blender MCP 在用户会话内完成绑骨+压面+修材质（详见 acceptance-log）。**默认启用**（`resolveGltfUrl()` 内置默认值 / `.env.example` 已配置），加载失败时降级几何体形象 |
| 宠物形象管线 + 卡通着色 | ✅ 完成 | **管线**达标（不含形象本身）：`PetBlueprint` 声明式蓝图 + 合批（27 件 → **16 draw call**）；`MeshToonMaterial` + 三阶渐变贴图（亮度直方图从「像写实」转为「像卡通」）；相机 FOV 45→36 使画面占比 **37%→70%**；ACES→Neutral 色调映射；PMREM 环境贴图；帧率无关阻尼 `damp`；像素对齐。全量 **292 通过**。关键坑：①只换材质不生效（四灯各自量化后叠加抹平台阶）②眼睛 z 随头部缩放失效（已提取为常量推导） |
| glTF 骨骼模型管线（PR-2） | ✅ 完成（管线） | `GltfPetRuntime` 实现 `PetRuntime` 接口，可与几何体实现互换；**骨骼名归一化**覆盖 `ear_L`/`mixamorig:Head`/`tail_01`/`Arm-R` 等不规范命名（真机 **7/7 全中**）；超限校验（面数/骨骼/材质/贴图）防 UGC 恶意资产；归一化高度 **1.55**、脚底贴地；`AnimationMixer` + `crossFadeTo`；程序化关节偏移在 mixer 之后叠加；异步升级 + 失败降级到几何体。真机加载 **17.7ms**，帧率无回退。**无真实模型资产**，测试用程序化 glb（`scripts/make-test-glb.mjs`）；配 `VITE_PET_GLTF` 即启用。全量 **318 通过** |
| 渲染帧率节流（PR-0） | ✅ 完成 | 逻辑 30Hz 固定步长与渲染解耦；待机 **29.7fps** / 安静模式 **8.0fps** / 交互 **59.2fps** 三档真机实测；对照 60fps 常驻渲染帧数下降 **49.7%**；store 推送降至 5Hz 且无变化不写（调度换算 -99.2%）；新增 35 例测试，全量 234 通过；验收记录 `docs/acceptance-log.md`「宠物渲染帧率节流 + 状态推送去抖（PR-0）」；截图 `docs/evidence/2026-11-30-pet-framerate-after.png`。PR-4 省电档与 dpr 自适应已于 2026-12-02 补齐 |
| 宠物运行时抽象（PR-1） | ✅ 完成 | `PetRuntime` 接口 + `MeshPetRuntime` 实现，`PetScene`/`PetBehavior`/`ActionSystem` 不再直接持有 `PetModel`；呼吸/朝向/垂直偏移提升为语义化接口（不再让上层写 `group.scale`）；补 `playScript`/`stopByTypes`/`currentTrigger` 避免重构丢功能；行为无回退（三档帧率复测与 PR-0 对齐、截图逐像素一致）；新增 23 例契约测试，全量 **257 通过**；验收记录见 `docs/acceptance-log.md`「宠物运行时抽象 PetRuntime（PR-1）」；截图 `docs/evidence/2026-11-30-pr1-petruntime.png`。下一步 PR-2 需先解决 glTF 模型资产缺失 |
| 3D 宠物（几何体兜底形象） | ✅ 降级兜底 | 几何体形象含肚皮/内耳/眼部高光/腮红/手脚，ACES 色调映射 + 四点布光 + 接触阴影 + 渐变背景，待机含呼吸/眨眼/摆尾/耳朵抖动；**2026-12-02 起不再是默认**：glb 加载失败或显式 `?gltf=none` 时才呈现；截图 `docs/evidence/2026-11-26-pet-visual.png`、`docs/evidence/2026-11-30-pet-framerate-after.png` |
| 行为状态机（待机/调皮/安静/主动） | ✅ 完成 | `PetBehavior.ts:181-197` updateMischief、`:159-166` updateCare；13 个单测 |
| 动作系统（预设/调节器/AI动作） | ✅ 完成 | `ActionSystem.ts:32-34` setTweaks 生效；唯一 TODO 是 `:160-163` loadCustomScript |
| 音乐系统（导入/效果器/reverb/loop） | ✅ 完成 | 引擎真实（`MusicEngine.ts:103-193`）+ `MusicFxPanel.tsx` 已接入 `setEffects`/`setPitch`/`setRate`（`App.tsx:222-224`） |
| 八音盒联动 | ✅ 完成 | 已修：`PetScene.ts:181` 新增 `case "rotate"` 分支，`:418` `musicBox.drive` 读取 rotation |
| 命令系统（中断策略） | ✅ 完成 | `CommandSystem.ts:223-227` + `PetScene.ts:66-79` 注入真实实现；10 个单测 |
| 语音识别 | ✅ 完成 | Web Speech（默认）+ 服务端 ASR（本地 VAD 切分 + `/api/ai/voice-parse` 代理）；E2E 8/8 通过 |
| 本地搜索/安全监控 | 🟡 半成品 | 浏览器 FS API + 模拟采样 |
| 创作工厂 Studio | ✅ 完成 | 已修：`StudioPanel.tsx` 所有 Hook 上移到 `if (!store.open) return null` 之前，不再违反 #310；4 个渲染单测 |
| 多宠物/成长系统 | ✅ 完成 | 2026-12-02 打通：`PetBehavior.onGrowth` 回写 `petCollectionStore`（localStorage 持久化），切换宠物/glTF 升级时 `restoreGrowth()` 重灌；所有宠物从 Lv.1/信任 0 起步 |
| 宠物动作日志 | ✅ 完成 | 记录/查询/TXT+JSON 导出真实；`persist()` 批量 20 条 / 1 分钟落盘；2026-12-02 接入 Tauri 命令 `pet_log_read/write`，真实写入应用数据目录 `pet-logs/actions.json`（临时文件+原子替换），浏览器环境仍用 localStorage 兜底 |
| 商店收藏 / 评论列表 | ✅ 完成 | `StorePanel.tsx:75-112` + 服务端 reviews/favorites 已挂；收藏列表已修 |
| 管理后台面板 | 🟡 半成品 | 四 tab 端到端可用、权限守卫生效；但 `adminPanelStore.ts:14` isAdmin 仅模块加载时求值一次 |
| 多语言 | ✅ 完成 | 已修：13 种语言 × **185 key**，`settings.*` 13 个 key 已全部补齐；`npm run test:i18n` 校验 missing=0 extra=0；42 个单测 |
| 客户端自动化测试 | ✅ 完成 | **已建立**：vitest + @testing-library，15 个测试文件 / **199 用例全通过** |

### AI 生活管家（M0 已验收，M1 进行中，2026-11-22）

| 功能 | 状态 | 证据 |
|------|------|------|
| 六步引导（开始设置/身份/用途/授权/模型/收尾） | ✅ 完成 | `AssistantPanel.tsx`；真机实测走通，截图 `docs/evidence/2026-11-22-assistant-done.png`；`AssistantPanel.test.tsx` 3 例 |
| 本机档案（身份/学段/用途/方向/兴趣） | ✅ 完成 | `Profile::validate()` + SQLite `profile` 表（`version` 自增）；Tauri 命令 `assistant_profile_save/get` |
| 隐私授权与审计 | ✅ 完成 | `ConsentGate` 先过门禁再采集，未授权写 deny 审计；`assistant_purge_all` 实测返回真实删除计数 |
| 密钥存储 | ✅ 完成 | `secrets.rs` 走 Windows 凭据管理器；`settings` 拒收密钥类键名 |
| Provider 配置（7 家供应商 + 模型下拉） | ✅ 完成 | `providers.ts` 预设 DeepSeek/OpenAI/智谱/百炼/Moonshot/硅基流动/Ollama，默认 `deepseek-flash`；面板写 `provider.primary`（base_url/model/auth）+ Key 进钥匙串；真机实测切换供应商后模型跟随、写入值正确；M0 不做真实调用 |
| 宠物事件桥与提醒节流 | ✅ 完成 | `petBridge.ts` 五类事件 + 冷却/每小时上限 + 勿扰只放行授权提醒；9 个单测 |
| 本地库骨架 | ✅ 完成 | M0 15 张表 + WAL + 迁移版本；M1 增至 16 张（新增 `activity_minutes`）；`cargo test --lib` 93 条含表数/过期授权/清除后仅留匿名审计 |
| 数据采集器 | 🟡 进行中 | 已安装软件、浏览器、前台使用活动已接通：软件真机 226 条 / 62ms、无路径泄漏；浏览器 Edge 30 天 7110 次访问 / 200 个域名（`domains_truncated`）、书签 3346 条；活动 30 秒采样 + 空闲检测，真机 6 条分钟记录聚合为 1 个小时桶（`top_apps` 5 分钟 / 6 次会话）；最近文件已接通（Windows Recent，真机 0 条因本机无 .lnk，限制码 `recent_list_empty`）；四类采集器均已实现 |
| 计划任务 | 🟡 半成品 | cron/时区/argv 校验完成，落盘系统任务 M2 |
| 内置精选目录与推荐 | ✅ 完成（M1） | `catalog/seed.json` 24 条 + `catalog/mod.rs` 打分；命令 `assistant_catalog_info/recommend/recommend_act`；面板收尾页推荐列表可换一批/打开/不感兴趣；真机 6 条混合结果，忽略持久化；`cargo test` 含「同分时类别混合」；证据 `docs/evidence/2026-11-22-assistant-recommend.json` |
| 桌面宠物（透明置顶独立窗） | ✅ 完成 | `client/src-tauri/src/desktop_pet.rs` + `tauri.conf.json` 的 `pet` 窗口（透明/无边框/置顶/不占任务栏）；`DesktopPet.tsx` 渲染透明场景，支持拖动、滚轮缩放、右键回控制台；控制台侧有设置卡可置顶/穿透/缩放/找回；修复 5 个缺陷（缺 label、DPI 混用、premultipliedAlpha、WebView 背景、气泡叠加）；截图 `docs/evidence/2026-11-26-desktop-pet.png` |
| 使用报告（日/周/月） | ✅ 完成 | `client/src-tauri/src/assistant/report.rs` 真实指标 + 三维评分 + 洞察 + 建议 + 同比；5 条 Tauri 命令；`ReportPanel.tsx` 内联 SVG 图表与卡片排版；`cargo test` 报告 17 例（含「连续专注不超活跃」「占比量化」回归）；证据 `docs/evidence/2026-11-26-usage-report.png` |
| 记忆/托管代理 | ❌ 未开始 | M3–M4 分期，见 `gap-analysis.md` 第五节 |

### AI 服务（Python）

| 功能 | 状态 | 证据 |
|------|------|------|
| Studio 一句话→资产包 | ✅ 完成 | E2E 实测生成含模型/动作/音频/交互的资产包 |
| text-to-3D 建模 | 🟡 半成品 | 真实 provider 需 Key；降级为参数化 |
| 视频→动作 | 🟡 半成品 | 依赖 opencv，否则简化 |
| 多提供商接入层 | ✅ 完成 | 4 家预设 |
| AI 全链路测试 | ✅ 完成 | pytest **38/38 通过**（requirements 锁定环境） |
| 质量评估/性能/追踪 | ✅ 完成 | 测试通过 |
| Prometheus 指标端点 | ✅ 完成 | 已修：`metrics.py` 去掉误声明为 query 参数的 `Request`，`GET /metrics` 返回 **200** + 合法文本格式 |
| OTel 导出 | 🟡 半成品 | 配置端点即启用，但无 Collector 实际部署验证 |

> ⚠️ **环境陷阱**：必须用 `requirements.txt` 锁定环境（pydantic 2.10.4 / fastapi 0.115.6）。用 Anaconda 全局 pydantic 2.8.2 跑 pytest 会 **4 failed / 22 passed / 5 errors**，报 `name 'Request' is not defined` —— 这是 pydantic 版本对 `from __future__ import annotations` 的解析差异，**不是代码缺 import**。

---

## 三、运行方式

### 一键启动（推荐）
```bash
# Windows
.\start.ps1              # 完整启动（含端口检测/编译检查）
.\start.ps1 -Check       # 仅检查

# Linux/macOS
./start.sh
```

### 手动启动
```bash
cd server && cargo run                 # 后端 8080
cd ai-service && uvicorn app.main:app --port 8001   # AI 8001
cd client && npm run dev               # 前端 1420
```

### 验证命令（提交前必跑）
```bash
cd server && cargo test                                         # 43 passed
cd server && cargo clippy --all-targets -- -D warnings           # CI 门禁，零 warning
cd client && npx tsc --noEmit && npm test && npm run test:i18n && npm run build
cd ai-service && python -m pytest tests/ -q                      # 31 passed（须用锁定环境）

# E2E（需 server:8080 + ai-service:8001）
python tests/e2e/e2e_flow.py                                     # 21/21
.audit-venv/Scripts/python.exe tests/e2e/e2e_gaps.py             # 40/40（自起实例）
.audit-venv/Scripts/python.exe tests/e2e/voice_asr_ok_path.py    # 8/8
.audit-venv/Scripts/python.exe server/tests/pet_memory_persist_check.py  # 29/29
```

---

## 四、日志系统

宠物动作日志（`client/src/system/PetActionLog.ts`）：
- **记录**：跳舞/调皮/偷吃图标/吐图标/主动关怀/成长升级/音乐等 —— ✅ 真实
- **查询**：📋 日志面板，实时显示 + 按动作/来源过滤 —— ✅ 真实
- **导出**：TXT / JSON 导出（浏览器 `<a download>`）—— ✅ 真实
- **来源**：区分用户触发 / 宠物主动 / 系统 —— ✅ 真实
- **持久化**：`persist()` 已实现（累计 20 条或距上次落盘 >1 分钟触发 `flush()`），浏览器环境用 localStorage 兜底；`onSetLogDir` 已接线 —— ✅ 真实
- **桌面端落盘**（2026-12-02）：Tauri 命令 `pet_log_read` / `pet_log_write` 写入应用数据目录 `pet-logs/actions.json`；浏览器预览仍仅 localStorage + 导出

---

## 五、与"理想完成度"的差距

### 2026-10 安全加固（第 1–11、13 项）· 🟡 待第二人复核

> 状态保持 🟡：代码与四步验证全部完成，但认证/支付/授权属 S 级，需第二人复核签字后才能改为 ✅。详见 `docs/acceptance-log.md`。

| # | 问题 | 修复结果 |
|---|------|----------|
| 1 | JWT 密钥硬编码 | 密钥改由 `JWT_SECRET` 注入；prod fail-fast（≥32 字符、非占位值）；dev 未配置用进程内随机密钥 |
| 2 | 客户端可自定订单金额 | `vip`/`monthly`/`asset:{id}`/`store:{id}` 一律服务端查价；仅按量计费采纳 `amount` 且限 1~10000 元 |
| 3 | 生产环境 mock 支付可伪造到账 | mock 仅非 prod；prod 未配置渠道 503 不落单；`/api/pay/mock/:order_no/notify` 在 prod 404 |
| 4 | 退款无权限校验 | 仅管理员可退款；退款同步 `LicenseRepo::revoke` 收回授权 |
| 5 | 商店公开接口泄露资产包本体 | 列表/详情/收藏剥离 `pack_data`；未审核内容仅作者/管理员可见 |
| 6 | 路径穿越 | 对象 key 拒绝 `..` 变体/盘符/UNC/NUL；上传文件名清洗 + 扩展名白名单 + 分用途体积上限 |
| 7 | 默认管理员口令 | `ADMIN_PASSWORD` 无默认值，未配置不建管理员；prod 弱口令拒绝启动 |
| 8 | AI 服务无鉴权 | 可选 `AI_INTERNAL_TOKEN`（常量时间比较）；compose 只 `expose` 不映射 8001；非 root 运行 |
| 9 | AI 上传无大小限制 | 分块限流读取，超限 413 |
| 10 | CORS 通配 | 服务端与 AI 服务均改白名单 |
| 11 | 客户端硬编码体验账号口令 | 删除 `admin123`/`secret123` 内置凭据与「使用默认账号」按钮；13 个 locale 同步 |

**证据**：`cargo check`/`clippy -D warnings` 零告警；`cargo test` 75 passed；`pytest tests` 38 passed；`npx tsc --noEmit` 0 错误；`npm test` 112 passed；安全实测 35/35、E2E 缺口 40/40、语音闭环 8/8。

### 需真实基础设施才能 100%（🟡→✅）
1. **数据库**：启动 docker-compose 的 PG，`repo.rs` 自动切到真实落库（宠物云记忆的 PG 路径已实现但未做真库 round-trip）
2. **缓存/队列/存储**：启动 Redis/NATS/MinIO
3. **AI 模型**：配置 `AI_API_KEY`（推荐硅基流动，便宜）

### 明确未完成（❌ / 🟡）
- 微信/支付宝真实渠道仍需商户证书与平台签名配置；Stripe 已接入（2026-12-02）
- ~~管理后台统计改读 repo~~ ✅ 2026-12-02 已完成
- ~~多宠物成长数据硬编码~~ ✅ 2026-12-02 已完成
- 移动端 App / 实体硬件（仅规划）
- Opentelemetry Collector 实际部署验证

### 已知限制（不阻塞交付，已登记）
- 限流 `get → +1 → set` 用 64 分片 Mutex 串行化，**单进程内准确**；多实例部署仍会互相覆盖（`Cache` trait 无原子自增接口）
- 收藏关系仍存内存，重启丢失（商品查询已改 repo）
- 登录失败限流 / 账户锁定、令牌刷新与撤销未纳入 2026-10 加固（第 12/15 条），留待后续迭代

> 2026-10-27 已修复：PG 模式退款收回授权（新增 `LicenseRepo::revoke`）、客户端硬编码弱口令（删除 `admin123`/`secret123` 内置凭据与「使用默认账号」按钮，13 个 locale 同步）。详见验收记录。

---

## 六、结论

**核心演示链路真实可运行且已加固**：注册 → Studio 生成 → 发布 → 审核 → 购买 → 下载 → 分成，E2E 21/21 通过；语音识别闭环 8/8；新增的 E2E 缺口覆盖 40/40（收藏/指标/支付诚实化/webhook 验签三态/身份授权订单）；宠物云记忆持久化 29/29。

**质量门禁全部转绿**：
- `cargo clippy --all-targets -- -D warnings` → 零 error 零 warning（修复前 9 errors，CI 必红）
- `cargo test` → **43 passed**（修复前 8）
- `npm test` → **112 passed / 7 文件**（修复前零测试）
- `npm run test:i18n` → 13 语言 × 185 key 全一致
- `tsc --noEmit` → 0 错误；`npm run build` → 成功
- pytest → 38/38

**v0.1.0 发布前复跑（2026-11-27）**：
- `cargo clippy --all-targets -- -D warnings`（server）→ 零 error 零 warning
- `cargo test --all-targets`（server）→ **87 passed**
- PG 模式真库验证：本地 `postgres:16-alpine`（无 pgvector）+ 服务实跑 `tests/e2e/e2e_flow.py` → **21 通过 / 0 失败**
- `cargo test --lib`（client/src-tauri）→ **116 passed**
- `npm test`（client）→ **199 passed / 15 文件**
- `npm run test:i18n` → 13 语言 × 185 key 全一致
- `tsc --noEmit` → 0 错误；`npm run build` / `npm run build:plugin` → 成功
- pytest（ai-service）→ **38 passed**

**v2.0 记录的 11 项缺陷已全部修复**（3 项 S 级安全 + 2 项阻断级 + 工程质量）：
1. ~~webhook 验签形同虚设~~ → 真实 HMAC-SHA256 + 防重放
2. ~~限流全站单桶~~ → 真实 IP 分桶 + 可信代理策略
3. ~~云记忆零持久化~~ → `PetRepo` + PG/内存双实现
4. ~~授权校验与下载结论相反~~ → 统一 repo
5. ~~auth 反向条件致 PG 模式 404~~ → 已修正
6. ~~Studio 面板必崩~~ → Hook 顺序已修
7. ~~AI `/metrics` 422~~ → 已修，返回 200
8. ~~收藏恒为空~~ → 改读 repo
9. ~~`http_requests_total` 恒 0~~ → 中间件已接入
10. ~~客户端零测试~~ → 112 用例
11. ~~13 个 `settings.*` key 全缺~~ → 185 key 全一致

**当前真实完成度约 92%**（2026-12-02 两批补齐后：默认 glb、快捷键、成长数据、后台统计、日志落盘、PR-4 省电、Stripe 支付、AI 管家 M2–M4、跨端桥接）。剩余主要是：微信/支付宝渠道、系统计划任务落盘、目录非对称签名、RN App/固件本体、真库实测（需 Docker）。

**交付判断**：**可作为演示版交付**；作为生产版交付前必须完成——微信/支付宝渠道（或明确仅 Stripe）、目录签名换非对称、PG/Redis/NATS/S3 真库验证、多实例限流方案、移动端与硬件本体。

---

*本报告如实反映当前代码状态，随迭代更新。v3.0 于 2026-10-19 修复后由 Lead 逐条复跑验证。*
