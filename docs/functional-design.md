# AI 宠物 · 主要功能详细设计

> 版本：v1.0 · 关联：`ai-pet-full-design.md`（产品概念）、`tech-architecture.md`（技术架构）
> 本文档将核心功能细化到可开发程度，作为工程实现的规格依据。

---

## 1. 功能模块总览

```
hackmagic-pets 功能域
├── 宠物核心（客户端）
│   ├── 宠物行为状态机
│   ├── 动作系统
│   ├── 音乐系统
│   └── 3D 渲染与模型
├── 交互输入（客户端）
│   ├── 输入采集
│   ├── 输入解析（含本地初筛）
│   └── 响应模式
├── 便捷能力（客户端）
│   ├── 快速命令系统
│   ├── 本地文件搜索
│   ├── 安全监控
│   └── 多国 UI / 语言适配
├── 用户与商业（服务端）
│   ├── 用户系统
│   ├── 收费系统
│   ├── 资源分发 / 下载
│   ├── 管理后台
│   └── 生态商店
└── AI 能力（服务端 AI 微服务）
    ├── 视频 → 动作脚本
    ├── AI 创建模型
    └── 语音 / 图像 / 多模态解析
```

---

## 2. 宠物行为状态机（客户端核心）

### 2.1 状态定义

```
                 ┌────────────┐
   用户唤醒/输入 ─▶│  待机 Idle  │◀── 无输入/用户忙碌
                 └─────┬──────┘
                       │ 主动条件触发
                       ▼
                 ┌────────────┐
                 │ 主动 Active │──── 有明确任务/交互
                 └─────┬──────┘
                       │
          ┌────────────┼────────────┐
          ▼            ▼            ▼
   ┌──────────┐ ┌──────────┐ ┌──────────┐
   │ 调皮捣蛋  │ │ 安静模式  │ │ 表演/任务 │
   │ Mischief │ │  Quiet   │ │  Acting  │
   └──────────┘ └──────────┘ └──────────┘
```

### 2.2 内部状态参数

```ts
interface PetState {
  mood: 'playful' | 'calm' | 'bored' | 'excited' | 'sleepy';
  behavior: 'mischief' | 'quiet' | 'idle' | 'active';
  mischief: number;   // 恶作剧值 0-100
  boredom: number;    // 无聊度 0-100
  energy: number;     // 精力 0-100
  trust: number;      // 信任度 0-100（关系驱动）
}
```

### 2.3 状态转移规则

| 触发条件 | 动作 |
|----------|------|
| 连续输入频率升高 | 提升 `energy`，进入 `excited` |
| 长时间无输入 | `boredom` 累积 → 触发主动模式 |
| 用户明确要求"安静" | 进入 `quiet`，抑制主动行为 |
| 恶作剧值 > 阈值 | 进入 `mischief`（偷吃图标等） |
| 用户忙碌 / 勿扰时段 | 强制待机，抑制主动 |

---

## 3. 动作系统（客户端）

### 3.1 动作脚本模型

```ts
interface BonePose {
  joint: JointId;       // 'head'|'arm_l'|'arm_r'|'tail'|'ear_l'|...
  rotation: [number, number, number]; // 欧拉角
  position?: [number, number, number];
}

interface ActionScript {
  id: string;
  name: string;
  frames: BonePose[];     // 关键帧
  duration: number;       // 总时长(ms)
  loop: boolean;
  loops: number;
  music?: { track: string; beatSync?: boolean };
  fx?: { sound: string; at: number };
  trigger: 'command' | 'pet' | 'ai';
}
```

### 3.2 动作生成路径

```
手动画帧 ──▶ 快捷脚本库
图形调节器 ──▶ 实时调整(时长/幅度/速度)
视频输入 ──▶ AI 抽帧 + 姿态估计 ──▶ 骨架轨迹 ──▶ ActionScript
```

### 3.3 图形化调节器

- **时间轴**：每个关键帧可拖拽
- **滑块**：关节角度、幅度、播放速度、循环次数
- **实时预览**：调节即时反映在 3D 渲染

---

## 4. 音乐系统（客户端）

### 4.1 音频模型

```ts
interface AudioTrack {
  id: string;
  src: string;                 // 文件/URL
  trim: { start: number; end: number };
  loop: { from: number; to: number } | null;
  pitch: number;               // 半音偏移 -12..12
  rate: number;                // 播放速率 0.5..2
  volume: number;
  fades: { in: number; out: number };
  fx: EffectChain;             // EQ/混响/延迟/压缩
}
```

### 4.2 八音盒 Demo 联动

```
旋转角速度 ω ──▶ 旋转动画
          └──▶ playbackRate = clamp(k * ω, 0.5, 2.0)
          └──▶ pitchShift = ω > 1 ? f(ω) : 0   // 加速时音高微升
```

- 停止旋转 → 音乐渐停（淡出）
- 该 demo 用于验证"动作 × 音乐 × 速度"联动链路

---

## 5. 快速命令系统（客户端）

### 5.1 优先级与中断策略

```ts
interface QuickCommand {
  id: string;
  name: string;
  priority: 'highest';
  triggers: CommandTrigger[];  // 快捷键/语音热词/手势/拖拽/按钮
  interrupt: {
    mode: 'pause' | 'stop' | 'none';
    by: 'type' | 'state' | 'all';
    types?: ActionType[];
    states?: PetState['behavior'][];
  };
  handler: () => Promise<void>;
}
```

### 5.2 命令注册示例

| 命令 | 启动方式 | 中断策略 |
|------|----------|----------|
| 放音乐 | 语音"放歌" / 快捷键 | 暂停当前动作，结束后恢复 |
| 跳舞 | 手势 / 按钮 | 结束当前动作类型=舞蹈 |
| 静音 | 快捷键 / 拖拽 | 暂停全部，进入 quiet |
| 找文件 | 语音 + 文件拖拽 | 无中断，叠加执行 |

---

## 6. 输入与解析（客户端 + 云端）

### 6.1 本地处理

| 输入 | 本地动作 |
|------|----------|
| 语音 | 唤醒词检测、VAD 静音切分、低算力意图初筛 |
| 鼠标 | 轨迹/速度分析 → 情绪与注意力推断 |
| 触摸/点击 | 热区映射 → 手势识别 |
| 图像/视频 | 抽帧、降采样、压缩后上传 |

### 6.2 云端处理（AI 微服务）

- 语音：ASR + NLU（模糊/复杂时才上传）
- 图像：多模态理解（物体/文字/情绪）
- 视频：姿态估计 → 动作脚本

---

## 7. 用户与商业系统（服务端）

### 7.1 核心数据模型（简）

```sql
-- 用户
users(id, email, password_hash, nickname, created_at)
-- 订阅/收费
subscriptions(id, user_id, plan, status, expires_at)
orders(id, user_id, item, amount, status, created_at)
-- 资源（模型/动作/音乐/皮肤）
assets(id, type, name, author_id, price, storage_key, version)
-- 授权
licenses(user_id, asset_id, granted_at, expires_at)
```

### 7.2 收费模式实现

| 模式 | 服务端实现 |
|------|-----------|
| VIP 套装 | 一次性订单 → 永久授权 `licenses` |
| 月卡 | 订阅表 + 到期自动续费 / 到期降级 |
| 特装分成 | UGC 上架 → 每笔订单按比例分账到 `author_id` |
| 按量计费 | AI 能力按 token/次数/额度计费记账 |

---

## 8. 资源分发 / 下载（服务端）

- 资产元数据存 PostgreSQL，文件存对象存储（COS/S3）
- CDN 加速分发，版本化（`assets.version`）
- 客户端校验授权后拉取 → 本地缓存
- 断点续传 + 增量更新

---

## 9. 系统功能设计

### 9.1 本地文件搜索
- 本地索引（名称 / 类型 / 摘要 / 修改时间）
- 语义查询："帮我找上周的宠物图"
- 结果由宠物"叼出"呈现

### 9.2 安全监控
- 本地钩子检测：异常进程、高占用、可疑行为
- 拟人化报警（不吓人但明确），监控范围用户可控

### 9.3 配置系统
- 集中管理各模块配置（行为/命令/UI/音乐/权限）
- 配置导出/导入 + 云端备份同步
- 场景预设：工作 / 娱乐 / 睡眠

---

## 10. 多国 UI / 语言适配

- **动态绑定**：运行时热切换语言（`LanguageAdapter.t()`）
- **唯一绑定**：锁定指定语言
- **自动适配**：对话内容根据用户输入语言切换回复

---

## 11. 接口契约（客户端 ↔ 服务端）

```
REST API（Rust 核心服务）
├── POST   /api/auth/register       注册
├── POST   /api/auth/login          登录
├── GET    /api/users/me            当前用户
├── GET    /api/assets?type=model   资源列表
├── POST   /api/orders              下单
├── GET    /api/licenses/check      授权校验
└── GET    /api/admin/...           管理后台

AI 微服务（Python FastAPI，内部 gRPC/HTTP）
├── POST   /ai/video-to-action      视频→动作脚本
├── POST   /ai/model-generate       AI 建模
└── POST   /ai/parse/voice|image    多模态解析
```

---

## 12. 开发任务拆分（P0 MVP）

### 12.1 客户端（Tauri + Three.js）
1. 项目骨架 + 3D 场景 + 基础模型加载
2. 宠物行为状态机（Idle/Quiet/Mischief）
3. 动作系统（关节控制 + 快捷脚本 + 调节器）
4. 输入采集（鼠标钩子 + 点击热区）
5. 音乐系统（导入 + 播放 + 八音盒联动）
6. 快速命令系统
7. 多国 UI 骨架

### 12.2 服务端（Rust Axum）
1. 用户注册/登录 + JWT 鉴权
2. 资产资源管理 + 授权校验
3. 订单/订阅基础

### 12.3 AI 微服务（Python FastAPI）
1. 语音 ASR 接口
2. 视频→动作脚本（姿态估计）

---

*本文档为开发规格，配合 `tech-architecture.md` 进行工程落地。*
