/**
 * 裁剪截图：对比卡通着色前后，只看宠物本体。
 * 用法：node /tmp/crop.mjs <cdpPort> <outPath> [selector]
 */
const PORT = process.argv[2] ?? "9333";
const OUT = process.argv[3];
const SEL = process.argv[4] ?? "canvas";

const t = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = t.find((x) => x.type === "page" && x.url.includes("1420"));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 1;
const send = (m, p = {}) =>
  new Promise((res, rej) => {
    const myId = id++;
    const h = (ev) => {
      const x = JSON.parse(ev.data);
      if (x.id === myId) {
        ws.removeEventListener("message", h);
        x.error ? rej(new Error(JSON.stringify(x.error))) : res(x.result);
      }
    };
    ws.addEventListener("message", h);
    ws.send(JSON.stringify({ id: myId, method: m, params: p }));
  });

await send("Page.enable");
const box = await send("Runtime.evaluate", {
  expression: `(() => {
    const el = document.querySelector(${JSON.stringify(SEL)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // 只取中间正方形区域：宠物在画布中央
    const side = Math.min(r.width, r.height);
    return {
      x: Math.round(r.left + (r.width - side) / 2),
      y: Math.round(r.top + (r.height - side) / 2),
      width: Math.round(side),
      height: Math.round(side),
      scale: 2,
    };
  })()`,
  returnByValue: true,
});
if (!box.result.value) {
  console.error("找不到元素", SEL);
  process.exit(1);
}

const shot = await send("Page.captureScreenshot", {
  format: "png",
  clip: { ...box.result.value, scale: 2 },
});
const { writeFileSync } = await import("node:fs");
writeFileSync(OUT, Buffer.from(shot.data, "base64"));
console.log("saved", OUT, JSON.stringify(box.result.value));
ws.close();
