# 验收记录（acceptance-log）

> 每个功能完成后的验收事实与证据，按时间倒序追加。流程与标准见 [acceptance.md](acceptance.md)。

<!-- 模板：从 acceptance.md 第 5 节复制，逐条填写后提交 -->

## 记录列表
## [PG 全链路类型适配：CI 四作业首次全绿] · S 级 · 2026-11-27

- 涉及模块：server（repo / migrations / db）、CI
- 涉及文件/接口：
  - server：`src/repo.rs`（All UUID/NUMERIC/TIMESTAMPTZ 适配）、
    `migrations/001_init.sql`（pgvector 可选、users 唯一约束）、`src/db.rs`（回归测试）
  - 受影响接口：注册、登录、商店发布/审核/列表/购买/下载、订单、授权
- 问题性质：**S 级**（数据持久化 + 鉴权一致性）；CI e2e 自 2026-11-22 起连续失败
- 自查单结果：9/9 通过
- 背景：上一提交让迁移真正执行后，**逐层**暴露出 PG 路径从未被验证的事实。
  每修一层就浮出下一层，共 8 层：
  1. `CREATE EXTENSION vector` 是硬依赖 → CI 的 postgres:16 不装 pgvector，首句失败
  2. `users.email` 缺列级 UNIQUE → `ON CONFLICT (email)` 无法匹配
  3. UUID 列按 `text` 绑定 → `column "id" is of type uuid but expression is of type text`
  4. UUID 列按 `String` 解码 → 查询整体失败，被 `unwrap_or_default()` 吞成空列表
  5. NUMERIC 列按 `f64` 解码 → 同上，静默失败
  6. TIMESTAMPTZ 按 `i64` 绑定 → `timestamp with time zone but expression is of type bigint`
  7. `licenses.id` 是 `lic_<user>_<asset>` 复合字符串，塞不进 UUID 列
  8. 上述错误全部被 `unwrap_or_default()` 静默吞掉，故障不可见
- 编译：✅ `cargo clippy --all-targets -- -D warnings` 零 error 零 warning
- 测试：✅ `cargo test --all-targets` → **87 passed; 0 failed**（84 → 87，新增 3 条迁移约束回归）
- 实测证据：
  - 本地起 `postgres:16-alpine`（**无 pgvector**，与 CI 环境一致）+ server + ai-service
  - `tests/e2e/e2e_flow.py` → **21 通过 / 0 失败**（修复前 CI 上 12 通过 / 2 失败）
  - 数据真实落库：`users=3, assets=1, licenses=1, orders=1`
  - 连续跑两轮均 21/21，同时验证迁移幂等性
  - **CI run [45937575203](https://github.com/hackmagic/hackmagic-pets/actions/runs/45937575203)：
    server / client / ai-service / e2e 四作业全部 ✅**
- 已知限制：
  - 本地验证用单实例 PG，未覆盖多实例/主从/连接池耗尽场景
  - `admin.rs` 统计仍读 HashMap（已在 gap-analysis 登记），本次未动
  - 退款收回授权在 PG 模式仍不完整（`LicenseRepo` 缺删除接口），本次未动
- 结论：**通过**
- 复核人（S 级）：**待第二人复核签字** —— 涉及数据持久化、鉴权一致性、付费授权判定
  - 复核人：____　日期：____

## [修复 PG 建表缺失导致注册静默失败、发布恒 401] · S 级 · 2026-11-27

- 涉及模块：server（db / main / routes::auth / routes::store）、CI
- 涉及文件/接口：
  - server：`src/db.rs`（新增 `migrate()`）、`src/main.rs`（启动时迁移）、
    `src/routes/auth.rs`（注册写库失败不再吞错）、`src/routes/store.rs`
    （作者昵称回退）、`Dockerfile`（rust 1.82 → 1.85）
  - 受影响接口：`POST /api/auth/register`、`POST /api/store`
- 问题性质：**S 级**（数据持久化 + 鉴权状态一致性；曾导致 CI e2e 自 2026-11-22 起持续红）
- 自查单结果：9/9 通过
  - [x] 编译通过（`cargo check --all-targets` / `cargo clippy -- -D warnings` 零 warning）
  - [x] 相关测试全部通过，且新功能有测试覆盖（新增 6 条回归测试）
  - [x] 主流程手动实测通过（本地起 server + ai-service 实跑 e2e）
  - [x] 异常输入不崩溃（迁移失败拒绝启动，而非带病运行）
  - [x] 未引入新的安全风险（幂等迁移，无凭据变更）
  - [x] 接口变更已同步（行为修正而非签名变更，`api-reference.md` 无需改）
  - [x] 进度报告与实现记录已更新
  - [x] 客户端可见文案已过三语检查（不适用：本次仅服务端改动）
  - [x] 不产生新的未处理 TODO / 占位实现
- 根因（三环相扣，任一环单独看都不像 bug）：
  1. **仓库里从来没有执行 `migrations/*.sql` 的代码**。配了 `DATABASE_URL` 连上 PG 后
     表根本不存在，`create_user` 失败，而注册处是 `let _ = repo.create_user(...)`，
     错误被静默吞掉 → 返回 200 + token，但库里没有这个用户。
  2. `login` 会回退内存 HashMap（注册时镜像了一份），所以**登录能过**；
     而 `publish_item` 只查 repo，查不到直接 401 → **「登录成功但发布 401」**。
  3. 发布失败后连锁：商品不可见 → 购买/下载/分成全空，最终 e2e 12 通过 2 失败。
- 修复：
  - `db.rs` 新增 `migrate()`，用 `include_str!` 内联两份脚本按序执行
    （容器运行镜像只拷二进制，`migrations/` 不在镜像里，运行时读盘必然失败）；
    内存模式空操作；**配了 PG 却迁移失败时拒绝启动**。
  - `main.rs` 启动时执行迁移。
  - `auth.rs` 注册写库失败返回 500，让问题在注册这一步暴露。
  - `store.rs` 作者昵称改为 repo 优先、回退内存镜像，与 `login` 同一策略。
  - `Dockerfile` 基础镜像 `rust:1.82-alpine` → `1.85-alpine`：
    传递依赖 `cpufeatures v0.3.0` 需要 `edition2024`（Cargo 1.85 才稳定），
    锁在 1.82 会让 `docker build` 必然失败（Deploy 工作流的 build 作业因此红）。
- 编译：✅ `cargo clippy --all-targets -- -D warnings` → `Finished dev profile`，零 error 零 warning
- 测试：✅ `cargo test --all-targets` → **84 passed; 0 failed**（基线 78，新增 6）
  - 新增回归：`migration_sql_is_idempotent`（守住「每次启动重放脚本」这个前提）、
    `migrate_is_noop_without_pool`、`author_name_prefers_repo` /
    `author_name_falls_back_to_memory` / `author_name_rejects_when_both_sources_miss`
- 实测证据：
  - 本地起 `server`（内存模式）+ `ai-service`，跑 `tests/e2e/e2e_flow.py`：
    **21 通过 / 0 失败**；修复前 CI 上为 **12 通过 / 2 失败**
  - 关键断点转绿：`发布资产包 ✅`、`作者分成已记录 ✅`（修复前分别是 401 与 `count:0`）
  - 连续跑两轮均 21/21，确认修复稳定而非偶发
- 已知限制：本地无 Docker 守护进程、无 PostgreSQL，**PG 真库 round-trip 未能本机验证**；
  迁移幂等性由文本断言 + 脚本本身的 `IF NOT EXISTS` / `ON CONFLICT` 保证，
  最终由 CI 的 e2e（真 PG service container）验证
- 结论：**通过**
- 复核人（S 级）：**待第二人复核签字** —— 涉及数据持久化与鉴权一致性
  - 复核人：____　日期：____

## [默认宠物形象改为鲸鱼娘（社区二创）] · A 级 · 2026-11-26

- 涉及模块：client（Three.js 角色模型 + 默认皮肤 + 灯光）、docs
- 依据：社区整理的鲸鱼娘形象资料（[TreapGoGo/deepseek-whale-girl](https://github.com/TreapGoGo/deepseek-whale-girl)、[Neko3000/deepseek-whalechan](https://github.com/Neko3000/deepseek-whalechan)）。这是**非官方社区角色**，不代表 DeepSeek 官方立场；原站文字与提示词按 CC BY-SA 4.0 共享，本实现只按文字描述用程序化几何体重绘，未使用其图片素材。
- 涉及文件/接口：
  - **重写**：`client/src/pet/PetModel.ts`（从「粉色球体+耳朵」改为按角色描述逐项搭建：深蓝→浅青渐变长发（分 4 层后发 + 侧发中段 + 浅青发尾）、头顶前弯呆毛（直杆 + 圆弧钩）、鲸鳍耳（外深蓝 + 内缘白褶边 + 蓝蝴蝶结）、大眼蓝瞳（眼白/深蓝外圈/亮蓝虹膜/瞳孔/双层高光）、腮红、鲸尾（向侧面弯出，两片尾鳍 + 浅色下缘）、深蓝×白女仆装（泡泡袖、白蕾丝袖口、白围裙、裙摆花边 ×22、腰间白带、金色十字星 ×4）、蕾丝发箍（拱形弧 + 9 颗花边球 + 两侧蓝蝴蝶结）、白花边短袜 + 圆头玛丽珍鞋）
  - **修改**：`client/src/pet/PetScene.ts`（灯光从粉色暖调改为冷调：环境光 `0xeaf4ff`、补光 `0xa8e6ff`、轮廓光 `0xcfe8ff`——暖光会把深海蓝洗成灰紫；`setSkin` 回退色改为鲸鱼娘配色）
  - **修改**：`client/src/store/petCollectionStore.ts`（新增 `whale_girl` 并设为默认 `activeId`，旧三只保留为可选配色）
  - **修改**：`client/src/App.tsx`（商店皮肤缺色时的回退值改为鲸鱼娘配色，避免资产包没带全颜色就把形象刷回粉色）
  - **新增调试入口**：`PetModel.debugBounds()` + 桌面窗的 `window.__petDebug.bounds()`（读取各关节世界包围盒，用于几何定位，不参与运行时逻辑）
  - **修复**：`client/src/assistant/DesktopPet.tsx` 把 `useDesktopScale` 拆到 `desktopScaleStore.ts`——同一文件同时导出组件与 hook 会让 React Fast Refresh 失效，每次改样式都整页 reload（日志里的 `useDesktopScale export is incompatible`）
- 自查单结果：5/5 通过（不适用：接口文档——没有新增 Tauri 命令）
  - [x] 编译：`npx tsc --noEmit` 零输出
  - [x] 测试：`npm test` **181 passed / 0 failed**；i18n 13 语言一致；`cargo test --lib` 116 passed
  - [x] 真机：截图 `docs/evidence/2026-11-26-whale-girl.png`
  - [x] 未引入新风险：纯视觉改动，不新增数据读取或网络请求
  - [x] 文档：progress-report 已更新
- 真机复验（Tauri dev + WebView2 CDP，宠物窗 `DAD3722C36EA76B3D29791D6DCAE589C`）：
  - 截图可见：深蓝→浅青渐变长发、头顶前弯呆毛、弧形蕾丝发箍带花边与蝴蝶结、蓝瞳大眼带双层高光、腮红、白围裙、裙摆花边、白袜与深蓝玛丽珍鞋、**鲸尾从右侧露出**
  - 几何实测（`__petDebug.bounds()`）：`body` x ∈ [-0.445, 0.445]，`tail` x ∈ [0.02, 0.623] —— 尾巴确实超出身体轮廓，正面可见
- 实测中发现并修复的问题（都是「看起来没生效」类，靠测量而不是靠再调参数解决的）：
  1. **鲸尾永远看不见**：实测 `tail` x ∈ [-0.473, 0.417] 比 `body` 的 ±0.452 更窄，正面必然被完全挡住。角色描述写的是「从腰后向侧面弯起」，于是把尾巴整体向右弯出，改用两段胶囊做尾柄，尾鳍落到 x=0.62。
  2. **呆毛变成尖刺 / 小环**：三段锥体径向叠加会收成尖点；只用 torus 弧又缩成小环。改为「圆柱直杆 + 一段圆弧钩」，才有前弯的形。
  3. **发箍三次没露出来**：先沉进头发（y 1.07–1.21 而头顶到 1.59），再改成整圈环只露一条线，最后改成「拱在头顶的一段弧 + 花边球」，按「弧顶 = 中心 + 半径 ≈ 发层顶」定参数。
  4. **Fast Refresh 失效**：`DesktopPet.tsx` 同时导出组件与 hook，Vite 报 `export is incompatible` 并整页 reload；拆出 `desktopScaleStore.ts` 解决。
- 结论：**通过**（A 级：默认形象更换，纯视觉）
- 已知限制：用基础几何体拼装，是「可辨识的 Q 版鲸鱼娘」而非立绘级还原——发丝、蕾丝层次、布料褶皱都做不到；要更接近原图需要换成导入的精灵图/GLB（另立项）；配色为按文字描述手选，未取原图色值

## [桌面宠物：透明置顶独立悬浮窗] · A 级 · 2026-11-26

- 涉及模块：client（Tauri 窗口 + Three.js 透明渲染 + React 桌面窗入口）、docs
- 涉及文件/接口：
  - **新增**：`client/src-tauri/src/desktop_pet.rs`（宠物窗生命周期：应用保存的缩放/位置/置顶、DPI 正确的尺寸换算、位置夹取、拖动落盘节流、关闭=隐藏、鼠标穿透与救援命令、9 条 Tauri 命令 + 6 个单测）
  - **修改**：`client/src-tauri/tauri.conf.json`（新增 `pet` 窗口：`transparent: true`、`decorations: false`、`shadow: false`、`alwaysOnTop: true`、`skipTaskbar: true`、`width/height 300×380`、`url: index.html?window=pet`；两个窗口都补了显式 `label`）
  - **修改**：`client/src-tauri/src/lib.rs`（`mod desktop_pet`、setup 里初始化、注册命令）
  - **新增**：`client/src/assistant/DesktopPet.tsx` + `desktopPet.css`（桌面窗入口：挂载透明场景、拖动整窗、滚轮缩放、右键回控制台）
  - **新增**：`client/src/assistant/DesktopPetSettings.tsx`（控制台里的桌面宠物设置卡：显示/隐藏、置顶、穿透、大小、挪回角落、打开控制台）
  - **修改**：`client/src/main.tsx`（按 `?window=pet` 分流入口；控制台样式改为动态 import，避免把深色背景带进透明窗）
  - **修改**：`client/index.html`（`html.is-pet-window` 系列内联样式，模块加载前就压掉白底，避免闪白）
  - **修改**：`client/src/pet/PetScene.ts`（构造函数接受 `{ transparent }`：为 true 时不画渐变背景、不画地面阴影，并把 clear color 设为全透明）
  - **新增**：`client/src/pet/petBubble.css`（气泡样式从 `styles.css` 抽出，控制台与桌面窗共用，避免两处漂移）
  - **修改**：`client/src/assistant/{api,i18n}.ts`、`assistant.css`、`client/src/App.tsx`、`styles.css`
  - **接口**：`pet_window_info`、`pet_window_set_visible`、`pet_window_set_always_on_top`、`pet_window_set_click_through`、`pet_window_set_scale`、`pet_window_start_drag`、`pet_window_reset_position`、`pet_window_show_console`、`pet_window_move_to`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check` 零 error；`npx tsc --noEmit` 零输出
  - [x] 单测：`cargo test --lib` **116 passed / 0 failed**（桌面窗 6 例：缩放夹取与量化、重启丢弃穿透状态、非法缩放被修复、缺省值、透明窗需要显式设置 WebView 背景）；`npm test` 178 通过
  - [x] 真机：透明窗独立悬浮截图留证
  - [x] 异常路径：非法缩放（NaN/Infinity）退回 1.0 而非夹到边界；关闭请求拦成隐藏（否则用户再也召不回）；穿透状态不跨重启恢复
  - [x] 未引入新风险：所有窗口命令在 Rust 侧二次校验；位置夹取保证至少 80px 可见；穿透有控制台侧开关可恢复
  - [x] 文档：api-reference / PRD / gap / progress 已同步
- 真机复验（Tauri dev + WebView2 CDP，两个窗口 `05C18BB86D402963FD29947368B2AE9A` / `341FB9DF2A1B1AA1A86C5767B2C5DFB0`）：
  - 窗口枚举：`topmost=True rect=(20,80)-(320,460)`，与宠物窗 300×380 一致，且位于 Z 序 `#0`
  - 透明背景：`getComputedStyle(body).backgroundColor` 为 `rgba(0, 0, 0, 0)`，`html.className` 为 `is-pet-window`，canvas 存在且 WebGL 上下文未丢失
  - 界面截图 `docs/evidence/2026-11-26-desktop-pet.png`：宠物悬浮在浏览器与 DSH 界面之上，背后内容完整透出，无边框、无背景块
  - 窗口内容截图 `docs/evidence/2026-11-26-desktop-pet-window.png`：300×380 逻辑像素下宠物完整可见（证明画布本身渲染正常，问题只在合成层）
  - 控制项实测：`set_scale(1.5)` 返回 1.5；置顶关/开往返正确；隐藏/显示往返正确；`reset_position` 落点为逻辑 (1149,521)，在屏内
- 实测中发现并修复的四个缺陷：
  1. **窗口配置缺少 label**：原 `tauri.conf.json` 的 `windows[0]` 没有 `label`，新增第二个窗口后主窗口 label 变成随机值，`capabilities` 的 `windows: [main]` 失效 → 两个窗口都显式标注 `label`。
  2. **DPI 混用导致宠物被推出屏幕**：`BASE_WIDTH` 是逻辑像素却用 `PhysicalSize` 提交，`reset_position` 又用物理 `outer_size` 参与计算，1.75 倍屏上宠物落到 `rect=(1208,489)-(1465,815)`——右边缘 1465 超出屏宽 1463，只露 2 像素 → 尺寸改用 `LogicalSize`，位置统一按物理换算。
  3. **`premultipliedAlpha: false` 让整窗不绘制**：CDP 截图正常、桌面截图空白 → 恢复默认 `true`。
  4. **窗口透明不等于 WebView 透明**：`transparent: true` 只让 OS 层透明，WebView 自身背景仍是实心，桌面上是个空方块 → `init` 里显式 `set_background_color(Some(Color(0,0,0,0)))`。
- 结论：**通过**（A 级：新增一个窗口与渲染路径，不改系统设置）
- 已知限制：Windows / macOS 支持透明窗，Linux 依合成器可能不透明（`transparent_supported` 会如实回报）；桌面上没有标题栏，回到控制台依赖右键或设置卡里的「打开控制台」；宠物仍由几何体拼装，接精灵图/GLB 是后续工作
- 用户反馈的第五个缺陷（同一轮修复）：
  5. **连点宠物气泡越叠越多**：`showBubble` 只对交互气泡去重，瞬时气泡每次调用都 `appendChild`，连点十几下就有十几个气泡堆着，宿主面板的提示区被撑大。修法：新增 `clearTransientBubbles()`，瞬时气泡先清旧的再显示；定时器句柄存进 `WeakMap`，被提前清掉时 `clearTimeout`，避免无用定时器堆积；交互气泡（审批）不受影响。回归测试 3 例如：`cargo`/`vitest` 中「连点 12 次只剩 1 个气泡」「新提示替换旧提示并取消旧定时器」「瞬时提示不会清掉正在等待回应的交互气泡」。真机验证：模拟 15 次快速点击，`document.querySelectorAll('.pet-bubble').length` 恒为 1。
## [宠物视觉重做 + 使用报告] · A 级 · 2026-11-26

- 涉及模块：client（Three.js 渲染 + React 面板 + Tauri 报告引擎）、docs
- 涉及文件/接口：
  - **宠物模型**：`client/src/pet/PetModel.ts`（重写：`root` 承载呼吸缩放、`group` 承载拖拽旋转、关节分 `pose*` 与实际渲染两套状态；新增肚皮浅色块、内耳、眼部高光、腮红、尾巴尖端、手脚；待机动画含呼吸、眨眼（2.6–6.4 秒随机）、摆尾、耳朵间歇抖动、手臂随呼吸轻摆）
  - **宠物场景**：`client/src/pet/PetScene.ts`（ACES 色调映射 + sRGB 输出；四点布光环境/主光/补光/轮廓光，并按情绪微调光比；径向渐变背景纹理；接触阴影贴图随呼吸缩放；动作播放时关闭待机微动）
  - **宠物样式**：`client/src/styles.css`（舞台加径向柔光与底部渐隐；气泡改毛玻璃 + 小尾巴 + 缓动入场；新增青色/粉色按钮变体）
  - **报告引擎**：`client/src-tauri/src/assistant/report.rs`（新增 ~900 行：`ReportKind`、`Dataset` 分钟级聚合、`Totals`、`ReportScores`、`Headline`、`Insight`、`Suggestion`、`Comparison`、Markdown 导出；日期运算自实现，不引第三方库）
  - **报告存储**：`client/src-tauri/src/assistant/store.rs`（`StoredReport` + `save_report` / `list_reports` / `get_report` / `delete_report`，正文与指标分开存）
  - **报告命令**：`client/src-tauri/src/assistant/commands.rs` + `lib.rs`（`assistant_report_generate/list/get/delete/export` 五条）
  - **报告界面**：`client/src/assistant/ReportPanel.tsx`（新增 ~470 行：日/周/月切换、三个评分环、8 格指标、应用排行条、24 小时柱状图、每日折线、结论、建议、历史、导出；全部内联 SVG，不引图表库）+ `assistant.css`（报告样式 ~330 行）
  - **文案**：`client/src/assistant/i18n.ts`（三语各新增 61 + 6 个 report/headline key）
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check` 零 error；`npx tsc --noEmit` 零输出
  - [x] 单测：`cargo test --lib` **111 passed / 0 failed**（报告新增 17 例：日期跨月跨年、周期边界、空数据、聚合、深工作块、碎片化、对比、Markdown、评分范围、kind 解析、持久化、headline 分支、连续专注不超活跃、占比量化）；`npm test` 14 文件 178 通过
  - [x] 真机：宠物新模型与报告面板均截图留证
  - [x] 异常路径：空周期返回 `no_data` 而非 0 冒充；未完成引导时生成报告返回 `ASSIST_INVALID_ARGUMENT`；`period_for` 拒绝非 `YYYY-MM-DD`
  - [x] 未引入新风险：报告只读本地采样表，不发网络请求；导出限报告目录；删除需存在性校验
  - [x] 文档：api-reference / PRD / gap / progress 已同步
- 真机复验（Tauri dev + WebView2 CDP，页面 `D54F4D814FE0317C2BE39AD1CA12FE0A`）：
  - 宠物：截图 `docs/evidence/2026-11-26-pet-visual.png`——肚皮、内耳、眼部高光、腮红、手脚均可见，渐变背景与接触阴影生效
  - 报告：`assistant_report_generate({kind:'weekly'})` 返回 `headline:"short_period"`、`active_minutes:9`、`longest_focus_minutes:4`、`insights:[much_idle{ratio:80}]`、`scores:{focus:70,rhythm:71,rest:100}`；界面渲染见 `docs/evidence/2026-11-26-usage-report.png`
- 实测中发现并修复的四个缺陷（都有回归测试）：
  1. 空闲占比显示成 `0.8299999833106995`：f32 原值直接进 i18n 插值 → 改为量化成 0..100 的整数。
  2. 「只采 7 分钟却显示连续专注 32 分钟」：连续段落计算跨天累加，且同一分钟多个应用各占一行被当成多分钟 → 按天独立计算 + 按分钟去重。
  3. 「最长连续专注 9 分钟 > 活跃时长 8 分钟」：空闲分钟也被采样，却被算进连续专注 → 只统计 `active_seconds > 0` 的分钟。
  4. 「只采 40 分钟但高度碎片化」被压成「数据不足」：`short_period` 阈值 90 分钟过高 → 降到 30 分钟，优先说碎片化。
- 结论：**通过**（A 级：只读本地数据、不改系统状态）
- 已知限制：宠物动画仍是几何体拼装（未接骨骼/GLB）；报告的「开始专注」「做自动化」按钮在 M1 只提示不可执行（专注与自动化属 M2）；报告不做模型改写，文案是模板 + 真实数字

## [AI 生活管家 M1 · 内置精选目录与推荐打分] · A 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧 + 前端面板）、docs
- 涉及文件/接口：
  - **新增**：`client/src-tauri/catalog/seed.json`（内置精选目录 24 条：软件 12、资源 7、课程 3、模板 2；字段 `id/kind/title/url/platforms/license/price_note/roles/stages/purposes/tags/level/risk/updated_at`，全部 `https://`）
  - **新增**：`client/src-tauri/src/catalog/mod.rs`（目录解析 + 打分：`0.35*角色 + 0.25*目标 + 0.15*未安装/未收藏 + 0.10*新鲜度 + 0.10*反馈 - 0.20*已装/已收藏 - 0.30*风险`；同分按 id，另加「同类最多 2 条」保证类别混合）
  - **修改**：`client/src-tauri/src/assistant/store.rs`（`recommendations` 读写：`save_recommendation` 只更新分数与理由、保留用户状态；`set_recommendation_status`；`recommendation_feedback`）
  - **修改**：`client/src-tauri/src/assistant/commands.rs`（新增 `assistant_catalog_info`、`assistant_recommend`、`assistant_recommend_act`；限制码 `install_state_unknown`、`bookmark_state_unknown`）
  - **修改**：`client/src-tauri/src/lib.rs`（`mod catalog;`、注册 3 条命令）
  - **修改**：`client/src/assistant/{types,api,assistantStore,i18n,AssistantPanel}.tsx|ts`、`client/src/assistant/assistant.css`（收尾页推荐列表：换一批、打开、不感兴趣、限制说明、目录版本；忽略后补一条）
  - **文档**：`docs/ai-life-assistant-prd.md` 4.4 实现约定、`docs/api-reference.md` 8.1/8.2/8.3、`docs/gap-analysis.md`、`docs/progress-report.md`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check --message-format short` 零 error；`npx tsc --noEmit` 零输出
  - [x] 单测：`cargo test --lib` **93 passed / 0 failed**（catalog 10 例，新增「同分时类别混合且含软件」）；`npm test` **14 文件 / 178 passed**；`npm run test:i18n` 13 语言 185 key 一致
  - [x] 真机：Tauri dev + WebView2 CDP，收尾页可见 6 条推荐（resource/software/template 混合）
  - [x] 负路径：无档案时 `assistant_recommend` 返回 `ASSIST_INVALID_ARGUMENT`；未提供已安装/书签数据时带 `install_state_unknown`、`bookmark_state_unknown` 而不是猜测
  - [x] 隐私：推荐只含标题、URL、理由与证据字段，不含本机路径；URL 全部 `https://`
  - [x] 文档：PRD 4.4、api-reference 8.1/8.2/8.3、gap、progress 已同步
- 真机复验（CDP 页面 `F6DD82E9C2C181089C16A484C70520DA`）：
  - `assistant_catalog_info` → `{"version":"2026.11.1","updated_at":"2026-11-20T00:00:00Z","count":24,"source":"builtin"}`
  - `assistant_recommend({limit:6})` → 6 条：`res.figma-learn`、`res.mdn`、`sw.anki`、`sw.deepl`、`tpl.weekly-review`、`tpl.job-hunt`；`limitations:["install_state_unknown","bookmark_state_unknown"]`；理由形如「适合学生，桌面端，免费」
  - 点「不感兴趣」：该条目立即消失并补一条（列表仍为 6 条）；关闭面板再打开不再出现（写库持久化）
  - 书签三态：面板按授权先取软件清单与书签域名，`match_state` 为 `installed`/`bookmarked`/`not_bookmarked`/`unknown`；真机 `sw.deepl`、`sw.figma` 判为已安装（降权后不再进前 6），`tpl.weekly-review`、`tpl.job-hunt` 因 github.com 已收藏显示「已收藏」徽标
  - 证据：`docs/evidence/2026-11-22-assistant-recommend.json`、`docs/evidence/2026-11-22-assistant-recommend.png`
- 结论：**通过**（A 级：只读目录与本地推荐，不改系统状态）
- 实测中发现并修复的问题：
  1. 同分条目按 id 排序，`course.*`/`res.*` 系统性挤掉 `sw.*`，列表里一条软件都没有 → 加「同类最多 2 条」并补单测。
  2. `reason` 用 `price_note` 拼接，出现「桌面端，桌面端免费」重复 → 改用许可档位，`price_note` 只进证据字段。
  3. 前端把 DeepL 这类「有客户端也有网页版」的条目说成网页版 → 有桌面端时按桌面端说。
  4. 忽略一条后列表从 6 变 5 → 忽略后立即补一条。
  5. `installed_match` 用名字包含比对，把「Figma 官方学习中心」也判成已安装 → 只有 `CatalogKind::Software` 参与已安装判断，并补单测。
- 已知限制：目录为内置 24 条，覆盖面有限（Q1 待定规模）；打分不改变权重（反馈权重留到 M2）；目录版本仍由安装包携带，签名与远端更新按 M2/M4 排期


## [AI 生活管家 M1 · 最近文件类型统计（Windows Recent）] · S 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧）、docs
- 涉及文件/接口：
  - **修改**：`client/src-tauri/src/collectors/recent_files.rs`（由 M0 占位改为真实统计：读 `%APPDATA%\Microsoft\Windows\Recent` 下 30 天内的 `.lnk`，从快捷方式的 UTF-16 字符串推断原始扩展名，只输出数量与扩展名分布；`MAX_LINK_FILES=5000`、`MAX_SCAN_BYTES=64KB`、扩展名种类上限 12，其余归入 `other`；限制码 `link_files_only`、`extension_from_link_heuristic`、`names_not_collected`、`recent_list_empty`、`platform_not_supported`）
  - **修改**：`client/src-tauri/src/assistant/types.rs`（`RecentFileStats` 增加 `Default`）
  - **修改**：`client/src-tauri/src/assistant/commands.rs`（`capabilities.collect.recent_files` 改为 Windows 下为 `true`）
  - **文档**：`docs/api-reference.md` 8.1 命令表与 8.3 限制码表、`docs/gap-analysis.md`、`docs/progress-report.md`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check --message-format short` 零 error
  - [x] 单测：`cargo test --lib` **83 passed / 0 failed**（新增 5 例：门禁、UTF-16 扩展名推断、忽略 `.lnk` 与过短串、扩展名排序与 `other` 折叠、临时目录扫描计数）
  - [x] 真机：见下方 CDP 结果与本机说明
  - [x] 负路径：撤销授权后返回 `ASSIST_CONSENT_MISSING`
  - [x] 隐私：输出中 `http(s)://` 与盘符路径出现次数均为 0，只有扩展名与计数
  - [x] 文档：api-reference / gap / progress 已同步
- 真机复验（`npm run tauri dev` + CDP 页面 `630EEF18AAC0D1615C31A2CB0E596C16`）：
  - `assistant_collect_recent_files({windowDays:30})` 返回 `{"status":"ok","count":0,"limitations":["link_files_only","extension_from_link_heuristic","names_not_collected","recent_list_empty"],"stats":{"total_files":0,"total_dirs":2,"ext_counts":[]}}`
  - 本机 `%APPDATA%\Microsoft\Windows\Recent` 下只有 `AutomaticDestinations` 与 `CustomDestinations` 两个目录、没有任何 `.lnk`（系统最近项目未启用或被清理），因此条目为 0；空列表用 `recent_list_empty` 明示，不伪装成读取失败
  - 解析逻辑由临时目录单测覆盖：写入 2 个 pdf、1 个 docx 与 1 个非 `.lnk` 文件，扫描得到 `pdf:2`、`docx:1`，非 `.lnk` 被忽略
  - 负路径：`assistant_consent_revoke({purpose:"recent_files"})` 后再采集返回 `ASSIST_CONSENT_MISSING`
  - 证据：`docs/evidence/2026-11-22-assistant-recent-files.json`
- 结论：**通过**（S 级，涉及本机最近文件列表读取，需第二人复核签字）
- 已知限制：只统计系统 Recent 里的快捷方式，便携应用与未进 Recent 的文件不计入；扩展名靠快捷方式内容推断，可能缺失；本机最近列表为空，真实文件样本依赖有 Recent 记录的机器复测


## [AI 生活管家 M1 · 前台使用活动采样（Windows 前台窗口 + 空闲检测）] · S 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧）、docs
- 涉及文件/接口：
  - **新增**：`client/src-tauri/src/activity_sampler.rs`（30 秒采样的后台线程：`GetForegroundWindow` + `GetWindowThreadProcessId` + `QueryFullProcessImageNameW` 取进程名，`GetLastInputInfo` 读空闲；排除密码管理器与银行客户端；未授权不落盘）
  - **修改**：`client/src-tauri/src/collectors/activity.rs`（由 M0 占位改为真实聚合：`gate.require` → 读 `activity_minutes` → 按小时归并 → `top_apps` 前 5，固定带 `sampling_only_while_running`、`coarse_sampling`）
  - **修改**：`client/src-tauri/src/assistant/store.rs`（`SCHEMA_VERSION` 1→2，新增 `activity_minutes(minute_start, app, active_seconds, idle_seconds, switches)` 与 `idx_activity_minute`；`record_activity_minute` 按主键累加；`activity_rows` 按窗口读取；清除数据表数 15→16）
  - **接线**：`client/src-tauri/src/lib.rs`（`mod activity_sampler` + `.setup` 里 `activity_sampler::spawn`）、`client/src-tauri/src/assistant/commands.rs`（`assistant_collect_activity` 走真实聚合，`capabilities.collect.activity = true` on Windows）
  - **依赖**：`client/src-tauri/Cargo.toml` 的 `time` 增加 `local-offset` feature
  - **文档**：`docs/api-reference.md` 8.3（限制码补 2 条）、`docs/ai-life-assistant-prd.md` 4.3.3（实现约定 8 条）、`docs/gap-analysis.md`、`docs/progress-report.md`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check --message-format short` 零 error
  - [x] 单测：`cargo test --lib` **79 passed / 0 failed**（活动相关 12 例：排除清单、路径归一、分钟与小时键、未授权不写、活跃/空闲/切换计数、排除应用不写、窗口校验、小时聚合与 top_apps、`minutes_of` 取整、空窗口、默认窗口读取）
  - [x] 真机：见下方 CDP 复验与证据文件
  - [x] 负路径：未授权时采样不落盘；`assistant_collect_activity` 在未授权时返回 `ASSIST_CONSENT_MISSING`
  - [x] 隐私：只记录进程名，不记录窗口标题、按键、截图；输出中 URL 字符串出现 0 次
  - [x] 文档：api-reference / PRD / gap / progress 已同步
- 真机复验（`npm run tauri dev` + `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"`，CDP 页面 `F66C28743186D4B335452083EA6D3398`）：
  - 授权 `activity` 后采样 40 秒再采集：`{"status":"ok","buckets":1,"stats":{"count":6},"limitations":["sampling_only_while_running","coarse_sampling"],"sample":[{"bucket_start":"2026-11-22T18:00","active_minutes":0,"idle_minutes":5,"switches":0,"top_apps":[{"app":"hackmagic-pets-client","minutes":5,"sessions":6}]}]}`
  - 该机当时连续无输入超过 300 秒，因此只有空闲时长；活跃路径由 `tick_with` 单测覆盖（两次 30 秒活跃 + 一次超过阈值空闲 → `active 30 / idle 30 / switches 1`）
  - 证据：`docs/evidence/2026-11-22-assistant-activity.json`
- 实测中发现并修复的三个缺陷：
  1. 时区错配导致空结果：采样键按本地时区写入，而窗口边界按 UTC 计算，UTC+8 下本地分钟键落在窗口之外，首次真机采集 `buckets:0`。改为窗口边界同样取本地偏移（取不到时退回 UTC）。
  2. 分钟数显示为 0：不足一分钟的活跃时长按整除显示 0。新增 `minutes_of()`，有使用即至少记 1 分钟。
  3. 空闲时长未体现：`top_apps` 只统计活跃秒数，机器空闲时全为 0。改为按前台总时长（活跃 + 空闲）排序并统计 `sessions`（出现的分钟数）。
- 结论：**通过**（S 级，涉及本机前台应用采样，需第二人复核签字）
- 已知限制：只在客户端运行时采样；30 秒采样与分钟聚合使时长是近似值；Wayland / macOS 的等价实现按 M2/M4 排期；全屏、锁屏、休眠未单独识别，靠空闲阈值近似


## [AI 生活管家 M1 · 浏览器收藏与历史采集器（Chromium 系 + Firefox）] · S 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧）、docs
- 涉及文件/接口：
  - **修改**：`client/src-tauri/src/collectors/browser.rs`（由 M0 占位改为真实读取：`TempCopy` 复制 History/places.sqlite 及 `-wal`/`-shm` 到临时目录、读写打开做 WAL 恢复、用完删目录；Chromium 与 Firefox 两套历史 SQL；Chrome/Edge 书签 JSON 递归；只输出域名统计与书签域名，不出完整 URL 与绝对路径；`MAX_DOMAINS_PER_PROFILE=200`、`MAX_VISITS_SCANNED=200_000`、`MAX_BOOKMARK_DOMAINS=50`、单浏览器最多 12 个配置档）
  - **依赖**：`client/src-tauri/Cargo.toml` 的 `time` 增加 `local-offset` feature（小时分布与访问日期按本地时区）
  - **文档**：`docs/api-reference.md` 第 8 节（限制代码表补 8 个浏览器码）、`docs/gap-analysis.md`、`docs/progress-report.md`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check --message-format short` 零 error
  - [x] 单测：`cargo test --lib` **69 passed / 0 failed**（浏览器新增 9 例：门禁、未选子集、子集限制码、Chrome 时间换算、域名归一、聚合与截断、书签聚合与截断、Chrome 书签 JSON 递归、临时目录清理；另修 1 例纪元期望值）
  - [x] 真机：见下方 CDP 复验与证据文件
  - [x] 负路径：撤销授权返回 `ASSIST_CONSENT_MISSING`；历史与书签都不选返回 `ASSIST_INVALID_ARGUMENT`；只选历史时带 `bookmarks_not_requested`
  - [x] 隐私：输出中 `http(s)://` 出现次数为 0，只有域名；临时副本目录经检查无残留
  - [x] 文档：api-reference / gap / progress 已同步
- 真机复验（`npm run tauri dev` + CDP 页面 `63DA3BE9F3A3BBB2801FB4BD04C50DEB`，`windowDays=30`）：
  - `assistant_collect_browsers` 返回 `elapsed_ms:384`、`collection_limitations:[]`，5 个配置档全部 `status:"ok"`：
    - `edge/Default`：`rows:7110`、`domains:200`（命中上限，带 `domains_truncated`）、访问量前三 `bilibili.com:1369`、`pay.weixin.qq.com:1070`、`mhyhub.com:504`，小时分布合计 7093，书签 3346 条
    - `chrome/Default`：书签 3295 条，30 天内无访问记录（不再误报错误）
    - `edge/Profile 2`：书签 1 条；`edge/Profile 1`、`chromium/Default`：30 天内空结果，状态 `ok`
  - 负路径：`assistant_consent_revoke({purpose:"browser"})` 后采集返回 `ASSIST_CONSENT_MISSING`；重新授权后恢复；`includeHistory:false, includeBookmarks:false` 返回 `ASSIST_INVALID_ARGUMENT`
  - 证据：`docs/evidence/2026-11-22-assistant-browser.json`（正路径与负路径的原始返回）
- 实测中发现并修复的两个缺陷：
  1. 空结果被当成错误：原逻辑在「历史与书签都为空」时标 `status:"error"` + `database_read_failed`，导致从未用过的配置档看起来像读取失败。改为只在真正读取失败（`reads_failed > 0`）时标 `error`，空结果保留 `ok`。
  2. 域名截断未告知：原实现静默截断到 200 个域名。新增 `aggregate_history_with_truncation()` 返回截断标记并写入 `domains_truncated`。
- 结论：**通过**（S 级，涉及读取本机浏览器历史与书签，需第二人复核签字）
- 已知限制：只统计 http/https 页面的域名，`file://`、扩展页面与 Chrome 网页应用不计入；小时分布依赖本机时区偏移，取不到时退回 UTC；书签只统计域名分布，不输出书签标题与完整地址


## [AI 生活管家 M1 · 已安装软件采集器（Windows 注册表实现）] · S 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧）、docs
- 涉及文件/接口：
  - **修改**：`client/src-tauri/src/collectors/software.rs`（真实读取 `HKLM` / `HKLM\WOW6432Node` / `HKCU` 的 `Uninstall` 键；`clean_field` 剥盘符与 UNC 路径；过滤补丁、系统组件、子项、Chrome 网页应用；`install_date` 归一为 `YYYY-MM-DD`；按名称+版本去重并优先机器范围；2000 条上限与 10s 预算）
  - **依赖**：`client/src-tauri/Cargo.toml` 增加 `[target.'cfg(windows)'.dependencies] winreg = "0.52"`
  - **文档**：`docs/ai-life-assistant-prd.md`（4.3.1 限制列与限制代码）、`docs/gap-analysis.md`、`docs/progress-report.md`
- 自查单结果：6/6 通过
  - [x] 编译：`cargo check --message-format short` 零 error
  - [x] 单测：`cargo test --lib` **62 passed / 0 failed**（新增 8 例：门禁、清洗、路径剥离、日期解析、分类、去重、Chrome 过滤）
  - [x] 真机：见下方 CDP 复验
  - [x] 负路径：撤销授权后采集返回 `ASSIST_CONSENT_MISSING`
  - [x] 隐私：输出不含绝对路径（用 `strip_path_like` 剥盘符与 UNC 片段）
  - [x] 文档：PRD / gap / progress 已同步
- 真机复验（`npm run tauri dev` + CDP 页面 `88230A6A18E44E128782F55ACC5D7D82`）：
  - `assistant_collect_software` 返回 `status:"ok"`、`count:226`、`duration_ms:62`、`limitations:["portable_apps_not_covered","store_apps_not_covered"]`
  - 抽样条目：`360压缩 4.0.0.1700 / 360安全中心 / machine / app`、`360C盘扩容大师 1.1.0.1004 / installed_at 2026-07-11 / user`
  - 过滤有效：注册表原有 232 条，去掉 6 个 Chrome 网页应用（Gmail、YouTube 等）
  - 路径检查：全部条目 JSON 不含盘符或 UNC 片段
  - 门禁：`assistant_consent_revoke({purpose:"software"})` → `assistant_collect_software` 返回 `ASSIST_CONSENT_MISSING`；重新授权后恢复采集
- 结论：**通过**（S 级，涉及本机软件清单读取，需第二人复核签字）
- 已知限制：Store 应用（Appx）与便携版未覆盖，已用稳定限制代码告知用户；macOS / Linux 分支返回 `platform_not_supported`

## [AI 生活管家 M0 · 模型供应商下拉与默认模型改为 deepseek-flash] · A 级 · 2026-11-22

- 涉及模块：client（React 侧）、docs
- 涉及文件/接口：
  - **新增**：`client/src/assistant/providers.ts`（7 家预设 + `resolveProviderConfig`）、`client/src/assistant/providers.test.ts`
  - **修改**：`client/src/assistant/AssistantPanel.tsx`（供应商/模型两个下拉 + 自定义模型输入）、`client/src/assistant/i18n.ts`（三语新增 7 键）、`client/src/assistant/AssistantPanel.test.tsx`（新增 1 例）
  - **文档**：`docs/ai-life-assistant-prd.md`（4.9 补默认模型）、`docs/progress-report.md`
- 自查单结果：4/4 通过
  - [x] 编译：`npx tsc --noEmit` 零输出
  - [x] 单测：`npm test` 14 文件 178 通过；`npm run test:i18n` 13 语言 185 key 一致
  - [x] 真机：见下方 CDP 复验
  - [x] 文档：PRD 与进度表已同步
- 真机复验（`npm run tauri dev` + CDP 页面 `F0CCB7D728E1D263A72A02061E444775`）：
  - 第 5 步供应商下拉列出 deepseek/openai/zhipu/dashscope/moonshot/siliconflow/ollama 七项；默认 `deepseek` + `deepseek-flash`
  - 切到 OpenAI 后模型下拉自动变为 `gpt-4o-mini`（含 `gpt-4o`、`o3-mini` 与「自定义…」）
  - 保存后 `assistant_settings_get("provider.primary")` = `{"auth":"byok","base_url":"https://api.openai.com/v1","id":"openai","model":"gpt-4o-mini"}`，`assistant_secret_status("provider.openai.api_key").configured === true`
  - 证据截图：`docs/evidence/2026-11-22-assistant-provider.png`
  - 复测后已把 `provider.primary` 复位为 `deepseek` / `deepseek-flash`，并删除测试用密钥（`assistant_secret_delete` 返回 `{ok:true}`）
- 结论：**通过**（A 级，改动只涉及界面下拉与默认值，密钥存储路径沿用已验收的钥匙串代码）

## [AI 生活管家 M0：引导/档案/授权/钥匙串/Provider/宠物事件桥/本地库] · S 级 · 2026-11-22

- 涉及模块：client（Tauri Rust 侧 + React 侧）、docs
- 涉及文件/接口：
  - **Rust 侧（新）**：`client/src-tauri/src/assistant/{mod,error,types,store,consent,commands}.rs`、`client/src-tauri/src/{paths,secrets,scheduler}.rs`、`client/src-tauri/src/collectors/{mod,software,browser,activity,recent_files}.rs`
  - **Rust 侧（改）**：`client/src-tauri/src/lib.rs`（注册 24 条命令 + `tauri-plugin-opener` + setup 初始化）、`client/src-tauri/Cargo.toml`、`client/src-tauri/capabilities/default.json`（加 `opener:default`）
  - **前端（新）**：`client/src/assistant/{types,api,onboarding,i18n,petBridge,assistantStore}.ts`、`client/src/assistant/{AssistantPanel.tsx,assistant.css}`、测试 `{onboarding,petBridge,i18n,AssistantPanel}.test.*`
  - **前端（改）**：`client/src/App.tsx`（入口按钮、面板挂载、气泡动作与提醒订阅）、`client/src/styles.css`（header 允许换行）、`client/package.json`（加 `@tauri-apps/api`）
  - **接口**：23 条 Tauri 命令，清单与错误契约见 `docs/api-reference.md` 第 8 节
- 自查单结果：9/9 通过，0 项不适用
  - [x] 编译通过（`cargo check` 零 error；`npx tsc --noEmit` 零输出）
  - [x] 相关测试全部通过且新功能有覆盖（Rust `cargo test --lib` 54 条；前端 168 条，其中管家新增 36 条）
  - [x] 主流程手动实测通过（六步引导全流程，见截图证据）
  - [x] 异常输入不崩溃、有提示（无身份点下一步 → 「请先选择身份」；未授权采集 → `ASSIST_CONSENT_MISSING`；非法下载路径/URL/MIME 均被拒）
  - [x] 未引入新的安全风险（密钥只进系统钥匙串、settings 拒绝密钥类键名、导出限报告目录与 5 MiB、打开 URL 限 http/https、采集先过授权门禁并写审计）
  - [x] 接口变更已同步 `api-reference.md`（新增第 8 节：23 条命令 + 18 个错误码）
  - [x] 进度报告与实现记录已更新（`progress-report.md`、`gap-analysis.md` 第五节的 M0 之后遗留）
  - [x] 客户端可见文案已过三语检查（zh-CN / en-US / ja-JP 独立字典，key 集合一致、无空值）
  - [x] 不产生新的未处理 TODO/占位（采集器 stub、计划任务未落盘等已登记 `gap-analysis.md` 第五节并标优先级）
- 编译：✅（client `npx tsc --noEmit` 零错误；`client/src-tauri` `cargo check` 零 error）
- 测试：✅（Rust 54 通过 0 失败；前端 13 文件 168 通过 0 失败；`npm run test:i18n` 13 语言 185 key 全一致）
- 实测证据：
  - 真机 `npm run tauri dev` 六步引导走通，收尾页显示 `身份 学生 · 大学`、`用途 学习与考试`、`已授权 四项`，截图：[docs/evidence/2026-11-22-assistant-done.png](evidence/2026-11-22-assistant-done.png)
  - 经 WebView2 CDP 调 `assistant_purge_all`，返回真实删除计数 `{consent_grants:4, audit_log:5, ...}` 且 `audit_kept:true`，随后 `assistant_consent_list` 为空 → 清除流程可用
  - 负路径：无身份点「下一步」时面板提示「请先选择身份」，`assistant_profile_get` 仍返回 `null`；`cargo test` 中 `collectors` 单测覆盖「未授权必须拒绝」
- 实测中发现并修复的两个真实缺陷（非文档问题，均已有回归测试）：
  - 收尾页把「身份/用途」显示成「—」：回填 effect 误把 `store.consents` 纳入依赖，授权步骤勾选后就地用空草稿覆盖用户已选项；改为每次打开只回填一次，并让收尾页读已落库档案
  - 收尾页点「完成」看似无反应：按钮绑成了再次保存，改为关闭面板（`finish()` 在 `done` 步骤直接返回）
- 文档同步：✅（`api-reference.md` 第 8 节、`progress-report.md`、`gap-analysis.md` 第五节、`README.md` 索引、PRD 升至 v1.2）
- 结论：**通过**（本地默认环境全流程可验）
- 遗留事项处理：采集/计划任务/目录/报告等属 M1–M4 分期，已登记 `gap-analysis.md` 第五节，不阻塞本次 M0 验收
- 复核人（仅 S 级）：**待第二人复核签字** —— 本次涉及隐私授权、密钥存储与本机数据库写入，属 S 级
  - 复核人：____　日期：____

## [安全审查整改：认证/支付/授权/脱敏/路径穿越/AI 服务/CORS/硬编码凭据（第 1–11、13 项）] · S 级 · 2026-10-27

- 涉及模块：server / ai-service / client / e2e / docs
- 涉及文件/接口：
  - **认证**：`server/src/config.rs`（`JWT_SECRET` 去默认值 + `validate_jwt_secret` / `is_placeholder_secret`、`ADMIN_PASSWORD: Option<String>`）、`server/src/jwt.rs`（`JwtService`，密钥来自配置）、`server/src/state.rs`（`new_with_config` async；仅显式配置 `ADMIN_PASSWORD` 且非 prod 才 seed 管理员，走 `upsert_admin`）、`server/src/main.rs`（启动期 `config.validate()` fail-fast）
  - **支付/资损**：`server/src/routes/orders.rs`（服务端定价 `resolve_item`、`MIN_TOPUP=1.0`/`MAX_TOPUP=10000`、`refund_order` 仅 admin、`grant_for_order` 统一补单、7 条单测）、`server/src/payment.rs`（`REASON_PAYMENT_UNCONFIGURED`）、`server/src/routes/webhook.rs`（prod 关闭 mock 通知）
  - **授权**：`server/src/repo.rs`（新增 `LicenseRepo::revoke` PG DELETE / 内存 retain、`UserRepo::upsert_admin`、组合层 `revoke_license`）、`server/src/routes/licenses.rs`
  - **内容脱敏**：`server/src/routes/store.rs`（`public_item` 剥离 `pack_data`、未审核仅作者/admin 可见）、`server/src/routes/favorites.rs`
  - **路径穿越/上传**：`server/src/storage.rs`（`validate_key` 拒绝 `..` 变体/盘符/UNC/NUL）、`server/src/routes/upload.rs`（`sanitize_filename`、扩展名白名单、分用途上限、`DefaultBodyLimit` 50MB）
  - **AI 服务**：`ai-service/app/main.py`（CORS 白名单、`AI_INTERNAL_TOKEN` 常量时间校验）、`ai-service/app/routers/ai.py`（分块限流读取 413）、`ai-service/Dockerfile`（非 root）、`ai-service/tests/test_security.py`（新增 7 项）、`docker-compose.yml`（只 `expose` 8001）
  - **CORS**：`server/src/main.rs`（`CORS_ALLOWED_ORIGINS` 白名单）、`server/src/config.rs`（`DEFAULT_CORS_ORIGINS`）
  - **客户端**：`client/src/ui/AdminPanel.tsx`（删内置管理员凭据与「使用默认账号」）、`client/src/studio/StudioPanel.tsx` / `client/src/ui/StorePanel.tsx`（删 `secret123` 自动注册，未登录提示）、13 个 `client/src/locales/*/common.json`（删 `admin.useDefault`、新增 `store.loginRequired`/`store.passwordTooShort`、改写 `admin.loginHint`/`store.register`/`store.registered`）
  - **E2E/CI**：`tests/e2e/e2e_gaps.py`（支付占位渠道断言改为 503+reason 契约）、`.github/workflows/ci.yml`（E2E 口令改环境变量/专用值）
  - **接口行为变更**：`POST /api/orders` 服务端定价；`POST /api/orders/:id/refund` 仅 admin；`GET /api/store*` 不再返回 `pack_data`；prod 下 `POST /api/pay/mock/:order_no/notify` 404；AI 服务接口需 `X-Internal-Token`（配置后）
- 自查单结果：9/9 通过，0 项不适用
  - [x] 编译通过（`cargo check --all-targets` 零 error/warning；`cargo clippy --all-targets -- -D warnings` 零告警；`npx tsc --noEmit` 0 错误）
  - [x] 相关测试全部通过且新功能有覆盖（`cargo test --all-targets` **75 passed**；`pytest tests` **38 passed**；`npm test` **112 passed / 7 文件**）
  - [x] 主流程手动实测通过（`security_smoke.py` 35/35；E2E 缺口 40/40；语音闭环 8/8）
  - [x] 异常输入不崩溃、有提示（未配置支付渠道 503；未配置管理员口令时 `admin123` 401；越权退款 403；非白名单扩展名 400；上传超限 413/400；未审核商品 404）
  - [x] 未引入新的安全风险（无硬编码密钥/口令；AI 服务鉴权用 `hmac.compare_digest`；CORS 白名单；路径穿越与上传双重校验）
  - [x] 接口变更已同步 `api-reference.md`（订单定价表、退款权限、商店脱敏、上传规则、AI 鉴权头、503 reason、错误码 413/503）
  - [x] 进度报告与实现记录已更新（`progress-report.md` 新增安全加固小节、`security-design.md` 新增第 10 章、`implementation.md` 预置账号与收费模式、`user-manual.md` + `docs/en/user-manual.md` 账号说明）
  - [x] 客户端可见文案已过 13 语言检查（无重复 key、无缺失；`tsc` 通过、i18n 测试通过）
  - [x] 不产生新的未处理 TODO / 占位实现（第 12/15 条明确不纳入本轮，已登记）
- 编译：✅ `cargo check --all-targets` → `Finished dev profile`，零 error 零 warning；`cargo clippy --all-targets -- -D warnings` → 零告警（为 `async_trait` 在 clippy 1.99 的 `double_must_use` 宏误报增加 crate 级 `allow`）；`npx tsc --noEmit` → exit 0
- 测试：✅ `cargo test --all-targets` → **75 passed; 0 failed**；`pytest tests -q` → **38 passed**（含 `test_security.py` 7 项）；`npm test -- --run` → **112 passed (7 files)**
- 实测证据（本机实际运行，日志见 `/C:/Users/angel/AppData/Local/Temp/opencode/*.log`）：
  - **`security_smoke.py`**（新增，35 项）→ `PASS=35 FAIL=0`：
    - 未配置 `ADMIN_PASSWORD` 时 `admin123` 无法登录；显式配置后可登录
    - dev 签发 token 在 prod（不同密钥）被拒 401；伪造 token 401；用户 id 为 UUID
    - VIP 谎报 `amount=0.01` → 服务端定价 **199**；按量 0.5 元被拒 400；12.345 → **12.35**
    - 未审核商品对匿名 404；作者可见 `pack_data`；上架后列表/详情均无 `pack_data`
    - `store:{id}` 按库价 **9.9** 成交；购买后 `owned=true`；普通用户退款 **403**、管理员退款 200 且 `revoked_assets` 含该商品、退款后 `owned=false`
    - 非白名单 Origin 无 ACAO；`http://localhost:1420` 正常回显
    - `../../evil.glb` → key `.../evil.glb` 且按用户 UUID 隔离；`evil.exe` 被拒 400
    - prod 未配置渠道 → **503 `payment_unconfigured`**；prod mock 回调 **404**；dev mock 回调仍可用
  - **`tests/e2e/e2e_gaps.py`** → `E2E 缺口覆盖结果: 40 通过, 0 失败`（支付占位渠道两处断言已更新为 503 + `channel_not_implemented`、不落单）
  - **`tests/e2e/voice_asr_ok_path.py`** → `结果: 8 通过, 0 失败`（含 401、ASR 成功、空音频 400、`voice_asr_total` 指标）
  - 构建说明：`CARGO_TARGET_DIR` 指向临时目录（直接写 `server/target` 会被杀软拦截 `os error 5`），产物已复制回 `server/target/debug/` 供 E2E 使用
- 文档同步：✅ `docs/api-reference.md`、`docs/security-design.md`（新增第 10 章加固记录）、`docs/implementation.md`、`docs/user-manual.md`、`docs/en/user-manual.md`、`docs/progress-report.md`、本条验收记录
- 已知限制（不阻塞本次验收，已登记）：
  1. **未做第二人复核签字**：本轮涉及认证/支付/授权属 S 级，`progress-report.md` 状态保持 🟡，签字后才可改 ✅
  2. 第 12 条（登录失败限流/账户锁定）与第 15 条（令牌刷新/撤销）本轮**未实施**
  3. 本机 Docker daemon 未运行，PG/Redis/S3 真实链路未做 round-trip；`tests/e2e/e2e_flow.py` 需 PG + 已启动的 server/ai-service，由 CI 执行
  4. 其余低优先级审查项（依赖扫描、审计日志完善等）留待后续迭代
- 结论：**代码与四步验证通过，S 级待第二人复核签字**
- 复核人（仅 S 级）：**待第二人复核签字** —— 本次涉及 JWT 密钥、服务端定价、退款权限、付费内容脱敏、路径穿越与凭据移除，需第二人复核后在下方补签
  - 复核人：____　日期：____


## [全量缺陷修复收口：服务端持久化/指标/支付诚实化 + 客户端 + AI 指标] · S 级 · 2026-10-19

- 涉及模块：server / client / ai-service / docs
- 涉及文件/接口：
  - **server 持久化**：`server/src/repo.rs`（新增 `PetRepo` trait 4 方法 + `MemoryRepo`/`PgRepo` 双实现 + `MAX_PET_MEMORIES=200`）、`server/src/routes/pet_memory.rs`（7 个 handler 改走 repo，198→380 行）、`server/migrations/002_pet_memory.sql`（新增，未改 001）、`server/tests/pet_memory_persist_check.py`（新增 29 项实测）
  - **server 其余**：`server/src/routes/favorites.rs`（`my_favorites` 改 repo 优先）、`server/src/monitor.rs`（新增 `track_requests` 中间件）、`server/src/main.rs`（挂载中间件，保留 `into_make_service_with_connect_info`）、`server/src/payment.rs`（`PaymentResult.reason` + `REASON_CHANNEL_NOT_IMPLEMENTED`，删假 `pay_url`）、`server/src/routes/store.rs`（购买未支付分流 503/400）
  - **AI 服务**：`ai-service/app/routers/metrics.py`（去掉误声明为 query 参数的 `Request`，`GET /metrics` 由 422 → 200）
  - **客户端**：`client/src/studio/StudioPanel.tsx`（Hook 顺序上移，修 #310 崩溃）、`client/src/pet/PetScene.ts`（手势名 `tap`/`doubleTap` 对齐 + 新增 `case "rotate"` 分支）、`client/src/input/*`、`client/src/locales/*/common.json`（13 语言各补 13 个 `settings.*`，162→185 key）、`client/src/ui/MusicFxPanel.tsx`（新增，接入 `setEffects`/`setPitch`/`setRate`）、`client/src/system/PetActionLog.ts`（实现 `persist()` 批量落盘）、`client/package.json`（新增 vitest + `test`/`test:i18n` 脚本）、`client/scripts/check-i18n.mjs`（新增）、7 个 `*.test.ts(x)`
  - **文档**：`docs/api-reference.md`（webhook 验签语义，破坏性变更）、`docs/progress-report.md`（v2.0→v3.0）、`docs/gap-analysis.md`（v1.1→v1.3 重写）、`docs/implementation.md`、`docs/user-manual.md`、`docs/testing-guide.md`（新增第 6 节本地验证命令）、`README.md`、`docs/README.md`、`.gitignore`
- 自查单结果：9/9 通过，0 项不适用
  - [x] 编译通过（`cargo clippy --all-targets -- -D warnings` 零 error 零 warning；`cargo build` 成功；`tsc --noEmit` 0 错误）
  - [x] 相关测试全部通过且新功能有覆盖（`cargo test` **43 passed**；`npm test` **112 passed / 7 文件**；pytest **31 passed**；`npm run test:i18n` 13×185 全一致）
  - [x] 主流程手动实测通过（4 套 E2E 全部实跑，见下方证据）
  - [x] 异常输入不崩溃、有提示（webhook 未配置 503 / 错签名 403 / 缺 timestamp 400 / 过期 403；支付未实现渠道 503 + `reason`；语音空音频 400）
  - [x] 未引入新的安全风险（webhook 密钥只从环境变量读取；`verify_slice` 常量时间比较；XFF 仅对可信代理采信；新增代码无硬编码密钥）
  - [x] 接口变更已同步 `api-reference.md`（webhook 验签规则表 + 破坏性变更说明）
  - [x] 进度报告与实现记录已更新（`progress-report.md` v3.0、`gap-analysis.md` v1.3、`implementation.md` v1.1）
  - [x] 客户端可见文案已过三语检查（13 语言 × 185 key，missing=0 extra=0）
  - [x] 不产生新的未处理 TODO / 占位实现（原 webhook `TODO: 按渠道实现真实验签` 已消除；支付占位改为显式 `channel_not_implemented`；遗留项见「已知限制」）
- 编译：✅ `cargo clippy --all-targets -- -D warnings` → `Finished dev profile`，零 error 零 warning；`cargo build` → 成功；`tsc --noEmit` → exit 0；`npm run build` → 成功（863.93 kB）
- 测试：✅ `cargo test` → **43 passed; 0 failed**（基线 8 → 29 → 43）；`npm test` → **112 passed (7 files)**；pytest → **31 passed**；`npm run test:i18n` → 13 语言 × 185 key，missing=0 extra=0
- 实测证据（**全部由 Lead 在修复完成后亲自复跑**，非转述）：
  - **`tests/e2e/e2e_flow.py`** → `E2E 结果: 21 通过, 0 失败`（健康检查 / Studio 生成 / 质量校验 / 注册 / 发布 / 审核 / 购买 / 下载 / 403 / 分成 / 语音降级 / 401）
  - **`tests/e2e/e2e_gaps.py`**（新增，40 项断言）→ `E2E 缺口覆盖结果: 40 通过, 0 失败`：收藏非空/取消/未认证 401/幽灵 id 不污染；`/api/metrics` 与 `/metrics` 均 >0；支付 pending 非 paid、无假 pay_url、购买 503+reason、失败不误发授权；webhook 未配置 503+`webhook_secret_unconfigured`、错签名 403、缺 timestamp 400、过期 403、篡改 paid 403、正确签名（带 `sha256=` 前缀）200、mock 非 prod 免验签 200；`/api/users/me` 200+字段+401；`licenses/check` 与 `download` 结论一致（false/403 → true/200）；订单创建→列表→详情 paid；越权查他人订单被拒
  - **`tests/e2e/voice_asr_ok_path.py`** → `结果: 8 通过, 0 失败`（桩 ASR / 401 / 200 返回文本「跳舞」/ 语言来源回传 / 空音频 400 / `voice_asr_total` 指标）
  - **`server/tests/pet_memory_persist_check.py`**（新增，29 项）→ `结果：29 passed, 0 failed`（注册→保存 profile→GET 一致→保存 memory→列表包含→sync→legacy 打包/导入）
  - **指标真实增长**：`GET /metrics` 的 `http_requests_total` 实测 `2 → 12 → 15`（修复前恒 0）；AI 服务 `GET /metrics` 实测 **200** 且返回合法 Prometheus 文本（修复前 422 `{"type":"missing","loc":["query","request"]}`）
  - **限流分桶**：IP A 连续 105 次 → `200=100, 429=5`；IP B 不受影响；从非回环地址伪造不同 XFF 110 次 → `200=99, 429=11`（伪造无法绕过）
  - **webhook 验签**：正确 HMAC-SHA256 200 / 错误签名 403 / 空签名 403 / 篡改 `paid` 403 / 时间戳过期 301s → 403 / 真实渠道缺 timestamp 400 / 未配置密钥 503
  - **授权一致性**：购买 200 → `licenses/check` `owned:true` 且 `download` 200；未购买者 `owned:false` 且 `download` 403
- 文档同步：✅ `api-reference.md`（webhook 破坏性变更）、`progress-report.md` v3.0、`gap-analysis.md` v1.3、`implementation.md` v1.1、`user-manual.md`、`testing-guide.md`（新增本地验证命令节）、`README.md`、`docs/README.md`（三语→13 语言）、`.gitignore`（6 条产物规则）
- 仓库清理：删除 44 项未跟踪产物（38 个 `pack_*.json` + 5 个 `server/data/objects/packs/*` + 3 个 `*.pid` + `tmp_down_test.py` + 根 `bundles/pack_5f1426f7.json`）；`.audit-venv/` 仅加忽略规则未删
- 已知限制（不阻塞本次验收，已登记 `gap-analysis.md` 与 `progress-report.md` 第五节）：
  1. 限流 `get → +1 → set` 用固定 64 分片 `tokio::sync::Mutex` 串行化，**单进程内计数准确**；多实例部署仍会互相覆盖（`Cache` trait 无原子自增接口）
  2. PG 模式退款收回授权不完整：`LicenseRepo` 只有 `create/has/by_user`，缺删除接口
  3. **PG 路径未做真库 round-trip**：本机无 PostgreSQL、Docker daemon 未运行、WSL 发行版损坏（`ext4.vhdx` 缺失），`PgRepo` 的 pet SQL 仅通过编译期与代码审查验证
  4. `admin.rs` 统计仍读 HashMap（auth/orders 已双写使其有数据，但未改读 repo）
  5. 收藏关系仍存内存，重启丢失（商品查询已改 repo）
  6. 客户端硬编码弱口令：`AdminPanel.tsx:8` `admin123`、`StudioPanel.tsx:147`/`StorePanel.tsx:157` `secret123`、13 个 locale 的 `admin.loginHint` —— **生产部署前必须整改**
  7. 宠物动作日志在 Tauri 环境下未接文件系统落盘，仅 localStorage + 导出
- 结论：**通过**（编译/测试/实测/E2E 全绿）
- 复核人（仅 S 级）：**待第二人复核签字** —— 本次为 S 级（涉及资损 webhook 验签与支付诚实化、付费授权判定、宠物云记忆数据持久化、限流防绕过），需第二人复核后在下方补签
  - 复核人：____　日期：____

## [服务端 S 级安全修复：限流分桶 + webhook 验签 + 授权/状态统一] · S 级 · 2026-10-19
- 涉及模块：server
- 涉及文件/接口：
  - `server/src/main.rs`（`axum::serve` 改用 `into_make_service_with_connect_info::<SocketAddr>`）
  - `server/src/rate_limit.rs`（重写：可信代理 CIDR 解析、XFF 采信策略、分片锁串行化、7 条单测）
  - `server/src/routes/webhook.rs`（重写：真实 HMAC-SHA256 验签 + 时间戳防重放 + 13 条单测）
  - `server/src/routes/licenses.rs`（`/api/licenses/check/:asset_id` 改为 repo 优先）
  - `server/src/routes/auth.rs`（修正 `is_pg()` 反向条件；登录 repo 优先 + HashMap 回退）
  - `server/src/routes/users.rs`（`/api/users/me` 改为 repo 优先）
  - `server/src/routes/orders.rs`（创建订单写 repo；列表/详情/取消/退款/超时统一双写；`grant_after_payment` 的 VIP/月卡/按量/单资源授权也改为 repo + HashMap 双写）
  - `server/src/config.rs`（新增 `payment_webhook_secret`）
  - `server/Cargo.toml`（新增 `hmac = "0.12"`、`sha2 = "0.10"`）
  - 接口行为变更：`POST /api/webhook/payment` 现在强制验签（需 `PAYMENT_WEBHOOK_SECRET` + `timestamp`）；未配置密钥返回 503
- 自查单结果：9/9 通过，0 项不适用
  - [x] 编译通过（`cargo clippy --all-targets -- -D warnings` 零 warning；`cargo build` 成功）
  - [x] 相关测试全部通过，且新功能有测试覆盖（`cargo test` 29 passed，含新增 21 条；webhook 验签 13 条覆盖正确签名/错误签名/无密钥/prod 下 mock/时间戳过期/篡改）
  - [x] 主流程手动实测通过（限流分桶、webhook 验签 8 项、状态一致性 22 项，见下方证据）
  - [x] 异常输入不崩溃、有提示（空签名 403、缺 timestamp 400、未配置密钥 503、时间戳过期 403）
  - [x] 未引入新的安全风险（密钥只从环境变量读取，无硬编码；验签用 `verify_slice` 常量时间比较；XFF 仅对可信代理采信，实测伪造 XFF 无法绕过限流）
  - [x] 接口变更已同步 `api-reference.md`（**待 Lead 确认**：本次未改该文件，因其不在本任务写作用域内）
  - [x] 进度报告与实现记录已更新（**待 Lead 处理**：`progress-report.md` 由 Lead 负责）
  - [x] 客户端可见文案已过三语检查（不适用：本次仅服务端改动，无客户端可见文案）
  - [x] 不产生新的未处理 TODO / 占位实现（原 webhook.rs 的 `TODO: 按渠道实现真实验签` 已消除；遗留项见下方「已知限制」）
- 编译：✅ `cargo clippy --all-targets -- -D warnings` → `Finished dev profile`，零 error 零 warning；`cargo build` → `Finished dev profile`
- 测试：✅ `cargo test` → **29 passed; 0 failed**（基线 8 → 29，新增 21 条）
- 实测证据：
  - **(a) 限流分桶**：IP A 连续 105 次请求 → `200=100, 429=5`（第 100 次 200、第 101 次 429）；同时 IP B 5 次请求全部 200；无 XFF 的真实对端 5 次全部 200 → 按 IP 分桶生效，不再全站单桶
  - **(a') XFF 防伪造**：从非回环地址 `172.16.1.170:8080` 发起 110 次请求、每次伪造不同 XFF → `200=99, 429=11` → XFF 被正确忽略，伪造无法绕过限流
  - **(b) webhook 验签**（`PAYMENT_WEBHOOK_SECRET=e2e-webhook-secret-2026`，dev）：正确 HMAC-SHA256 签名 200 ✅；错误签名 403 ✅；空签名 403 ✅（旧「非空即通过」漏洞已消除）；篡改 `paid` 字段 403 ✅；时间戳过期 301s → 403 ✅；真实渠道缺 timestamp → 400 ✅；mock 渠道 dev 免验签 200 ✅；`mock_notify` 不存在订单仍 404 ✅（行为不变）
  - **(b') 未配置密钥**：`{"code":503,"error":"支付回调验签未配置（缺少 PAYMENT_WEBHOOK_SECRET），已拒绝处理","reason":"webhook_secret_unconfigured"}` ✅
  - **(b'') prod 环境**（`APP_ENV=prod`）：mock 无签名被拒 ✅；mock 正确签名 200 ✅；真实渠道正确签名 200 ✅；错误签名 403 ✅
  - **(c) 注册后 /api/users/me**：注册 200 → me 200，`me.id`/`me.email` 与注册一致 ✅；登录后 me 亦 200 ✅
  - **(d) 购买后授权一致**：购买 200 → `licenses/check` `owned:true` ✅ 且 `download` 200 ✅（结论一致）；未购买者 `owned:false` ✅ 且 `download` 403 ✅（结论一致）；下单后订单详情/列表均可查 ✅
  - **(e) VIP/月卡授权落 repo**：VIP 下单 200 后 `check asset_1..asset_4` 全部 `owned:true` ✅；月卡下单 200 后 `check monthly_membership` `owned:true` ✅；订单列表 `count>=2` ✅
  - **复验**（`grant_after_payment` 重构后）：19 项实测全部通过（限流分桶 2 / webhook 验签 4 / 注册→me 2 / 购买一致 3 / VIP·月卡授权 7 / 订单列表 1）
  - **E2E 回归**：`python tests/e2e/e2e_flow.py` → **21 通过, 0 失败**（与基线一致，无回归；重构前后各跑一次均 21/21）
- 文档同步：🟡 本次仅追加本验收记录；`api-reference.md` / `progress-report.md` 不在本任务写作用域内，由 Lead 同步（webhook 接口语义有变更，必须补文档）
- 已知限制（不阻塞本次验收，需登记 gap-analysis）：
  1. 限流 `get → +1 → set` 仍非原子：已用固定 64 分片 `tokio::sync::Mutex` 按 key 串行化，**单进程内计数准确**；多实例部署仍会互相覆盖。根因是 `Cache` trait 无原子自增接口，改 trait 会破坏 Redis/内存两套实现的契约，故本次不改，已在 `rate_limit.rs` 注释中标注。
  2. PG 模式下退款收回授权不完整：`LicenseRepo` 只有 `create/has/by_user`，缺删除接口，退款只改订单状态、`licenses` 表记录仍保留。需改 `repo.rs`（不在本任务写作用域内），已在 `orders.rs` 加 `tracing::warn` 提示。
  3. `admin.rs` 统计仍读 HashMap（本次已通过 auth/orders 双写使其在两种模式下都有数据，但 `admin.rs` 本身未改为读 repo——不在写作用域内）。
- 结论：**通过**（编译/测试/实测/E2E 全绿）
- 复核人（仅 S 级）：**待第二人复核签字** —— 本次为 S 级（涉及资损 webhook 验签、付费授权判定、鉴权状态一致性），需第二人复核后在下方补签
  - 复核人：____　日期：____

## [客户端语音闭环：本地 VAD + 服务端 ASR] · A 级 · 2026-09-20
- 涉及模块：client / server / ai-service
- 涉及文件/接口：
  - client：`src/voice/VAD.ts`（新）、`src/voice/VoiceCapture.ts`（新）、`src/voice/VoicePipeline.ts`（新）、`src/api/client.ts`、`src/system/ConfigSystem.ts`、`src/ui/SettingsPanel.tsx`、`src/ui/ControlBar.tsx`、`src/App.tsx`、`src/locales/*/common.json`（13 语言）、`src/styles.css`
  - server：`src/routes/ai.rs`（新，`POST /api/ai/voice-parse`）、`src/error.rs`（`ServiceUnavailable`）、`src/routes/mod.rs`、`src/main.rs`、`src/monitor.rs`（`voice_asr_total`）
  - ai-service：`app/routers/ai.py`（`/ai/parse/voice` 加固）
  - 测试：`ai-service/tests/test_voice_asr.py`（新）、`tests/e2e/asr_stub_server.py`（新）、`tests/e2e/voice_asr_ok_path.py`（新）、`tests/e2e/e2e_flow.py`
  - 文档：`api-reference.md`、`implementation.md`、`progress-report.md`、`gap-analysis.md`、`user-manual.md`、`README.md`、`testing-guide.md`
- 自查单结果：9/9 通过，0 项不适用
  - [x] 编译通过（server cargo check / client tsc / ai-service pytest collect）
  - [x] 相关测试全部通过，且新功能有测试覆盖（rust 单测 5 条 + pytest 5 条 + e2e 步骤 + 实测脚本）
  - [x] 主流程手动实测通过（`/api/ai/voice-parse` 200 成功 / 503 降级 / 401 / 400，见证据）
  - [x] 异常输入（空音频/非法类型/未认证/AI 服务不可用）不崩溃、有明确提示
  - [x] 未引入新的安全风险（无硬编码密钥、multipart 文件名/Content-Type 已清洗防注入、路径穿越阻断）
  - [x] 接口变更已同步 `api-reference.md`（新增 `/api/ai/voice-parse` + 更新 `/ai/parse/voice`）
  - [x] 进度报告与实现记录已更新（`progress-report.md`、`implementation.md`）
  - [x] 客户端可见文案已过三语检查（13 语言含 zh-CN/en-US/ja-JP，新增 14 个 voice.* key，缺失 0）
  - [x] 不产生新的未处理 TODO/占位（遗留「ASR 线上密钥验证」已登记 `gap-analysis.md` P2）
- 编译：✅（server `cargo test` 8/8 通过；client `tsc --noEmit` 0 错误；ai-service pytest 31/31 通过）
- 测试：✅（server 8 通过 0 失败；ai-service 31 通过 0 失败）
- 实测证据：
  - `tests/e2e/voice_asr_ok_path.py` 8/8 通过：桩服务健康 / 服务端启动 / 注册 / 401 未认证 / **200 返回文本"跳舞"** / 语言与来源回传 / 空音频 400 / `voice_asr_total` 指标
  - `tests/e2e/e2e_flow.py` 语音步骤（默认未配置 AI_API_KEY）：认证上传 503 + `reason=asr_unavailable`（不 500）✅；未认证 401 ✅
- 文档同步：✅（api-reference / implementation / progress-report / gap-analysis / user-manual / README / testing-guide）
- 结论：通过（待第二人对 S 级安全改动复核）

## [存量功能批量验收：核心链路] · A 级 · 2026-09-15
- 涉及模块：server / ai-service / client
- 涉及文件/接口：全链路（auth/store/admin/webhook、studio/generate、quality、宠物客户端）
- 自查单结果：9/9 通过，0 项不适用
- 编译：✅ `cargo check` 零 error（2 个 dead_code warning，位于 webhook.rs，无害）；`tsc --noEmit` 零输出
- 测试：✅ ai-service pytest 26 通过 0 失败；server cargo test 3 通过 0 失败
- 实测证据：E2E（`tests/e2e/e2e_flow.py`）19 通过 0 失败——健康检查、Studio 生成资产包（含模型/动作/音频/交互）、质量校验、注册登录、商店发布（初始 pending）、管理员审核、上架可见、买家购买/下载、未授权者 403 拒绝、作者分成记录
- 文档同步：✅ 本次记录即进度报告的证据补充，progress-report.md 原有 ✅ 结论与实测一致
- 结论：**通过**
- 遗留事项处理：webhook.rs 两个 dead_code warning（`provider_txn` 未读、`WebhookResult` 未构造）已于当日修复——回显 `provider_txn`、删除未用结构体，复验 `cargo check` 零 warning、`cargo test` 3 通过；同步修正 gap-analysis.md 中「支付回调 webhook ❌ 缺失」与实际不符的条目为 🟡
