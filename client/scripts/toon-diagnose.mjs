/**
 * 从 CDP 截图解码 PNG，统计宠物区域的亮度直方图。
 *
 * 为什么不在页面里 `getImageData`：WebGL 画布默认 `preserveDrawingBuffer:false`，
 * 帧缓冲在合成后就丢弃了，`toDataURL`/`getImageData` 读到的全是 0。
 * CDP 的 `Page.captureScreenshot` 走合成器，拿到的是真实画面。
 *
 * 为什么自己解 PNG：项目没有 pngjs/sharp 依赖，也不想为一次性验收加包。
 * PNG 的 IDAT 是 zlib 流，Node 内置 zlib 能直接解，剩下只是反滤波。
 *
 * 用法：node scripts/toon-diagnose.mjs [cdpPort]
 */
import { inflateSync } from "node:zlib";

const PORT = process.argv[2] ?? "9333";

/** 极简 PNG 解码器（8-bit RGB/RGBA，非隔行） */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not png");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8) throw new Error("unsupported bit depth " + bitDepth);
      if (data[12] !== 0) throw new Error("interlaced png unsupported");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") break;
    pos += 12 + len;
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error("unsupported color type " + colorType);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);

  // 反滤波（PNG 五种 filter）
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    const cur = out.subarray(y * stride, (y + 1) * stride);

    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      const v = line[x];
      let val;
      switch (filter) {
        case 0: val = v; break;
        case 1: val = v + a; break;
        case 2: val = v + b; break;
        case 3: val = v + ((a + b) >> 1); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          val = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error("bad filter " + filter);
      }
      cur[x] = val & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

async function cdp() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((x) => x.type === "page" && x.url.includes("1420"));
  if (!page) throw new Error("page not found");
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
  return { send, close: () => ws.close() };
}

const { send, close } = await cdp();

const box = await send("Runtime.evaluate", {
  expression: `(() => {
    const el = document.querySelector("canvas");
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  })()`,
  returnByValue: true,
});

const shot = await send("Page.captureScreenshot", {
  format: "png",
  clip: { ...box.result.value, scale: 1 },
});
close();

const png = decodePng(Buffer.from(shot.data, "base64"));

// 宠物像素判定：
// 不能用「粉色」这类具体色相——形象换色后判定会整体失效（鲸鱼娘是深蓝）。
// 改为按亮度排除背景：背景是固定的深紫渐变（亮度 ~30-45），
// 宠物主体（皮肤/裙子/头发高光）都显著更亮。
const lums = [];
for (let i = 0; i < png.data.length; i += png.channels) {
  const R = png.data[i];
  const G = png.data[i + 1];
  const B = png.data[i + 2];
  const lum = 0.299 * R + 0.587 * G + 0.114 * B;
  // 背景最亮处约 45；宠物最暗的裙褶也在 50 以上
  if (lum > 52) lums.push(Math.round(lum));
}

if (!lums.length) {
  console.log(JSON.stringify({ error: "no pet pixels found" }, null, 2));
  process.exit(1);
}

const buckets = new Array(32).fill(0);
for (const l of lums) buckets[Math.min(31, Math.floor(l / 8))] += 1;
const total = lums.length;
const uniq = new Set(lums).size;
const dominant = buckets.filter((b) => b / total > 0.02).length;

console.log(
  JSON.stringify(
    {
      petPixels: total,
      uniqueLumaValues: uniq,
      dominantBuckets: dominant,
      histogramPct: buckets.map((b) => +(b / total * 100).toFixed(1)).filter((p) => p > 0.5),
      verdict:
        dominant <= 6
          ? "像卡通：亮度集中在少数几档"
          : "像写实：亮度连续分布",
    },
    null,
    2,
  ),
);
