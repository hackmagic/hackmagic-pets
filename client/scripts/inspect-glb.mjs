/**
 * 检查 glb 是否满足宠物运行时的要求。
 *
 * 检查项直接对齐 `gltfValidation.ts` 的阈值与 `jointMapping.ts` 的命名规则，
 * 这样「能不能用」的判断和运行时的判定标准一致，不会出现「脚本说能用、
 * 加载后被拒」的分裂。
 *
 * 用法：node scripts/inspect-glb.mjs <file.glb>
 */

import { readFileSync, statSync } from "node:fs";

const path = process.argv[2];
const buf = readFileSync(path);
const sizeMB = (statSync(path).size / 1048576).toFixed(2);

// GLB 头
if (buf.readUInt32LE(0) !== 0x46546c67) {
  console.error("不是 GLB（magic 不符）");
  process.exit(1);
}
const version = buf.readUInt32LE(4);
const totalLen = buf.readUInt32LE(8);

// 第一个 chunk 必须是 JSON
const jsonLen = buf.readUInt32LE(12);
const jsonType = buf.readUInt32LE(16);
if (jsonType !== 0x4e4f534a) {
  console.error("首个 chunk 不是 JSON");
  process.exit(1);
}
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));

// BIN chunk（可能在 JSON 之后）
let binLen = 0;
const binHeaderPos = 20 + jsonLen;
if (binHeaderPos + 8 <= buf.length) {
  binLen = buf.readUInt32LE(binHeaderPos);
}

console.log(`文件：${path}`);
console.log(`GLB v${version}，${sizeMB} MB`);
console.log(`JSON chunk: ${(jsonLen / 1024).toFixed(1)} KB，BIN chunk: ${(binLen / 1024 / 1024).toFixed(2)} MB`);
console.log(`generator: ${gltf.asset?.generator ?? "(未标注)"}`);
console.log(`版本要求: ${gltf.asset?.version ?? "?"}\n`);

/* ── 节点与骨骼 ─────────────────────────────────────── */

const nodes = gltf.nodes ?? [];
const skins = gltf.skins ?? [];

// 骨骼集合 = 所有 skin.joints 引用的节点
const jointIndices = new Set();
for (const s of skins) {
  for (const j of s.joints ?? []) jointIndices.add(j);
}

const boneNames = [...jointIndices].map((i) => nodes[i]?.name ?? `(node ${i})`);

// 场景可达节点（glTF 的骨骼必须在场景树里才可见）
const reachable = new Set();
const walk = (idx) => {
  if (reachable.has(idx)) return;
  reachable.add(idx);
  for (const c of nodes[idx]?.children ?? []) walk(c);
};
for (const si of gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []) walk(si);

const orphanJoints = [...jointIndices].filter((i) => !reachable.has(i));

/* ── 统计 ───────────────────────────────────────────── */

let totalTris = 0;
let skinnedMeshCount = 0;
let meshCount = 0;
for (const m of gltf.meshes ?? []) {
  for (const p of m.primitives ?? []) {
    meshCount += 1;
    const acc = gltf.accessors?.[p.indices];
    if (acc) totalTris += Math.floor(acc.count / 3);
    if (p.attributes?.JOINTS_0 !== undefined) skinnedMeshCount += 1;
  }
}

const materials = gltf.materials ?? [];
const textures = gltf.textures ?? [];
const images = gltf.images ?? [];
const anims = gltf.animations ?? [];

/* ── 对齐运行时阈值的判定 ───────────────────────────── */

const LIMITS = { triangles: 30000, bones: 64, materials: 4, textures: 8, textureSize: 2048, clips: 32 };

// 贴图尺寸：从 accessor/bufferView 读不出来，看 images 的自定义字段或按文件大小估
const imageInfo = images.map((im) => {
  const src = im.name ?? im.mimeType ?? "?";
  const bvIdx = im.bufferView;
  const bv = bvIdx !== undefined ? gltf.bufferViews?.[bvIdx] : null;
  return { src, bytes: bv?.byteLength ?? 0 };
});

console.log("=== 结构统计 ===");
const rows = [
  ["节点数", nodes.length],
  ["蒙皮网格", skinnedMeshCount],
  ["全部 primitive", meshCount],
  ["三角面", totalTris],
  ["骨骼（skin.joints 去重）", jointIndices.size],
  ["材质", materials.length],
  ["贴图", textures.length],
  ["图片", images.length],
  ["动画 clip", anims.length],
];
for (const [k, v] of rows) {
  const raw = {
    "三角面": v <= LIMITS.triangles,
    "骨骼（skin.joints 去重）": v <= LIMITS.bones,
    "材质": v <= LIMITS.materials,
    "贴图": v <= LIMITS.textures,
    "动画 clip": v <= LIMITS.clips,
  }[k];
  const mark = raw === undefined ? "" : raw ? "  ✓" : `  ✗ 超限(${v})`;
  console.log(`${k.padEnd(24)} ${String(v).padStart(6)}${mark}`);
}

console.log("\n=== 骨骼名 ===");
if (!boneNames.length) {
  console.log("  ✗ 没有骨骼（skin.joints 为空）→ 静态网格，无法被动作系统驱动");
} else {
  boneNames.forEach((n) => console.log(`  - ${n}`));
  if (orphanJoints.length) {
    console.log(`  ⚠ ${orphanJoints.length} 个骨骼不在场景树里（GLTFLoader 可能不收）`);
  }
}

console.log("\n=== 动画 ===");
if (!anims.length) {
  console.log("  ✗ 无动画 clip");
} else {
  for (const a of anims) {
    const dur = Math.max(
      ...(a.samplers ?? []).map((s) => {
        const acc = gltf.accessors?.[s.input];
        return acc?.max?.[0] ?? 0;
      }),
      0,
    );
    const targets = new Set(
      (a.channels ?? []).map((c) => nodes[c.target?.node]?.name ?? `#${c.target?.node}`),
    );
    console.log(`  - "${a.name}" 时长 ${dur.toFixed(2)}s，通道 ${a.channels?.length ?? 0}，涉及 ${targets.size} 个节点`);
    console.log(`    目标: ${[...targets].slice(0, 8).join(", ")}${targets.size > 8 ? " …" : ""}`);
  }
}

console.log("\n=== 材质 / 贴图 ===");
materials.forEach((m, i) => {
  const pbr = m.pbrMetallicRoughness ?? {};
  const bcf = pbr.baseColorFactor;
  const hasTex = pbr.baseColorTexture !== undefined;
  console.log(`  [${i}] ${m.name ?? "(未命名)"}${hasTex ? " [有 baseColor 贴图]" : ""}`);
  if (bcf) console.log(`      baseColorFactor: ${bcf.map((v) => v.toFixed(2)).join(", ")}`);
  if (m.normalTexture) console.log(`      有法线贴图`);
});
imageInfo.forEach((im, i) => {
  console.log(`  image[${i}] ${im.src} ${(im.bytes / 1024).toFixed(0)} KB`);
});

/* ── 最终判定 ───────────────────────────────────────── */

console.log("\n=== 能否用于当前宠物管线 ===");
const blockers = [];
const warnings = [];

if (!jointIndices.size) blockers.push("无骨骼（只能是静态摆件，无法转头/摆尾/呼吸）");
else {
  // 关节名归一化预演（与 jointMapping.ts 同规则）
  const SUPPORTED = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"];
  const norm = (raw) => {
    let s = raw.trim().toLowerCase();
    for (const p of ["mixamorig:", "mixamorig", "armature|", "armature_", "bip01_", "bip01"]) {
      if (s.startsWith(p)) { s = s.slice(p.length); break; }
    }
    s = s.replace(/[\s.\-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    const alias = {
      head: "head", skull: "head", body: "body", root: "body", hips: "body",
      pelvis: "body", torso: "body", chest: "body", spine: "body", tail: "tail",
      ear_l: "ear_l", earl: "ear_l", left_ear: "ear_l", ear_left: "ear_l", leftear: "ear_l",
      ear_r: "ear_r", earr: "ear_r", right_ear: "ear_r", ear_right: "ear_r", rightear: "ear_r",
      arm_l: "arm_l", arml: "arm_l", left_arm: "arm_l", arm_left: "arm_l", leftarm: "arm_l",
      arm_r: "arm_r", armr: "arm_r", right_arm: "arm_r", arm_right: "arm_r", rightarm: "arm_r",
    };
    if (s in alias) return alias[s];
    const stripped = s.replace(/[_.]?\d+$/, "");
    return stripped in alias ? alias[stripped] : null;
  };
  const mapped = new Set();
  for (const n of boneNames) {
    const j = norm(n);
    if (j) mapped.add(j);
  }
  const missing = SUPPORTED.filter((j) => !mapped.has(j));
  if (missing.length) warnings.push(`缺关节：${missing.join(", ")}（这些部位不会动）`);
  else console.log("  ✓ 7 个关节全部命中");
}
if (totalTris > LIMITS.triangles) warnings.push(`三角面 ${totalTris} 超过 ${LIMITS.triangles}，会被校验拒绝`);
if (materials.length > LIMITS.materials) warnings.push(`材质 ${materials.length} 超过 ${LIMITS.materials}`);
if (!anims.length) warnings.push("无动画 clip（idle 等动作需自行绑定）");

if (blockers.length) {
  console.log("  ✗ 硬性阻塞：");
  blockers.forEach((b) => console.log(`    - ${b}`));
}
if (warnings.length) {
  console.log("  ⚠ 警告：");
  warnings.forEach((w) => console.log(`    - ${w}`));
}
if (!blockers.length && !warnings.length) {
  console.log("  ✓ 完全符合，可直接接入");
}
