# AI 宠物 · 测试指南

> 覆盖：测试分层、AI 全链路测试、E2E 测试、如何运行。

---

## 1. 测试金字塔

```
        ┌───────────┐
        │  E2E 少   │  tests/e2e/e2e_flow.py（生成→商店→下载）
        ├───────────┤
        │ 集成 中   │  ai-service/tests/*（AI 全链路 mock 模型）
        ├───────────┤
        │ 单元 多   │  server #[test]、ai-service pytest
        └───────────┘
```

| 层 | 位置 | 覆盖 |
|----|------|------|
| 单元 | `server/src/*`（`#[test]`） | **29 passed**：JWT、webhook 验签 7 条、licenses 2 条、rate_limit、routes::ai |
| 单元 | `client/src/**/*.test.ts(x)`（vitest） | **112 用例 / 7 文件全通过**：InputParser 17、locales 42、PetBehavior 13、PetActionLog 13、PetDialogue 13、CommandSystem 10、StudioPanel 4 |
| 单元 | `ai-service/tests/test_studio.py` | 降级路径、校验器 |
| 集成 | `ai-service/tests/test_ai_pipeline.py` | **AI 全链路**（mock 线上模型） |
| AI 质量 | `ai-service/tests/test_quality.py` | **AI 驱动测试**（用例生成/质量评估/性能/追踪） |
| ASR 链路 | `ai-service/tests/test_voice_asr.py` | **语音识别**（线上/降级/空音频/异常） |
| E2E | `tests/e2e/e2e_flow.py` | **端到端业务闭环**（21/21） |
| CI | `.github/workflows/ci.yml` | 三端编译/测试/lint + E2E |

---

## 2. AI 驱动质量工程（`app/quality/`）

对标成熟 AI 全链路测试方案，本项目落地了 4 项 AI 质量能力：

### 2.1 AI 驱动用例生成（`gen_tests.py`）
从需求描述自动生成 pytest 测试代码（多智能体思路简化版）：
```
POST /quality/gen-tests
{"description": "宠物商店支持发布资产包，购买后生成授权"}
→ { module, cases[normal/boundary/abnormal], pytest_code }
```
- 优先线上 LLM 生成结构化用例
- 无 LLM 时规则降级生成基础用例

### 2.2 LLM 质量评估（`llm_quality.py`，RAGAS 思路）
针对 LLM 应用的"专项质量门禁"：
- **忠实度 Faithfulness**：检测幻觉
- **答案相关性 Relevancy**：是否切题
- **完整性 Completeness**：是否覆盖要点
- 质量门禁：`overall >= threshold` 判定是否通过
```
POST /quality/quality-eval
{"question","answer","context","threshold"}
→ { report, pass_gate }
```

### 2.3 LLM 性能压测（`llm_perf.py`，Token 为中心）
```
POST /quality/perf  {"prompt","max_tokens","rounds"}
→ { results: [{ttft_ms, tgs_tps, throughput_tps, e2e_ms, total_tokens}] }
```
- **TTFT** 首 Token 延迟（用户首屏感知）
- **TGS** 生成速率 (tokens/s)
- **吞吐量** (tokens/s)
- 端到端延迟

### 2.4 AI 全链路追踪（`tracing.py`，白盒视角）
```
GET /quality/trace
→ { session, traces[{spans[{duration_ms,status,meta}]}] }
```
- **Session**（会话层）：一次完整交互
- **Trace**（链路层）：一次任务执行
- **Span**（跨度层）：最小可观测单元

### 2.5 与参考方案的对应
| 参考能力 | 本项目落地 |
|---------|-----------|
| AI 生成测试用例 | `gen_tests.py` |
| RAGAS 质量评估 | `llm_quality.py` |
| Promptfoo 思路 | `gen_tests.py` + `quality-eval` |
| TTFT/TGS/吞吐量压测 | `llm_perf.py` |
| Session/Trace/Span 追踪 | `tracing.py` |

---

## 3. AI 全链路测试（`test_ai_pipeline.py`）

使用 **mock 线上模型 provider**，无需真实 API Key，验证完整 AI 流水线：

```
输入描述 → LLM 意图解析 → 并行生成(生图/TTS/动作/交互)
→ 打包 → 质量校验 → Studio API 全流程
```

**Mock provider**（`tests/mock_providers.py`）模拟第三方线上模型：
- `MockLLMProvider` — 解析宠物描述、生成交互规则
- `MockImageProvider` — 返回占位 b64 图片
- `MockTTSProvider` — 返回占位 b64 音频
- `MockASRProvider` — 返回预设语音文本

**覆盖用例**：
1. LLM 意图解析（species/actions/emotion）
2. LLM 交互规则生成（triggers/commands）
3. 线上生图/TTS（b64 素材）
4. 动作关键帧生成
5. 完整流水线 → 资产包 + 校验通过
6. 质量校验（非法关节）
7. Studio API 全流程（generate/validate/packs）
8. **无 provider 降级路径**

### 运行
```bash
cd ai-service
python -m pytest tests/ -v   # 全部（含全链路）
```

---

## 4. E2E 端到端测试（`tests/e2e/e2e_flow.py`）

验证**跨服务完整业务闭环**（需要 server + ai-service 运行）：

```
一句话 → AI 生成素材包 → 打包 → 商店发布 → 管理员审核
→ 商店列表可见 → 买家购买 → 授权 → 下载 → 分成结算
```

### 运行
```bash
# 先启动两个服务
cd server && cargo run                    # 8080
cd ai-service && uvicorn app.main:app --port 8001   # 8001

# 运行 E2E
cd hackmagic-pets
python tests/e2e/e2e_flow.py
```

### 结果（实测 21/21 通过）
- ✅ 服务健康检查
- ✅ AI 素材生成（模型/动作/音频/交互）
- ✅ 质量校验
- ✅ 发布资产包（待审核）
- ✅ 管理员审核 → 上架
- ✅ 买家购买 → 下载
- ✅ 未授权者被拒（403）
- ✅ 作者分成结算
- ✅ 语音识别链路（200 有文本 / 503 降级带 reason / 401 未认证）

> 未覆盖：webhook、订单详情、`/api/users/me`、`/api/licenses/check` —— 这几处恰是当前缺陷最集中的接口，建议优先补测。

### 语音识别「成功通路」实测（`tests/e2e/voice_asr_ok_path.py`）

无需真实 `AI_API_KEY`：拉起 ASR 桩服务（`tests/e2e/asr_stub_server.py`）模拟线上识别结果，
拉起独立服务端实例（`AI_SERVICE_URL` 指向桩），验证 **multipart 上传 → 服务端代理 → ASR → 文本** 的真实成功通路。

```bash
cd server && cargo build
python tests/e2e/voice_asr_ok_path.py
```
覆盖：桩服务/服务端健康 → 注册 → 401 未认证 → 200 返回文本 → 空音频 400 → `voice_asr_total` 指标。

---

## 5. 服务端单元测试

```bash
cd server
cargo test
```
覆盖：JWT 创建/解码/无效 token/admin 角色、webhook 验签 7 条、licenses 2 条、rate_limit 可信代理、routes::ai 校验（**当前 29 passed**）。

---

## 6. 本地验证命令（提交前必跑）

以下命令是「一次完整本地验证」的最小集合，按顺序执行即可覆盖三端 + E2E。

### 6.1 服务端（Rust）

```bash
cd server

# 单元测试（当前 29 passed）
cargo test

# 静态检查 —— CI 门禁，-D warnings 会把 warning 当 error
cargo clippy --all-targets -- -D warnings
```

> ⚠️ `cargo clippy -- -D warnings` 是 CI 的强制门禁（`.github/workflows/ci.yml`）。本地改动后**必须**跑，否则 push 到 main 会红。

### 6.2 客户端（TypeScript / React）

```bash
cd client

# 类型检查
npx tsc --noEmit

# 单元测试（vitest，当前 7 文件 / 112 用例全通过）
npm test

# 语言包一致性校验（13 语言 key 集合对比）
npm run test:i18n

# 生产构建（内含 tsc + vite build）
npm run build
```

### 6.3 AI 服务（Python）

**必须使用 `requirements.txt` 锁定的虚拟环境**，不要用系统/Anaconda 全局 Python：

```bash
# 在仓库根目录创建 venv
python -m venv .audit-venv
.audit-venv/Scripts/pip install -r ai-service/requirements.txt pytest httpx

# 跑测试
cd ai-service
../.audit-venv/Scripts/python.exe -m pytest tests/ -q
```

**为什么必须锁环境**：`requirements.txt` 固定 `pydantic==2.10.4` / `fastapi==0.115.6` / `uvicorn==0.34.0`。
用 Anaconda 全局 Python（pydantic 2.8.2）跑会得到 **4 failed / 22 passed / 5 errors**，典型报错：

```
name 'Request' is not defined
```

根因是 pydantic 2.8.2 对 `from __future__ import annotations` + forward-ref 的解析差异，**不是代码缺 import**。换回锁定版本即可通过（当前 31 passed）。

> Windows 下 venv 解释器路径是 `.audit-venv/Scripts/python.exe`；Linux/macOS 为 `.audit-venv/bin/python`。

### 6.4 E2E 端到端

```bash
# 前置：server:8080 与 ai-service:8001 均已启动
cd server && cargo run                       # 终端 1
cd ai-service && uvicorn app.main:app --port 8001   # 终端 2

# 终端 3：跑主链路（当前 21/21）
python tests/e2e/e2e_flow.py

# 语音 ASR「成功通路」（自带 ASR 桩，无需真实 API Key；当前 8/8）
.audit-venv/Scripts/python.exe tests/e2e/voice_asr_ok_path.py
```

### 6.5 一条命令速查

```bash
# 三端静态检查 + 单测（E2E 需另起服务，不在此列）
(cd server && cargo test && cargo clippy --all-targets -- -D warnings) \
  && (cd client && npx tsc --noEmit && npm test && npm run build) \
  && (cd ai-service && ../.audit-venv/Scripts/python.exe -m pytest tests/ -q)
```

---

## 7. CI 集成

`.github/workflows/ci.yml`：
- `server` job：check + test + clippy
- `client` job：tsc + build（建议补 `npm test` 让 112 用例进 CI）
- `ai-service` job：语法 + **AI 全链路测试**
- `e2e` job：启动 PG + server + ai-service → 跑 E2E

---

## 8. 生产环境测试建议

| 项 | 建议 |
|----|------|
| **线上模型真实测试** | 配 `AI_API_KEY` 跑真实生成（可加 `@pytest.mark.live`） |
| **性能测试** | k6 压测商店购买/下载并发 |
| **支付沙箱** | 微信/支付宝沙箱环境测真实支付回调 |
| **客户端 E2E** | Playwright 测 Studio 工作台/商店 UI |
| **数据库迁移** | sqlx 迁移在 CI 的 PG 上验证 |
| **Webhook 验签** | 用 `PAYMENT_WEBHOOK_SECRET` 构造合法 HMAC 与过期时间戳，验证接受/拒绝两条路径 |

---

*配合 `production-design.md` 测试章节使用。*
