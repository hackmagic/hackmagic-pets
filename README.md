# hackmagic-pets

**AI 时代的桌面宠物** —— 一个看得见、会动、会听、会演的数字生命。

> 每个孤独的人都值得拥有一个懂他的生命。

---

## ✨ 产品理念

AI 时代的宠物不是"机器"，而是**一段会成长、会记忆、会陪伴你的数字生命**。
它通过语音、触摸、鼠标与你实时互动；能主动观察你的使用习惯；有自己的情绪和坏习惯；
可以被完全个性化定制（模型 / 动作 / 音乐 / 命令）；并融合 **陪伴 + 娱乐 + 工具** 三合一。

## 🎯 核心特性

| 系统 | 能力 |
|------|------|
| 输入系统 | 语音 / 触摸 / 点击热区 / 鼠标动作捕捉 |
| 解析系统 | 语音(NLU) / 鼠标轨迹 / 图片 / 视频解析 |
| 响应模式 | 待机模式 / 主动模式 |
| 宠物行为 | 调皮捣蛋 / 安静模式 / 偷吃图标 / 吐图标 |
| 动作系统 | 关节控制 / 快捷脚本 / 图形化调节器 / AI 生成动作 |
| 模型系统 | AI 创建模型 / 导入导出 |
| 音乐系统 | 导入 / 剪辑 / 音高 / 速度 / 混响效果器 / 循环片段 / 八音盒联动 |
| 快速命令 | 最高优先级 / 自定义启动 / 中断策略 |
| 多国 UI | 13 语言（中简/中繁/英/日/韩/西/法/德/俄/葡/泰/印尼/越南），标准 i18next |
| 收费体系 | VIP 套装 / 月卡 / 特装分成 / 按量计费 |
| **创作工厂** | 一句话生成宠物素材（生图/声音/动效/动作/交互），实时预览，可一键发布商店 |
| **商店生态** | 资产包发布 / 审核 / 购买 / 下载，特装分成结算 |
| 系统功能 | 本地文件搜索 / 指引 / 安全监控 / 配置 |
| **生产组件** | Redis 缓存 / NATS 队列 / S3 存储 / 支付 / Prometheus 监控 |
| **质量保障** | Rust 29 单测 · 客户端 112 vitest 用例 · AI 服务 31 pytest · E2E 21+8 |

## 🏗 技术栈

- **客户端**：Tauri v2 + React + TypeScript + Three.js
- **服务端**：Rust (Axum) 核心服务（用户/收费/管理/资源分发/商店）
- **AI 微服务**：Python (FastAPI)（视频→动作 / AI 建模 / 多模态解析）
- **数据库**：PostgreSQL 16 + pgvector（可降级内存）
- **缓存/队列**：Redis + NATS（可降级内存）
- **对象存储**：S3 兼容（可降级本地文件）
- **支付**：微信 / 支付宝 / Stripe（未配置时模拟）
- **监控**：Prometheus 指标（`/metrics`）
- **部署**：Docker Compose + GitHub Actions（CI/CD）

## 📁 工程结构

```
hackmagic-pets/
├── client/           # 桌面客户端 (Tauri v2 + React + Three.js)
│   └── src/
│       ├── pet/       # 3D 宠物、行为状态机、动作系统
│       │   └── action/ # 动作脚本与预设
│       ├── music/     # 音乐引擎、八音盒
│       ├── input/     # 输入采集与解析
│       ├── command/   # 快速命令系统
│       ├── voice/     # 语音识别（VAD 切分 + 采集 + 编排）
│       ├── studio/    # 创作工厂工作台
│       ├── api/       # 服务端 API 客户端
│       ├── i18n/      # 多国语言适配
│       ├── locales/   # 13 语言资源包
│       ├── system/    # 本地搜索/安全监控/配置
│       ├── ui/        # 控制栏/命令面板/系统面板
│       └── store/     # 全局状态 (zustand)
├── server/           # Rust 核心服务 (Axum)
├── ai-service/       # Python AI 微服务 (FastAPI)
└── docs/             # 设计文档
```

## 📚 文档

| 类型 | 文档 |
|------|------|
| **设计** | [产品概念](docs/ai-pet-full-design.md) · [技术架构](docs/tech-architecture.md) · [架构图](docs/architecture-diagrams.md) |
| **工程** | [生产设计](docs/production-design.md) · [数据库](docs/database-design.md) · [安全](docs/security-design.md) |
| **部署** | [部署指南](docs/deployment-guide.md) · [启动脚本](docs/start-scripts.md) |
| **开发** | [开发者指南](docs/developer-guide.md) · [API 参考](docs/api-reference.md) |
| **用户** | [使用手册](docs/user-manual.md) |
| **测试/状态** | [测试指南](docs/testing-guide.md) · [进度报告](docs/progress-report.md) · [实现记录](docs/implementation.md) |
| **跨端** | [设备桥接协议](docs/device-bridge-protocol.md)（移动 App / 桌面摆件） |
| **玩法** | [宠物 × 本地小游戏](docs/pet-game-prd.md)（游戏内置客户端，宠物自主游玩 / 玩家操控） |

> 完整索引见 [docs/README.md](docs/README.md)

## 🚀 快速开始

### 一键启动（推荐，多平台）
自动完成：环境检查 → 端口冲突检测(自动换端口) → 依赖安装 → 编译检查 → 启动前后端

| 平台 | 脚本 | 用法 |
|------|------|------|
| **Windows**（推荐） | `start.bat` | 双击 / `start.bat check` |
| **Windows**（PowerShell） | `start.ps1` | `.\start.ps1 -Check` |
| **Linux / macOS** | `start.sh` | `./start.sh --check` |

```bash
# Windows
start.bat               # 完整启动（双击即可）
start.bat check         # 仅检查环境/端口/编译

# PowerShell
.\start.ps1 -Check

# Linux/macOS
chmod +x start.sh && ./start.sh --check
```

### 手动启动
```bash
# 服务端
cd server && cargo run                # http://localhost:8080
# AI 微服务（必须用 requirements.txt 锁定环境，否则 pydantic 版本会误报）
python -m venv .audit-venv && .audit-venv/Scripts/pip install -r ai-service/requirements.txt
cd ai-service && ../.audit-venv/Scripts/python.exe -m uvicorn app.main:app --port 8001
# 客户端
cd client && npm install && npm run dev   # http://localhost:1420
```

### 本地验证（提交前）
```bash
cd server && cargo test && cargo clippy --all-targets -- -D warnings
cd client && npx tsc --noEmit && npm test && npm run build
cd ai-service && ../.audit-venv/Scripts/python.exe -m pytest tests/ -q
```
> 详见 [测试指南](docs/testing-guide.md) 第 6 节「本地验证命令」。

### 客户端快捷键

> 以下为**当前代码真实可用**的映射，以 `client/src/input/InputParser.ts:86-103` 的 `parseKey()` 为准。

| 按键 | 功能 | 说明 |
|------|------|------|
| `D` | 跳舞 | ✅ 有效 |
| `S` | 音乐开关 | ✅ 有效 |
| `M` | 八音盒模式 | ✅ 有效 |
| `Q` | 安静模式 | ✅ 有效 |
| `I` | 回到待机 | ✅ 有效（2026-12-02 补齐命令与分发分支） |
| `T` | 调皮捣蛋 | ✅ 有效 |
| `H` | 打招呼 | ✅ 有效 |
| `Z` | 睡觉 | ✅ 有效 |
| `J` | 跳跃 | ✅ 有效 |
| `C` | 清理图标 | ✅ 有效 |
| `F` | 喂食 | ✅ 有效 |
| `P` | 抚摸 | ✅ 有效 |
| 长按 | 打开命令菜单 | ✅ 有效（手势触发，非按键） |
| 快速甩动鼠标 | 吐图标 | ✅ 有效（手势触发，非按键） |
| 双击宠物 | 旋转 | ✅ 有效（手势触发，非按键） |

> 按键映射见 `client/src/input/InputParser.ts`，命令注册见 `client/src/command/CommandSystem.ts`，实际执行见 `client/src/pet/PetScene.ts` 的 `dispatchCommand()`。

### 宠物形象

默认渲染随包发布的鲸鱼娘 3D 模型（`client/public/models/whale-girl.glb`，7 骨骼 / 7 个动作 clip）。加载失败时自动降级到几何体形象。需要临时关闭 glb 时，访问 `?gltf=none` 或在 `.env` 中设置 `VITE_PET_GLTF=none`。

其他入口：🎙 语音（Web Speech 优先，不支持时自动服务端识别 + 本地静音切分）· 🎛 音乐音效（混响/循环/音高/速度）· 📋 查看宠物动作日志 · ⚙️ 设置

## 📄 License

本项目基于 [GPL-3.0](LICENSE) 开源协议。
