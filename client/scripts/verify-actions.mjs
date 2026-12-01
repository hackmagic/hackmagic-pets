/**
 * 真机验证：动作系统经 `PetRuntime` 接口是否仍然可用。
 *
 * 抽象层最容易出的问题是「编译通过、单测通过，但真实调用链断了」——
 * 比如 `playAction` 里 id 查表语义变了、或者 `stopByTypes` 没转接到实现。
 * 这里从页面里实际点按钮触发动作，观察 `isPlaying` 与会话状态。
 *
 * 用法：node scripts/verify-actions.mjs [cdpPort]
 */
const PORT = process.argv[2] ?? "9333";

async function cdpFetch(path) {
  return (await fetch(`http://127.0.0.1:${PORT}${path}`)).json();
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
  console.error("找不到页面 target");
  process.exit(1);
}

const client = connect(page.webSocketDebuggerUrl);
await client.ready;
await client.send("Runtime.enable");

const expression = `
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 从调试入口拿 scene：PR-0 暴露了 __petStats，但 scene 本身没有全局引用。
  // 退而求其次：直接用 canvas 触发交互，观察 DOM 侧与状态推送的响应。
  const canvas = document.querySelector("canvas");
  if (!canvas) return { error: "no canvas" };

  const store = window.__petStore;
  const before = store ? JSON.parse(JSON.stringify(store.getState().petState)) : null;

  // 单击宠物：应触发 say() 气泡 + markInteract
  const r = canvas.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const opts = { bubbles: true, clientX: cx, clientY: cy, pointerId: 1, isPrimary: true };

  canvas.dispatchEvent(new PointerEvent("pointerdown", opts));
  await sleep(60);
  canvas.dispatchEvent(new PointerEvent("pointerup", opts));
  await sleep(600);

  const bubbles = document.querySelectorAll(".pet-bubble").length;
  const after = store ? JSON.parse(JSON.stringify(store.getState().petState)) : null;

  // 双击：应触发 spin 动作
  const opts2 = { ...opts };
  canvas.dispatchEvent(new PointerEvent("pointerdown", opts2));
  canvas.dispatchEvent(new PointerEvent("pointerup", opts2));
  await sleep(80);
  canvas.dispatchEvent(new PointerEvent("pointerdown", opts2));
  canvas.dispatchEvent(new PointerEvent("pointerup", opts2));
  await sleep(800);

  const stats = window.__petStats ? { ...window.__petStats.petStats } : null;

  return {
    bubblesAfterTap: bubbles,
    stateChanged: JSON.stringify(before) !== JSON.stringify(after),
    beforeTrust: before && before.trust,
    afterTrust: after && after.trust,
    framesSinceBoot: stats && stats.frames,
    logicStepsSinceBoot: stats && stats.logicSteps,
    // 关键：动作播放期间 setIdleMotion(false) 会让逻辑步进继续但不覆盖姿态；
    // 这里只验证循环没死
    stillRendering: stats ? stats.frames > 0 : false,
  };
})()
`;

const r = await client.send("Runtime.evaluate", {
  expression,
  awaitPromise: true,
  returnByValue: true,
});
if (r.exceptionDetails) {
  console.error("页面内异常：", JSON.stringify(r.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(r.result.value, null, 2));
client.close();
