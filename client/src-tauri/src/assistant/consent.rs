//! 授权门禁。
//!
//! 规则（PRD 4.2 / 9.1）：
//! - 每次采集前都要过门禁，未授权直接拒绝并写审计；
//! - 告知版本变化后必须重新确认；
//! - 撤回即停，已采集数据由用户选择保留或删除（删除走 `Store::purge_all`）。

use serde_json::{json, Value};

use crate::assistant::error::{AssistError, AssistResult};
use crate::assistant::store::{ConsentGrant, Store};
use crate::assistant::types::SourceKind;
use crate::assistant::NOTICE_VERSION;

/// 需要单独授权的数据来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    Software,
    Browser,
    Activity,
    RecentFiles,
}

impl Purpose {
    pub const ALL: [Purpose; 4] = [
        Purpose::Software,
        Purpose::Browser,
        Purpose::Activity,
        Purpose::RecentFiles,
    ];

    /// 对外稳定代码，同时也是 `consent_grants.purpose` 的取值。
    pub fn as_str(self) -> &'static str {
        match self {
            Purpose::Software => "software",
            Purpose::Browser => "browser",
            Purpose::Activity => "activity",
            Purpose::RecentFiles => "recent_files",
        }
    }

    pub fn from_str(raw: &str) -> AssistResult<Self> {
        match raw {
            "software" => Ok(Purpose::Software),
            "browser" => Ok(Purpose::Browser),
            "activity" => Ok(Purpose::Activity),
            "recent_files" => Ok(Purpose::RecentFiles),
            _ => Err(AssistError::invalid_arg("purpose", "未知的数据来源")),
        }
    }

    pub fn source(self) -> SourceKind {
        match self {
            Purpose::Software => SourceKind::InstalledSoftware,
            Purpose::Browser => SourceKind::Browser,
            Purpose::Activity => SourceKind::Activity,
            Purpose::RecentFiles => SourceKind::RecentFiles,
        }
    }
}

/// 授权门禁：所有采集入口都从这里走。
pub struct ConsentGate<'a> {
    store: &'a Store,
}

impl<'a> ConsentGate<'a> {
    pub fn new(store: &'a Store) -> Self {
        Self { store }
    }

    /// 采集前的强制检查。未授权时写一条 deny 审计并返回 `ASSIST_CONSENT_MISSING`。
    pub fn require(&self, purpose: Purpose) -> AssistResult<()> {
        if self.store.has_consent(purpose.as_str(), NOTICE_VERSION)? {
            return Ok(());
        }
        // 审计只记录来源与原因，不记录任何采集内容。
        self.store.audit(
            "system",
            &format!("consent.check.{}", purpose.as_str()),
            Some(purpose.source().as_str()),
            "deny",
            &json!({ "reason": "consent_missing", "notice_version": NOTICE_VERSION }),
        )?;
        Err(AssistError::consent(purpose.as_str()))
    }

    /// 记录一次成功采集（调用方在采集结束后写）。
    pub fn record_allowed(&self, purpose: Purpose, detail: &Value) -> AssistResult<()> {
        self.store.audit(
            "system",
            &format!("consent.check.{}", purpose.as_str()),
            Some(purpose.source().as_str()),
            "allow",
            detail,
        )
    }

    pub fn grant(&self, purpose: Purpose, scope: Value) -> AssistResult<ConsentGrant> {
        let grant = self
            .store
            .grant_consent(purpose.as_str(), &scope, NOTICE_VERSION)?;
        self.store.audit(
            "user",
            "consent.grant",
            Some(purpose.as_str()),
            "allow",
            &json!({ "notice_version": NOTICE_VERSION }),
        )?;
        Ok(grant)
    }

    /// 撤回：返回是否确实有生效中的授权被撤回。
    pub fn revoke(&self, purpose: Purpose) -> AssistResult<bool> {
        let revoked = self.store.revoke_consent(purpose.as_str())?;
        self.store.audit(
            "user",
            "consent.revoke",
            Some(purpose.as_str()),
            if revoked { "allow" } else { "deny" },
            &json!({ "notice_version": NOTICE_VERSION }),
        )?;
        Ok(revoked)
    }

    pub fn list(&self) -> AssistResult<Vec<ConsentGrant>> {
        self.store.list_consents()
    }

    /// 当前处于「已授权且告知版本最新」的来源集合。
    pub fn active_purposes(&self) -> AssistResult<Vec<Purpose>> {
        let mut out = Vec::new();
        for purpose in Purpose::ALL {
            if self.store.has_consent(purpose.as_str(), NOTICE_VERSION)? {
                out.push(purpose);
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::store::Store;

    fn store() -> Store {
        Store::open_in_memory().unwrap()
    }

    #[test]
    fn purpose_codes_are_stable() {
        assert_eq!(Purpose::from_str("recent_files").unwrap(), Purpose::RecentFiles);
        assert_eq!(Purpose::Browser.as_str(), "browser");
        assert_eq!(Purpose::Software.source(), SourceKind::InstalledSoftware);
        assert!(Purpose::from_str("clipboard").is_err());
    }

    #[test]
    fn require_without_grant_is_denied_and_audited() {
        let store = store();
        let gate = ConsentGate::new(&store);
        let err = gate.require(Purpose::Activity).unwrap_err();
        assert_eq!(err.code, "ASSIST_CONSENT_MISSING");
        assert_eq!(store.audit_count("consent.check.activity").unwrap(), 1);
    }

    #[test]
    fn grant_then_require_passes() {
        let store = store();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Software, json!({})).unwrap();
        gate.require(Purpose::Software).unwrap();
        gate.record_allowed(Purpose::Software, &json!({ "count": 0 }))
            .unwrap();
        assert_eq!(gate.active_purposes().unwrap(), vec![Purpose::Software]);
        assert_eq!(store.audit_count("consent.grant").unwrap(), 1);
    }

    #[test]
    fn revoke_stops_future_collection() {
        let store = store();
        let gate = ConsentGate::new(&store);
        gate.grant(Purpose::Browser, json!({})).unwrap();
        gate.require(Purpose::Browser).unwrap();
        assert!(gate.revoke(Purpose::Browser).unwrap());
        assert!(!gate.revoke(Purpose::Browser).unwrap());
        assert_eq!(
            gate.require(Purpose::Browser).unwrap_err().code,
            "ASSIST_CONSENT_MISSING"
        );
        assert!(gate.active_purposes().unwrap().is_empty());
        assert_eq!(store.list_consents().unwrap().len(), 1);
    }

    #[test]
    fn old_notice_version_requires_reconsent() {
        let store = store();
        // 模拟旧告知版本的授权
        store
            .grant_consent("browser", &json!({}), NOTICE_VERSION.saturating_sub(1))
            .unwrap();
        let gate = ConsentGate::new(&store);
        assert_eq!(
            gate.require(Purpose::Browser).unwrap_err().code,
            "ASSIST_CONSENT_MISSING"
        );
    }
}
