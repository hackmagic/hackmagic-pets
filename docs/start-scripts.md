# 各平台启动脚本说明

提供 **Windows / Linux / macOS** 三平台的一键启动脚本，功能一致：
环境检查 → 端口冲突检测(自动换端口) → 依赖安装 → 编译检查 → 启动前后端。

---

## 脚本清单

| 平台 | 脚本 | 说明 |
|------|------|------|
| **Windows**（推荐） | `start.bat` | CMD/双击可用，最兼容 |
| **Windows**（PowerShell） | `start.ps1` | 功能更丰富，任务管理 |
| **Linux** | `start.sh` | Bash |
| **macOS** | `start.sh` | Bash（兼容 lsof 端口检测） |

---

## Windows

### start.bat（双击可用）
```bat
start.bat             # 完整启动（双击即可）
start.bat check       # 仅检查环境/端口/编译
start.bat skip-init   # 跳过依赖安装
start.bat no-ai       # 不启动 AI 服务
```
> CMD 直接运行，最兼容旧系统；服务在独立最小化窗口运行。

### start.ps1（PowerShell，功能更全）
```powershell
.\start.ps1                # 完整启动
.\start.ps1 -Check         # 仅检查
.\start.ps1 -SkipInit      # 跳过依赖安装
.\start.ps1 -NoAI          # 不启动 AI
.\start.ps1 -NoFrontend    # 不启动前端
.\start.ps1 -NoBackend     # 不启动后端
```
> 使用 Start-Job 管理服务，可统一停止。

---

## Linux / macOS

```bash
# 首次需赋予执行权限
chmod +x start.sh

./start.sh                # 完整启动
./start.sh --check        # 仅检查
./start.sh --skip-init    # 跳过依赖安装
./start.sh --no-ai        # 不启动 AI
./start.sh --no-frontend  # 不启动前端
./start.sh --no-backend   # 不启动后端
```

---

## 功能说明

### 环境检查
检测 `cargo` / `node` / `npm` / `python` 是否安装，缺失则提示并退出。

### 端口冲突自动切换
- 默认端口：后端 `8080`、前端 `1420`、AI 服务 `8001`
- 被占用时**自动 +1 寻找空闲端口**，并在输出中提示切换结果
- 端口检测兼容：PowerShell（`Get-NetTCPConnection`/`netstat`）、Bash（`ss`/`lsof`/`netstat`）、CMD（`netstat`）

### 编译检查
- 后端：`cargo check`
- 前端：`npx tsc --noEmit`
- AI 服务：`py_compile`

### 启动
- 后端（Rust）、AI 服务（FastAPI）、前端（Vite）
- 输出三个服务的访问地址

---

## 输出示例（Windows）

```
==> Checking environment
  [OK] Rust 1.82
  [OK] Node v20.18
  [OK] npm 10.8
  [OK] Python 3.12
==> Port conflict detection (auto-switch)
  [WARN] backend default port 8080 in use, switched to 8081
  [OK] Ports: backend=8081 frontend=1420 ai=8001
==> Compile check
  [OK] backend OK
  [OK] frontend OK
  [OK] AI OK
==> All services started
  Frontend (Web):  http://localhost:1420
  Backend  (API):  http://localhost:8081
  AI service:      http://localhost:8001
```

---

## 端口变更后的访问

启动脚本输出的端口是最终端口。前端默认请求 `http://localhost:8080`，若后端端口被占用切换，需在 `client/.env` 设置：
```env
VITE_API_BASE=http://localhost:8081
```
> 也可先运行 `start.bat check` 查看端口占用情况，或手动停止占用端口的进程。
