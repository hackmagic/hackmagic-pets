/**
 * 真机分档实测：把宠物切到不同档位，各自测渲染帧率。
 *
 * 验收口径（B5）要求「待机 30fps、节能 8fps」，必须真机验证而不是只跑单测。
 * 通过 PetScene 的 setPowerMode / 直接改内部字段切换档位，
 * 每种档位采一小段，对比 rendersPerSec 是否落到预期值。
 *
 * 用法：node scripts/measure-tiers.mjs [cdpPort]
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
  if (!probe) return { error: "window.__petStats 不存在" };

  // 从 React fiber 里找到 PetScene 实例：App 把它挂在 ref 上，
  // 这里换一条更稳的路——遍历所有 WebGL canvas 的父节点找暴露的实例不现实，
  // 所以用「行为探针」：直接改 petStore 的 quietMode 触发安静档，
  // 交互档则通过派发合成指针事件触发 markInteract。
  const results = {};

  const sample = async (label, seconds) => {
    probe.resetPetStats();
    const t0 = performance.now();
    await sleep(seconds * 1000);
    const el = (performance.now() - t0) / 1000;
    const s = probe.petStats;
    return {
      label,
      rendersPerSec: +(s.frames / el).toFixed(1),
      logicHz: +(s.logicSteps / el).toFixed(1),
      statePushesPerSec: +(s.statePushes / el).toFixed(2),
      targetFps: s.targetFps,
    };
  };

  // ① 待机档（默认 30）
  results.idle = await sample("待机(默认)", 4);

  // ② 安静模式 → 应降到 8
  const store = window.__petStore;
  if (store) {
    store.getState().setQuietMode(true);
    results.quiet = await sample("安静模式", 4);
    store.getState().setQuietMode(false);
  }

  // ③ 交互档：派发 pointerdown 到 canvas，markInteract 会抬到 60
  const canvas = document.querySelector("canvas");
  if (canvas) {
    const fire = () => {
      const r = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1,
      }));
      canvas.dispatchEvent(new PointerEvent("pointerup", {
        bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1,
      }));
    };
    fire();
    results.interacting = await sample("交互后 2s 内", 1.5);
  }

  return results;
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
