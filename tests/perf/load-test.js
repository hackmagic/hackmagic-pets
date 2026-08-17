// hackmagic-pets 性能压测脚本（k6）
// 用法：
//   k6 run tests/perf/load-test.js
// 可选参数：
//   k6 run -e BASE=http://localhost:8080 -e VUS=50 -e DURATION=30s tests/perf/load-test.js
//
// 覆盖接口：
//   - 健康检查
//   - 商店列表
//   - 注册/登录
//   - 订单（VIP 购买）
//   - AI 生成（Studio）
// 输出：吞吐量、延迟分位数、错误率 → 用于建立性能基线

import http from "k6/http";
import { check, sleep } from "k6";
import { Rate, Trend, Counter } from "k6/metrics";

const BASE = __ENV.BASE || "http://localhost:8080";
const AI_BASE = __ENV.AI_BASE || "http://localhost:8001";
const VUS = Number(__ENV.VUS || 20);
const DURATION = __ENV.DURATION || "30s";

// 自定义指标
const errorRate = new Rate("error_rate");
const orderLatency = new Trend("order_latency_ms", true);
const storeLatency = new Trend("store_latency_ms", true);
const aiLatency = new Trend("ai_generate_latency_ms", true);
const ordersTotal = new Counter("orders_total_test");

export const options = {
  vus: VUS,
  duration: DURATION,
  thresholds: {
    // 性能基线：错误率 < 1%，p95 延迟 < 500ms
    error_rate: ["rate < 0.01"],
    http_req_duration: ["p(95) < 500"],
    order_latency_ms: ["p(95) < 600"],
    store_latency_ms: ["p(95) < 300"],
  },
};

// 初始化：预注册一个测试用户
let token = "";
const userId = `perf_${Date.now()}`;

function registerAndLogin() {
  const reg = http.post(
    `${BASE}/api/auth/register`,
    JSON.stringify({ email: `${userId}@perf.com`, password: "secret123", nickname: "压测用户" }),
    { headers: { "Content-Type": "application/json" } },
  );
  if (reg.status === 200) {
    token = reg.json("token");
  } else {
    // 已存在则直接登录
    const login = http.post(
      `${BASE}/api/auth/login`,
      JSON.stringify({ email: `${userId}@perf.com`, password: "secret123" }),
      { headers: { "Content-Type": "application/json" } },
    );
    token = login.json("token");
  }
}

export function setup() {
  registerAndLogin();
  return { token };
}

export default function (data) {
  token = data.token;

  // 1. 健康检查
  const health = http.get(`${BASE}/api/health`);
  check(health, { "health 200": (r) => r.status === 200 });

  // 2. 商店列表
  const storeStart = Date.now();
  const store = http.get(`${BASE}/api/store`);
  storeLatency.add(Date.now() - storeStart);
  const storeOk = check(store, { "store 200": (r) => r.status === 200 });
  errorRate.add(!storeOk);

  // 3. 登录（模拟活跃用户）
  const login = http.post(
    `${BASE}/api/auth/login`,
    JSON.stringify({ email: `${userId}@perf.com`, password: "secret123" }),
    { headers: { "Content-Type": "application/json" } },
  );
  const auth = { Authorization: `Bearer ${login.json("token") || token}` };

  // 4. 下单（VIP 购买）——按概率部分执行，避免压垮支付
  if (Math.random() < 0.3) {
    const orderStart = Date.now();
    const order = http.post(
      `${BASE}/api/orders`,
      JSON.stringify({ item: "vip" }),
      { headers: { "Content-Type": "application/json", ...auth } },
    );
    orderLatency.add(Date.now() - orderStart);
    ordersTotal.add(1);
    const orderOk = check(order, { "order 200": (r) => r.status === 200 });
    errorRate.add(!orderOk);
  }

  // 5. AI 生成（Studio）——按概率调用 AI 服务
  if (Math.random() < 0.2) {
    const aiStart = Date.now();
    const ai = http.post(
      `${AI_BASE}/studio/generate`,
      JSON.stringify({ description: "一只会跳舞的粉色猫咪" }),
      { headers: { "Content-Type": "application/json" } },
    );
    aiLatency.add(Date.now() - aiStart);
    const aiOk = check(ai, { "ai generate 200": (r) => r.status === 200 });
    errorRate.add(!aiOk);
  }

  sleep(0.1);
}

// 汇总输出（用于建立基线）
export function handleSummary(data) {
  const summaries = {
    "http_req_duration": data.metrics.http_req_duration,
    "order_latency_ms": data.metrics.order_latency_ms,
    "store_latency_ms": data.metrics.store_latency_ms,
    "ai_generate_latency_ms": data.metrics.ai_generate_latency_ms,
    "error_rate": data.metrics.error_rate,
    "orders_total_test": data.metrics.orders_total_test,
  };
  const out = ["# hackmagic-pets 性能基线\n"];
  for (const [name, m] of Object.entries(summaries)) {
    if (!m) continue;
    out.push(`## ${name}\n`);
    out.push(`- avg: ${m.values.avg?.toFixed?.(2) ?? m.values.avg ?? "-"}\n`);
    out.push(`- p95: ${m.values["p(95)"]?.toFixed?.(2) ?? "-"}\n`);
    out.push(`- p99: ${m.values["p(99)"]?.toFixed?.(2) ?? "-"}\n`);
    out.push(`- rate/contains: ${m.values.rate ?? m.values.count ?? "-"}\n`);
    out.push(`- passes/fails: ${m.values.passes ?? "-"}/${m.values.fails ?? "-"}\n\n`);
  }
  return { stdout: out.join("") };
}
