/**
 * FBX（binary 7.x）结构探查。
 *
 * 目的：在决定「能不能用这个模型」之前，先回答几个硬性问题：
 * 1. 有没有骨骼（Deformer/Skin/Cluster）→ 没有骨骼就只能当静态摆件
 * 2. 有没有动画（AnimationStack/CurveNode）→ 没有动画就得自己绑定
 * 3. 有多少三角面 / 材质 / 贴图 → 是否超预算
 * 4. 模型的包围盒尺寸 → 是否需要归一化
 *
 * 为什么不直接转 glb：转换会丢掉信息（比如骨骼被烘成静态），
 * 先看原始结构才知道转完还剩什么。
 *
 * 用法：node scripts/inspect-fbx.mjs <file.fbx>
 */

import { readFileSync } from "node:fs";

/* ── FBX 二进制节点解析 ─────────────────────────────────── */

const ARRAY_TYPES = {
  f: { size: 4, read: (b, o) => b.readFloatLE(o), name: "float32" },
  d: { size: 8, read: (b, o) => b.readDoubleLE(o), name: "float64" },
  l: { size: 8, read: (b, o) => Number(b.readBigInt64LE(o)), name: "int64" },
  i: { size: 4, read: (b, o) => b.readInt32LE(o), name: "int32" },
  b: { size: 1, read: (b, o) => b.readInt8(o), name: "bool" },
};

/** 读一个属性 */
function readProperty(buf, offset) {
  const type = String.fromCharCode(buf[offset]);
  let pos = offset + 1;
  switch (type) {
    case "Y":
      return { type, value: buf.readInt16LE(pos), size: 3 };
    case "C":
      return { type, value: buf[pos] !== 0, size: 2 };
    case "I":
      return { type, value: buf.readInt32LE(pos), size: 5 };
    case "F":
      return { type, value: buf.readFloatLE(pos), size: 5 };
    case "D":
      return { type, value: buf.readDoubleLE(pos), size: 9 };
    case "L":
      return { type, value: Number(buf.readBigInt64LE(pos)), size: 9 };
    case "S": {
      const len = buf.readUInt32LE(pos);
      return { type, value: buf.subarray(pos + 4, pos + 4 + len).toString("utf8"), size: 5 + len };
    }
    case "R": {
      const len = buf.readUInt32LE(pos);
      return { type, value: buf.subarray(pos + 4, pos + 4 + len), size: 5 + len };
    }
    default: {
      // 数组类型：f/d/l/i/b 后跟 len32 + encoding32 + compressedLen32
      if (!ARRAY_TYPES[type]) {
        throw new Error(`未知属性类型 "${type}" @ ${offset}`);
      }
      const len = buf.readUInt32LE(pos);
      const encoding = buf.readUInt32LE(pos + 4);
      const compLen = buf.readUInt32LE(pos + 8);
      const dataStart = pos + 12;
      const meta = ARRAY_TYPES[type];
      let count = len;
      let raw;
      if (encoding === 1) {
        // zlib 压缩（Node 内置 zlib 解）
        raw = null; // 需要 inflate，见下方调用方
        return {
          type,
          array: true,
          compressed: true,
          count: len,
          compressedBytes: compLen,
          dataOffset: dataStart,
          size: 13 + compLen,
          meta,
        };
      }
      raw = buf.subarray(dataStart, dataStart + len * meta.size);
      const values = new Array(Math.min(len, 100000));
      for (let i = 0; i < values.length; i += 1) {
        values[i] = meta.read(raw, i * meta.size);
      }
      return { type, array: true, compressed: false, count, values, size: 13 + len * meta.size };
    }
  }
}

/**
 * 读一个节点。
 *
 * **必须区分 FBX 7.5 前后两套布局**。据 Blender 的 `io_scene_fbx/parse_fbx.py`，
 * FBX 7500（2016）引入了不兼容的二进制变更：
 * - 节点元数据 `end_offset` / `prop_count` / `prop_length` 由 uint32 改为 **uint64**；
 * - 嵌套块结尾的 NULL 结束哨兵由 **13 字节**改为 **25 字节**。
 *
 * 本文件是 7700，所以走 64 位分支。早期版本按 32 位解析，
 * 在第一个节点就报 `nameLen 异常 0`——正是布局假设错了。
 * 参考：https://projects.blender.org/blender/blender-addons/raw/branch/main/io_scene_fbx/parse_fbx.py
 */
function readNode(buf, offset, is64, sentinelLen, depth = 0, maxDepth = 6) {
  const headerLen = is64 ? 25 : 13;

  let endOffset;
  let numProps;
  let propListLen;
  let nameLen;
  let nameStart;

  if (is64) {
    endOffset = Number(buf.readBigUInt64LE(offset));
    numProps = Number(buf.readBigUInt64LE(offset + 8));
    propListLen = Number(buf.readBigUInt64LE(offset + 16));
    nameLen = buf[offset + 24];
    nameStart = offset + 25;
  } else {
    endOffset = buf.readUInt32LE(offset);
    numProps = buf.readUInt32LE(offset + 4);
    propListLen = buf.readUInt32LE(offset + 8);
    nameLen = buf[offset + 12];
    nameStart = offset + 13;
  }

  // 结束哨兵：全 0
  if (endOffset === 0 && numProps === 0 && propListLen === 0 && nameLen === 0) {
    return { end: true, size: sentinelLen };
  }

  if (nameLen === 0 || nameLen > 255) {
    throw new Error(`节点名长度异常 ${nameLen} @ ${offset}`);
  }

  const name = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");

  // 属性区长度是权威值：直接用它定位子节点区起点，
  // 避免逐属性推算 size 时的累积误差
  const childrenStart = nameStart + nameLen + propListLen;

  const props = [];
  if (numProps > 0 && propListLen > 0) {
    let pos = nameStart + nameLen;
    for (let i = 0; i < numProps; i += 1) {
      const p = readProperty(buf, pos);
      props.push(p);
      pos += p.size;
    }
  }

  const children = [];
  // 子节点区：childrenStart 到 endOffset - sentinelLen
  if (depth < maxDepth && endOffset > childrenStart + sentinelLen) {
    let pos = childrenStart;
    while (pos < endOffset - sentinelLen) {
      let child;
      try {
        child = readNode(buf, pos, is64, sentinelLen, depth + 1, maxDepth);
      } catch {
        break;
      }
      if (child.end || child.size <= 0) break;
      children.push(child);
      pos += child.size;
    }
  }

  return { name, props, children, endOffset, size: endOffset - offset };
}

/* ── 主流程 ─────────────────────────────────────────────── */

const path = process.argv[2];
const buf = readFileSync(path);
if (buf.subarray(0, 21).toString("ascii") !== "Kaydara FBX Binary  \0") {
  console.error("不是二进制 FBX（可能是 ASCII FBX 或其它格式）");
  process.exit(1);
}
const version = buf.readUInt32LE(23);
// FBX 7500（2016）起：元数据 64 位、结束哨兵 25 字节
const is64 = version >= 7500;
const sentinelLen = is64 ? 25 : 13;
const headerSize = 27; // magic(21) + 0x00(1) + version(4) + 0x00... 实际为 27 字节

console.log(`文件：${path}`);
console.log(`FBX 版本：${version}（二进制）`);
console.log(`节点布局：${is64 ? "64 位元数据 / 25 字节哨兵（7.5+）" : "32 位元数据 / 13 字节哨兵（7.4-）"}`);
console.log(`大小：${(buf.length / 1048576).toFixed(2)} MB\n`);

// 顶层节点从 headerSize 开始
const root = [];
let pos = headerSize;
while (pos < buf.length) {
  let n;
  try {
    n = readNode(buf, pos, is64, sentinelLen, 0, 4);
  } catch (e) {
    console.error(`顶层节点解析中断 @ ${pos}: ${e.message}`);
    break;
  }
  if (n.end || n.size <= 0) break;
  root.push(n);
  pos += n.size;
}

console.log(`顶层节点：${root.map((n) => n.name).join(", ")}\n`);

const find = (nodes, name, out = []) => {
  for (const n of nodes) {
    if (n.name === name) out.push(n);
    if (n.children) find(n.children, name, out);
  }
  return out;
};

const countAll = (nodes, name) => {
  let c = 0;
  const walk = (ns) => {
    for (const n of ns) {
      if (n.name === name) c += 1;
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return c;
};

// 关键统计
const stats = {
  Model: 0,
  Geometry: 0,
  Deformer: 0,
  Skin: 0,
  Cluster: 0,
  AnimationStack: 0,
  AnimationLayer: 0,
  AnimationCurveNode: 0,
  AnimationCurve: 0,
  Material: 0,
  Texture: 0,
  Video: 0,
  NodeAttribute: 0,
};
for (const key of Object.keys(stats)) stats[key] = countAll(root, key);

console.log("=== 关键结构统计 ===");
for (const [k, v] of Object.entries(stats)) {
  const flag = v === 0 ? "  ✗" : "  ✓";
  console.log(`${k.padEnd(18)} ${String(v).padStart(5)}${flag}`);
}

// 骨骼 = Cluster 数量（每个 cluster 对应一根骨骼）
const bones = stats.Cluster;
const hasSkeleton = bones > 0 || stats.Skin > 0;
const hasAnimation = stats.AnimationCurveNode > 0 || stats.AnimationCurve > 0;

console.log("\n=== 判定 ===");
console.log(`骨骼/蒙皮：${hasSkeleton ? `有（约 ${bones} 根骨骼）` : "无 → 只能当静态摆件"}`);
console.log(`动画：${hasAnimation ? `有（${stats.AnimationCurve} 条曲线）` : "无 → 需自行绑定或驱动"}`);

// 三角面：从 Geometry 节点的 PolygonVertexIndex 估算
let totalTris = 0;
const geoms = find(root, "Geometry");
for (const g of geoms) {
  const pvi = find(g.children ?? [], "PolygonVertexIndex")[0];
  if (pvi && pvi.props?.[0]?.array) {
    const count = pvi.props[0].count;
    // 多边形索引里，负数表示一个多边形结束（三角形 = 3 顶点 1 个负数）
    // 这里按「三角形网格」估算：最坏情况 count/3
    totalTris += Math.floor(count / 3);
  }
}
console.log(`\n三角面（估算）：约 ${totalTris}`);

// 包围盒：从 Model 的 Lcl Translation / 或 Geometry Vertices
let minmax = null;
const verts = [];
for (const g of geoms.slice(0, 3)) {
  const v = find(g.children ?? [], "Vertices")[0];
  if (v && v.props?.[0]?.array) {
    verts.push(v.props[0]);
  }
}
console.log(`几何体数量：${geoms.length}，已解析顶点数组：${verts.length}`);

console.log("\n=== 材质与贴图 ===");
const mats = find(root, "Material").map((m) => m.props?.[1]?.value ?? "(未命名)");
console.log(`材质：${mats.length} 个 → ${mats.slice(0, 8).join(", ")}`);
const textures = find(root, "Texture").map((t) => {
  const rel = find(t.children ?? [], "RelativeFilename")[0];
  return rel?.props?.[0]?.value ?? "?";
});
console.log(`贴图引用：`);
textures.slice(0, 10).forEach((t) => console.log(`  - ${t}`));

// 对象名（用于判断是不是角色）
const models = find(root, "Model").map((m) => ({
  name: m.props?.[1]?.value,
  type: m.props?.[2]?.value,
}));
console.log(`\n=== 模型对象（前 20）===`);
models.slice(0, 20).forEach((m) => console.log(`  [${m.type}] ${m.name}`));
if (models.length > 20) console.log(`  … 共 ${models.length} 个`);
