//! 密钥存储：API Key 只进系统钥匙串，绝不进配置文件、日志或数据库。
//!
//! PRD 4.9 / 9.1：
//! - 明文只在内存中存在，落盘交给操作系统凭证库；
//! - 前端只能拿到「是否已配置」，拿不回明文；
//! - 删除失败必须如实返回 `ASSIST_DELETE_INCOMPLETE`，不能假装成功。

use crate::assistant::error::{sanitize_message, AssistCode, AssistError, AssistResult};

/// 钥匙串服务名（与 bundle identifier 同源，避免与其他应用冲突）。
pub const SERVICE: &str = "com.hackmagic.pets.assistant";

/// 单个密钥长度上限，避免把长文本塞进凭证库。
pub const MAX_SECRET_LEN: usize = 4096;

/// 密钥标识：如 `provider.deepseek.api_key`。
pub fn validate_secret_id(id: &str) -> AssistResult<()> {
    if id.is_empty() || id.chars().count() > 64 {
        return Err(AssistError::invalid_arg("id", "长度必须在 1..=64 之间"));
    }
    let valid = id
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
        && id
            .chars()
            .next()
            .map(|c| c.is_ascii_lowercase())
            .unwrap_or(false);
    if !valid {
        return Err(AssistError::invalid_arg(
            "id",
            "只允许小写字母、数字与 . _ -，且以小写字母开头",
        ));
    }
    Ok(())
}

/// 写入或覆盖一个密钥。返回 ok 表示成功落盘到系统凭证库。
pub fn set(id: &str, value: &str) -> AssistResult<()> {
    validate_secret_id(id)?;
    if value.trim().is_empty() {
        return Err(AssistError::invalid_arg("value", "不能为空"));
    }
    if value.chars().count() > MAX_SECRET_LEN {
        return Err(AssistError::invalid_arg("value", "长度超过上限"));
    }
    platform::set(id, value)
}

/// 是否已配置。只回布尔值，不回显内容。
pub fn status(id: &str) -> AssistResult<bool> {
    validate_secret_id(id)?;
    platform::status(id)
}

/// 删除。返回是否确实删除了一条。
pub fn delete(id: &str) -> AssistResult<bool> {
    validate_secret_id(id)?;
    platform::delete(id)
}

/// 供内部调用方读取明文（仅 Provider 配置在内存中使用）。
#[allow(dead_code)]
pub fn get(id: &str) -> AssistResult<Option<String>> {
    validate_secret_id(id)?;
    platform::get(id)
}

#[cfg(windows)]
mod platform {
    use super::*;

    fn map_err(context: &str, err: keyring::Error) -> AssistError {
        AssistError::new(
            AssistCode::Internal,
            format!("{context}: {}", sanitize_message(&err.to_string())),
        )
    }

    fn entry(id: &str) -> AssistResult<keyring::Entry> {
        keyring::Entry::new(SERVICE, id).map_err(|e| map_err("打开钥匙串条目", e))
    }

    pub fn set(id: &str, value: &str) -> AssistResult<()> {
        entry(id)?
            .set_password(value)
            .map_err(|e| map_err("写入钥匙串", e))
    }

    pub fn status(id: &str) -> AssistResult<bool> {
        match entry(id)?.get_password() {
            Ok(_) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(e) => Err(map_err("读取钥匙串", e)),
        }
    }

    pub fn get(id: &str) -> AssistResult<Option<String>> {
        match entry(id)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_err("读取钥匙串", e)),
        }
    }

    pub fn delete(id: &str) -> AssistResult<bool> {
        match entry(id)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(e) => Err(AssistError::new(
                AssistCode::DeleteIncomplete,
                format!("删除钥匙串条目失败: {}", sanitize_message(&e.to_string())),
            )),
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn set(_id: &str, _value: &str) -> AssistResult<()> {
        Err(unsupported())
    }

    pub fn status(_id: &str) -> AssistResult<bool> {
        Err(unsupported())
    }

    pub fn get(_id: &str) -> AssistResult<Option<String>> {
        Err(unsupported())
    }

    pub fn delete(_id: &str) -> AssistResult<bool> {
        Err(unsupported())
    }

    fn unsupported() -> AssistError {
        AssistError::unsupported("keyring", "系统钥匙串接入在 M0 仅支持 Windows")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_expected_ids() {
        for ok in ["provider.deepseek.api_key", "a", "a1_b-c.d"] {
            assert!(validate_secret_id(ok).is_ok(), "应接受: {ok}");
        }
        let long_id = "x".repeat(64);
        assert!(validate_secret_id(&long_id).is_ok());
    }

    #[test]
    fn rejects_bad_ids() {
        for bad in ["", "A", "1a", "provider.deepseek.key/../x", "a b", "a:b"] {
            assert!(validate_secret_id(bad).is_err(), "应拒绝: {bad}");
        }
        let too_long = "x".repeat(65);
        assert!(validate_secret_id(&too_long).is_err());
    }

    #[test]
    fn rejects_empty_or_oversized_value() {
        assert_eq!(
            set("provider.deepseek.api_key", "   ").unwrap_err().code,
            "ASSIST_INVALID_ARGUMENT"
        );
        let long = "k".repeat(MAX_SECRET_LEN + 1);
        assert!(matches!(
            set("provider.deepseek.api_key", &long),
            Err(e) if e.code == "ASSIST_INVALID_ARGUMENT"
        ));
    }

    #[test]
    fn invalid_id_is_rejected_before_touching_platform() {
        assert_eq!(status("Bad Id").unwrap_err().code, "ASSIST_INVALID_ARGUMENT");
        assert_eq!(delete("").unwrap_err().code, "ASSIST_INVALID_ARGUMENT");
    }
}
