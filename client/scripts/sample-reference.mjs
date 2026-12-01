/**
 * 从参考图采样关键颜色。
 *
 * 为什么不用肉眼估色：参考图大量使用渐变（头发从深海蓝到浅青），
 * 眼睛有虹膜径向渐变。靠眼睛选出的色值经过 WebGL 光照后会明显偏移，
 * 这里直接读像素，拿到「设计稿上的原色」。
 *
 * 用法：node scripts/sample-reference.mjs <png> [grid]
 *   grid 模式输出等距采样网格，用于定位主体范围。
 */
import { inflateSync } from "node:zlib";
import { readFileSync } from "node:fs";

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not png");
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error("bitDepth " + data[8]);
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error("colorType " + colorType);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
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
        default: throw new Error("filter " + filter);
      }
      cur[x] = val & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

const path = process.argv[2];
const mode = process.argv[3] ?? "colors";
const png = decodePng(readFileSync(path));

const px = (x, y) => {
  const i = (y * png.width + x) * png.channels;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
};
const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
const isBg = ([r, g, b]) => r > 235 && g > 235 && b > 235;

console.log(`参考图 ${png.width}×${png.height}\n`);

if (mode === "grid") {
  // 等距采样，输出非背景区块，用于肉眼定位主体
  const STEP = 40;
  for (let y = 0; y < png.height; y += STEP) {
    const row = [];
    for (let x = 0; x < png.width; x += STEP) {
      const c = px(x, y);
      row.push(isBg(c) ? "···" : hex(c).slice(1, 7));
    }
    console.log(String(y).padStart(4), row.join(" "));
  }
  process.exit(0);
}

/** 区域主色：取非背景像素的亮度中位数 */
function region(x0, y0, x1, y1, label) {
  const s = [];
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const c = px(x, y);
      if (isBg(c)) continue;
      s.push(c);
    }
  }
  if (!s.length) {
    console.log(`${label.padEnd(18)} (无样本)`);
    return;
  }
  s.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  const m = s[Math.floor(s.length / 2)];
  console.log(`${label.padEnd(18)} ${hex(m)}  rgb(${m.join(",")})  n=${s.length}`);
}

// 正面视图（左上）比例：整图 1448×1086，正面角色约 x 20-430 / y 20-610
const F = { x0: 20, y0: 20, x1: 430, y1: 610 };
const w = F.x1 - F.x0;
const h = F.y1 - F.y0;
const rx = (f) => Math.round(F.x0 + w * f);
const ry = (f) => Math.round(F.y0 + h * f);

region(rx(0.3), ry(0.08), rx(0.7), ry(0.18), "头发（顶部）");
region(rx(0.08), ry(0.45), rx(0.2), ry(0.6), "发梢（左侧）");
region(rx(0.34), ry(0.24), rx(0.46), ry(0.3), "左眼（虹膜）");
region(rx(0.39), ry(0.22), rx(0.44), ry(0.25), "左眼（高光）");
region(rx(0.45), ry(0.36), rx(0.55), ry(0.42), "脸颊（肤色）");
region(rx(0.42), ry(0.55), rx(0.58), ry(0.65), "围裙（白）");
region(rx(0.3), ry(0.62), rx(0.4), ry(0.7), "裙子（藏蓝）");
region(rx(0.68), ry(0.72), rx(0.82), ry(0.82), "鲸尾");
region(rx(0.44), ry(0.47), rx(0.56), ry(0.51), "领结（蓝）");
region(rx(0.18), ry(0.26), rx(0.3), ry(0.34), "鳍耳");
