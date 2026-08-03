//! Tauri 桌面客户端入口

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hackmagic_pets_client_lib::run()
}
