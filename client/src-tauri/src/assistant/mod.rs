//! 「AI 生活管家」客户端的本地内核（PRD 第 6 章）。
//!
//! 职责边界：
//! - 这里只做**本机**的事：授权状态、档案、密钥引用、采集、本地库、系统集成；
//! - 调用大模型的逻辑在 `ai-service`，经 `llm_gateway` 统一出口，不在本模块内；
//! - 前端通过 `commands` 暴露的 Tauri 命令访问，命令入参一律二次校验。

pub mod automation;
pub mod commands;
pub mod consent;
pub mod error;
pub mod memory;
pub mod report;
pub mod store;
pub mod types;

use std::sync::Arc;

use tauri::{AppHandle, Manager, Runtime};

use crate::assistant::error::AssistResult;
use crate::assistant::store::Store;
use crate::paths::AssistantPaths;

/// 隐私告知版本。告知文本有实质变化时 +1，旧授权自动失效、需重新确认（PRD 9.1）。
pub const NOTICE_VERSION: u32 = 1;

/// 常驻应用状态，由 `setup` 注入，所有命令共享同一个 `Store`。
pub struct AssistantState {
    pub store: Arc<Store>,
    pub paths: AssistantPaths,
}

impl AssistantState {
    pub fn new(store: Store, paths: AssistantPaths) -> Self {
        Self {
            store: Arc::new(store),
            paths,
        }
    }
}

/// 初始化目录与本地库，并注册到 Tauri 状态。
pub fn init<R: Runtime>(app: &AppHandle<R>) -> AssistResult<()> {
    let paths = AssistantPaths::resolve(app)?;
    paths.ensure()?;
    let store = Store::open(&paths.db_path)?;
    app.manage(AssistantState::new(store, paths));
    Ok(())
}
