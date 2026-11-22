# 项目完成状态核查报告

> ⚠️ **本文件是「修复前」的历史快照，请勿据此判断当前状态。**
> 本报告记录的 11 项缺陷（3 项 S 级安全 + 2 项阻断级 + 工程质量）已于 2026-10-19 全部修复并实跑验证，
> 当前真实状态见 [progress-report.md](progress-report.md) v3.0，验收证据见 [acceptance-log.md](acceptance-log.md)。
> 本文件保留作历史记录与缺陷根因参考。

> 核查日期：2026-10-19 · 核查方式：编译/测试/E2E 真实执行 + 代码级复核 + 双人只读审计交叉验证
> 核查基线：`main` @ `7dcdcfb` + 工作区 34 个已跟踪文件改动（+546/−75）、59 个未跟踪项
> 判定标准：以 [acceptance.md](acceptance.md) 为唯一标准；未走完 6 步流程 + 无 acceptance-log 记录的功能，一律不计为「完成」

---

## 一、总体结论

**代码主体是真实可运行的，但 `progress-report.md` 的完成度标注明显超前于可验收状态。**

| 维度 | 实测结论 | 真实完成度 |
|------|----------|-----------|
| 服务端（Rust，4666 行） | 单测 8/8 通过、E2E 全链路通过；但存在 3 个 S 级安全缺陷、PG 模式状态分叉 | **55% ~ 65%** |
| AI 服务（Python，2872 行） | pytest 31/31 通过、服务可启动；但 `/metrics` 端点损坏、真实模型全降级 | **50% ~ 60%** |
| 客户端（TS/TSX，6923 行） | tsc 0 错误、build 成功、语音/商店/后台真实可用；但 Studio 面板必崩、音乐能力无 UI 入口、**零测试** | **65% ~ 70%** |
| 工程质量 | clippy `-D warnings` **必红（9 errors）**；客户端零测试；93 项未提交/未跟踪产物 | **不达标** |
| **整体** | — | **约 60% ~ 65%，不可直接交付** |

**一句话结论**：演示路径（注册→生成→发布→审核→购买→下载→分成）真实跑通，可以作为 Demo 演示；但按 AGENTS.md 门禁，`progress-report.md` 中有 **9 条 ✅ 需要降级**，且 CI 当前无法通过，生产化差距集中在支付、持久化、限流、验签四项。

---

## 二、实测证据（本报告全部结论均可复现）

### 2.1 编译与测试

| 检查项 | 命令 | 结果 |
|--------|------|------|
| Rust 单测 | `cd server && cargo test` | ✅ 8 passed / 0 failed（jwt 3 + routes::ai 5） |
| Rust 静态检查 | `cd server && cargo clippy --all-targets -- -D warnings` | ❌ **exit 101，9 errors**（CI 门禁必红） |
| 前端类型 | `cd client && npx tsc --noEmit` | ✅ 0 错误 |
| 前端构建 | `cd client && npm run build` | ✅ 118 modules，`dist/assets/index-BHFCc7bP.js` 846.90 kB |
| 前端测试 | — | ❌ **不存在**（无 test 脚本、无 vitest/jest、无 `*.test.*`） |
| AI 服务测试 | `ai-service && python -m pytest tests/ -q`（requirements 锁定环境） | ✅ **31 passed** |
| AI 服务导入 | `python -c "from app.main import app"` | ✅ 可导入（pydantic 2.10.4） |

**clippy 9 个 error 明细**（全部在 `server/src/`）：
- 5× `this can be std::io::Error::other(_)`（`storage.rs:160` 等）
- 2× `doc list item without indentation`
- 1× `this impl can be derived`
- 1× `field assignment outside of initializer for an instance created with Default::default()`

> ⚠️ 环境漂移陷阱：用 Anaconda 全局 Python（pydantic 2.8.2）跑 pytest 会 **4 failed / 22 passed / 5 errors**，报 `name 'Request' is not defined`。根因是 pydantic 2.8.2 对 `from __future__ import annotations` + forward-ref 的解析差异，**不是代码缺 import**。必须用 `requirements.txt` 锁定的 pydantic 2.10.4 / fastapi 0.115.6 环境验证。

### 2.2 E2E 全链路（真实跑通）

| 脚本 | 环境 | 结果 |
|------|------|------|
| `tests/e2e/e2e_flow.py` | server:8080 + ai-service:8001 | ✅ **21 通过 / 0 失败** |
| `tests/e2e/voice_asr_ok_path.py` | server:8081 + ASR 桩:8002 | ✅ **8 通过 / 0 失败** |

`e2e_flow.py` 覆盖：健康检查 → Studio 生成资产包（模型/动作/音频/交互）→ 质量校验 → 创作者注册 → 发布待审核 → 管理员登录+审核 → 上架可见 → 买家注册/购买/下载 → 未授权 403 → 作者分成记录 → 语音降级提示 → 未认证 401。

`voice_asr_ok_path.py` 覆盖：ASR 桩健康 → 服务端启动 → 注册 → 未认证 401 → **成功返回文本「跳舞」** → 语言/来源回传 → 空音频 400 → `voice_asr_total` 指标。

> 注意：`e2e_flow.py` **未覆盖** webhook、订单、`/api/users/me`、`/api/licenses/check` —— 而这几个正是下面缺陷最集中的接口，这解释了为什么 E2E 全绿却有 S 级缺陷。

### 2.3 降级状态确认

服务端在无 PG/Redis/NATS 时全部静默降级，日志确认：
```
database unavailable, fallback to in-memory
repository: in-memory (fallback)
redis unavailable, fallback to memory cache
nats unavailable, fallback to memory queue
storage fallback to local: ./data/objects
```

---

## 三、阻断级缺陷（P0，必须先修）

### P0-1 · 支付回调可被任意伪造（S 级安全，资损）
- 位置：`server/src/routes/webhook.rs:39`、`:91-94`
- 缺陷：仅当 `provider != "mock"` 才走验签；而 `verify_signature()` 只判断「两个字符串非空」，`:92` 留着 `TODO`。
- 实测：`provider=mock` + 任意 `order_no`（如 `ARBITRARY-NOT-EXIST`）→ `200 {"message":"ok","paid":true}`；`provider=stripe` + 任意非空 signature → 200；只有空 signature → 403。
- 影响：任何人可伪造支付成功回调，免费获取付费资产。

### P0-2 · 限流全站共用一个桶（S 级安全）
- 位置：`server/src/main.rs:85`、`server/src/rate_limit.rs:47,56-64`
- 缺陷：`axum::serve(listener, app)` 未用 `into_make_service_with_connect_info`，`ConnectInfo<SocketAddr>` 永远取不到 → 无 `X-Forwarded-For` 时 IP = `"unknown"`，全站共用 `rl:unknown:60`。
- 实测：连续 105 次请求 → 96×200 + 9×429；随后**所有请求（含 `/api/health`）持续 429 直到 60s 窗口过期**。带不同 `X-Forwarded-For` 的请求各自 200（XFF 可伪造绕过）。且 `get → +1 → set` 非原子，并发可绕过。
- 影响：单个用户可打满全站限流（拒绝服务），攻击者伪造 XFF 又可无限绕过。

### P0-3 · AI 服务 `/metrics` 端点损坏（监控链路断裂）
- 位置：`ai-service/app/routers/metrics.py:38` `async def metrics(request: Request)`，**`Request` 从未 import**，靠 `from __future__ import annotations` 逃过 NameError，FastAPI 把它当必填 query 参数。
- 实测：`GET :8001/metrics` → **422** `{"detail":[{"type":"missing","loc":["query","request"]}]}`；带 `?request=x` → 500 `PydanticUserError`。
- 影响：`prometheus.yml` 的 ai-service job 抓取必失败，AI 侧指标全部缺失。
- 修法：去掉参数（该函数根本不用 request），或显式 `from fastapi import Request`。

### P0-4 · Studio 面板 100% 不可用（客户端 P0）
- 位置：`client/src/studio/StudioPanel.tsx:26` `if (!store.open) return null;` 早退在 `:138-139` 两个 `useState` 之前 → React Hooks 顺序违规（#310）。
- 实测：点开 Studio 必进 ErrorBoundary「哎呀，宠物打了个盹」，`.studio-overlay count=0`。
- 影响：`progress-report.md:56` 标注的「Studio ✅ 生图/语音/动作/发布商店」用户完全不可达。
- 修法：把两个 `useState` 上移到早退之前（对照 `AdminPanel.tsx:101`、`StorePanel.tsx:130` 均无此问题）。

### P0-5 · 授权校验与下载鉴权结论相反（S 级，付费绕过）
- 位置：`server/src/routes/store.rs:214` 购买写 `repo.create_license()`，但 `server/src/routes/licenses.rs:22-30` 的 `/api/licenses/check/:asset_id` 只读 `state.licenses` HashMap。
- 实测（8090 实例）：发布→审核→购买全 200，随后 `/api/licenses/check/{item_id}` 返回 `{"owned": false}`，而 `/api/store/{item_id}/download` 返回 200。
- 影响：授权查询接口给出错误结论；若前端据此判断权限，会导致已购用户被误拒。

---

## 四、高优先级缺陷（P1）

### 服务端 / AI 服务

| # | 缺陷 | 位置 | 说明 |
|---|------|------|------|
| S1 | **PG 模式状态分叉** | `auth.rs:98` `if !is_pg { 写 HashMap }`（反向条件） | PG 下注册只写 repo → `/api/users/me`（`users.rs:29-35`）读 HashMap 必 404；`admin.rs:25` 统计恒 0 |
| S2 | 订单与回调存储不一致 | `orders.rs:84` 只写 HashMap，`webhook.rs:46` 用 `repo.update_order_status` | PG 模式下支付回调改不动订单 |
| S3 | 宠物云记忆/数字遗产零持久化（S 级） | `routes/pet_memory.rs` 全部读写 `state.pet_*` HashMap | `repo.rs` 中 grep "pet" 零命中；`migrations/001_init.sql:128,139` 建了表但无代码写入 → 重启即丢 |
| S4 | 支付渠道为占位 | `payment.rs:83-111` | Mock 恒 `paid:true`(:86)；Stripe 硬编码 `paid:false`(:96)；微信/支付宝 `paid:false`(:109) → **配了真实 Key 反而永远未支付** |
| S5 | 监控指标无写入源 | `monitor.rs:117` `record_request()` 无调用点 | `http_requests_total` 恒 0 |
| S6 | 我的收藏恒为空 | `favorites.rs:51` 读 `state.store_items` | 全仓无写入点 |
| S7 | 客户端无测试 | `client/package.json` | 无 test 脚本/vitest/jest；CI client job 仅 tsc + build |

### 客户端

| # | 缺陷 | 位置 | 说明 |
|---|------|------|------|
| C1 | 快捷键 11 键中仅 5 键有效 | `client/src/input/InputParser.ts:86-103` | 只映射 d/s/m/q/i（i→idle 无对应命令），README.md:116 声称 D/S/M/Q/T/H/Z/J/C/F/P；T/H/Z/J/C/F/P 全部死键 |
| C2 | 手势名不匹配，点击/双击对话是死代码 | `InputManager.ts:98` 发 `"doubleTap"/"tap"`，`PetScene.ts:278-279` 判 `"click"/"doubleClick"` | 双击转圈、点击对话均不触发 |
| C3 | 八音盒联动断链 | `PetScene.ts:310-312` `dispatchCommand("rotate")` | `dispatchCommand`(`:112-184`) 无 `rotate` 分支 → `rotation.y` 恒 0 → 速率恒收敛 0.5 |
| C4 | 音乐效果器/loop/pitch/trim 无 UI 入口 | `MusicEngine.ts:103-193` 能力真实，但 `setEffects/setTrim/setPitch/setRate` 全仓无调用者 | `importFile`(`:44-54`) 硬编码 `effects:[]/loop:null/pitch:0/rate:1`；user-manual.md:96 的「音高/速度/EQ/混响」不可达 |
| C5 | 设置面板 13 个 key 全语言缺失 | `SettingsPanel.tsx:66,72,73,79,104,117,119,132,147,149,161,172,177` | 全部 13 个语言包都没有 `settings.*` key；且 `t(...) ?? "中文兜底"` 的 `??` **永不生效**（i18next 缺 key 返回 key 字符串）→ 实测界面直接显示 `settings.bindMode` |
| C6 | 动作日志不落盘 | `PetActionLog.ts:84-88` `persist(entry){ void entry; }`；`App.tsx:302` 未传 `onSetLogDir` | 记录/查询/导出可用，但「写入本地目录、可配置」为假；日志面板目录按钮点了无反应 |
| C7 | 多宠物成长是假数据 | `petCollectionStore.ts:22-47` | 硬编码 level 3/1/2、trust 55/10/30，与 `PetBehavior.ts:81-96` 的 gainTrust/computeLevel 无同步 |
| C8 | 硬编码弱口令 | `AdminPanel.tsx:7-8`(admin123)、`StudioPanel.tsx:147`、`StorePanel.tsx:157`(secret123)、13 语言 `admin.loginHint` | 无硬编码 API 密钥（`sk-*` 扫描 0 命中） |

### 文档矛盾（12 组，最典型 5 组）

1. **语言数三种说法**：`progress-report.md:61` / `README.md:27` = 13 种；`implementation.md:19` = 9 语言；`user-manual.md:126` / `gap-analysis.md:121` = 3 种。实际 = 13 种（每个 `common.json` 162 个 key，相对 zh-CN 缺失 0 / 多余 0）。
2. **中断策略**：`progress-report.md:53` ✅ 实际生效（对）vs `gap-analysis.md:90`「applyInterrupt 是空实现」（已过期）。
3. **Studio 发布商店**：`implementation.md:58` ✅ vs `implementation.md:246` 待办「Studio→商店一键发布」未勾选。
4. **gap-analysis.md 自相矛盾**：头部 `:8-36`「P0-P2 已全部落地」vs `:40-52`「所有业务路由仍走进程内内存」；`:143` ✅ 告警就绪 vs `:144` 🟡 无告警规则；`:20` ✅ vs `:63` ❌（同一文件同一功能）。
5. **工程结构**：`README.md:53-56` 写 `client/src/action/`，实际为 `client/src/pet/action/`（无 `src/action/`）。

---

## 五、`progress-report.md` 应降级的条目

按 AGENTS.md 门禁（6 步流程 + acceptance-log 留证），以下 ✅ 需改为 🟡 或 ❌：

| 报告行 | 现标注 | 应改为 | 理由 |
|--------|--------|--------|------|
| :51 音乐系统（导入/效果器/reverb/loop） | ✅ | 🟡 | 引擎真实但 UI 零入口，用户不可达 |
| :52 八音盒联动 | ✅ | ❌ | `dispatchCommand` 无 `rotate` 分支，rotation.y 恒 0 |
| :56 创作工厂 Studio | ✅ | ❌ | 面板必崩（React #310），100% 不可达 |
| :57 多宠物/成长系统 | ✅ | 🟡 | 切换/换肤真实，成长数据硬编码假数据 |
| :58 宠物动作日志 | ✅ | 🟡 | 记录/查询/导出真实，落盘与目录配置为假 |
| :60 管理后台面板 | ✅ | 🟡 | 面板真实可用，但 `adminPanelStore.ts:14` isAdmin 只在模块加载时求值一次，登录后不同步 |
| :38 限流中间件 | ✅ | ❌ | 全站单桶 `rl:unknown:60`，实测可致全站 429 |
| :39 宠物云记忆/云同步/数字遗产 | ✅ | ❌ | 纯 HashMap，重启即丢，S 级无持久化 |
| :61 多语言 | ✅ | 🟡 | 13 语言资源真实且 key 集合一致，但设置面板 13 个 key 全缺 → 界面露原始 key |
| :37 支付 webhook | 🟡 | ❌ | 验签形同虚设，可任意伪造支付成功（S 级） |
| :72 OTel 导出 | ✅ | 🟡 | 无 Collector 实际部署验证（报告自身 :118 也承认） |

**另有 2 条记录不足**：`acceptance-log.md` 仅 2 条记录（语音闭环 2026-09-20、存量批量 2026-09-15），**均未覆盖**日志系统 / 设置页 / 管理后台 / 商店收藏 / 多宠物 / 音乐 / 八音盒 —— 这些功能按门禁不应标 ✅。

**CI 阻断**：`.github/workflows/ci.yml:27-29` 的 `cargo clippy -- -D warnings` 当前 9 errors，push 到 main 必红。另 client job（`:33-48`）只跑 tsc + build，无测试可跑 —— 这是零测试的结构性原因。

---

## 六、修复优先级建议

### 第 1 批：解除 CI 阻断 + 止血（1~2 天）
1. 修 9 个 clippy error（`storage.rs:160` 的 5 处 `std::io::Error::other`、2 处 doc 缩进、derivable impl、Default::default 字段赋值）→ CI 转绿。
2. 修 `metrics.py:38`（去掉 `request` 参数）→ 恢复 Prometheus 抓取。
3. 修 `StudioPanel.tsx` hooks 顺序（两个 `useState` 上移）→ 恢复 Studio 面板。
4. 修 `main.rs:85` 改用 `into_make_service_with_connect_info::<SocketAddr>()`，并让限流 key 只在**可信代理**下采信 XFF → 解除全站 429 风险。

### 第 2 批：S 级安全（2~3 天，需第二人复核）
5. 重写 `webhook.rs` 验签：按渠道实现真实 HMAC/非对称验签，删除「非空即通过」逻辑，并加时间戳/重放防护。
6. 统一授权存储：`licenses.rs` 改读 repo（与 `store.rs:214` 写入侧一致）。
7. 修 `auth.rs:98` 反向条件，统一 users/orders/admin 的读写通道（repo 为准）。
8. 宠物云记忆接 repo + `001_init.sql` 已有表，做真实落库。

### 第 3 批：功能闭环（3~5 天）
9. 修手势名（`InputManager` 发 `tap`/`doubleTap` ↔ `PetScene` 判 `click`/`doubleClick`）。
10. 补 `dispatchCommand` 的 `rotate` 分支，恢复八音盒联动。
11. 补全 13 个 `settings.*` key（13 语言 × 13 key = 169 条），并改用 `i18n.exists()` 判断而非 `??` 兜底。
12. 快捷键按 README 补齐到 11 键，或把 README 改为 5 键（**二者择一，不要继续漂移**）。
13. 音乐效果器/loop/pitch 接 UI（`ControlBar.tsx` 或设置面板）。
14. 动作日志 `persist()` 接 Tauri/FS，或明确降级为「仅内存 + 手动导出」并同步文档。

### 第 4 批：工程质量（持续）
15. 引入 vitest + React Testing Library，优先给 `InputParser`/`CommandSystem`/`PetBehavior`/`PetActionLog` 补单测（纯函数，成本低收益高）。
16. E2E 补 webhook / 订单 / `/api/users/me` / `/api/licenses/check` 四段（当前缺陷最集中却无覆盖）。
17. 清理 93 项未提交/未跟踪产物：`ai-service/bundles/pack_*.json`（数十个）、`server/data/objects/packs/*`、根目录 `*.pid`、`tmp_down_test.py`、`.audit-venv/` —— 补 `.gitignore`。
18. 合并遗留分支 `agents/7d2712b5-...`（2026-08-26，4 个提交：AI/payment readiness、快捷键、tauri 加固、idle 动画），避免与工作区改动冲突扩大。
19. 统一文档口径：13 语言、5 键或 11 键、`src/pet/action/` 路径，并清掉 `gap-analysis.md` 内部自相矛盾的 ✅/❌。

---

## 七、可复现环境说明

```bash
# AI 服务必须在 requirements 锁定环境跑，否则 pydantic 2.8.2 会误报
python -m venv .audit-venv
.audit-venv/Scripts/pip install -r ai-service/requirements.txt pytest httpx

cd server   && cargo test                                    # 8 passed
cd server   && cargo clippy --all-targets -- -D warnings      # 9 errors（当前必红）
cd client   && npx tsc --noEmit && npm run build              # 0 错误 / 构建成功
cd ai-service && ../.audit-venv/Scripts/python.exe -m pytest tests/ -q   # 31 passed
python tests/e2e/e2e_flow.py                                  # 21/21
.audit-venv/Scripts/python.exe tests/e2e/voice_asr_ok_path.py # 8/8
```

> 核查过程中启动的验证实例（server:8080、server:8090、ai-service:8001）与 `.audit-venv/` 均为临时产物，未纳入版本控制，清理方式见第 4 批第 17 条。
