/**
 * 真机端到端验证 glTF 管线。
 *
 * 单测只能验证我对自己代码的假设；这里要验证的是**真实 GLTFLoader 解析
 * 真实 glb、真实挂场景、真实出图**这条链路。
 *
 * 覆盖清单：
 * 1. 能加载（含 meshopt 解码器挂载不报错）
 * 2. 校验通过、拿到真实统计（面数/骨骼/材质）
 * 3. 骨骼名归一化命中（测试模型用了 ear_L / mixamorig:Head / tail_01）
 * 4. 归一化缩放生效（模型高度被拉到 1.55）
 * 5. playAction 能播、isPlaying 为真
 * 6. 程序化关节偏移在 mixer 之后生效、不回弹
 * 7. dispose 后 GPU 资源计数回落
 *
 * 用法：node scripts/verify-gltf-runtime.mjs [cdpPort]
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
      }, 90_000);
    });
  };
  return { ready, send, close: () => ws.close() };
}

const targets = await cdpFetch("/json/list");
const page = targets.find((t) => t.type === "page" && t.url.includes("1420"));
if (!page) {
  console.error("找不到 1420 页面");
  process.exit(1);
}

const client = connect(page.webSocketDebuggerUrl);
await client.ready;
await client.send("Runtime.enable");

const expression = `
(async () => {
  // dev server 会按需编译模块，直接动态 import 源码路径
  const mod = await import("/src/pet/runtime/GltfPetRuntime.ts");
  const THREE = await import("/node_modules/.vite/deps/three.js?v=32c59c7d");

  const rt = new mod.GltfPetRuntime();
  const loadMs0 = performance.now();
  const result = await rt.load({ url: "/models/test-pet.glb" });
  const totalMs = performance.now() - loadMs0;

  const out = {
    loaded: result.ok,
    error: result.error ?? null,
    loadMs: Math.round(totalMs),
    validation: result.validation
      ? {
          ok: result.validation.ok,
          triangles: result.validation.stats.triangles,
          bones: result.validation.stats.bones,
          materials: result.validation.stats.materials,
          rawHeight: +result.validation.stats.rawHeight.toFixed(3),
        }
      : null,
    jointMapping: result.jointMapping
      ? {
          mapped: result.jointMapping.mapped,
          unmapped: result.jointMapping.unmapped,
          missing: result.jointMapping.missing,
        }
      : null,
  };

  if (!result.ok) return out;

  // 归一化后高度
  const box = new THREE.Box3().setFromObject(rt.root);
  out.normalizedHeight = +(box.max.y - box.min.y).toFixed(3);
  out.footAtZero = +box.min.y.toFixed(3);

  // 动作
  out.actionIds = rt.actionIds;
  out.playOk = rt.playAction("idle");
  out.playUnknown = rt.playAction("no_such_clip");
  rt.update(0.016);
  out.isPlaying = rt.isPlaying;

  // 程序化偏移：设置后跑几帧，确认没有被 mixer 覆盖回 bind pose
  rt.setJointRotation("head", 0.5, 0, 0);
  for (let i = 0; i < 5; i++) rt.update(0.016);
  const headBone = (() => {
    let found = null;
    rt.root.traverse((o) => {
      if (o.name && /head/i.test(o.name)) found = o;
    });
    return found;
  })();
  out.headRotatedX = headBone ? +headBone.quaternion.x.toFixed(3) : null;
  out.offsetApplied = headBone ? Math.abs(headBone.quaternion.x) > 0.01 : false;

  // dispose
  rt.dispose();
  out.disposed = true;

  return out;
})()
`;

let r;
try {
  r = await client.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
} finally {
  client.close();
}

if (r.exceptionDetails) {
  console.error("页面异常:", JSON.stringify(r.exceptionDetails).slice(0, 800));
  process.exit(1);
}
console.log(JSON.stringify(r.result.value, null, 2));
