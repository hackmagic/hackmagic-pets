# AI 宠物 · 开发者指南

> 面向开发者的工程指南：环境、目录结构、开发流程、如何添加功能。

---

## 1. 环境要求

| 工具 | 版本 | 用途 |
|------|------|------|
| Rust | 1.82+ | 服务端 |
| Node.js | 18+ | 前端 |
| Python | 3.12 | AI 服务 |
| Docker | 20+ | 基础设施（可选） |
| k6 | 最新 | 性能压测（可选） |

---

## 2. 目录结构

```
hackmagic-pets/
├── client/                 # 桌面/Web 客户端 (Tauri v2 + React + Three.js)
│   ├── src/
│   │   ├── pet/            # 3D 宠物模型/场景/行为状态机
│   │   ├── action/         # 动作系统
│   │   ├── music/          # 音乐系统（Web Audio）
│   │   ├── input/          # 输入系统
│   │   ├── command/        # 快速命令系统
│   │   ├── i18n/           # 多语言
│   │   ├── voice/          # 语音识别
│   │   ├── system/         # 日志/搜索/安全监控/配置
│   │   ├── studio/         # 创作工厂
│   │   ├── ui/             # UI 面板
│   │   ├── store/          # zustand 状态
│   │   └── api/            # 服务端 API 客户端
│   └── src-tauri/          # Tauri 后端
├── server/                 # Rust 核心服务 (Axum)
│   ├── src/
│   │   ├── routes/         # 各业务路由
│   │   ├── repo.rs         # 持久化层（PG+内存）
│   │   ├── cache.rs        # Redis 缓存
│   │   ├── messaging.rs    # NATS 队列
│   │   ├── storage.rs      # S3 存储
│   │   ├── payment.rs      # 支付
│   │   ├── monitor.rs      # Prometheus 指标
│   │   ├── rate_limit.rs   # 限流
│   │   └── worker.rs       # 异步任务 Worker
│   ├── migrations/         # SQL 迁移
│   └── monitoring/         # Prometheus/Grafana 配置
├── ai-service/             # Python AI 微服务 (FastAPI)
│   ├── app/
│   │   ├── providers/      # 线上模型 Provider 层
│   │   ├── generators/     # 素材生成器
│   │   ├── quality/        # 质量评估/性能/追踪
│   │   ├── studio.py       # 创作工厂引擎
│   │   ├── packager/       # 资产打包
│   │   └── routers/        # API 路由
│   └── tests/              # pytest 测试
├── tests/                  # E2E 测试
│   ├── e2e/                # 端到端业务闭环
│   └── perf/               # k6 压测
├── docs/                   # 文档
├── start.bat / start.ps1 / start.sh   # 各平台启动脚本
└── docker-compose.yml
```

---

## 3. 本地开发

### 3.1 一键启动
```bash
# Windows
start.bat            # 完整启动
start.bat check      # 检查

# Linux/macOS
./start.sh
```

### 3.2 单独启动某服务
```bash
# 后端
cd server && cargo run                    # 8080
# AI 服务
cd ai-service && uvicorn app.main:app --port 8001
# 前端
cd client && npm run dev                  # 1420
```

### 3.3 测试
```bash
# 服务端单测
cd server && cargo test
# AI 服务测试（含全链路）
cd ai-service && python -m pytest tests/
# E2E（需服务运行）
python tests/e2e/e2e_flow.py
# 性能压测
k6 run tests/perf/load-test.js
```

---

## 4. 架构要点

### 4.1 分层
- **客户端**：表现层（UI）+ 领域层（pet/action/music）+ 能力层（system）
- **服务端**：路由（routes）→ 仓储（repo）→ 基础设施（db/cache/queue）
- **AI 服务**：路由 → Studio 引擎 → Provider（线上模型）+ 降级

### 4.2 关键抽象
| 抽象 | 位置 | 作用 |
|------|------|------|
| `Cache` | `server/src/cache.rs` | Redis/内存缓存 |
| `Storage` | `server/src/storage.rs` | S3/本地存储 |
| `Publisher` | `server/src/messaging.rs` | NATS/内存队列 |
| `Repository` | `server/src/repo.rs` | PG/内存持久化 |
| `AIProvider` | `ai-service/app/providers/` | 线上/降级模型 |

### 4.3 降级策略
所有基础设施支持"真实实现 + 优雅降级"：
```
生产配置基础设施 → 用真实实现
未配置/失败 → 自动降级（内存/本地/模拟）
```

---

## 5. 如何添加功能

### 5.1 加一个服务端接口
1. 在 `server/src/routes/` 新建/修改 `xxx.rs`
2. 定义路由 + handler（用 `ApiResult` 返回）
3. 注册到 `routes/mod.rs` + `main.rs build_app`
4. 数据持久化：用 `repo.rs`（若需落库）
5. 加单测 + 更新 `docs/api-reference.md`

### 5.2 加一个客户端功能
1. 新建模块（如 `client/src/xxx/`）
2. 接全局状态（`store/`）或事件
3. 加 UI 面板 + 样式
4. `npx tsc` 检查

### 5.3 加一个 AI 能力
1. 新建 Provider（`ai-service/app/providers/`）
2. 注册到 `registry.py`
3. 生成器调用 provider（带降级）
4. 加测试（`tests/test_ai_pipeline.py`）

---

## 6. 约定

### 6.1 代码风格
- Rust：`cargo fmt` + `cargo clippy`
- TS：Prettier + ESLint
- Python：black + flake8

### 6.2 Git 规范
```bash
feat(scope): 新功能
fix(scope): 修复
docs: 文档
test: 测试
refactor: 重构
```

### 6.3 CI 门禁
提交触发 `ci.yml`：三端编译/测试/lint + E2E，全过才能合并。

---

## 7. 生产部署要点

- **基础设施**：`docker compose up -d`（PG/Redis/NATS/MinIO/Prometheus/Grafana）
- **AI 模型**：配 `AI_API_KEY`（推荐硅基流动）
- **数据库**：`server/migrations/001_init.sql` 初始化
- **部署**：见 `docs/deployment-guide.md`

---

*本指南帮助开发者快速上手，配合其他文档使用。*
