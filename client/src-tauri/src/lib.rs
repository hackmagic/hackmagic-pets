//! Tauri 入口：注册 AI 生活管家（M0）的命令与状态。

// M0 只建立骨架与门禁，部分 API（采集实现、计划任务、档案兜底判断）由
// M1/M2 接入后才被调用，这里统一允许未使用，避免噪声淹没真实告警。
#![allow(dead_code)]

mod activity_sampler;
mod assistant;
mod catalog;
mod collectors;
mod desktop_pet;
mod paths;
mod pet_log;
mod scheduler;
mod secrets;

use assistant::commands::*;

/// 版本号命令：设置页与诊断使用。
#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            assistant::init(app.handle())?;
            let state = tauri::Manager::state::<assistant::AssistantState>(app);
            activity_sampler::spawn(state.store.clone(), assistant::NOTICE_VERSION);
            // 桌面宠物窗：应用设置里的缩放/位置/置顶在启动时套用一次。
            if let Err(err) = desktop_pet::init(app.handle()) {
                eprintln!("desktop pet window init failed: {err}");
            }
            // 控制台关闭 = 退出应用。宠物窗是"隐藏"而非销毁，
            // 不显式退出的话进程会一直挂着（所有窗口关闭的默认条件永远不成立）。
            if let Err(err) = desktop_pet::init_main_window(app.handle()) {
                eprintln!("main window close handler init failed: {err}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            // 采集（PRD 8.1）
            assistant_collect_software,
            assistant_collect_browsers,
            assistant_collect_activity,
            assistant_collect_recent_files,
            // 游戏时长 → 习惯挖掘（L4）
            assistant_record_game_play,
            // 精选目录与推荐（PRD 4.4）
            assistant_catalog_info,
            assistant_recommend,
            assistant_recommend_act,
            // 使用报告（PRD 4.5）
            assistant_report_generate,
            assistant_report_list,
            assistant_report_get,
            assistant_report_delete,
            assistant_report_export,
            // 桌面宠物窗（透明置顶浮窗）
            desktop_pet::pet_window_info,
            desktop_pet::pet_window_set_visible,
            desktop_pet::pet_window_set_always_on_top,
            desktop_pet::pet_window_set_click_through,
            desktop_pet::pet_window_set_scale,
            desktop_pet::pet_window_start_drag,
            desktop_pet::pet_window_reset_position,
            desktop_pet::pet_window_show_console,
            desktop_pet::pet_window_move_to,
            // 授权与档案
            assistant_consent_grant,
            assistant_consent_revoke,
            assistant_consent_list,
            assistant_profile_get,
            assistant_profile_save,
            // 设置与清除
            assistant_settings_get,
            assistant_settings_set,
            assistant_purge_all,
            // 密钥
            assistant_secret_set,
            assistant_secret_status,
            assistant_secret_delete,
            // 计划任务
            assistant_scheduler_upsert,
            assistant_scheduler_remove,
            assistant_scheduler_list,
            // M2：习惯挖掘与自动化执行
            assistant::automation::assistant_habits,
            assistant::automation::assistant_automation_upsert,
            assistant::automation::assistant_automation_list,
            assistant::automation::assistant_automation_set_status,
            assistant::automation::assistant_automation_run,
            assistant::automation::assistant_automation_runs,
            // M3：记忆、安全规则与 Agent Pack
            assistant::memory::assistant_memory_candidates,
            assistant::memory::assistant_memory_add_candidate,
            assistant::memory::assistant_memory_confirm,
            assistant::memory::assistant_memory_list,
            assistant::memory::assistant_memory_delete,
            assistant::memory::assistant_memory_recall,
            assistant::memory::assistant_safety_rules_get,
            assistant::memory::assistant_safety_rules_set,
            assistant::memory::assistant_agent_pack_export,
            // 路径 / 导出 / 打开
            assistant_paths_info,
            assistant_export_file,
            assistant_open_url,
            assistant_open_path,
            // 平台信息
            assistant_platform_info,
            // 宠物动作日志文件系统落盘
            pet_log::pet_log_read,
            pet_log::pet_log_write,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
