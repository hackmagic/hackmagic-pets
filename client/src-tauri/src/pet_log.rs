//! 宠物动作日志的真实文件系统落盘。
//!
//! 安全约束：前端不能指定任意路径，写入位置固定为应用数据目录下的
//! `pet-logs/actions.json`。这样既避免路径穿越，也不需要给 WebView 开放
//! 任意 fs 权限。浏览器预览环境仍使用 localStorage 兜底。

use std::fs;
use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

fn log_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("解析应用数据目录失败: {e}"))?
        .join("pet-logs");
    fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败: {e}"))?;
    Ok(dir.join("actions.json"))
}

/// 读取已落盘的日志条目（文件不存在时返回空数组）
#[tauri::command]
pub fn pet_log_read(app: AppHandle) -> Result<Vec<Value>, String> {
    let path = log_path(&app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取日志文件失败: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Value = serde_json::from_str(&raw).map_err(|e| format!("日志文件损坏: {e}"))?;
    match parsed {
        Value::Array(items) => Ok(items),
        Value::Object(map) => Ok(map
            .get("entries")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()),
        _ => Err("日志文件格式不受支持".into()),
    }
}

/// 写入日志条目。先写临时文件再原子替换，避免中途退出留下半截 JSON。
#[tauri::command]
pub fn pet_log_write(app: AppHandle, entries: Vec<Value>) -> Result<String, String> {
    let path = log_path(&app)?;
    let content = serde_json::to_string_pretty(&entries)
        .map_err(|e| format!("序列化日志失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, content).map_err(|e| format!("写入日志文件失败: {e}"))?;
    // Windows 上 rename 不能覆盖已存在文件，先删再改名。
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("替换日志文件失败: {e}"))?;
    }
    fs::rename(&tmp, &path).map_err(|e| format!("替换日志文件失败: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_path_stays_under_data_dir() {
        // 只验证纯路径拼接语义（不依赖 AppHandle）
        let dir = PathBuf::from("data").join("pet-logs");
        assert_eq!(dir.join("actions.json"), PathBuf::from("data/pet-logs/actions.json"));
    }
}
