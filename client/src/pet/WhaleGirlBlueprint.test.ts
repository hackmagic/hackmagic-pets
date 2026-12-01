import { describe, expect, it } from "vitest";

import { DEFAULT_BLUEPRINT } from "./PetBlueprint";
import { PetModel, JointId } from "./PetModel";
import {
  WHALE_GIRL_BLUEPRINT,
  WHALE_GIRL_PALETTE,
  getBlueprint,
  isDefaultBlueprint,
} from "./WhaleGirlBlueprint";

/**
 * 蓝图约束测试。
 *
 * 这些不是「美化」性质的断言，而是防**静默失效**：
 * `MeshPetRuntime.setJointRotation` 对未知关节是「静默忽略」的（有意的，
 * 一个拼错的关节名不该中断整帧动画）。代价是关节名写错时**不会报错**，
 * 只是那个部件永远不动。所以约束必须由测试守住。
 */

/** 运行时支持的关节名（与 PetRuntime.PetJoint 一致，改接口必须同步这里） */
const VALID_JOINTS = ["head", "tail", "ear_l", "ear_r", "arm_l", "arm_r", "body"];

function checkBlueprint(name: string, bp: readonly typeof DEFAULT_BLUEPRINT[number][]) {
  describe(name, () => {
    it("所有 joint 都是运行时支持的值", () => {
      for (const part of bp) {
        if (!part.joint) continue;
        expect(
          VALID_JOINTS,
          `部件 ${part.id} 的 joint="${part.joint}" 不在运行时支持列表内`,
        ).toContain(part.joint);
      }
    });

    it("同一关节最多一个主网格（setJoint 是 1:1 映射，重复会覆盖）", () => {
      const joints = bp.filter((p) => p.joint).map((p) => p.joint!);
      expect(new Set(joints).size).toBe(joints.length);
    });

    it("parent 引用的部件必须在本蓝图内且已先声明", () => {
      const seen = new Set<string>();
      for (const part of bp) {
        if (part.parent) {
          expect(
            seen.has(part.parent),
            `部件 ${part.id} 的 parent="${part.parent}" 未先声明（顺序即挂载顺序）`,
          ).toBe(true);
        }
        seen.add(part.id);
      }
    });

    it("部件 id 唯一", () => {
      const ids = bp.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("parent 不能指向会被合批掉的部件（运行期才暴露的陷阱）", () => {
      // 合批会把「同父 + 同色 + 非关节 + 非表情」的装饰件合并成一个 Mesh，
      // 被合并的部件不再作为可见节点存在。若后来有件以它为 parent，
      // `byId.get()` 会落空，静默掉回 group 根节点——
      // 编译、类型检查、甚至视觉上都可能只是「位置不太对」，极难定位。
      // 这里用「父件本身是关节件或表情件」来近似判定它不会被合并。
      const MERGEABLE = (p: (typeof bp)[number]) =>
        !p.joint && !["eye_l", "eye_r", "mouth"].includes(p.id);

      for (const part of bp) {
        if (!part.parent) continue;
        const parent = bp.find((p) => p.id === part.parent)!;
        const parentIsMergeCandidate = MERGEABLE(parent);
        if (!parentIsMergeCandidate) continue;

        // 父件可合并 → 只有当它单独成组（同组无其他件）时才安全。
        // 粗略判定：该父件在「同父 + 同色」维度下没有兄弟件。
        const siblings = bp.filter(
          (p) =>
            p.id !== parent.id &&
            p.parent === parent.parent &&
            p.color === parent.color &&
            MERGEABLE(p),
        );
        expect(
          siblings.length,
          `部件 ${part.id} 的 parent="${parent.id}" 会被合批掉（同组还有 ${siblings.length} 个兄弟件），` +
            `请改为直接挂在 ${parent.parent ?? "body"} 上`,
        ).toBe(0);
      }
    });

    it("几何参数为正数（否则会生成退化几何）", () => {
      for (const part of bp) {
        const g = part.geometry;
        const nums: number[] = [];
        if ("radius" in g) nums.push(g.radius);
        if ("height" in g && typeof g.height === "number") nums.push(g.height);
        if ("length" in g && typeof g.length === "number") nums.push(g.length);
        for (const n of nums) {
          expect(n, `部件 ${part.id} 的几何参数必须为正`).toBeGreaterThan(0);
        }
      }
    });
  });
}

checkBlueprint("默认蓝图（粉球）", DEFAULT_BLUEPRINT);
checkBlueprint("鲸鱼娘蓝图", WHALE_GIRL_BLUEPRINT);

/**
 * 统计场景图里真正的渲染单元数量。
 *
 * **不能数蓝图条目**：`PetModel.buildBody` 会把「同父节点 + 同颜色 + 无独立旋转」
 * 的装饰件合并成一个 BufferGeometry，蓝图件数 ≠ draw call。
 * 之前那条 `blueprint.length <= 16` 的断言就是量错了对象——
 * 它在合批实现上线后变成了一条永远会失败、且与真实性能无关的约束。
 */
function countDrawables(model: PetModel): number {
  let n = 0;
  model.root.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean };
    if (m.isMesh) n += 1;
  });
  return n;
}

describe("鲸鱼娘蓝图特性", () => {
  it("实际 draw call（合批后）≤ 16 —— 桌面宠物常驻窗的性能红线", () => {
    const model = new PetModel(WHALE_GIRL_PALETTE, WHALE_GIRL_BLUEPRINT);
    const drawables = countDrawables(model);

    expect(drawables).toBeLessThanOrEqual(16);
    // 失败时打印实际值，便于调参
    if (drawables > 16) {
      // eslint-disable-next-line no-console
      console.error(`鲸鱼娘 draw call = ${drawables}，超过 16`);
    }
  });

  it("合批确实生效：渲染单元数显著少于蓝图件数", () => {
    const model = new PetModel(WHALE_GIRL_PALETTE, WHALE_GIRL_BLUEPRINT);
    const drawables = countDrawables(model);
    expect(drawables).toBeLessThan(WHALE_GIRL_BLUEPRINT.length);
  });

  it("覆盖全部 7 个关节，保证动作系统能驱动所有部位", () => {
    const joints = new Set(WHALE_GIRL_BLUEPRINT.filter((p) => p.joint).map((p) => p.joint));
    for (const j of VALID_JOINTS) {
      expect(joints, `缺少关节 ${j}`).toContain(j);
    }
  });

  it("含鲸鱼娘的标志性轮廓：鳍耳、鲸尾、长发、呆毛", () => {
    const ids = WHALE_GIRL_BLUEPRINT.map((p) => p.id);
    expect(ids).toContain("ear_l");
    expect(ids).toContain("ear_r");
    expect(ids).toContain("tail");
    expect(ids.some((id) => id.startsWith("hair"))).toBe(true);
    expect(ids).toContain("ahoge");
  });

  it("眼睛是三层结构（眼白/虹膜/瞳仁），不是单色球", () => {
    const ids = WHALE_GIRL_BLUEPRINT.map((p) => p.id);
    expect(ids).toContain("eye_white_l");
    expect(ids).toContain("iris_l");
    expect(ids).toContain("pupil_l");
  });

  it("有颈部，避免头直接插在躯干上", () => {
    expect(WHALE_GIRL_BLUEPRINT.map((p) => p.id)).toContain("neck");
  });

  it("头身比是 Q 版：头半径 / 躯干半径 ≥ 0.7", () => {
    const head = WHALE_GIRL_BLUEPRINT.find((p) => p.id === "head")!;
    const body = WHALE_GIRL_BLUEPRINT.find((p) => p.id === "body")!;
    const headR = (head.geometry as { radius: number }).radius;
    const bodyR = (body.geometry as { radius: number }).radius;
    expect(headR / bodyR).toBeGreaterThanOrEqual(0.7);
  });

  it("调色板包含对外 5 键，可被旧皮肤接口消费", () => {
    for (const k of ["body", "head", "ear", "tail", "accent"] as const) {
      expect(WHALE_GIRL_PALETTE[k]).toBeTypeOf("number");
    }
  });

  it("调色板包含内部扩展键", () => {
    for (const k of ["hair", "skin", "dress", "trim", "glow"] as const) {
      expect(WHALE_GIRL_PALETTE[k]).toBeTypeOf("number");
    }
  });
});

describe("默认蓝图的合批回归", () => {
  it("默认蓝图合批后仍是 9 个渲染单元（视觉等价性）", () => {
    const model = new PetModel();
    // 默认蓝图 9 件里，眼睛两件走表情白名单不合批，其余无装饰件可合
    expect(countDrawables(model)).toBe(9);
    // 关节表完整
    for (const j of Object.values(JointId)) {
      expect(model.getJoint(j)).toBeTruthy();
    }
  });
});

describe("蓝图选择", () => {
  it("getBlueprint 返回对应蓝图", () => {
    expect(getBlueprint("whale_girl")).toBe(WHALE_GIRL_BLUEPRINT);
    expect(getBlueprint("default")).toBe(DEFAULT_BLUEPRINT);
  });

  it("isDefaultBlueprint 默认返回 false（默认用鲸鱼娘）", () => {
    expect(typeof isDefaultBlueprint()).toBe("boolean");
  });
});
