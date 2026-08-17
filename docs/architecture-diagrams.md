# AI 宠物 · 架构图（Mermaid）

> 本文件使用 Mermaid 语法，可在 GitHub / Typora / VSCode(插件) 中渲染。

---

## 1. 系统总体架构

```mermaid
graph TB
    subgraph 客户端[客户端 Tauri+React+Three.js]
        UI[UI 控制栏/命令面板/商店/Studio]
        PET[3D 宠物模型+行为状态机]
        ACT[动作系统+音乐系统]
        LOG[宠物动作日志]
        I18N[多语言]
    end

    subgraph 服务端[核心服务 Rust Axum]
        AUTH[用户/鉴权 JWT]
        STORE[商店/订单/授权/分成]
        MEM[宠物云记忆/数字遗产]
        TASK[异步任务 NATS]
        MON[监控指标]
    end

    subgraph AI服务[AI 微服务 FastAPI]
        STUDIO[Studio 创作工厂]
        GEN[素材生成器 图/声/动作/交互]
        QUALITY[质量评估/性能/追踪]
    end

    subgraph 基础设施[基础设施]
        PG[(PostgreSQL)]
        REDIS[(Redis)]
        S3[(对象存储)]
        OBS[可观测性/OTel]
    end

    客户端 -- "HTTPS/WSS" --> 服务端
    客户端 -- "HTTPS" --> AI服务
    服务端 -- "gRPC/HTTP" --> AI服务
    服务端 --> PG
    服务端 --> REDIS
    服务端 --> S3
    AI服务 --> OBS
```

---

## 2. 一键启动流程

```mermaid
flowchart TD
    A[启动脚本 start.bat/ps1/sh] --> B{环境检查}
    B -->|缺工具| E[提示安装退出]
    B -->|OK| C[端口冲突检测]
    C -->|占用| C1[自动+1换端口]
    C -->|空闲| D[依赖安装 npm/pip]
    D --> F[编译检查 cargo/tsc/py_compile]
    F -->|失败| G[报错退出]
    F -->|PASS| H[启动服务]
    H --> H1[后端 cargo run]
    H --> H2[AI服务 uvicorn]
    H --> H3[前端 npm run dev]
    H1 & H2 & H3 --> I[输出访问地址]
```

---

## 3. AI 创作工厂数据流

```mermaid
sequenceDiagram
    participant U as 用户
    participant S as Studio
    participant LLM as 线上LLM
    participant GEN as 生成器
    participant PK as 打包器
    participant SH as 商店

    U->>S: 一句话描述
    S->>LLM: 解析需求
    LLM-->>S: 结构化意图
    S->>GEN: 并行生成(生图/TTS/动作/交互)
    GEN-->>S: 素材
    S->>PK: 组装 AssetBundle
    PK-->>S: manifest + 校验
    S->>SH: 发布到商店
    SH-->>U: 等待审核/可购买
```

---

## 4. 宠物行为状态机

```mermaid
stateDiagram-v2
    [*] --> 待机Idle
    待机Idle --> 主动Active: 主动条件触发
    待机Idle --> 调皮Mischief: 恶作剧值高
    待机Idle --> 安静Quiet: 用户要求
    主动Active --> 待机Idle: 无输入/忙碌
    调皮Mischief --> 待机Idle: 恶作剧结束
    安静Quiet --> 待机Idle: 退出安静
    主动Active --> 表演: 有动作指令
    表演 --> 待机Idle: 动作结束
    待机Idle --> 成长: 信任度累积
    成长 --> [*]
```

---

## 5. 数据库 ER 图（核心）

```mermaid
erDiagram
    users ||--o{ orders : "下单"
    users ||--o{ licenses : "拥有"
    users ||--o{ assets : "创作"
    users ||--o{ subscriptions : "订阅"
    assets ||--o{ asset_versions : "版本"
    assets ||--o{ licenses : "授权"
    orders ||--o{ settlements : "分成"
    users ||--|| pet_profiles : "宠物"
    users ||--o{ pet_memories : "记忆"

    users {
        uuid id PK
        string email UK
        string password_hash
        string role
    }
    assets {
        uuid id PK
        string name
        string asset_type
        numeric price
        string status
        numeric share_ratio
    }
    orders {
        uuid id PK
        uuid user_id FK
        string order_no UK
        numeric amount
        string status
    }
    licenses {
        uuid id PK
        uuid user_id FK
        uuid asset_id FK
    }
    pet_memories {
        uuid id PK
        uuid user_id FK
        string memory_type
        string content
        vector embedding
    }
```

---

## 6. AI 全链路测试流程

```mermaid
flowchart LR
    A[需求描述] --> B[LLM意图解析]
    B --> C[素材生成 图/声/动作]
    C --> D[打包 AssetBundle]
    D --> E[质量校验]
    E --> F[Studio API]
    F --> G[商店发布]
    G --> H[审核]
    H --> I[购买/授权]
    I --> J[下载/客户端加载]

    style B fill:#f9f,stroke:#333
    style G fill:#ccf,stroke:#333
    style J fill:#cfc,stroke:#333
```

---

## 7. 可观测性（Session/Trace/Span）

```mermaid
graph LR
    subgraph Session[会话层 - 一次完整交互]
        T1[Trace 1] 
        T2[Trace 2]
    end
    subgraph T1Trace[Trace 1 - 一次任务]
        S1[Span: 意图解析]
        S2[Span: 生图]
        S3[Span: 语音]
    end
    subgraph T2Trace[Trace 2]
        S4[Span: 动作生成]
        S5[Span: 打包校验]
    end
    Session --> T1Trace
    Session --> T2Trace
    T1Trace --> S1 & S2 & S3
    T2Trace --> S4 & S5
```

---

*本文件为架构可视化，配合 `tech-architecture.md`、`production-design.md` 使用。*
