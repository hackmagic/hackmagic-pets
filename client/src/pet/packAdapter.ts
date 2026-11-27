/**
 * AI 生成资产 → 宠物渲染的适配层。
 *
 * 依据项目「创作工厂」设计（docs/creator-studio-design.md）：宠物素材由
 * Studio 一句话生成，产出标准资产包 AssetBundle：
 *
 *   manifest.json
 *     ├── model   参数化描述（当前实现 = 皮肤色值数组）
 *     ├── skins   [{ kind, colors }]
 *     ├── actions [{ frames: [{ poses: [{ joint, rotation }] }] }]
 *     ├── audio
 *     └── interact
 *
 * 本层把 `model.colors` / `skins[0].colors` 翻译成几何体模型的 setSkin 输入，
 * 把 `actions[]` 翻译成动作系统可播的关键帧。放在这里而不是塞进 App.tsx，
 * 是因为 App 里原来的取用逻辑没有校验——资产包缺字段时会静默用默认色，
 * 用户看到的是「皮肤没生效」而不是「这个包没带颜色」。
 */

/** Studio 资产包里的皮肤。 */
export interface PackSkin {
  id?: string;
  kind?: string;
  colors?: string[];
  b64_image?: string | null;
  placeholder_url?: string;
}

/** Studio 资产包里的关节关键帧。 */
export interface PackPoseFrame {
  t_ms?: number;
  poses?: Array<{ joint: string; rotation?: [number, number, number] }>;
}

/** Studio 资产包里的动作。 */
export interface PackAction {
  id?: string;
  name?: string;
  frames?: PackPoseFrame[];
}

/** 一个资产包里与宠物有关的部分。 */
export interface PackPetAssets {
  skins?: PackSkin[];
  model?: PackSkin;
  actions?: PackAction[];
}

/** 几何体模型的皮肤色板。 */
export interface MeshSkin {
  body: string;
  head: string;
  ear: string;
  tail: string;
  accent: string;
}

/** 与几何体模型一致的默认色板（粉色系，项目原有形象）。 */
export const DEFAULT_MESH_SKIN: MeshSkin = {
  body: "#ff6b9d",
  head: "#ff8fb3",
  ear: "#ff4d79",
  tail: "#ff4d79",
  accent: "#1a1a2e",
};

/** 校验一个 CSS 颜色字符串，失败返回 null。 */
export function normalizeColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  // 只接受 #rgb / #rrggbb / #rrggbbaa，避免把任意字符串塞进 material.color
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return null;
  return value.toLowerCase();
}

/**
 * 从资产包解析皮肤。
 *
 * 规则：
 * - 优先 `assets.skins[0]`，退回 `assets.model`
 * - `colors` 至少 2 个才算有效（生成器的约定就是 [主色, 次色]）
 * - 缺字段的用默认色补齐，**不做"全都用默认"**——那样用户会以为皮肤没生效
 * - 返回 `partial` 告诉调用方哪些是被补的，便于界面提示
 */
export function skinFromPack(
  assets: PackPetAssets | undefined,
  fallback: MeshSkin = DEFAULT_MESH_SKIN,
): { skin: MeshSkin; partial: boolean } {
  const source = assets?.skins?.[0] ?? assets?.model;
  const raw = Array.isArray(source?.colors) ? source!.colors! : [];

  const colors = raw.map(normalizeColor);
  const valid = colors.filter((c): c is string => c !== null);

  if (valid.length === 0) {
    return { skin: { ...fallback }, partial: true };
  }

  // 生成器约定：[主色, 次色]。多于两个时取前两个，其余忽略。
  const body = valid[0];
  const head = valid[1] ?? body;
  // 耳/尾用主色压暗一点，比直接复用主色更有层次
  const deep = shiftLightness(body, -0.12);
  const skin: MeshSkin = {
    body,
    head,
    ear: valid[2] ?? deep,
    tail: valid[3] ?? deep,
    accent: fallback.accent,
  };
  // 少于 2 个色值时视为不完整
  return { skin, partial: valid.length < 2 };
}

/**
 * 调整颜色的明度。
 *
 * 只处理 #rgb / #rrggbb；解析失败时原样返回，不抛错——
 * 皮肤是"装饰"，不该因为一个坏色值让宠物渲染不出来。
 */
export function shiftLightness(hex: string, delta: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex) ?? /^#([0-9a-f]{3})$/i.exec(hex);
  if (!m) return hex;
  let digits = m[1];
  if (digits.length === 3) {
    digits = digits
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const num = Number.parseInt(digits, 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((num >> 16) & 0xff) * (1 + delta));
  const g = clamp(((num >> 8) & 0xff) * (1 + delta));
  const b = clamp((num & 0xff) * (1 + delta));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

/**
 * 从资产包解析动作。
 *
 * 返回几何体动作系统能直接播的脚本列表；没有动作时返回空数组，
 * 调用方应当继续用内置预设动作，而不是播一个空帧。
 */
export function actionsFromPack(assets: PackPetAssets | undefined): Array<{
  id: string;
  name: string;
  frames: Array<{ joint: string; rotation: [number, number, number] }[]>;
}> {
  const list = assets?.actions ?? [];
  const out: Array<{
    id: string;
    name: string;
    frames: Array<{ joint: string; rotation: [number, number, number] }[]>;
  }> = [];

  for (const action of list) {
    const frames = (action.frames ?? [])
      .map((frame) =>
        (frame.poses ?? [])
          .filter((pose) => typeof pose.joint === "string")
          .map((pose) => ({
            joint: pose.joint,
            rotation: normalizeRotation(pose.rotation),
          })),
      )
      // 空帧会让动作系统卡在原地，直接丢掉
      .filter((poses) => poses.length > 0);

    if (frames.length === 0) continue;
    out.push({
      id: action.id ?? `pack_action_${out.length}`,
      name: action.name ?? `AI 动作 ${out.length + 1}`,
      frames,
    });
  }
  return out;
}

/** 把任意输入收敛成合法的三元组旋转值。 */
export function normalizeRotation(raw: unknown): [number, number, number] {
  if (!Array.isArray(raw) || raw.length < 3) return [0, 0, 0];
  const clampAngle = (v: unknown) => {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) return 0;
    // 单关节超过 ±2π 一定是坏数据
    return Math.max(-Math.PI * 2, Math.min(Math.PI * 2, n));
  };
  return [clampAngle(raw[0]), clampAngle(raw[1]), clampAngle(raw[2])];
}
