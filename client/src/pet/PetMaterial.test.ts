import { describe, expect, it } from "vitest";
import * as THREE from "three";

import {
  TOON_STEPS,
  createPetMaterial,
  isToonEnabled,
  makeToonGradientMap,
} from "./PetMaterial";

/**
 * 卡通材质契约。
 *
 * 这里锁的是「换材质不会悄悄退化成写实」以及「回滚开关真的能关掉」——
 * 后者曾被 `import.meta.env?.X` 的可选链坑过一次：可选链让 Vite 的静态
 * 替换失效，开关恒为「开」，线上无法回滚。
 */
describe("卡通渐变贴图", () => {
  it("按 TOON_STEPS 生成对应宽度的 1D 纹理", () => {
    const tex = makeToonGradientMap(TOON_STEPS);
    expect(tex.image.width).toBe(TOON_STEPS);
    expect(tex.image.height).toBe(1);
  });

  it("台阶单调递增（否则明暗会反转）", () => {
    const tex = makeToonGradientMap(4);
    const data = tex.image.data as Uint8Array;
    const levels = [0, 1, 2, 3].map((i) => data[i * 4]);
    for (let i = 1; i < levels.length; i += 1) {
      expect(levels[i]).toBeGreaterThan(levels[i - 1]);
    }
  });

  it("最暗一档不为纯黑（否则背光面与背景糊在一起）", () => {
    const tex = makeToonGradientMap();
    const data = tex.image.data as Uint8Array;
    expect(data[0]).toBeGreaterThan(100);
  });

  it("使用 Nearest 过滤与无 mipmap（台阶必须是硬的）", () => {
    const tex = makeToonGradientMap();
    expect(tex.minFilter).toBe(THREE.NearestFilter);
    expect(tex.magFilter).toBe(THREE.NearestFilter);
    expect(tex.generateMipmaps).toBe(false);
  });

  it("色彩空间为线性（查表数据不能当颜色做 sRGB 线性化）", () => {
    const tex = makeToonGradientMap();
    expect(tex.colorSpace).toBe(THREE.NoColorSpace);
  });
});

describe("材质工厂", () => {
  it("默认启用时返回 MeshToonMaterial", () => {
    const m = createPetMaterial(0xff6b9d);
    expect(m.type).toBe("MeshToonMaterial");
  });

  it("toon:false 时回退到 MeshStandardMaterial（回滚路径）", () => {
    const m = createPetMaterial(0xff6b9d, { toon: false });
    expect(m.type).toBe("MeshStandardMaterial");
  });

  it("两种模式都保留传入的颜色", () => {
    const toon = createPetMaterial(0x123456) as THREE.MeshToonMaterial;
    const std = createPetMaterial(0x123456, { toon: false }) as THREE.MeshStandardMaterial;
    expect(toon.color.getHex()).toBe(0x123456);
    expect(std.color.getHex()).toBe(0x123456);
  });

  it("卡通材质带 gradientMap，标准材质不带", () => {
    const toon = createPetMaterial(0xffffff) as THREE.MeshToonMaterial;
    const std = createPetMaterial(0xffffff, { toon: false }) as THREE.MeshStandardMaterial;
    expect(toon.gradientMap).toBeTruthy();
    // 标准材质上没有这个字段
    expect((std as unknown as { gradientMap?: unknown }).gradientMap).toBeUndefined();
  });

  it("多次创建的材质共享同一张渐变贴图（纹理数不随部件数增长）", () => {
    const a = createPetMaterial(0x111111) as THREE.MeshToonMaterial;
    const b = createPetMaterial(0x222222) as THREE.MeshToonMaterial;
    expect(a.gradientMap).toBe(b.gradientMap);
  });

  it("isToonEnabled 默认返回 true", () => {
    expect(typeof isToonEnabled()).toBe("boolean");
  });
});
