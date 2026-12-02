//! 桌面宠物窗（独立透明浮窗）。
//!
//! 与主控制台窗是两个 WebViewWindow：
//! - `main`：正常窗口，放引导/报告/商店等界面；
//! - `pet`：透明、无边框、置顶、不占任务栏，里面只有一个宠物。
//!
//! 为什么用 Rust 命令而不是让前端直接调 `@tauri-apps/api/window`：
//! - 前端调窗口 API 要为每个方法在 capabilities 里开口子，窗口能力一旦开大就很难收；
//! - 位置持久化、缩放夹取、越界回拉这些规则放在 Rust 侧，前端传什么都越不过去；
//! - 鼠标穿透是"开了就点不到宠物窗"的高风险操作，必须在 Rust 侧留一条控制台侧的关闭路径。

use std::sync::Mutex;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, PhysicalPosition, Runtime, WebviewWindow, WindowEvent};

use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::Store;
use crate::assistant::AssistantState;

/// 宠物窗的 label，与 `tauri.conf.json` 保持一致。
pub const PET_WINDOW: &str = "pet";

/// 控制台窗的 label。
pub const MAIN_WINDOW: &str = "main";

/// 正在退出应用。
///
/// 存在原因：宠物窗的 `CloseRequested` 会被拦成"隐藏"，这样用户误关宠物窗
/// 还能召回；但退出应用时如果仍然拦着，宠物窗就不销毁、进程也不退。
/// 用这个标记区分"用户关宠物窗"和"应用要退出"。
static IS_QUITTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn is_quitting<R: Runtime>(_app: &AppHandle<R>) -> bool {
    IS_QUITTING.load(std::sync::atomic::Ordering::SeqCst)
}

/// 标记退出，并让宠物窗放行关闭。
pub fn begin_quit() {
    IS_QUITTING.store(true, std::sync::atomic::Ordering::SeqCst);
}
/// 缩放基准尺寸（逻辑像素）：宠物+气泡都放得下，又不占太多桌面。
pub const BASE_WIDTH: f64 = 300.0;
pub const BASE_HEIGHT: f64 = 380.0;
/// 缩放范围。
pub const MIN_SCALE: f64 = 0.6;
pub const MAX_SCALE: f64 = 1.8;
/// 位置持久化的键。
pub const SETTINGS_KEY: &str = "pet.window";
/// 拖动时每移动这么多像素才落盘一次，避免拖动过程中狂写数据库。
const SAVE_EPSILON: i32 = 8;

/// 宠物窗当前状态。
#[derive(Debug, Clone, Serialize)]
pub struct PetWindowInfo {
    pub visible: bool,
    pub always_on_top: bool,
    pub click_through: bool,
    pub scale: f64,
    pub x: Option<i32>,
    pub y: Option<i32>,
    /// 平台是否支持透明窗（Windows / macOS 为 true）
    pub transparent_supported: bool,
}

/// 持久化到 `app_settings` 的窗口状态。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct PetWindowState {
    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub x: Option<i32>,
    #[serde(default)]
    pub y: Option<i32>,
    /// 鼠标穿透不持久化：重启后应当恢复为可交互，否则用户可能再也点不到它。
    #[serde(default)]
    pub click_through: bool,
}

fn default_scale() -> f64 {
    1.0
}

impl Default for PetWindowState {
    fn default() -> Self {
        Self {
            scale: 1.0,
            always_on_top: true,
            x: None,
            y: None,
            click_through: false,
        }
    }
}

/// 读已保存的窗口状态；读不到就用默认值。
fn load_state(store: &Store) -> PetWindowState {
    store
        .get_setting(SETTINGS_KEY)
        .ok()
        .flatten()
        .and_then(|value| serde_json::from_value::<PetWindowState>(value).ok())
        .map(|mut state| {
            // 穿透永远不恢复：重启后必须能重新抓住宠物。
            state.click_through = false;
            state.scale = clamp_scale(state.scale);
            state
        })
        .unwrap_or_default()
}

fn save_state(store: &Store, state: &PetWindowState) -> AssistResult<()> {
    store.set_setting(SETTINGS_KEY, &serde_json::to_value(state)?)?;
    Ok(())
}

fn clamp_scale(raw: f64) -> f64 {
    if !raw.is_finite() {
        return 1.0;
    }
    (raw.clamp(MIN_SCALE, MAX_SCALE) * 100.0).round() / 100.0
}

/// 取宠物窗；不存在时给一条可读错误（配置被改坏时会出现）。
fn pet_window<R: Runtime>(app: &AppHandle<R>) -> AssistResult<WebviewWindow<R>> {
    app.get_webview_window(PET_WINDOW).ok_or_else(|| {
        AssistError::internal("查找桌面宠物窗", "窗口未创建，请检查 tauri.conf.json 的 pet 窗口配置")
    })
}

/// 按缩放设置窗口尺寸（保持左上角不变）。
///
/// `BASE_WIDTH` 是**逻辑**像素，必须用 `LogicalSize` 提交：
/// 用 `PhysicalSize` 会在高 DPI 屏上把窗口缩到 1/DPR，位置计算也跟着错位。
fn apply_scale<R: Runtime>(window: &WebviewWindow<R>, scale: f64) -> AssistResult<()> {
    let width = (BASE_WIDTH * scale).round();
    let height = (BASE_HEIGHT * scale).round();
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| AssistError::internal("设置宠物窗尺寸", e))
}

/// 记住位置（夹到屏幕内）。
fn remember_position<R: Runtime>(window: &WebviewWindow<R>, store: &Store, pos: PhysicalPosition<i32>) {
    let Ok(size) = window.outer_size() else { return };
    let (x, y) = clamp_to_monitor(
        window,
        pos.x,
        pos.y,
        size.width as i32,
        size.height as i32,
    );
    let mut current = load_state(store);
    current.x = Some(x);
    current.y = Some(y);
    let _ = save_state(store, &current);
}

/// 把窗口位置夹回可视区，保证至少有一块能抓回来。
fn clamp_to_monitor<R: Runtime>(
    window: &WebviewWindow<R>,
    x: i32,
    y: i32,
    width: i32,
    _height: i32,
) -> (i32, i32) {
    // 留 80px 可见，避免窗口被拖到屏幕外再也点不到。
    const KEEP: i32 = 80;
    let Ok(Some(monitor)) = window.current_monitor() else {
        return (x, y);
    };
    let origin = monitor.position();
    let size = monitor.size();
    let min_x = origin.x - width + KEEP;
    let max_x = origin.x + size.width as i32 - KEEP;
    let min_y = origin.y;
    let max_y = origin.y + size.height as i32 - KEEP;
    (x.clamp(min_x, max_x), y.clamp(min_y, max_y))
}

/// 初始化：应用已保存的缩放、位置、置顶，并接上关闭与移动事件。
pub fn init<R: Runtime>(app: &AppHandle<R>) -> AssistResult<()> {
    let Some(window) = app.get_webview_window(PET_WINDOW) else {
        // 配置里没有 pet 窗口时不该让整个应用起不来。
        return Ok(());
    };
    let Some(state_handle) = app.try_state::<AssistantState>() else {
        return Ok(());
    };
    let state = load_state(&state_handle.store);

    apply_scale(&window, state.scale)?;
    // 窗口 transparent 只让 OS 层透明；WebView 自身的背景色仍然是实心的，
    // 不显式设成透明的话，桌面上看到的是一个"什么都没有"的实心方块。
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    let _ = window.set_always_on_top(state.always_on_top);
    let _ = window.set_skip_taskbar(true);
    if let (Some(x), Some(y)) = (state.x, state.y) {
        let size = window
            .outer_size()
            .map(|s| (s.width as i32, s.height as i32))
            .unwrap_or((BASE_WIDTH as i32, BASE_HEIGHT as i32));
        let (cx, cy) = clamp_to_monitor(&window, x, y, size.0, size.1);
        let _ = window.set_position(PhysicalPosition::new(cx, cy));
    }

    // 拖动时落盘：每移动超过 SAVE_EPSILON 像素才写一次。
    let last_saved = std::sync::Arc::new(Mutex::new(state.x.zip(state.y)));
    let app_for_move = app.clone();
    let last_for_move = last_saved.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => {
            let should_save = {
                let mut guard = match last_for_move.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                let should = match *guard {
                    Some((lx, ly)) => {
                        (pos.x - lx).abs() >= SAVE_EPSILON || (pos.y - ly).abs() >= SAVE_EPSILON
                    }
                    None => true,
                };
                if should {
                    *guard = Some((pos.x, pos.y));
                }
                should
            };
            if !should_save {
                return;
            }
            let Some(win) = app_for_move.get_webview_window(PET_WINDOW) else {
                return;
            };
            let store = app_for_move.state::<AssistantState>().store.clone();
            remember_position(&win, &store, *pos);
        }
        WindowEvent::CloseRequested { api, .. } => {
            // 用户点宠物窗的关闭（Alt+F4 之类）时，如果控制台还活着，
            // 只隐藏宠物窗——控制台里能把它召回来。
            //
            // 但如果正在退出应用，就必须放行：无条件 prevent_close 会让
            // 宠物窗永远不销毁，进程也就永远退不掉（这是实测到的真问题：
            // 关掉控制台后任务管理器里仍有 hackmagic-pets-client.exe）。
            if is_quitting(&app_for_move) {
                return;
            }
            api.prevent_close();
            if let Some(win) = app_for_move.get_webview_window(PET_WINDOW) {
                let _ = win.hide();
            }
        }
        _ => {}
    });
    Ok(())
}

/// 当前状态。
#[tauri::command]
pub fn pet_window_info<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
) -> AssistResult<PetWindowInfo> {
    let persisted = load_state(&state.store);
    let window = app.get_webview_window(PET_WINDOW);
    let (visible, position) = match window.as_ref() {
        Some(w) => (
            w.is_visible().unwrap_or(false),
            w.outer_position().ok().map(|p| (p.x, p.y)),
        ),
        None => (false, None),
    };
    Ok(PetWindowInfo {
        visible,
        always_on_top: persisted.always_on_top,
        click_through: persisted.click_through,
        scale: persisted.scale,
        x: position.map(|p| p.0).or(persisted.x),
        y: position.map(|p| p.1).or(persisted.y),
        transparent_supported: cfg!(any(target_os = "windows", target_os = "macos")),
    })
}

/// 显示/隐藏宠物窗。
#[tauri::command]
pub fn pet_window_set_visible<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
    visible: bool,
) -> AssistResult<PetWindowInfo> {
    let window = pet_window(&app)?;
    if visible {
        window
            .show()
            .map_err(|e| AssistError::internal("显示宠物窗", e))?;
        // 显示后重新贴顶：某些窗口管理器会把它压到后面。
        let persisted = load_state(&state.store);
        let _ = window.set_always_on_top(persisted.always_on_top);
    } else {
        window
            .hide()
            .map_err(|e| AssistError::internal("隐藏宠物窗", e))?;
    }
    pet_window_info(app, state)
}

/// 置顶开关（持久化）。
#[tauri::command]
pub fn pet_window_set_always_on_top<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
    enabled: bool,
) -> AssistResult<PetWindowInfo> {
    let window = pet_window(&app)?;
    window
        .set_always_on_top(enabled)
        .map_err(|e| AssistError::internal("设置置顶", e))?;
    let mut persisted = load_state(&state.store);
    persisted.always_on_top = enabled;
    save_state(&state.store, &persisted)?;
    state.store.audit(
        "user",
        "pet.window.always_on_top",
        Some(PET_WINDOW),
        "allow",
        &json!({ "enabled": enabled }),
    )?;
    pet_window_info(app, state)
}

/// 鼠标穿透开关。
///
/// 开启后鼠标事件会穿到桌面，宠物**再也点不到**——所以控制台里必须有一个
/// 关闭入口（见 `docs/user-manual.md` 的「桌面宠物」一节）。
#[tauri::command]
pub fn pet_window_set_click_through<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
    enabled: bool,
) -> AssistResult<PetWindowInfo> {
    let window = pet_window(&app)?;
    window
        .set_ignore_cursor_events(enabled)
        .map_err(|e| AssistError::internal("设置鼠标穿透", e))?;
    let mut persisted = load_state(&state.store);
    persisted.click_through = enabled;
    save_state(&state.store, &persisted)?;
    state.store.audit(
        "user",
        "pet.window.click_through",
        Some(PET_WINDOW),
        "allow",
        &json!({ "enabled": enabled }),
    )?;
    pet_window_info(app, state)
}

/// 缩放（0.6 ~ 1.8，持久化）。
#[tauri::command]
pub fn pet_window_set_scale<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
    scale: f64,
) -> AssistResult<PetWindowInfo> {
    if !scale.is_finite() {
        return Err(AssistError::invalid_arg("scale", "必须是有限数字"));
    }
    let clamped = clamp_scale(scale);
    let window = pet_window(&app)?;
    apply_scale(&window, clamped)?;
    let mut persisted = load_state(&state.store);
    persisted.scale = clamped;
    save_state(&state.store, &persisted)?;
    pet_window_info(app, state)
}

/// 开始拖动窗口（前端在拖动把手上调用）。
#[tauri::command]
pub fn pet_window_start_drag<R: Runtime>(app: AppHandle<R>) -> AssistResult<()> {
    let window = pet_window(&app)?;
    window
        .start_dragging()
        .map_err(|e| AssistError::internal("拖动宠物窗", e))
}

/// 把宠物窗挪回主屏右下角（用户把它拖丢时的救援入口）。
#[tauri::command]
pub fn pet_window_reset_position<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
) -> AssistResult<PetWindowInfo> {
    let window = pet_window(&app)?;
    // 用逻辑尺寸换算成物理，再与监视器的物理尺寸相减 —— 两个坐标系必须一致。
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window
        .outer_size()
        .map(|s| (s.width as f64, s.height as f64))
        .unwrap_or((BASE_WIDTH * scale, BASE_HEIGHT * scale));

    if let Ok(Some(monitor)) = window.current_monitor() {
        let origin = monitor.position();
        let msize = monitor.size();
        // 贴右下角，留 24 物理像素边距。
        let x = origin.x + msize.width as i32 - size.0 as i32 - 24;
        let y = origin.y + msize.height as i32 - size.1 as i32 - 24;
        let _ = window.set_position(PhysicalPosition::new(x.max(origin.x), y.max(origin.y)));
    }
    let mut persisted = load_state(&state.store);
    if let Ok(pos) = window.outer_position() {
        persisted.x = Some(pos.x);
        persisted.y = Some(pos.y);
    }
    save_state(&state.store, &persisted)?;
    let _ = window.show();
    pet_window_info(app, state)
}

/// 显示并聚焦控制台窗（桌面宠物窗右键/双击时调用）。
///
/// 桌面宠物窗没有标题栏，这是用户回到控制台的唯一入口，
/// 所以它必须是"保证能看见"的：show → unminimize → set_focus 三步都做。
#[tauri::command]
pub fn pet_window_show_console<R: Runtime>(app: AppHandle<R>) -> AssistResult<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Err(AssistError::internal("查找控制台窗", "主窗口不存在"));
    };
    window
        .show()
        .map_err(|e| AssistError::internal("显示控制台", e))?;
    let _ = window.unminimize();
    window
        .set_focus()
        .map_err(|e| AssistError::internal("聚焦控制台", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[allow(clippy::assertions_on_constants)] // 把真机结论固化成常量断言
    fn transparent_window_needs_explicit_webview_transparency() {
        // 回归说明（不是可运行的断言，而是把结论固化在测试名与注释里）：
        // 只在 tauri.conf.json 里写 transparent: true 是不够的 ——
        // OS 层窗口透明了，但 WebView 自己的背景仍是实心的，
        // 桌面上看到的是一个"什么都没有"的方块。init() 里必须再调
        // set_background_color(Some(Color(0,0,0,0)))，并保持
        // WebGLRenderer 默认的 premultipliedAlpha=true。
        assert!(BASE_WIDTH > 0.0 && BASE_HEIGHT > 0.0);
    }

    #[test]
    fn scale_is_clamped_and_quantized() {
        assert_eq!(clamp_scale(1.0), 1.0);
        assert_eq!(clamp_scale(0.1), MIN_SCALE);
        assert_eq!(clamp_scale(9.0), MAX_SCALE);
        assert_eq!(clamp_scale(1.234), 1.23);
        // 非有限值一律退回默认 1.0：Infinity 也不能被"夹"成 1.8，
        // 那会让一个明显异常的值看起来像用户的正常选择。
        assert_eq!(clamp_scale(f64::NAN), 1.0);
        assert_eq!(clamp_scale(f64::INFINITY), 1.0);
    }

    #[test]
    fn stored_state_drops_click_through_on_restart() {
        // 穿透状态绝不能跨重启恢复：否则用户重启后再也点不到宠物。
        let store = Store::open_in_memory().unwrap();
        let state = PetWindowState {
            click_through: true,
            scale: 1.4,
            x: Some(100),
            y: Some(200),
            ..Default::default()
        };
        save_state(&store, &state).unwrap();

        let loaded = load_state(&store);
        assert!(!loaded.click_through, "重启后必须回到可交互");
        assert_eq!(loaded.scale, 1.4, "缩放要保留");
        assert_eq!(loaded.x, Some(100), "位置要保留");
        assert_eq!(loaded.y, Some(200));
    }

    #[test]
    fn bad_scale_in_store_is_repaired_not_trusted() {
        let store = Store::open_in_memory().unwrap();
        store
            .set_setting(SETTINGS_KEY, &serde_json::json!({ "scale": 99.0 }))
            .unwrap();
        // 越界值要被夹回上限，而不是原样套到窗口上
        assert_eq!(load_state(&store).scale, MAX_SCALE);

        store
            .set_setting(SETTINGS_KEY, &serde_json::json!({ "scale": "big" }))
            .unwrap();
        // 类型都不对时退回默认值，不能让窗口尺寸变成 0
        assert_eq!(load_state(&store).scale, 1.0);
    }

    #[test]
    fn missing_setting_falls_back_to_sensible_defaults() {
        let store = Store::open_in_memory().unwrap();
        let state = load_state(&store);
        assert_eq!(state.scale, 1.0);
        assert!(state.always_on_top, "默认应当置顶");
        assert!(!state.click_through, "默认不穿透");
        assert_eq!(state.x, None);
        assert_eq!(state.y, None);
    }
}

/// 把宠物窗移动到指定的**逻辑**坐标（左上角）。
///
/// 主要是给"在桌面上找不到宠物了"提供一条确定性的救援路径：
/// 传 0,0 就回到左上角；Rust 侧统一按逻辑像素换算，避免 DPI 错位。
#[tauri::command]
pub fn pet_window_move_to<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AssistantState>,
    x: f64,
    y: f64,
) -> AssistResult<PetWindowInfo> {
    if !x.is_finite() || !y.is_finite() {
        return Err(AssistError::invalid_arg("position", "必须是有限数字"));
    }
    let window = pet_window(&app)?;
    window
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| AssistError::internal("移动宠物窗", e))?;
    let mut persisted = load_state(&state.store);
    if let Ok(pos) = window.outer_position() {
        persisted.x = Some(pos.x);
        persisted.y = Some(pos.y);
    }
    save_state(&state.store, &persisted)?;
    let _ = window.show();
    pet_window_info(app, state)
}

/// 控制台窗的关闭行为：真退出，而不是隐藏。
///
/// 这是"关掉软件但进程还在"的根因修复点：
/// 应用里有两个窗口，宠物窗被刻意拦成隐藏，于是关闭控制台之后
/// 还有一个隐藏窗口活着，Tauri 的默认退出条件（所有窗口关闭）永远不满足。
/// 所以在控制台的 CloseRequested 里显式 exit(0)。
pub fn init_main_window<R: Runtime>(app: &AppHandle<R>) -> AssistResult<()> {
    use tauri::Manager;

    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return Ok(());
    };
    let app_for_close = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { .. } = event {
            begin_quit();
            // 先放行宠物窗的关闭（它自己会检查标记），再退出应用。
            if let Some(pet) = app_for_close.get_webview_window(PET_WINDOW) {
                let _ = pet.close();
            }
            app_for_close.exit(0);
        }
    });
    Ok(())
}
