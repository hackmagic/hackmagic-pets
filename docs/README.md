# 文档索引

本目录存放 hackmagic-pets 的全部设计文档与规格。

> 🌐 English: 关键文档英文版见 [`docs/en/`](en/)（README / 用户手册）
> 客户端界面支持 13 种语言切换（zh-CN/zh-TW/en-US/ja-JP/ko-KR/es-ES/fr-FR/de-DE/ru-RU/pt-BR/th-TH/id-ID/vi-VN，见 `client/src/locales/`；每语言 185 个 key，一致性由 `npm run test:i18n` 校验）

## 概念与设计
| 文档 | 内容 |
|------|------|
| [ai-pet-full-design.md](ai-pet-full-design.md) | 产品完整概念设计（输入/解析/响应/行为/动作/模型/音乐/命令/收费/系统） |
| [functional-design.md](functional-design.md) | 主要功能详细设计（状态机/动作/音乐/命令/数据模型/接口契约） |
| [tech-architecture.md](tech-architecture.md) | 前后端职责划分 + 技术选型（Rust/Python/Tauri） |
| [creator-studio-design.md](creator-studio-design.md) | 创作者工厂（AI 内容生产系统：一句话→资产包） |
| [ai-life-assistant-prd.md](ai-life-assistant-prd.md) | 「AI 生活管家」PRD v1.2（M0 已实现并验收；角色化学习/职业建议 + 授权采集 + 习惯自动化 + 宠物反应；含需求清单 69 条（编号分段 FR-01~FR-93）、技术方案、数据模型、接口契约、隐私合规、M0–M4 排期、测试用例） |
| [gltf-pipeline-framerate-plan.md](gltf-pipeline-framerate-plan.md) | glTF 管线接入 + 帧率节流改造清单（按 PR 拆分；含 2026-11-30 执行修订：PR-0/PetRuntime/程序化重绘的实际取舍与踩坑记录） |
| [pet-game-prd.md](pet-game-prd.md) | 「宠物 × 本地小游戏」融合目标与方案 **v2.0**（游戏内置于客户端本地运行；宠物形象为玩家角色，支持玩家操控与宠物自主游玩双模式；含 GameController 玩法契约、GameState→PetRuntime 表现映射、复用清单与新建清单、品类选择、L0–L5 落地路线、风险清单；附录保留代打第三方的合规红线） |

## 生产与工程
| 文档 | 内容 |
|------|------|
| [production-design.md](production-design.md) | 生产级工程化设计（数据库/存储/缓存/并发/环境/测试/部署） |
| [deployment-guide.md](deployment-guide.md) | 环境与部署指南（Docker/CI-CD） |
| [start-scripts.md](start-scripts.md) | 各平台启动脚本说明（Win/Linux/macOS） |
| [database-design.md](database-design.md) | 数据库设计（表结构/索引/ER 图/查询） |
| [architecture-diagrams.md](architecture-diagrams.md) | 架构图（Mermaid 可视化） |
| [security-design.md](security-design.md) | 安全设计（认证/鉴权/支付/客户端安全） |

## 测试与状态
| 文档 | 内容 |
|------|------|
| [testing-guide.md](testing-guide.md) | 测试指南（AI 全链路 / E2E / 单元） |
| [acceptance.md](acceptance.md) | **验收文档**（功能完成的验收流程/检查单/分级标准，通过后才可标记完成） |
| [acceptance-log.md](acceptance-log.md) | 验收记录（每次验收的事实与证据） |
| [progress-report.md](progress-report.md) | 实际进度报告（诚实盘点完成度） |
| [gap-analysis.md](gap-analysis.md) | 未完成/未完善项盘点（P0-P3 优先级） |
| [implementation.md](implementation.md) | 实现记录（API/快捷键/功能清单） |

## 用户与开发者
| 文档 | 内容 |
|------|------|
| [user-manual.md](user-manual.md) | 用户使用手册（面向宠物主人） |
| [developer-guide.md](developer-guide.md) | 开发者指南（环境/目录/开发流程） |
| [api-reference.md](api-reference.md) | API 完整参考（服务端 + AI 服务） |
| [roadmap-mobile-hardware.md](roadmap-mobile-hardware.md) | 移动端与实体硬件规划 |

---

## 建议阅读顺序

1. **了解产品**：`ai-pet-full-design.md` → `user-manual.md`
2. **技术架构**：`tech-architecture.md` → `architecture-diagrams.md`
3. **动手开发**：`developer-guide.md` → `api-reference.md`
4. **生产部署**：`production-design.md` → `deployment-guide.md` → `start-scripts.md`
5. **测试质量**：`testing-guide.md` → `database-design.md` → `security-design.md`
6. **新功能规划**：`ai-life-assistant-prd.md`（AI 生活管家，M0 已验收，按 PRD v1.2 推进 M1）
7. **玩法规划**：`pet-game-prd.md`（宠物 × 本地小游戏，v2.0；复用现有 3D 资产与动作体系，MVP 约 5-8 人周）
