# dsh-hackmagic-pets

把 hackmagic-pets 的 3D 宠物接入 DeepSeek Harness：右下角浮动宠物窗、拖拽缩放、
点击/双击互动、语音命令、音乐联动，以及 **AgentGate 策略信号的具身呈现**。

## 安装

```bash
# 1. 构建客户端产物（在仓库根）
cd client && npm run build:plugin

# 2. 装进 profile（下面二选一）
dsh plugin --profile desktop add link:../hackmagic-pets/plugin
# 或手动编辑 ~/.dsh/profiles/desktop/package.json 的 dsh.profile.bundles，
#   加入 "dsh-hackmagic-pets"，然后重启 DSH
```

改动 `lib/client.js` 后只需刷新页面；改动 `host/` 或 `cordis.patch.yml` 需要重启 DSH。

## 两条独立的接入面

| 面 | 说明 | 默认 |
|---|---|---|
| **宠物本体** | 完全离线运行。3D 模型、动作、音乐、行为全部程序化生成，无任何外部请求 | 开启 |
| **后端联动**（可选） | 填 `backendBase` 后，商店/Studio 等请求经宿主反代到 hackmagic-pets 服务 | 关闭 |
| **AgentGate 引导**（可选） | 填 `gateBridgeBase` 后，宠物呈现策略下发的审批引导 | 关闭 |

后两者都需要显式填写地址，**默认全部关闭**：一个会下发审批请求的适配器，
不应该靠猜端口工作。

## 配置

配置文件：`$DSH_HOME/.dsh-hackmagic-pets.json`（`DSH_HOME` 缺省 `~/.dsh`）。

也可以在 **DSH 设置 → 插件 → 宠物** 里改。关键字段：

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关。关掉后不渲染任何界面，AgentGate 审批面同时失效 |
| `scale` | `1` | 视觉缩放（0.5 ~ 2） |
| `opacity` | `1` | 整窗不透明度（0.3 ~ 1） |
| `voice` | `false` | 语音命令（需要麦克风授权） |
| `quiet` | `false` | 安静模式：不发声、不朗读 |
| `backendBase` | `""` | 可选后端基址，如 `http://localhost:8080` |
| `gateBridgeBase` | `""` | 可选 AgentGate bridge，如 `http://127.0.0.1:3778` |
| `gatePollIntervalMs` | `1000` | 信号轮询间隔（500 ~ 30000） |

宿主对每个字段做**净化**：越界值夹取、非法值丢弃、`backendToken` 只回「是否已配置」。

## AgentGate 接入

宠物是 AgentGate 策略引擎的**具身呈现层**，不是执行器。

```
AgentGate 引擎 ──GateSignal──▶ bridge(127.0.0.1:3778)
                                      │
                          宿主代理 /dsh-pets/gate/signals.json
                                      │
                                  宠物气泡 + 3D 动作
                                      │
                          用户点击 ──▶ /dsh-pets/gate/respond.json
                                      │
                                 只回 action_id
```

启动 bridge：

```bash
cd AgentGate && node dist/cli.js pet --policy packs/deep-work --port 3778
```

然后在这个插件的设置里填 `http://127.0.0.1:3778`。

**三条契约约束**（实现里逐条落实，测试逐条守护）：

1. **同一 `signal_id` 只呈现一次** —— bridge 每次轮询都会返回未回应的信号，
   不去重会把一条审批变成连环骚扰。
2. **`bubble_text` 与 `actions` 原样呈现** —— 文案是策略事实，改写它等于
   篡改审计记录。宠物气泡不做 LLM 改写、不截断、不重排。
3. **只回 `action_id`，不执行动作** —— 静音通知之类的副作用由拥有该能力的
   适配器负责，引擎只记录决策。

补充：`require_approval` 信号**必须**包含至少一个非 `approve` 动作（必须能拒绝），
这一条由引擎的 `validateSignal()` 强制，宿主层也会拒绝白名单外的 `action_id`。

## 安全边界

- 宿主侧所有路由 **fail-closed**：`Host` 头非回环直接 `403`，不做 DNS 重绑定的乐观判断。
- 反代**不透传 Cookie**，后端令牌只存在于宿主进程，不进浏览器。
- 浏览器半边**从不直连 bridge**：直连既要把 bridge 的 CORS 放宽，
  又等于把「谁能回答审批」交给页面自身的 origin。
- `enabled: false` 时审批面被整个拔掉，任何页面都无法回答。

## 验证

不需要重启 DSH，不需要浏览器：

```bash
# 宿主半边：真实 HTTP 服务器跑在注册的路由上
node plugin/test/verify-plugin-host.mjs

# 浏览器半边：桩 loader + 桩 React 驱动客户端产物
node plugin/test/verify-plugin-client.mjs

# 真 AgentGate bridge 联调（需先启动 bridge）
node plugin/test/verify-gate-e2e.mjs
```

`verify-gate-e2e.mjs` 用 **`X-Agent-Gate-Now` 覆盖服务端时钟**，因为策略条件
依赖「工作日 09:00-12:00」；脚本每次取不同的工作日，避免撞上
`escalation.after_minutes` 的呈现冷却（同一个 dated 时刻第二次会被节流）。

## 已知限制

- **未做真实浏览器点击验证**。浏览器半边是结构性检查（哪个 slot、哪些元素、
  哪些 props），渲染效果、深浅色对比、窄视口表现均未实测。
- **轮询而非推送**。bridge 没有事件流，审批可能延迟最多一个轮询间隔。
- **单一 bridge**。配置只认一个 origin，多引擎需要多 profile。
- **宠物语言仍是 i18next**（13 套台词），插件外壳文案走 DSH 的 `ctx.locale`。
  两套刻意分开：宠物说什么和插件按钮长什么样是两件事。

## 目录

```
plugin/
  package.json          # dsh.bundle / dsh.client 声明
  cordis.patch.yml      # 插入 bundle 行
  host/
    index.js            # 6 条路由：config / health / meta / api 反代 / gate 两路
    config.js           # 配置净化与原子落盘
  lib/client.js         # 浏览器半边产物（由 client/vite.plugin.config.ts 构建）
  test/                 # 三套离线验证
```
