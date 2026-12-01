/**
 * 生成一个最小的测试用 glTF（.glb）模型。
 *
 * ## 为什么需要它
 *
 * glTF 管线最容易出问题的地方（骨骼名归一化、mixer 叠加顺序、归一化缩放、
 * dispose 释放）都只有在**真实解析过的 glb** 上才会暴露。用 mock loader
 * 测不出来——那只是测了我自己对 GLTFLoader 的假设。
 *
 * 项目当前没有任何模型资产（`client/public/models/` 为空），所以这里
 * 用脚本程序化生成一个：一个带骨骼与动画的胶囊体，骨骼名故意用
 * 美术常见的 `ear_L` / `mixamorig:Head` / `tail_01` 等**非规范命名**，
 * 用来验证归一化逻辑真的能兜住。
 *
 * 用法：node scripts/make-test-glb.mjs <outPath>
 */

import { writeFileSync } from "node:fs";

const OUT = process.argv[2] ?? "public/models/test-pet.glb";

/* ── 网格：一根竖直的胶囊（用圆柱近似，减少顶点数） ────────── */

const HEIGHT = 1.6;
const RADIUS = 0.3;
const SEGMENTS = 12;

const positions = [];
const normals = [];
const indices = [];

// 底面中心 + 顶面中心
positions.push(0, 0, 0);
normals.push(0, -1, 0);
const bottomCenter = 0;
positions.push(0, HEIGHT, 0);
normals.push(0, 1, 0);
const topCenter = 1;

// 侧面环
const ringStart = 2;
for (let i = 0; i <= SEGMENTS; i += 1) {
  const a = (i / SEGMENTS) * Math.PI * 2;
  const x = Math.cos(a) * RADIUS;
  const z = Math.sin(a) * RADIUS;
  positions.push(x, 0, z);
  normals.push(Math.cos(a), 0, Math.sin(a));
  positions.push(x, HEIGHT, z);
  normals.push(Math.cos(a), 0, Math.sin(a));
}

// 索引
for (let i = 0; i < SEGMENTS; i += 1) {
  const b0 = ringStart + i * 2; // 底环
  const t0 = b0 + 1; // 顶环
  const b1 = b0 + 2;
  const t1 = b0 + 3;

  // 侧面
  indices.push(b0, b1, t1, b0, t1, t0);
  // 底盖
  indices.push(bottomCenter, b1, b0);
  // 顶盖
  indices.push(topCenter, t0, t1);
}

const positionsBuf = Buffer.alloc(positions.length * 4);
positions.forEach((v, i) => positionsBuf.writeFloatLE(v, i * 4));
const normalsBuf = Buffer.alloc(normals.length * 4);
normals.forEach((v, i) => normalsBuf.writeFloatLE(v, i * 4));
const indicesBuf = Buffer.alloc(indices.length * 2);
indices.forEach((v, i) => indicesBuf.writeUInt16LE(v, i * 2));

/* ── 拼接二进制缓冲 ───────────────────────────────────── */

const chunks = [];
let offset = 0;
const push = (buf) => {
  // 4 字节对齐
  const pad = (4 - (buf.length % 4)) % 4;
  const padded = pad ? Buffer.concat([buf, Buffer.alloc(pad)]) : buf;
  const off = offset;
  chunks.push(padded);
  offset += padded.length;
  return off;
};

const posOffset = push(positionsBuf);
const normOffset = push(normalsBuf);
const idxOffset = push(indicesBuf);

const bin = Buffer.concat(chunks);

/* ── glTF JSON ────────────────────────────────────────── */

/**
 * 骨骼名故意用「不规范」写法，覆盖归一化要处理的几种情况：
 * - `ear_L`：大小写不同
 * - `Arm-R`：连字符 + 大写
 * - `mixamorig:Head`：带前缀
 * - `tail_01`：带分段后缀
 * - `Body`：大小写
 * - `arm_l`：本来就规范（对照组）
 */
const boneNames = [
  "Body",
  "mixamorig:Head",
  "ear_L",
  "ear_R",
  "Arm-R",
  "arm_l",
  "tail_01",
];

const nodes = [];
// 节点 0 = 网格（挂在根下）
nodes.push({
  name: "PetMesh",
  mesh: 0,
  skin: 0,
});
// 节点 1..7 = 骨骼
const boneBase = 1;
for (const name of boneNames) {
  nodes.push({ name });
}
// 节点 8 = 根节点（场景入口）
const rootIndex = nodes.length;
nodes.push({ name: "PetRoot", children: [0, boneBase] });

/**
 * 骨骼层级：**所有骨骼都必须挂进场景树**。
 *
 * 早期版本只写了 `nodes[1].children = boneBase + 1`（Body 只挂 Head），
 * 其余 5 个骨骼成了没有父节点的孤儿节点。glTF 允许这种写法（skin.joints
 * 仍然引用得到），但 three 的 GLTFLoader 只把**可达节点**加进 scene，
 * 结果是 skeleton.bones 有 7 个，scene 里只找到 1 个 Bone，
 * 骨骼映射命中 0 个、所有动作静默失效。
 *
 * 这不是 fixture 的瑕疵——真实美术导出也可能出现孤儿骨骼，
 * 所以运行时那边也必须同时扫 skeleton.bones（已实现）。
 */
// 层级设计：
//   PetRoot
//     ├─ PetMesh (SkinnedMesh)
//     └─ Body
//          ├─ Head
//          │    ├─ ear_L
//          │    └─ ear_R
//          ├─ Arm-R
//          ├─ arm_l
//          └─ tail_01
const headIdx = boneBase + 1;   // mixamorig:Head
const earLIdx = boneBase + 2;   // ear_L
const earRIdx = boneBase + 3;   // ear_R
nodes[headIdx].children = [earLIdx, earRIdx];
// Body 挂 head 与其余三个骨骼（ear 已在 head 下）
nodes[1].children = [headIdx, boneBase + 4, boneBase + 5, boneBase + 6];

const joints = boneNames.map((_, i) => boneBase + i);

// 每个顶点挂在最近骨骼上：底部→Body，上部→Head
const weights = [];
const jointIndices = [];
for (let i = 0; i < positions.length / 3; i += 1) {
  const y = positions[i * 3 + 1];
  const isUpper = y > HEIGHT * 0.6;
  // body 索引 0，head 索引 1
  jointIndices.push(isUpper ? 1 : 0, 0, 0, 0);
  weights.push(1, 0, 0, 0);
}

const jointIdxBuf = Buffer.alloc(jointIndices.length * 2);
jointIndices.forEach((v, i) => jointIdxBuf.writeUInt16LE(v, i * 2));
const weightBuf = Buffer.alloc(weights.length * 4);
weights.forEach((v, i) => weightBuf.writeFloatLE(v, i * 4));

const jointOffset = push(jointIdxBuf);
const weightOffset = push(weightBuf);

// 反写 bin（因为又追加了数据）
const bin2 = Buffer.concat(chunks);
const binLen = bin2.length;

/* 动画：一段 1 秒的旋转，作用于头骨 */
const times = [0, 0.5, 1.0];
const rotations = [
  [0, 0, 0, 1],
  [0, 0.2588, 0, 0.9659], // 绕 Y 转 30°
  [0, 0, 0, 1],
];
const timeBuf = Buffer.alloc(times.length * 4);
times.forEach((v, i) => timeBuf.writeFloatLE(v, i * 4));
const rotBuf = Buffer.alloc(rotations.length * 4 * 4);
rotations.forEach((q, i) => q.forEach((v, j) => rotBuf.writeFloatLE(v, (i * 4 + j) * 4)));

const animChunks = [];
let animOffset = 0;
const pushAnim = (buf) => {
  const pad = (4 - (buf.length % 4)) % 4;
  const padded = pad ? Buffer.concat([buf, Buffer.alloc(pad)]) : buf;
  const off = animOffset;
  animChunks.push(padded);
  animOffset += padded.length;
  return off;
};
const tOff = pushAnim(timeBuf);
const rOff = pushAnim(rotBuf);
const animBin = Buffer.concat(animChunks);

// 合并两个 bin
const finalBin = Buffer.concat([bin2, animBin]);
const animBaseInFinal = binLen;

const gltf = {
  asset: { version: "2.0", generator: "hackmagic-pets test fixture" },
  scene: 0,
  scenes: [{ nodes: [rootIndex] }],
  nodes,
  meshes: [
    {
      name: "PetGeometry",
      primitives: [
        {
          attributes: {
            POSITION: 0,
            NORMAL: 1,
            JOINTS_0: 3,
            WEIGHTS_0: 4,
          },
          indices: 2,
          material: 0,
        },
      ],
    },
  ],
  skins: [
    {
      inverseBindMatrices: 5,
      joints,
      skeleton: boneBase,
    },
  ],
  materials: [
    {
      name: "PetBody",
      pbrMetallicRoughness: {
        baseColorFactor: [0.36, 0.42, 0.65, 1],
        metallicFactor: 0,
        roughnessFactor: 0.8,
      },
    },
  ],
  animations: [
    {
      name: "idle",
      channels: [{ sampler: 0, target: { node: boneBase + 1, path: "rotation" } }],
      samplers: [{ input: 6, output: 7, interpolation: "LINEAR" }],
    },
  ],
  accessors: [
    // 0 POSITION
    {
      bufferView: 0,
      componentType: 5126,
      count: positions.length / 3,
      type: "VEC3",
      min: [-RADIUS, 0, -RADIUS],
      max: [RADIUS, HEIGHT, RADIUS],
    },
    // 1 NORMAL
    { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
    // 2 indices
    { bufferView: 2, componentType: 5123, count: indices.length, type: "SCALAR" },
    // 3 JOINTS_0
    { bufferView: 3, componentType: 5123, count: positions.length / 3, type: "VEC4" },
    // 4 WEIGHTS_0
    { bufferView: 4, componentType: 5126, count: positions.length / 3, type: "VEC4" },
    // 5 inverseBindMatrices（单位矩阵 × 骨骼数）
    {
      bufferView: 5,
      componentType: 5126,
      count: joints.length,
      type: "MAT4",
    },
    // 6 动画时间
    { bufferView: 6, componentType: 5126, count: times.length, type: "SCALAR", min: [0], max: [1] },
    // 7 动画旋转
    { bufferView: 7, componentType: 5126, count: rotations.length, type: "VEC4" },
  ],
  bufferViews: [
    { buffer: 0, byteOffset: posOffset, byteLength: positionsBuf.length, target: 34962 },
    { buffer: 0, byteOffset: normOffset, byteLength: normalsBuf.length, target: 34962 },
    { buffer: 0, byteOffset: idxOffset, byteLength: indicesBuf.length, target: 34963 },
    { buffer: 0, byteOffset: jointOffset, byteLength: jointIdxBuf.length, target: 34962 },
    { buffer: 0, byteOffset: weightOffset, byteLength: weightBuf.length, target: 34962 },
    // 逆绑定矩阵：位于 bin 最前面（见下方 IB_OFFSET），
    // 这里先留 0，稍后单独设置——它**不参与**后面的整体偏移修正
    {
      buffer: 0,
      byteOffset: 0,
      byteLength: joints.length * 64,
    },
    { buffer: 0, byteOffset: animBaseInFinal + tOff, byteLength: timeBuf.length },
    { buffer: 0, byteOffset: animBaseInFinal + rOff, byteLength: rotBuf.length },
  ],
  buffers: [{ byteLength: finalBin.length }],
};

/**
 * 逆绑定矩阵需要真实数据。这里插到 bin 最前面会打乱已有 offset，
 * 所以简单处理：用全零矩阵（不影响加载与骨骼名验证，只影响蒙皮形变）。
 * 本 fixture 的目的是验证管线与命名归一化，不是视觉正确性。
 */
// 逆绑定矩阵用**单位矩阵**而不是全零。
// 全零 IB 会让蒙皮结果退化到原点，导致包围盒完全失真
// （实测表现为「归一化后脚底在 -0.336、高度 1.743」）。
// 正确做法是每个骨骼一个单位矩阵。
const ibmBuf = Buffer.alloc(joints.length * 64);
for (let j = 0; j < joints.length; j += 1) {
  const base = j * 16 * 4;
  // identity: 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1
  for (const [idx, val] of [[0,1],[5,1],[10,1],[15,1]]) {
    ibmBuf.writeFloatLE(val, base + idx * 4);
  }
}
const finalBinWithIbm = Buffer.concat([ibmBuf, finalBin]);
// 修正所有 bufferView 的偏移（整体后移 ibmBuf.length）
const shift = ibmBuf.length;
// IB 本身就在 bin 的最前面（offset 0），其余 view 整体后移。
// 早期版本对所有 view 一律 += shift，把 IB 也推到了 448，
// 结果 IB 与 joint 数据区重叠，读到的是垃圾矩阵
// （表现为「归一化后脚底 -0.336、高度 1.743」）。
gltf.bufferViews.forEach((bv, i) => {
  if (i === 5) return; // IB 不动，保持 offset 0
  bv.byteOffset += shift;
});
gltf.buffers[0].byteLength = finalBinWithIbm.length;

/* ── 打包 GLB ─────────────────────────────────────────── */

const jsonStr = JSON.stringify(gltf);
const jsonBuf = Buffer.from(jsonStr, "utf8");
const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
const jsonChunk = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]); // 空格填充

const binPad = (4 - (finalBinWithIbm.length % 4)) % 4;
const binChunk = Buffer.concat([finalBinWithIbm, Buffer.alloc(binPad, 0)]);

const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); // magic "glTF"
header.writeUInt32LE(2, 4);
header.writeUInt32LE(totalLen, 8);

const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonChunk.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4); // "JSON"

const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binChunk.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4); // "BIN"

const glb = Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
writeFileSync(OUT, glb);

console.log(`生成 ${OUT}`);
console.log(`  三角面: ${indices.length / 3}`);
console.log(`  骨骼: ${boneNames.length} (${boneNames.join(", ")})`);
console.log(`  动画: 1 个 clip（idle，头骨旋转）`);
console.log(`  大小: ${(glb.length / 1024).toFixed(1)} KB`);
