# hackmagic-pets · glTF 管线接入 + 帧率节流 改造清单

> 基线：仓库 HEAD `7d81e9c`（v0.3.0）
> 适用范围：`client/`（Tauri v2 + React + Three.js r172）、`ai-service/`（FastAPI）资产产出侧
> 编制日期：2026-11-30
> 验收口径：遵循 `AGENTS.md` 强制门禁 —— 每个 PR 必须走 `docs/acceptance.md` 第 3 节 6 步流程，并在 `docs/acceptance-log.md` 留证据。

---

## ⚠️ 2026-11-30 执行修订（重要）

本清单在评审与执行过程中做了以下调整，**以本节为准**，下方原文保留作为技术参考：

| 项 | 原计划 | 实际执行 | 原因 |
|----|--------|----------|------|
| **PR-0** | 并入 PR-1 | ✅ **独立完成** | store 去抖 + 循环限流不依赖任何抽象，当天即可拿到收益；捆进抽象会把「立刻见效」推迟 3-4 天。实测渲染帧数 -49.7%，store 推送 -99.2% |
| **PR-1** | 只改 `PetScene` | ✅ **完成，但范围扩大** | 原计划漏了 `PetBehavior`（26 处直接操纵关节 + 3 处写 `group.scale`）。接口补 `setBreathScale`/`playScript`/`stopByTypes`/`currentTrigger`，否则接 glTF 时编译不过、且会丢功能 |
| **PR-2** | glTF 管线 | 🗄 **降级为「可选扩展」** | 卡在模型资产缺失：仓库任何分支都无 `.glb`/`.gltf`，`client/public/models/` 为空。已选「程序化重绘」路线，glTF 在本期无收益 |
| **PR-2 替代** | — | ✅ **完成** | 部件蓝图（`PetBlueprint`）+ 卡通着色（`MeshToonMaterial`）。详见 `docs/acceptance-log.md` |
| **A5 NATS 队列** | 「走已有 `ai.generate` 队列」 | ⚠️ **不成立** | `server/src/messaging.rs` 是挂 `#![allow(dead_code)]` 的预留实现，`tasks.rs` 无消费函数，`ai-service` 零 NATS 命中。改为不依赖该队列 |
| **A2 骨骼命名** | `ear_L`/`arm_L`/`tail_01..03` | ⚠️ **以现有为准** | 代码与 `online_3d.py` 的 `JOINTS` 用的是小写 `ear_l`/`tail`。两套命名不统一会导致 glTF 加载成功但动作全丢 |
| **A3 解码器** | DRACO/KTX2 落 `public/` | ⚠️ **方案存疑** | `tauri.conf.json:42` 的 CSP `script-src 'self'` 不含 `blob:`，而 DRACOLoader/KTX2Loader 内部用 `new Worker(blob:URL)` 创建 worker，会被拦。若启用 glTF 应优先 meshopt（无 worker） |
| **B2 档位** | 表格含「安静模式 8fps」 | ✅ **补齐代码分支** | 原文 `targetFps()` 判断 `behavior === "idle"`，漏了 `quietMode`，安静模式会落到默认 30fps 而不是表格写的 8fps |

---

## 0. 现状事实（改造依据）

| 事实 | 证据位置 |
|------|----------|
| 3D 宠物是 7 个基础几何体拼装，无骨骼、无蒙皮、无动画剪辑 | `client/src/pet/PetModel.ts:79-126` |
| 关节动画靠直接改 mesh `rotation/position` | `PetModel.ts:150-176`、`action/ActionSystem.ts` |
| 全仓无 glTF 加载能力 | `grep GLTFLoader / .glb / SkinnedMesh / Skeleton` → 零命中 |
| AI 侧已能产出 glb 引用 | `ai-service/app/providers/online_3d.py` |
| 资产包只翻译色板，无模型产物字段 | `client/src/pet/packAdapter.ts` |
| 渲染循环 60fps 无上限、无可见性暂停、无 idle 降帧 | `PetScene.ts:646-671` |
| 每帧写全局 store，构造新对象通知订阅者 | `PetScene.ts:666` + `store/petStore.ts:53` |
| 桌面宠物窗为透明置顶 WebGL 窗口，全天候常驻 | `client/src-tauri/tauri.conf.json`（`pet` 窗口） |

**改造目标（可度量）**

1. 客户端能加载并播放带骨骼动画的 `.glb`，且 AI 生成资产可直接预览上架。
2. 桌面宠物窗空闲态平均 GPU 占用下降 ≥ 50%，电池场景（节能模式）下降 ≥ 70%。
3. 首帧时间 ≤ 300ms，切换动作无破面、无 T-pose 闪帧。
4. 几何体宠物（现有形象）保持可用，作为 glTF 缺失时的兜底，不出现功能回退。

**非目标**

- 不引入 Unity / Godot / Babylon 运行时（结论见上一轮评审：当前瓶颈是资产管线，不是渲染器能力）。
- 不重写行为状态机、音乐引擎、命令系统。
- 不在本期做 UGC 3D 编辑器。

---

## Part A · glTF 管线接入

### A1. 定义运行时抽象层（先隔离，再实现）

**为什么先做**：现在 `PetScene` 直接持有 `PetModel`、直接调 `setJointRotation`。不先抽接口，glTF 实现会污染整个编排中心，将来想换 Babylon 又要重写一遍。

**新增 `client/src/pet/runtime/PetRuntime.ts`**

```ts
export type Expression =
  | "normal" | "happy" | "angry" | "sleepy" | "blink" | "excited";

export interface SkinInput {
  /** 色板（几何体模型用；glTF 用作材质染色） */
  colors?: string[];
  /** 贴图替换（glTF 用） */
  textures?: Record<string, string>;
  /** 资产包内的预设皮肤 id */
  variant?: string;
}

export interface PlayOptions {
  loop?: boolean;
  fade?: number;              // 默认 0.18s
  speed?: number;             // 0.5–2.0
  onComplete?: () => void;
}

export interface PetRuntime {
  readonly kind: "mesh" | "gltf";
  /** 挂到容器后完成资源加载；失败必须抛错，由调用方降级 */
  attach(container: HTMLElement, renderer: THREE.WebGLRenderer): Promise<void>;
  /** 每逻辑步调用（固定步长，见 B1） */
  update(dt: number): void;
  playAction(id: string, opts?: PlayOptions): boolean;
  stopAction(fade?: number): void;
  setExpression(expr: Expression, weight?: number): void;
  setSkin(skin: SkinInput): void;
  lookAt(target: { x: number; y: number } | null): void;
  setQuality(q: "high" | "medium" | "low"): void;
  resize(w: number, h: number): void;
  dispose(): void;
}
```

- [ ] 新建 `PetRuntime.ts`（纯类型 + 常量，零依赖，便于单测）
- [ ] 把 `PetModel` + `ActionSystem` 包成 `MeshPetRuntime`，行为与现在**逐字节一致**
- [ ] `PetScene` 只依赖 `PetRuntime`，`pet.xxx` 的调用点全部改走接口
- [ ] `MeshPetRuntime` 补契约测试：`playAction/stopAction/setExpression` 幂等、未知 id 返回 false 不抛错

> 验收：`npx tsc --noEmit` 通过；现有 15 个测试文件全绿；视觉与改造前一致（截图比对）。

### A2. glTF 资产规范（先定死，再让 AI 生成侧对齐）

**文件规格**

| 项 | 上限 | 说明 |
|----|------|------|
| 单文件 | ≤ 8 MB（首包 ≤ 3 MB） | 超过需走 LOD 或分档下载 |
| 三角面 | ≤ 30k | 桌面窗仅 300×380，超了纯浪费 |
| 骨骼 | ≤ 64 | 含手指、尾巴分段 |
| 材质 | ≤ 4 | 单材质利于合批 |
| 贴图 | ≤ 1024²，≤ 4 张 | 优先 KTX2/Basis 压缩 |
| 动画 clip | 单条 ≤ 4s、采样 ≤ 30fps | 循环 clip 首尾帧必须对齐 |

**命名契约（客户端按名索引，命名错 = 动作丢失）**

- 骨骼：`root / hips / spine / head / ear_L / ear_R / arm_L / arm_R / leg_L / leg_R / tail_01..03`
- 动画：`idle / dance / jump / sleep / tap / spin / alert / thinking / eat_icon / throw_icon / stretch`
- 表情：优先 morph target（`blink / smile / angry / sleepy`），无 morph 时用骨骼 `eye_L/eye_R` 缩放兜底
- 朝向：`+Z` 为正面，脚底在 `y=0`，整体高度 1.0–1.6 单位

- [ ] 写 `docs/pet-glTF-spec.md`（上述表格 + 命名表 + 一个校验脚本的用法）
- [ ] 提供 `client/scripts/validate-glb.mjs`：读 glb → 校验面数/骨骼/材质/贴图/clip 命名/尺寸，CI 里跑
- [ ] 准备一份**官方标准模型**（鲸鱼娘）落到 `client/public/models/whale-girl.glb`，作为视觉与性能基线
- [ ] 几何体粉球保留为 `fallback`

### A3. 加载器接入（`GltfPetRuntime`）

**新增 `client/src/pet/runtime/GltfPetRuntime.ts`**

```ts
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";

const loader = new GLTFLoader()
  .setDRACOLoader(new DRACOLoader().setDecoderPath("/draco/"))
  .setKTX2Loader(new KTX2Loader().setTranscoderPath("/basis/").detectSupport(renderer))
  .setMeshoptDecoder(MeshoptDecoder);

const gltf = await loader.loadAsync(url);
const model = cloneSkeleton(gltf.scene);       // 多实例互不共享骨骼
this.mixer = new THREE.AnimationMixer(model);
this.clips = new Map(gltf.animations.map((c) => [c.name, c]));
```

**动作切换（避免 T-pose 闪帧）**

```ts
private play(clip: THREE.AnimationClip, fade = 0.18, loop = true) {
  const next = this.mixer.clipAction(clip);
  next.reset();
  next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
  next.clampWhenFinished = !loop;
  next.enabled = true;
  next.setEffectiveWeight(1);
  next.play();
  if (this.current && this.current !== next) this.current.crossFadeTo(next, fade, false);
  this.current = next;
}
```

- [ ] 解码器（draco / basis）落到 `client/public/`，**离线可用**（桌面应用不能依赖 CDN，CSP 也不允许）
- [ ] `crossFadeTo` 切换；同一动作重复触发时 `reset()` 而非叠加
- [ ] 程序化动作叠加：`mixer.update()` 之后再对骨骼写 `baseQuat * offsetQuat`，`baseQuat` 在加载后一次性缓存
- [ ] 表情：morph 优先，`mesh.morphTargetInfluences` 按权重 lerp
- [ ] 皮肤：`material.color.set()` 与贴图替换，**必须在所有实例间共享材质缓存**（`setSkin` 不能每只宠物 clone 一份贴图）
- [ ] `dispose()`：`mixer.uncacheRoot`、geometry/material/texture 全量释放、`renderer.renderLists.dispose()`
- [ ] `setQuality("low")`：关阴影、贴图降到 512、关闭 morph 更新

### A4. 资产包协议升级（`pet-bundle/2`）

现有 `packAdapter.ts` 只认 `colors[]`。新协议必须向后兼容 v1。

```json
{
  "schema": "pet-bundle/2",
  "pet": {
    "model": {
      "kind": "gltf",
      "url": "model.glb",
      "sha256": "…",
      "bytes": 3421180,
      "bounds": [0, 1.0, 1.62],
      "forward": "+Z"
    },
    "fallback": { "kind": "mesh", "colors": ["#4a6fa5", "#8fd3e8"] },
    "animations": { "idle": "idle", "dance": "dance", "sleep": "sleep" },
    "expressions": { "blink": { "morph": "blink" } },
    "skins": [{ "id": "default", "materials": { "body": "#4a6fa5" } }]
  }
}
```

校验规则（全部在客户端执行，失败降级到 `fallback` 而不是白屏）：

- [ ] `url` 必须是包内相对路径，禁止 `http(s)://`、`file://`、`../`
- [ ] 下载后校验 `sha256` 与 `bytes`，不符直接拒载
- [ ] 解析后校验 A2 的所有上限（防 UGC 恶意 glb 打爆显存：巨量顶点/材质/贴图）
- [ ] 缺失 clip → 用 `idle` 顶替 + 控制台与 actionLog 记录，不静默
- [ ] `packAdapter.ts` 增加 `readPetModel()`，v1 包走原路径，v2 包走 glTF
- [ ] 商店上架时服务端做一次同样的校验（`server/src/store.rs` 发布入口）

### A5. 打通 AI 生成链路（这是当前最大的断点）

```
Studio 描述 → ai-service /studio/generate(3d) → glb 落 S3 → 返回 bundle v2 → 客户端预览 → 一键发布
```

- [ ] `online_3d.py`：真实输出 glb（当前是“参数化描述 + 参考图”降级），接入可用的 text-to-3D / image-to-3D provider
- [ ] 生成后立刻跑 `validate-glb` 同款校验，不达标直接判失败（避免垃圾资产进商店）
- [ ] `ai-service/app/packager/bundler.py` 产出 `pet-bundle/2`
- [ ] 客户端 `StudioPanel` 加“3D 预览”分支：`GltfPetRuntime` 挂到预览容器，复用同一套动作
- [ ] 生成任务走已有 NATS `ai.generate` 队列，前端轮询 `tasks/{id}`，**不要在请求里同步等待**
- [ ] 生成失败/超时的用户可见文案（13 语言资源都要补 key，`npm run test:i18n` 必须过）

### A6. 资源与内存预算

- [ ] 同一时刻只允许 **1 个活跃 3D 上下文**：主窗 + 桌面宠物窗 + 插件浮窗，谁在前台谁渲染，其余降到 2fps 或暂停
- [ ] 贴图全局缓存（按 url hash 去重），宠物切换不重复下载
- [ ] 纹理与几何体计数打点：`renderer.info.memory.{geometries,textures}` 超阈值（如 60/40）告警
- [ ] 冷启动预热：窗口隐藏时预加载 idle clip 与首帧贴图

### A7. 测试与验收（A 段）

- [ ] 单测：`packAdapter` v1/v2 兼容、非法 url/超限资产被拒、clip 名缺失降级
- [ ] 组件测试：`GltfPetRuntime` 在 jsdom 下用 mock loader 走通 attach → playAction → dispose（不依赖真实 WebGL）
- [ ] 视觉回归：宠物首帧、idle 第 2 秒、dance 中段三张截图比对（`docs/evidence/` 留档）
- [ ] 性能基准脚本：记录首帧耗时、idle 10s 的平均帧时间、`renderer.info.render.calls`
- [ ] 真机实测：Windows 11（WebView2）+ macOS（WKWebView）各跑一次透明窗口，确认无黑底/闪烁

---

## Part B · 帧率节流

### B1. 重写渲染循环：固定步长逻辑 + 可变渲染 + 帧率上限

现状问题是“一个 `requestAnimationFrame` 驱动一切”，逻辑与渲染绑死在 60Hz，既不能降帧也不能暂停。

**改造 `PetScene.ts:646`**

```ts
private readonly LOGIC_STEP = 1 / 30;   // 行为/动作/音乐盒 30Hz 足够
private acc = 0;
private last = 0;
private lastRender = 0;

private loop = (now: number) => {
  this.rafId = requestAnimationFrame(this.loop);
  const raw = this.last ? (now - this.last) / 1000 : 0;
  this.last = now;
  const dt = Math.min(raw, 0.1);        // 断点恢复时不吃巨额 dt

  this.acc += dt;
  let steps = 0;
  while (this.acc >= this.LOGIC_STEP && steps < 3) {
    this.behavior.update(this.LOGIC_STEP);
    this.actions.update(this.LOGIC_STEP);
    this.musicBox.update(this.LOGIC_STEP);
    this.runtime.update(this.LOGIC_STEP);
    this.acc -= this.LOGIC_STEP;
    steps++;
  }
  if (this.acc > this.LOGIC_STEP * 3) this.acc = 0;   // 掉帧不追帧

  const target = this.targetFps();
  if (now - this.lastRender < 1000 / target - 0.5) return;  // 渲染限流
  this.lastRender = now;
  this.tuneLights(dt);
  this.updateIcons(dt);
  this.renderer.render(this.scene, this.camera);
};
```

- [ ] 逻辑与渲染解耦，逻辑固定 30Hz
- [ ] 渲染限流（不是丢逻辑），目标帧率分档
- [ ] 补 `document.visibilitychange`：隐藏时 `cancelAnimationFrame` + 200ms 定时器维持状态机，可见时恢复并重置 `last`
- [ ] 帧率上限对 `dt` 做 clamp，避免切回前台时宠物瞬移

### B2. 分档策略（按场景自动选目标帧率）

| 场景 | 判定 | 目标帧率 |
|------|------|----------|
| 交互中（鼠标在宠物上 / 播放动作 / 气泡展开） | 事件时间戳 2s 内 | 60 |
| 常规待机（可见、有呼吸） | 默认 | 30 |
| 长时间无交互 | 90s 无输入 | 15 |
| 安静模式（`quietMode`）/ 用户开启省电 | 设置项 | 8 |
| 窗口失焦 / 被遮挡 / 最小化 | `onFocusChanged` + `IntersectionObserver` | 4 或暂停 |
| 托盘隐藏 | 用户设置 | 暂停 |

```ts
private targetFps(): number {
  if (this.paused) return 0;
  if (this.mode === "saver") return 8;
  if (!this.visible) return 4;
  if (this.interactingUntil > performance.now()) return 60;
  if (this.behavior.state.behavior === "idle" && this.idleFor > 90_000) return 15;
  return 30;
}
```

- [ ] 交互时间戳在 `InputManager` 里统一打点（点击/拖拽/键盘/语音任一都算）
- [ ] `setPowerMode(mode: "high" | "balanced" | "saver")`，落到 `petStore` + 设置面板
- [ ] Tauri v2 用 `getCurrentWindow().onFocusChanged()`；Web 端用 `document.visibilitychange`
- [ ] 省电模式下同时关阴影、dpr 降到 1.0、`setQuality("low")`

### B3. 状态推送去抖（消灭每帧 React 重渲染）

现状：`PetScene.ts:666` 每帧 `setPetState()`，`petStore.ts:53` 每帧 `{ ...st, ...s }` 新建对象 → 订阅者 60fps 重渲染 + 每秒 60 次对象分配。

```ts
private pushTimer = 0;
private lastPushed: PetState | null = null;

private maybePushState(dt: number) {
  this.pushTimer += dt;
  if (this.pushTimer < 0.2) return;          // 5Hz 上限
  this.pushTimer = 0;
  const s = this.behavior.state;
  if (this.lastPushed && shallowEqualPetState(this.lastPushed, s)) return;  // 无变化不写
  this.lastPushed = { ...s };
  usePetStore.getState().setPetState(s);
}
```

- [ ] 5Hz 节流 + 字段级差异比较，无变化不写
- [ ] `setPetState` 内部加 `if (shallowEqual(st.petState, s)) return st;` 双保险
- [ ] 订阅端用 selector（`usePetStore(s => s.petState.behavior)`），不要整对象订阅
- [ ] 动作日志、气泡文案等非状态数据不进 store

### B4. 渲染侧优化

- [ ] dpr 自适应：初始化 `min(dpr, 2)`，连续 2s 平均帧时间 > 22ms 时降到 1.5 → 1.0，恢复条件加滞回（< 14ms 持续 5s）
- [ ] `antialias` 按窗口面积决定（< 400×500 开，大窗在低端机可关），因为构造后不可改，需在 `PetScene` 构造时判定
- [ ] 阴影：桌面宠物窗全关（已有 transparent 分支），主窗保留接触阴影贴图，禁用 `castShadow`
- [ ] `renderer.info` 采样：`calls / triangles / textures` 每 5s 上报一次到系统面板
- [ ] 静态时停渲染：安静模式 + 无动作 + 无气泡，超过 10s 后降到 4fps（而不是 0，宠物仍需要有生命感）

### B5. 可观测与验收阈值

| 指标 | 采集方式 | 达标线 |
|------|----------|--------|
| 首帧时间 | `performance.mark` 到首个 `render()` | ≤ 300ms |
| 待机帧率 | 60s 滑动窗口 | 稳定在 30±2，掉帧率 < 2% |
| 空闲 GPU 占用（Windows 任务管理器 / macOS Activity Monitor） | 人工实测 10min | 相比改造前下降 ≥ 50% |
| 节能模式 GPU 占用 | 同上 | 下降 ≥ 70% |
| 主线程每帧耗时 | `renderer.info` + `performance.now` 采样 | 逻辑 + 渲染合计 ≤ 6ms（60fps 档） |
| React 提交次数 | React DevTools Profiler 10s | 待机期间 ≤ 20 次（现在约 600 次） |

- [ ] 系统面板加“性能”分区：当前帧率、目标帧率、渲染调用数、降档记录
- [ ] 异常自愈：连续 5s 帧率低于目标 60% 时自动降一档，并在日志留痕（不弹窗打扰用户）

---

## 任务排期与拆分

| 阶段 | 内容 | 预估 | 依赖 |
|------|------|------|------|
| **PR-1** | `PetRuntime` 抽象 + `MeshPetRuntime` 包裹 + 循环重构（B1）+ store 去抖（B3） | 3–4 人日 | 无，**可立即开工** |
| **PR-2** | `GltfPetRuntime` + 解码器离线化 + 标准模型 + 校验脚本（A2/A3） | 4–5 人日 | PR-1 |
| **PR-3** | 资产包 v2 + 服务端校验 + Studio 预览（A4/A5） | 4–5 人日 | PR-2 |
| **PR-4** | 分档策略 + 省电模式 UI + 性能面板 + 阈值实测（B2/B4/B5） | 3–4 人日 | PR-1 |
| **PR-5** | AI 3D provider 真链路 + 发布门禁 + i18n + 文档 | 3–5 人日 | PR-3 |

**关键顺序**：PR-1 必须先落。它不依赖任何模型资产，能立刻拿到“耗电下降”的收益，同时把接口腾出来给 glTF 用；反之先做 glTF，会在旧循环里再写一遍，等于白干。

---

## 风险与回滚

| 风险 | 处置 |
|------|------|
| glTF 加载失败导致宠物消失 | `fallback` 到几何体模型 + 顶部一次性提示，不影响其他功能 |
| 新循环导致动作节奏变化（30Hz 采样） | 动作脚本时间轴按 `dt` 驱动，不按帧数；用 `ActionSystem` 现有测试 + 三张视觉回归截图卡住 |
| 帧率上限让动画看起来卡顿 | 动作类交互强制回 60fps（B2 第一档），只有纯待机才降 |
| UGC 恶意 glb 打爆显存 | 下载前看 `bytes`，解析后校验面数/贴图尺寸/材质数，超限直接拒载并上报 |
| 旧资产包失效 | v1/v2 双读，v1 永不删除；发布侧只允许新包走 v2 |
| WebView2 / WKWebView 对 KTX2 支持差异 | `KTX2Loader.detectSupport()` 失败自动回退未压缩贴图版本 |

**回滚开关**：`PET_RENDERER=gltf|mesh`（环境变量 + 设置项双通道），glTF 出问题时用户可一键切回几何体宠物，不必发版。

---

## 验收记录要求（对齐 `AGENTS.md`）

每个 PR 合并前必须补齐：

1. 自查申报：改了哪些文件、影响哪些既有功能
2. 编译检查：`cargo clippy --all-targets -- -D warnings`、`npx tsc --noEmit`、`validate-glb`
3. 测试执行：`cargo test`、`npm test`、`pytest tests/ -q`、`npm run test:i18n`
4. 功能实测：透明窗口 + 真机截图/录屏，落 `docs/evidence/`
5. 文档同步：`docs/pet-glTF-spec.md`、`docs/testing-guide.md`、`README.md` 技术栈段
6. 状态变更：`docs/progress-report.md` 更新，`docs/acceptance-log.md` 留证据

> `GltfPetRuntime` 涉及资产加载与商店分发，按 S 级处理，需第二人复核签字。

> （注：部分内容由豆包 AI 生成）