/**
 * 真机实测：读 PetScene 自己记的运行时计数（src/pet/PetStats.ts）。
 *
 * 为什么不用 rAF 或 WebGL 钩子：
 *   - rAF：headless / 高刷屏上跑到 200fps+，反映浏览器回调频率而非出图频率；
 *   - WebGL.clear：场景设了 background 时 three 用背景平面代替清屏，不调用；
 *   - drawElements：受 three 内部状态缓存影响，不可靠。
 * 渲染循环自己知道「这一帧真的调了 render()」，所以由它记账最准。
 *
 * 用法：node scripts/measure-runtime.mjs [cdpPort] [seconds] [label]
 */
const PORT = process.argv[2] ?? "9333";
const SECONDS = Number(process.argv[3] ?? "6");
const LABEL = process.argv[4] ?? "current";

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
      }, 60_000);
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
  if (!probe) return { error: "window.__petStats 不存在（是否以 DEV 模式运行？）" };

  probe.resetPetStats();
  const t0 = performance.now();
  await sleep(${SECONDS} * 1000);
  const elapsed = (performance.now() - t0) / 1000;

  const s = probe.petStats;
  return {
    label: ${JSON.stringify(LABEL)},
    elapsedSec: +elapsed.toFixed(2),
    rendersPerSec: +(s.frames / elapsed).toFixed(1),
    logicHz: +(s.logicSteps / elapsed).toFixed(1),
    statePushesPerSec: +(s.statePushes / elapsed).toFixed(2),
    skippedRenders: s.skippedRenders,
    targetFps: s.targetFps,
    jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    canvases: document.querySelectorAll("canvas").length,
  };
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
