# 更新日志

本项目遵循[语义化版本](https://semver.org/lang/zh-CN/)，提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)。

## [未发布] - 2026-12-03

**新目标落地第一阶段：宠物 × 本地小游戏 L0 宿主骨架。**
游戏内置在客户端本地运行，宠物形象是玩家角色，既能被玩家操控，也能自己玩（自主游玩在 L2）。
本期交付宿主骨架，让玩法可插拔、让玩家与 AI 走同一条输入通路。

### 新增
- **玩法契约** `client/src/game/runtime/GameTypes.ts`：`GameController`（玩法）/ `GameContext`（宿主提供的场景、相机、事件上报、结束通知）/ `PetIntent`（玩家与 AI 统一的意图格式）/ `GameSnapshot`（只读状态快照）
- **游戏宿主** `GameHost.ts`：玩法生命周期（工厂产出，每次进入干净状态）、状态聚合、事件→宠物表现映射（拾取→spin/excited、受伤→alert/angry、过关→dance/happy、失败→idle/normal、胜利→dance/excited，全部复用现有动作与 glb clip，无需新资源）、事件表现冷却（拾取 400ms / 受伤 800ms / 过关 1000ms，终止事件不受冷却限制）、降级保护（玩法 init/update/snapshot 抛异常均不拖垮桌宠）
- **游戏相机** `GameCamera.ts`：follow / fixed / overview 三策略；follow 用指数阻尼避免画面抖动；进入游戏时快照桌宠机位，退出时精确还原
- **游戏输入** `GameInput.ts`：键位→`PetIntent` 纯函数映射（WASD + 方向键移动、空格/回车交互、Escape 退出）、键位占用判定
- **沙盒占位玩法** `SandboxGame.ts`：L0 验证载体，含移动、边界反弹、交互事件上报、进场/退场资源清理
- **游戏状态 store** `client/src/store/gameStore.ts`：与高频桌宠状态分离，避免订阅游戏状态的组件被 5Hz 推送带着重渲染
- **游戏面板** `client/src/ui/GamePanel.tsx`：玩法选择 + 进入/退出；多玩法只需往列表加一条
- 13 语言新增 7 个 key（207 key 一致）；开发期调试钩子 `window.__hackmagicScene`（仅 DEV 构建生效）

### 修复（实现过程中发现）
- 事件冷却的阻断条件多余，导致冷却期过后同类型事件永远不再表现（单元测试暴露）
- `SandboxGame` 的 `status` 字段遮蔽契约的 `get status()`，造成无限递归（esbuild 警告但运行时才炸）
- 游戏坐标若映射到场景 Y 会污染 `getVerticalOffset()` 语义，宠物往北走会被接触阴影误判成跳跃 —— 改为映射到 XZ 地面平面
- 退出游戏后宠物位置不复位，会停在离展示位很远的地方（表现为「宠物不见了」）
- `Infinity` 的时间限制经 `JSON.stringify` 变 `null`，跨端同步丢失「无限制」语义 —— 宿主统一转 `-1`

### 验证
| 门禁 | 结果 |
|------|------|
| `npx tsc --noEmit` | 0 错误 |
| `npm test` | **380 passed / 29 文件**（原 332 / 25，新增 48） |
| `npm run build` / `test:i18n` | 成功 / 13 语言 × **207 key** 一致 |
| 浏览器实测 | 游戏内按 D 移动不触发跳舞；桌宠模式按 D 正常跳舞；退出后相机与位置完整还原 |

详细设计与落地记录见 `docs/pet-game-prd.md` v2.0 §8。

## [0.5.0] - 2026-12-02

**按优先级补齐开发缺口。** 第一批：真实 3D 形象默认启用、快捷键打通、成长数据不再假造、管理后台统计改读仓储、动作日志桌面端落盘。第二批：PR-4 省电与性能面板、Stripe 真实支付、真库验证、AI 管家 M2–M4、跨端/硬件桥接。

### 新增 / 修复（第二批，2026-12-02）
- **PR-4**：新增 `AdaptiveDpr` 滞回决策器（慢帧 2s 降档、快帧 5s 升档）、设置面板三档省电（高/均衡/省电）、系统面板性能分区（实际/目标帧率、逻辑频率、状态推送、DPR、draw call、三角面、GPU 内存与降档记录）；省电档锁 8fps + DPR 1 + 关接触阴影；13 语言新增 15 个 key
- **真实支付**：Stripe Checkout Session 下单返回真实 `pay_url`；新增 `/api/webhook/stripe` 做 `Stripe-Signature`（t + raw body HMAC）验签，仅 `payment_status=paid` 放货；生产禁用 mock；微信/支付宝仍显式 `channel_not_implemented`
- **基础设施**：补齐 S3 AccessKey/SecretKey/Region 配置注入；把空壳 SigV4 换成完整 AWS4 签名（官方向量校验）；`localhost` MinIO 不再误降级本地文件；新增 `tools/verify-infra.sh` 与 4 个 `#[ignore]` 真库冒烟测试（PG/Redis/NATS/S3）
- **AI 管家 M2**：习惯挖掘（固定时段/固定顺序，置信度阈值 0.5）、自动化 CRUD 与执行器（动作白名单、URL 域名授权、试运行零副作用、60s 幂等、连续 3 次失败自动停用、全局急停、逐步审计）
- **AI 管家 M3**：候选→确认→长期记忆、检索排序（相关度+新近度+重要度，敏感默认排除）、默认拒绝的安全规则引擎（含审批与额度）、Agent Pack 导出（AGENTS.md/memory.json/rules.yaml/workflows/manifest）
- **AI 管家 M4**：托管 LLM 代理（JWT + 每日 token 配额）、精选目录后台 CRUD/发布签名/ETag 与审计、报告同步元数据；macOS 采集骨架（条件编译，非 mac 平台显式 Unsupported）
- **跨端/硬件**：设备配对（token 只存 HMAC 摘要）、单调递增版本状态同步、指令白名单与幂等下发、ACK；协议文档 `docs/device-bridge-protocol.md`
- 顺手清零 Tauri 侧 clippy 历史告警（`report.rs` / `types.rs` / `catalog` / `browser` / `desktop_pet` 等）

### 新增 / 修复（第一批）
- 默认启用鲸鱼娘 glb：`resolveGltfUrl()` 内置 `/models/whale-girl.glb`（`?gltf=none` 或 `VITE_PET_GLTF=none` 可关闭），加载失败降级几何体；`.env.example` 与文档同步
- 键盘快捷键：补齐 `t/h/z/j/c/f/p` 映射、新增 `idle` 命令及 `dispatchCommand` 分支；修正 `q` 的 action 名为 `set_quiet`
- 成长系统：`PetBehavior.onGrowth` 回写 `petCollectionStore` 并持久化 localStorage，切换宠物 / glTF 升级时恢复进度；移除硬编码等级与信任
- 管理后台：`Repo::stats()` 统一 PG/内存计数，`admin.rs` 统计与用户/资源列表改读 Repository
- 动作日志：新增 Tauri 命令 `pet_log_read` / `pet_log_write`，真实写入应用数据目录 `pet-logs/actions.json`（浏览器保留 localStorage 兜底）

### 验证
| 门禁 | 结果 |
|------|------|
| `npx tsc --noEmit` | 0 错误 |
| `npm test` | **332 passed / 25 文件**（第一批 326 / 24） |
| `npm run build` / `test:i18n` | 成功 / 13 语言 × **200 key** 一致 |
| 服务端 `cargo clippy --all-targets -- -D warnings` | 零 warning |
| 服务端 `cargo test --all-targets` | **98 passed / 4 ignored**（真库冒烟测试需 Docker） |
| Tauri `cargo clippy --all-targets -- -D warnings` | 零 warning（历史告警已清零） |
| Tauri `cargo test --all-targets` | **134 passed**（第一批 117） |
| AI 服务 `pytest tests/` | **38 passed** |

## [0.4.0] - 2026-12-01

**宠物有了真实 3D 资产。** 本期把宠物的渲染层整体重做：抽出运行时接口，让几何体形象与
glTF 骨骼模型可以互换；渲染帧率与逻辑步长解耦，待机功耗降到原来的一半；并首次接入
真正的 `.glb` 鲸鱼娘（7 骨骼 / 7 个动作 clip / 平滑蒙皮）。客户端测试 199 → 318。

### 新增

**运行时抽象（PR-1）**
- 新增 `PetRuntime` 接口，`PetScene` / `PetBehavior` / `ActionSystem` 不再直接持有 `PetModel`
- 呼吸、朝向、垂直偏移提升为语义化接口，上层不再直接写 `group.scale`
- 补 `playScript` / `stopByTypes` / `currentTrigger`，避免重构丢功能
- 两套实现：`MeshPetRuntime`（几何体）、`GltfPetRuntime`（骨骼模型），可互换

**glTF 骨骼模型管线（PR-2）**
- 骨骼名归一化：覆盖 `ear_L` / `mixamorig:Head` / `tail_01` / `Arm-R` 等不规范命名（真机 7/7 全中）
- 超限校验（面数 / 骨骼 / 材质 / 贴图），防 UGC 恶意资产
- `AnimationMixer` + `crossFadeTo` 动作过渡；程序化关节偏移在 mixer 之后叠加
- 异步升级：先渲染几何体，glb 就绪后无缝切换；加载失败自动降级
- 真机加载 17.7ms，帧率无回退

**鲸鱼娘 3D 资产**
- `client/public/models/whale-girl.glb`：1.90 MB / 27988 面 / 7 骨骼 / 3 张贴图
- **7 个动作 clip**：idle · dance · jump · spin · greet · alert · thinking，真机逐个验证可播
- 高斯衰减平滑蒙皮权重（每顶点 2–3 骨骼影响），替代原先的刚性分区，关节不再有硬折痕
- 程序化测试资产 `test-pet.glb`（4 KB），让运行时测试不依赖大文件

**形象管线与卡通着色**
- `PetBlueprint` 声明式蓝图 + 合批（27 件 → 16 draw call）
- `MeshToonMaterial` + 三阶渐变贴图，亮度直方图从「像写实」转为「像卡通」
- 相机 FOV 45 → 36，宠物画面占比 37% → 70%；ACES → Neutral 色调映射；PMREM 环境贴图

**诊断工具（12 个脚本）**
- 资产：`inspect-glb` / `inspect-fbx` / `make-test-glb`
- 性能：`baseline-pet-perf` / `measure-runtime` / `measure-tiers` / `measure-contrast`
- 视觉：`toon-diagnose` / `crop-pet` / `sample-reference`
- 行为：`verify-actions` / `verify-gltf-runtime`

### 性能

- **渲染帧率节流（PR-0）**：逻辑 30Hz 固定步长与渲染解耦
  - 待机 29.7 fps / 安静模式 8.0 fps / 交互 59.2 fps 三档真机实测
  - 对照 60fps 常驻渲染，帧数下降 **49.7%**
- **状态推送去抖**：store 推送降至 5Hz，且字段无变化时不写
  - 调度换算 **-99.2%**；`petStore` 加浅比较兜底，调用方忘比较时仍能挡住无谓通知

### 修复

- 修正进度报告中「粉球几何形象已被替换」的错误记载：替换后的鲸鱼娘几何当时并不在仓库里，
  那才是实际渲染的形象；本版已真正接入 glb 资产

### 验证

| 门禁 | 命令 | 结果 |
|------|------|------|
| 客户端类型检查 | `npx tsc --noEmit` | 0 错误 |
| 客户端测试 | `npm test` | **318 passed / 23 文件**（原 199 / 15） |
| 多语言 | `npm run test:i18n` | 13 语言 × 185 key 全一致 |
| 服务端编译 | `cargo clippy --all-targets -- -D warnings` | 零 error 零 warning |
| 服务端测试 | `cargo test --all-targets` | 87 passed |

真机量化数据：

| 指标 | 结果 |
|------|------|
| 待机 / 安静 / 交互帧率 | 29.7 / 8.0 / 59.2 fps |
| 渲染帧数（对比常驻 60fps） | -49.7% |
| store 调度换算 | -99.2% |
| glb 加载耗时 | 120ms（whale-girl）/ 17.7ms（test-pet） |
| 关节命中 | 7/7 |
| 动作可播 | 7/7 |
| draw call | 27 → 16 |

### 已知限制

- 2026-12-02 起 glb 资产默认启用（`VITE_PET_GLTF` 未配置时走内置默认值 `/models/whale-girl.glb`），加载失败或 `?gltf=none` 时降级几何体形象
- 省电 UI 与 dpr 自适应待后续 PR-4
- DRACO / KTX2 解码器与 Tauri CSP 的 `script-src 'self'` 冲突（内部用 `blob:` worker），
  若后续启用压缩 glTF 应优先 meshopt

详见 [docs/gltf-pipeline-framerate-plan.md](docs/gltf-pipeline-framerate-plan.md) 与
[docs/acceptance-log.md](docs/acceptance-log.md)。

## [0.3.0] - 2026-11-27

**PG 模式真正跑通。** CI 自 2026-11-22 起连续失败，根因是 PG 路径从未在真库上验证过；
本版修复了从「迁移从不执行」到「类型不适配」的一整串缺陷，CI 四作业首次全绿。

### 修复

- **S 级数据持久化**：PG 模式下从未执行 `migrations/*.sql`，表不存在导致注册静默失败、发布接口恒 401。现在启动时自动幂等迁移，迁移失败拒绝启动
- **S 级数据持久化**：补齐 PG 全链路类型适配
  - `pgvector` 由硬依赖改为可选（无扩展时 `embedding` 降级为 `real[]`，列始终存在）
  - `users.email` 补列级 `UNIQUE`（原只有 `LOWER(email)` 表达式索引，不满足 `ON CONFLICT` 推断）
  - UUID 列写入显式 `::uuid`、读取显式 `::text`（sqlx 不会在 uuid 与 Rust `String` 间隐式转换）
  - NUMERIC 列读取显式 `::float8`；TIMESTAMPTZ 写入用 `to_timestamp()`
  - `licenses.id` 复合字符串改为由 PG 生成行 id，唯一性交给 `UNIQUE(user_id, asset_id)`
- `publish_item` 查作者改为 repo 优先、回退内存镜像，与 `login` 同一数据源策略
- 8 处 `unwrap_or_default()` 吞掉的查询错误改为记 `warn` 再降级，让故障可见
- `server/Dockerfile` 基础镜像 `rust:1.82-alpine` → `1.85-alpine`（`cpufeatures v0.3.0` 需要 `edition2024`，Cargo 1.85 才稳定）

### 验证

- **CI 四作业全部通过**（server / client / ai-service / e2e），e2e 自 2026-11-22 起首次转绿
- 本地在真实 PostgreSQL 16（无 pgvector，与 CI 同环境）实跑：21 通过 / 0 失败
- `cargo clippy --all-targets -- -D warnings` 零 warning；`cargo test --all-targets` 87 passed

## [0.2.1] - 2026-11-27

修复 0.2.0 发布后 CI 暴露的缺陷。0.2.0 的 Release 页面与 tag 保留，本版在其之上修正。

### 修复

- **S 级数据持久化**：PG 模式下从未执行 `migrations/*.sql`，表不存在导致注册静默失败、发布接口恒 401。现在启动时自动幂等迁移，迁移失败拒绝启动；注册写库失败不再静默吞错
- `publish_item` 查作者时改为 repo 优先、回退内存镜像，与 `login` 同一数据源策略，消除「登录成功但发布 401」
- `server/Dockerfile` 基础镜像 `rust:1.82-alpine` → `1.85-alpine`：传递依赖 `cpufeatures v0.3.0` 需要 `edition2024`（Cargo 1.85 才稳定），锁在 1.82 会让镜像构建必然失败

### 验证

- `cargo clippy --all-targets -- -D warnings` 零 warning；`cargo test --all-targets` 84 passed（新增 6 条回归测试）
- 本地实跑全链路 E2E：21 通过 / 0 失败（修复前 CI 上 12 通过 / 2 失败）

## [0.2.0] - 2026-11-27

首个带版本号的发布。相比 0.0.1 骨架，本次是功能面最大的一次跨越。

### 新增

**AI 生活管家（M0 已验收，M1 部分落地）**
- 六步引导：开始设置 → 身份 → 用途 → 授权 → 模型 → 收尾，可随时重进
- 本机档案：身份/学段/用途/方向/兴趣，`Profile::validate()` 校验 + SQLite `profile` 表（`version` 自增）
- 隐私授权与审计：`ConsentGate` 先过门禁再采集，未授权写 deny 审计；`assistant_purge_all` 返回真实删除计数
- 密钥存储：`secrets.rs` 走 Windows 凭据管理器，`settings` 拒收密钥类键名
- Provider 配置：预设 DeepSeek / OpenAI / 智谱 / 百炼 / Moonshot / 硅基流动 / Ollama 七家，默认 `deepseek-flash`
- 数据采集器：已安装软件、浏览器（历史/书签）、前台使用活动、最近文件四类，均带能力限制码
- 内置精选目录与推荐：`catalog/seed.json` 24 条 + `catalog/mod.rs` 打分，支持换一批 / 打开 / 不感兴趣
- 使用报告：日/周/月真实指标 + 三维评分 + 洞察 + 建议 + 同比，`ReportPanel.tsx` 内联 SVG 图表

**桌面宠物**
- 透明置顶独立窗（无边框、置顶、不占任务栏），支持拖动、滚轮缩放、右键回控制台
- 控制台侧设置卡：置顶 / 穿透 / 缩放 / 找回
- 宠物形象重做为鲸鱼娘（社区二创形象，非官方）：渐变长发、鲸鳍耳、鲸尾、蓝白女仆装

**客户端**
- 气泡支持交互动作，新增 `animation_hint` 映射
- 待机动画改为多频叠层，消除单频正弦的机械感
- 新增 `packAdapter` 资产包适配层

**DSH 插件 `dsh-hackmagic-pets`**
- 右下角浮动宠物窗、拖拽缩放、点击/双击互动、语音命令、音乐联动、动作日志
- AgentGate bridge 代理路由，宠物可呈现审批引导

### 修复

- **S 级数据持久化**：PG 模式下从未执行 `migrations/*.sql`，表不存在导致注册静默失败、发布接口恒 401。现在启动时自动幂等迁移，迁移失败拒绝启动；注册写库失败不再静默吞错
- **S 级安全**：支付 webhook 改为真实 HMAC-SHA256 验签 + 300s 防重放 + 常量时间比较；未配置密钥返回 503 而非放行
- **S 级安全**：限流从全站单桶改为真实 IP 分桶 + 可信代理 CIDR，伪造 `X-Forwarded-For` 无法绕过
- **S 级安全**：授权校验改 repo 优先，`licenses/check` 与 `download` 结论一致；宠物云记忆/数字遗产接入 `PetRepo`
- 修复 Studio 崩溃（Hook 顺序违规）与交互死代码
- 修复 ai-service 指标端点 422 并加固语音解析
- 修复 Tauri 应用图标缺失导致的打包失败
- 修复桌面宠物 5 个渲染缺陷：缺 label、DPI 混用、`premultipliedAlpha`、WebView 背景、气泡叠加

### 工程

- 客户端建立自动化测试：vitest + @testing-library
- CI 四作业：server（check/test/clippy）、client（tsc/build）、ai-service（pytest）、e2e（PG 服务 + 全链路）
- 多语言 13 种 × 185 key，`npm run test:i18n` 校验 missing=0 extra=0
- 一键启动脚本（Windows / Linux），含环境检查与端口冲突自动切换
- 清理仓库：移除误入版本库的调试产物（`bat-out.txt`、`server-run.err`、`server/rev-test.json`）与本地临时目录，收紧 `.gitignore`

### 本次发布的验证结果

| 门禁 | 命令 | 结果 |
|------|------|------|
| 服务端编译 | `cargo clippy --all-targets -- -D warnings` | 零 error 零 warning |
| 服务端测试 | `cargo test --all-targets` | 87 passed |
| 客户端 Tauri 测试 | `cargo test --lib` | 116 passed |
| 客户端测试 | `npm test` | 199 passed / 15 文件 |
| 客户端类型检查 | `npx tsc --noEmit` | 0 错误 |
| 客户端构建 | `npm run build` / `npm run build:plugin` | 成功 |
| 多语言 | `npm run test:i18n` | 13 语言 × 185 key 全一致 |
| AI 服务测试 | `pytest tests/` | 38 passed |
| 全链路 E2E | `python tests/e2e/e2e_flow.py` | 21 通过 / 0 失败 |

### 已知限制

- 真实支付渠道（微信/支付宝/Stripe）未接入，当前返回 `reason:"channel_not_implemented"`，状态诚实
- PG / Redis / NATS / S3 实现真实但本地默认降级为内存，真库 round-trip 由 CI 的 e2e 作业验证
- 成长数据仍硬编码；`admin.rs` 统计仍读 HashMap
- 计划任务落盘系统任务（M2）、记忆/托管代理（M3–M4）未开始
- 多实例限流因 `Cache` trait 无原子自增接口，单进程准确、多实例仍会互相覆盖

详见 [docs/progress-report.md](docs/progress-report.md) 与 [docs/gap-analysis.md](docs/gap-analysis.md)。
