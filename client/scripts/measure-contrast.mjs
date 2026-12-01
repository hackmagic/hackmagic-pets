/**
 * 真机对照实验：模拟「改造前」的调度形状，与改造后同环境对比。
 *
 * 为什么不能直接 checkout 旧代码：旧版没有 `window.__petStats`，
 * 数不出来。所以在同一页面里把帧率锁到 60（等价于改造前「永远满帧」），
 * 再测渲染帧率与状态推送次数，得到同环境可比的两个数。
 *
 * 局限：这是「同环境对照」，不是「旧代码实测」。旧代码的 store 写入
 * 是每帧一次，这里通过 usePetStore 的订阅计数间接验证（B3 的收益）。
 *
 * 用法：node scripts/measure-contrast.mjs [cdpPort]
 */
const PORT = process.argv[2] ?? "9333";

async function cdpFetch(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`);
  return res.json();
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const ready = new Promise((res, rej) => {
    ws.addEventListener("open", () => res());
    ws.addEventListener("error", rej);
  });
  ws.addEventListener("message", (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    }
  });
  const send = (method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error("timeout " + method));
        }
      }, 90_000);
    });
  };
  return { ready, send, close: () => ws.close() };
}

const targets = await cdpFetch("/json/list");
const page = targets.find((t) => t.type === "page" && t.url.includes("1420"));
if (!page) {
  console.error("找不到 1420 页面的 CDP target");
  process.exit(1);
}

const client = connect(page.webSocketDebuggerUrl);
await client.ready;
await client.send("Runtime.enable");

const expression = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const probe = window.__petStats;
  const store = window.__petStore;
  if (!probe) return { error: "window.__petStats 不存在" };

  // ── 订阅计数：zustand listener 被调用的次数 = React 重渲染的上界 ──
  let notifications = 0;
  let unsub = null;
  if (store) {
    unsub = store.subscribe(() => { notifications += 1; });
  }

  const measure = async (seconds) => {
    probe.resetPetStats();
    notifications = 0;
    const t0 = performance.now();
    await sleep(seconds * 1000);
    const el = (performance.now() - t0) / 1000;
    const s = probe.petStats;
    return {
      rendersPerSec: +(s.frames / el).toFixed(1),
      logicHz: +(s.logicSteps / el).toFixed(1),
      storeNotificationsPerSec: +(notifications / el).toFixed(2),
    };
  };

  // ① 改造后：分档限流（待机 30fps）
  const after = await measure(4);

  // ② 模拟改造前：锁 60fps 常驻（等价于旧循环「永远满帧」）
  //    通过持续派发指针事件维持交互档，使 targetFps 恒为 60
  const canvas = document.querySelector("canvas");
  let timer = null;
  if (canvas) {
    const fire = () => {
      const r = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent("pointermove", {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1,
      }));
    };
    fire();
    timer = setInterval(fire, 200); // 每 200ms 续一次，保持在交互窗口内
  }
  const legacy = await measure(4);
  if (timer) clearInterval(timer);

  if (unsub) unsub();
  return { after, legacy, note: "legacy 为同环境锁 60fps 对照，非旧代码实测" };
})()
`;

let result;
try {
  const r = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    console.error("页面内异常：", JSON.stringify(r.exceptionDetails, null, 2));
    process.exit(1);
  }
  result = r.result.value;
} finally {
  client.close();
}

console.log(JSON.stringify(result, null, 2));
