/**
 * Q 版鲸鱼娘蓝图。
 *
 * ## 设计取舍（为什么是「体块」而不是「立绘还原」）
 *
 * 桌面宠物窗只有 **300×380**，角色在画面里实际约 200px 高。在这个尺寸下：
 *
 * - 原验收记录描述的那套（裙摆花边 ×22、发箍 9 颗花边球、4 个金色十字星）
 *   每个装饰件在屏幕上不到 2px，做出来是噪点不是细节；
 * - 每个部件一个 Mesh = 一个 draw call，300 个装饰件会直接吃掉
 *   PR-0/PR-1 费力优化回来的性能预算。
 *
 * 所以这里把视觉信息量交给**体块比例 + 明暗对比 + 少而准的标志性轮廓**：
 *
 * - Q 版的核心是**头身比**，不是细节。头放大到接近躯干，立刻有二次元感；
 * - 鲸鱼娘的辨识度靠三个轮廓：**鲸鳍耳、鲸尾、长发**，而不是蕾丝；
 * - 装饰用**合并进已有 Mesh 的颜色区分**表达（如裙摆下沿用 trim 色的一圈），
 *   而不是独立几何件。
 *
 * ## 关节约束
 *
 * 只用 `PetJoint` 的 7 个取值。`PetBehavior` / `ActionSystem` / `packAdapter` /
 * `online_3d.py` 的 `JOINTS` 都依赖这 7 个值，新增关节要同步 4 处，
 * 本期不做。装饰件挂在已有部件的 `parent` 下，继承其变换。
 *
 * ## 数量预算
 *
 * 目标 draw call ≤ 16（当前默认蓝图是 9）。
 */

import { DEFAULT_BLUEPRINT, type PartBlueprint } from "./PetBlueprint";

/**
 * 鲸鱼娘配色（0xRRGGBB）。
 *
 * 取自社区角色描述的近似值：深海蓝发根 → 浅青发尾、钴蓝鳍耳、
 * 深蓝×白女仆装、白围裙、金色点缀。
 */
export const WHALE_GIRL_PALETTE = {
  // 对外 5 键
  body: 0x1b3a6b,
  head: 0x14294d,
  ear: 0x2563eb,
  tail: 0x1e40af,
  accent: 0x0b1220,
  // 内部扩展键
  hair: 0x1e3a6e,
  skin: 0xfff2f0,
  dress: 0x1b3a6b,
  trim: 0xf5f7ff,
  glow: 0xffd166,
} as const;

/** 发尾浅青（渐变感的第二段，用独立部件表达而非贴图） */
const HAIR_TIP = 0x8fd3e8;

/**
 * 鲸鱼娘的面部参数。
 *
 * **所有面部部件的位置都从这里推导，不再手写魔数。**
 *
 * 之前踩过的坑：给 head 加了 `scale: [1, 1.02, 0.94]`，头的前表面从
 * `z = 0.30` 缩到 `z = 0.282`，而眼睛的 z 还按 0.30 写死在 0.245~0.275，
 * 结果整张脸的眼睛全部陷进头里、一个都看不见。这类「改 A 忘了 B」的
 * 参数耦合，靠肉眼看图很难立刻归因（表现是「眼睛消失了」，而不是
 * 「坐标错了」）。
 *
 * 所以把几何关系显式化：脸半径、前表面 z、眼位都由常量推导。
 */
const HEAD = {
  /** 球半径 */
  radius: 0.3,
  /** 头的中心高度 */
  centerY: 1.0,
  /** Z 轴压扁比（扁一点更像动画角色，但也因此改变前表面位置） */
  zScale: 0.94,
} as const;

/** 头的前表面 z（面部件必须大于这个值才不会陷进去） */
const FACE_Z = HEAD.radius * HEAD.zScale;

/** 眼距（左右眼各偏离中线多少） */
const EYE_X = 0.115;
/** 眼睛高度 */
const EYE_Y = 1.015;

export const WHALE_GIRL_BLUEPRINT: readonly PartBlueprint[] = [
  // ── 躯干 ─────────────────────────────────────────────
  // 用 capsule 而不是 sphere：球形身体是「宠物球」，胶囊才有肩腰分化的暗示。
  // 上半稍窄、下半外扩，读起来才像穿了连衣裙的身体而不是一坨。
  {
    id: "body",
    joint: "body",
    geometry: { type: "capsule", radius: 0.3, length: 0.16, capSegments: 8, radialSegments: 24 },
    color: "dress",
    position: [0, 0.5, 0],
    scale: [1, 1.05, 0.88],
  },
  // 裙子下摆：外扩的短锥，给身体一个「A 字裙」的轮廓
  {
    id: "skirt",
    parent: "body",
    geometry: { type: "cylinder", radiusTop: 0.3, radiusBottom: 0.4, height: 0.2, radialSegments: 24 },
    color: "dress",
    position: [0, -0.3, 0],
    scale: [1, 1, 0.9],
  },
  // 围裙：躯干正面的白色块
  {
    id: "apron",
    parent: "body",
    geometry: { type: "sphere", radius: 0.24, widthSegments: 20, heightSegments: 20 },
    color: "trim",
    position: [0, -0.05, 0.16],
    scale: [1, 1.25, 0.55],
  },

  // ── 头 ───────────────────────────────────────────────
  // 尺寸与 Z 压扁从 HEAD 常量取，面部部件据此推导 z 位置
  {
    id: "head",
    joint: "head",
    geometry: { type: "sphere", radius: HEAD.radius, widthSegments: 28, heightSegments: 24 },
    color: "skin",
    position: [0, HEAD.centerY, 0],
    scale: [1, 1.02, HEAD.zScale],
  },
  // 颈部：一小段圆柱，把头和身体分开——没有脖子是「头直接插在球上」的来源
  {
    id: "neck",
    parent: "head",
    geometry: { type: "cylinder", radiusTop: 0.1, radiusBottom: 0.12, height: 0.1, radialSegments: 16 },
    color: "skin",
    position: [0, -0.26, 0.02],
  },


  // ── 长发 ─────────────────────────────────────────────
  // 后发主体：中心后移 + Z 轴压扁。球的后半球贴在脑后，
  // 前半球缩进头内部被脸挡住——否则整球包头会变成「兜帽」。
  {
    id: "hair_back",
    parent: "head",
    geometry: { type: "sphere", radius: 0.315, widthSegments: 24, heightSegments: 20 },
    color: "hair",
    position: [0, 0.02, -0.1],
    scale: [1.06, 1.14, 0.8],
  },
  // 刘海：**扁片**而不是球。
  // 之前用球做刘海，三个球叠在额头上变成「三个丸子」，反而更丑。
  // 头发在正面应该读作「贴在额头的一片」，所以用压得很薄的球体，
  // 只露出一条下缘——下缘的弧度才是发际线。
  {
    id: "bang",
    parent: "head",
    geometry: { type: "sphere", radius: 0.3, widthSegments: 24, heightSegments: 16 },
    color: "hair",
    // 贴在额头最前方，Y 略高于眼、Z 略微越过脸面
    position: [0, 0.115, FACE_Z * 0.28],
    scale: [1.02, 0.72, 0.72],
  },
  // 侧发：垂在脸两侧的长条，把脸「框」起来，是二次元长发的关键轮廓
  {
    id: "sidehair_l",
    parent: "head",
    geometry: { type: "capsule", radius: 0.055, length: 0.3, capSegments: 6, radialSegments: 12 },
    color: "hair",
    position: [-0.25, -0.12, 0.1],
    rotation: [0.1, 0, 0.06],
    scale: [1, 1, 0.75],
  },
  {
    id: "sidehair_r",
    parent: "head",
    geometry: { type: "capsule", radius: 0.055, length: 0.3, capSegments: 6, radialSegments: 12 },
    color: "hair",
    position: [0.25, -0.12, 0.1],
    rotation: [0.1, 0, -0.06],
    scale: [1, 1, 0.75],
  },
  // 发尾：浅青一段，从肩后垂下，做出「深蓝 → 浅青」的渐变收束
  {
    id: "hair_tip",
    parent: "head",
    geometry: { type: "sphere", radius: 0.27, widthSegments: 20, heightSegments: 16 },
    // 发尾浅青：这是形象的一部分，不随皮肤换色，所以写死而非走调色板
    colorHex: 0x8fd3e8,
    position: [0, -0.34, -0.12],
    scale: [0.82, 0.5, 0.6],
  },
  // 呆毛：头顶前缘向上前弯的一根
  {
    id: "ahoge",
    parent: "head",
    geometry: { type: "cone", radius: 0.032, height: 0.26, radialSegments: 8 },
    color: "hair",
    // 头顶偏前：y 必须够高（> 头半径 0.3）才能露出头发球
    position: [0.0, 0.42, 0.05],
    rotation: [0.62, 0, 0.08],
  },

  // ── 鲸鳍耳 ───────────────────────────────────────────
  // 扁平的锥体向两侧外张：鲸鳍的形状靠 scale 压扁来表达，不用复杂几何
  {
    id: "ear_l",
    joint: "ear_l",
    geometry: { type: "cone", radius: 0.11, height: 0.26, radialSegments: 10 },
    color: "ear",
    position: [-0.31, 1.11, 0.03],
    rotation: [0.15, 0, 1.0],
    scale: [1.15, 1, 0.5],
  },
  {
    id: "ear_r",
    joint: "ear_r",
    geometry: { type: "cone", radius: 0.11, height: 0.26, radialSegments: 10 },
    color: "ear",
    position: [0.31, 1.11, 0.03],
    rotation: [0.15, 0, -1.0],
    scale: [1.15, 1, 0.5],
  },

  // ── 眼睛 ─────────────────────────────────────────────
  // 二次元的脸，一半信息量在眼睛。**纯色球是最糟的做法**——两个黑洞会让
  // 任何角色看起来像骷髅。
  //
  // 三层同心球：眼白 → 虹膜（蓝）→ 瞳仁（深色），层层往前推。
  // **z 必须严格递减地推出去**（眼白 < 虹膜 < 瞳仁），且最外层要大于
  // `FACE_Z`，否则会被头整个挡住——这个坑已经踩过一次，见 HEAD 的注释。
  //
  // 三层颜色不同 → 分成三个合并组，共 3 次 draw call。
  {
    id: "eye_white_l",
    parent: "head",
    geometry: { type: "sphere", radius: 0.088, widthSegments: 16, heightSegments: 16 },
    color: "trim",
    position: [-EYE_X, EYE_Y, FACE_Z * 0.92],
    scale: [1, 1.18, 0.55],
  },
  {
    id: "eye_white_r",
    parent: "head",
    geometry: { type: "sphere", radius: 0.088, widthSegments: 16, heightSegments: 16 },
    color: "trim",
    position: [EYE_X, EYE_Y, FACE_Z * 0.92],
    scale: [1, 1.18, 0.55],
  },
  // 虹膜（蓝）
  {
    id: "iris_l",
    parent: "head",
    geometry: { type: "sphere", radius: 0.062, widthSegments: 16, heightSegments: 16 },
    color: "ear",
    position: [-EYE_X, EYE_Y - 0.015, FACE_Z * 1.0],
    scale: [1, 1.15, 0.5],
  },
  {
    id: "iris_r",
    parent: "head",
    geometry: { type: "sphere", radius: 0.062, widthSegments: 16, heightSegments: 16 },
    color: "ear",
    position: [EYE_X, EYE_Y - 0.015, FACE_Z * 1.0],
    scale: [1, 1.15, 0.5],
  },
  // 瞳仁（深色，再往前推一点，做出「看向前方」的感觉）
  {
    id: "pupil_l",
    parent: "head",
    geometry: { type: "sphere", radius: 0.034, widthSegments: 14, heightSegments: 14 },
    color: "accent",
    position: [-EYE_X, EYE_Y - 0.008, FACE_Z * 1.06],
    scale: [1, 1.1, 0.45],
  },
  {
    id: "pupil_r",
    parent: "head",
    geometry: { type: "sphere", radius: 0.034, widthSegments: 14, heightSegments: 14 },
    color: "accent",
    position: [EYE_X, EYE_Y - 0.008, FACE_Z * 1.06],
    scale: [1, 1.1, 0.45],
  },

  // ── 手臂 ─────────────────────────────────────────────
  // Q 版手臂短小，藏在裙侧
  {
    id: "arm_l",
    joint: "arm_l",
    geometry: { type: "sphere", radius: 0.085, widthSegments: 14, heightSegments: 14 },
    color: "skin",
    position: [-0.42, 0.56, 0.02],
  },
  {
    id: "arm_r",
    joint: "arm_r",
    geometry: { type: "sphere", radius: 0.085, widthSegments: 14, heightSegments: 14 },
    color: "skin",
    position: [0.42, 0.56, 0.02],
  },

  // ── 鲸尾 ─────────────────────────────────────────────
  // 从身体右后方斜出：两片尾鳍用压扁的圆锥表达，
  // 同一关节下只能有一个主网格，所以尾根作为关节件、两片鳍挂在其下
  {
    id: "tail",
    joint: "tail",
    geometry: { type: "sphere", radius: 0.06, widthSegments: 12, heightSegments: 12 },
    color: "tail",
    // 从右后下方绕出来：z 前移到 +0.05 附近才能被相机看到，
    // 原来在 -0.3 会被躯干完全遮住
    position: [0.36, 0.4, 0.02],
  },
  {
    id: "tail_fin_a",
    parent: "tail",
    geometry: { type: "cone", radius: 0.13, height: 0.26, radialSegments: 8 },
    color: "tail",
    position: [0.16, 0.04, 0.0],
    rotation: [0, 0, -1.15],
    scale: [1.2, 1, 0.3],
  },
  {
    id: "tail_fin_b",
    parent: "tail",
    geometry: { type: "cone", radius: 0.13, height: 0.26, radialSegments: 8 },
    color: "tail",
    position: [0.2, 0.16, 0.0],
    rotation: [0, 0, -0.3],
    scale: [1.2, 1, 0.3],
  },

  // ── 裙摆白边 ─────────────────────────────────────────
  // 白色一圈：压扁的圆环，一件顶掉原方案 22 个花边球。
  // 这是「女仆装」最省成本的识别点。
  //
  // 注意 `parent` 必须是 **body** 而不是 `skirt`：`skirt` 本身会被合批
  // 进 `merged_skirt`（一个普通装饰网格），不再作为可见父节点存在。
  // 挂到已合批的部件上会让 `byId.get()` 落空，件静默掉回 group，
  // 从而失去随身体摆动的效果——这是一个只在运行时才看得出来、
  // 编译和类型检查都发现不了的错误。
  {
    id: "skirt_trim",
    parent: "body",
    geometry: { type: "cylinder", radiusTop: 0.4, radiusBottom: 0.405, height: 0.045, radialSegments: 24 },
    color: "trim",
    position: [0, -0.4, 0],
    scale: [1, 1, 0.9],
  },
];

/**
 * 蓝图选择。
 *
 * 返回默认（旧粉球）与鲸鱼娘两套之一。切换皮肤（`setSkin`）只改颜色不改蓝图
 * ——形状不随皮肤变，换蓝图需要重建场景图（当前 `PetScene` 只在构造时建一次）。
 */
export function getBlueprint(kind: "default" | "whale_girl"): readonly PartBlueprint[] {
  return kind === "whale_girl" ? WHALE_GIRL_BLUEPRINT : DEFAULT_BLUEPRINT;
}

/**
 * 是否使用旧的默认（粉球）蓝图。
 *
 * `PET_BLUEPRINT=default` 时退回，用于 A/B 对比与回滚。
 * **不能写 `import.meta.env?.X`**：可选链会让 Vite 的静态替换失效，
 * 开关恒为假、回滚永远不生效（同一个坑在 `PetStats` 与 `PetMaterial` 上
 * 各出现一次，这里第三次刻意用直接属性访问）。
 */
export function isDefaultBlueprint(): boolean {
  const env = import.meta.env as Record<string, string | undefined>;
  const flag = (env.VITE_PET_BLUEPRINT ?? "").toLowerCase();
  return flag === "default" || flag === "legacy";
}

/** 蓝图导出给调试/测试用：发尾与发根的颜色差 */
export const WHALE_GIRL_DEBUG = { HALF_TIP: HAIR_TIP } as const;
