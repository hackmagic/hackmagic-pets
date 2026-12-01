import { describe, expect, it } from "vitest";
import * as THREE from "three";

import {
  DEFAULT_GLTF_LIMITS,
  normalizeGltf,
  validateGltf,
} from "./gltfValidation";

/**
 * glTF 资产校验与归一化。
 *
 * 用程序化构造的 THREE 对象代替真实 glb：校验逻辑本身只依赖场景图结构，
 * 用真实文件反而让测试依赖二进制 fixture（难维护、失败原因不直观）。
 * 真实加载链路由 `scripts/verify-gltf-runtime.mjs` 在浏览器里验证。
 */

/** 造一个普通网格 */
function makeMesh(vertices: number[][], material?: THREE.Material): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(vertices.length * 3);
  vertices.forEach((v, i) => {
    pos[i * 3] = v[0];
    pos[i * 3 + 1] = v[1];
    pos[i * 3 + 2] = v[2];
  });
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  return new THREE.Mesh(geo, material ?? new THREE.MeshBasicMaterial());
}

/** 造一个带包围盒的盒子（2 单位高，脚底在 0） */
function makeBox(height = 2): THREE.Mesh {
  const m = makeMesh([
    [-1, 0, -1],
    [1, 0, -1],
    [1, height, -1],
    [-1, height, -1],
    [-1, 0, 1],
    [1, 0, 1],
    [1, height, 1],
    [-1, height, 1],
  ]);
  return m;
}

describe("validateGltf", () => {
  it("合规模型通过", () => {
    const scene = new THREE.Group();
    scene.add(makeBox());
    const r = validateGltf(scene, []);
    expect(r.ok).toBe(true);
    expect(r.violations).toEqual([]);
  });

  it("统计三角面 / 材质 / 骨骼", () => {
    const scene = new THREE.Group();
    const mesh = makeBox();
    scene.add(mesh);
    const bone = new THREE.Bone();
    bone.name = "head";
    scene.add(bone);

    const r = validateGltf(scene, []);
    // 8 个顶点无索引 → 8/3 取整 = 2 个三角面
    expect(r.stats.triangles).toBe(2);
    expect(r.stats.materials).toBe(1);
    expect(r.stats.bones).toBe(1);
  });

  it("超过三角面上限被拒", () => {
    const scene = new THREE.Group();
    // 造一个顶点很多的网格（无索引 → count/3 个面）
    const verts: number[][] = [];
    for (let i = 0; i < 300; i += 1) verts.push([i, i, i]);
    scene.add(makeMesh(verts));

    const r = validateGltf(scene, [], { ...DEFAULT_GLTF_LIMITS, triangles: 10 });
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.includes("三角面"))).toBe(true);
  });

  it("超过材质上限被拒", () => {
    const scene = new THREE.Group();
    for (let i = 0; i < 6; i += 1) scene.add(makeBox());
    // 每件独立材质
    scene.children.forEach((c, i) => {
      (c as THREE.Mesh).material = new THREE.MeshBasicMaterial({ color: i });
    });

    const r = validateGltf(scene, [], { ...DEFAULT_GLTF_LIMITS, materials: 4 });
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.includes("材质数"))).toBe(true);
  });

  it("骨骼去重：同一骨架被多个 skinnedMesh 共享时不重复计数", () => {
    const scene = new THREE.Group();
    const bone = new THREE.Bone();
    bone.name = "head";

    // 两个 skinnedMesh 共享同一个 skeleton
    const skeleton = new THREE.Skeleton([bone]);
    for (let i = 0; i < 2; i += 1) {
      const sm = new THREE.SkinnedMesh(makeBox().geometry, new THREE.MeshBasicMaterial());
      sm.bind(skeleton);
      scene.add(sm);
    }
    scene.add(bone);

    const r = validateGltf(scene, []);
    // 早期实现逐 mesh 累加，会把 1 个骨骼报成 2 个
    expect(r.stats.bones).toBe(1);
  });

  it("高度为 0 的退化模型被拒（否则归一化会除零）", () => {
    const scene = new THREE.Group();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
    scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()));

    const r = validateGltf(scene, []);
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.includes("高度"))).toBe(true);
  });

  it("空场景不抛错，但被判定为不可用", () => {
    const r = validateGltf(new THREE.Group(), []);
    expect(r.ok).toBe(false);
    expect(r.stats.triangles).toBe(0);
  });

  it("clip 数超限被拒", () => {
    const scene = new THREE.Group();
    scene.add(makeBox());
    const clips = Array.from({ length: 5 }, (_, i) => new THREE.AnimationClip(`c${i}`, 1, []));
    const r = validateGltf(scene, clips, { ...DEFAULT_GLTF_LIMITS, clips: 2 });
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.includes("clip"))).toBe(true);
  });
});

describe("normalizeGltf", () => {
  it("缩放到目标身高", () => {
    const scene = new THREE.Group();
    scene.add(makeBox(2)); // 原始高 2

    normalizeGltf(scene, 1.55);
    const after = new THREE.Box3().setFromObject(scene);
    expect(after.max.y - after.min.y).toBeCloseTo(1.55, 3);
  });

  it("脚底贴到 y=0", () => {
    const scene = new THREE.Group();
    const box = makeBox(2);
    box.position.y = 5; // 悬空
    scene.add(box);

    normalizeGltf(scene, 1.55);
    const after = new THREE.Box3().setFromObject(scene);
    expect(after.min.y).toBeCloseTo(0, 3);
  });

  it("水平居中到原点", () => {
    const scene = new THREE.Group();
    const box = makeBox(2);
    box.position.x = 10;
    scene.add(box);

    normalizeGltf(scene, 1.55);
    const after = new THREE.Box3().setFromObject(scene);
    expect((after.min.x + after.max.x) / 2).toBeCloseTo(0, 3);
  });

  it("先归零自身变换再测量（避免导出器的 0.01 缩放被叠加两次）", () => {
    const scene = new THREE.Group();
    scene.add(makeBox(2));
    scene.scale.setScalar(0.01); // 模拟 Maya 单位换算

    normalizeGltf(scene, 1.55);
    // 无论初始缩放是多少，结果高度都应是 1.55
    const after = new THREE.Box3().setFromObject(scene);
    expect(after.max.y - after.min.y).toBeCloseTo(1.55, 2);
  });

  it("高度为 0 时抛错而不是静默产生 NaN", () => {
    const scene = new THREE.Group();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0]), 3));
    scene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()));

    expect(() => normalizeGltf(scene, 1.55)).toThrow(/高度为 0/);
  });
});
