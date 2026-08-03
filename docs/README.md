# 文档索引

本目录存放 hackmagic-pets 的全部设计文档与规格。

| 文档 | 内容 | 状态 |
|------|------|------|
| [ai-pet-full-design.md](ai-pet-full-design.md) | 产品完整概念设计（输入/解析/响应/行为/动作/模型/音乐/命令/收费/系统） | 概念 |
| [functional-design.md](functional-design.md) | 主要功能详细设计（状态机/动作/音乐/命令/数据模型/接口契约） | 开发规格 |
| [tech-architecture.md](tech-architecture.md) | 前后端职责划分 + 技术选型（Rust/Python/Tauri） | 架构 |
| [creator-studio-design.md](creator-studio-design.md) | 创作者工厂（AI 内容生产系统：一句话→资产包） | 设计+实现 |
| [implementation.md](implementation.md) | 实现记录（功能状态/运行方式/API/快捷键） | 实现 |

## 文档与工程对应关系

| 文档章节 | 对应工程目录 |
|----------|-------------|
| 宠物行为/动作/音乐 | `client/src/pet/` |
| 输入采集/交互 | `client/src/pet/PetScene.ts` |
| 多国 UI / 语言适配 | `client/src/` |
| 用户/收费/分发/管理 | `server/src/` |
| AI 能力（视频→动作/建模/解析） | `ai-service/app/` |
