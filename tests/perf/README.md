# 性能压测与基线

使用 **k6** 对关键接口进行压测，建立性能基线，用于回归测试。

## 前置条件
```bash
# 安装 k6
# macOS: brew install k6
# Windows: winget install k6
# Linux: 见 https://k6.io/docs/getting-started/installation/
```

服务端 + AI 服务需在运行：
```bash
cd server && cargo run          # 8080
cd ai-service && uvicorn app.main:app --port 8001   # 8001
```

## 运行压测
```bash
# 默认：20 并发 / 30 秒
k6 run tests/perf/load-test.js

# 自定义参数
k6 run -e VUS=50 -e DURATION=60s tests/perf/load-test.js
```

## 覆盖接口
| 接口 | 指标 |
|------|------|
| `/api/health` | 健康检查 |
| `/api/store` | 商店列表延迟 |
| `/api/orders` | VIP 购买延迟（30% 概率） |
| `/studio/generate` | AI 生成延迟（20% 概率） |

## 性能基线（阈值）
| 指标 | 基线阈值 |
|------|---------|
| 错误率 | < 1% |
| HTTP p95 | < 500ms |
| 订单 p95 | < 600ms |
| 商店 p95 | < 300ms |

`handleSummary` 会输出基线报告，可保存为基线文件用于回归对比：
```bash
k6 run tests/perf/load-test.js > perf-baseline.md
```

## CI 集成建议
在 CI 中运行压测并对比基线，超过阈值（如 p95 退化 > 20%）则阻断发布：
```bash
k6 run -e DURATION=20s tests/perf/load-test.js
```
