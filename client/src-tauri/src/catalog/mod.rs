//! 内置精选目录与推荐打分（PRD 4.4、3.2.8）。
//!
//! 目录随应用内置（`catalog/seed.json`），M4 起可替换为服务端下发的签名版本。
//! 模型只允许在候选集内重排与写理由，候选条目一律来自本模块。

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::assistant::types::{now_iso, Profile, Role, Stage};

/// 内置目录（编译期嵌入，避免运行期缺文件）。
pub const SEED_JSON: &str = include_str!("../../catalog/seed.json");

/// 目录条目类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogKind {
    Software,
    Resource,
    Course,
    Template,
}

/// 目录条目。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogEntry {
    pub id: String,
    pub kind: CatalogKind,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub platforms: Vec<String>,
    pub license: String,
    #[serde(default)]
    pub price_note: Option<String>,
    #[serde(default)]
    pub roles: Vec<Role>,
    #[serde(default)]
    pub stages: Vec<Stage>,
    #[serde(default)]
    pub purposes: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub level: Option<String>,
    #[serde(default)]
    pub risk: bool,
    pub updated_at: String,
}

/// 目录整体。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Catalog {
    pub version: String,
    pub updated_at: String,
    pub entries: Vec<CatalogEntry>,
}

impl Catalog {
    /// 解析目录 JSON。
    pub fn parse(raw: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(raw)
    }

    /// 内置目录。
    pub fn builtin() -> Self {
        Self::parse(SEED_JSON).expect("内置目录 JSON 必须可解析")
    }

    /// 当前平台（`windows` / `macos` / `linux`）。
    pub fn current_platform() -> &'static str {
        if cfg!(target_os = "windows") {
            "windows"
        } else if cfg!(target_os = "macos") {
            "macos"
        } else {
            "linux"
        }
    }

    /// 平台可用性：`web` 条目任何平台可用。
    pub fn platform_ok(&self, entry: &CatalogEntry, platform: &str) -> bool {
        entry.platforms.is_empty()
            || entry.platforms.iter().any(|p| p == platform || p == "web")
    }
}

/// 打分上下文：由调用方注入已安装软件与已收藏域名。
#[derive(Debug, Clone, Default)]
pub struct ScoreContext {
    pub installed: BTreeSet<String>,
    pub bookmarked_domains: BTreeSet<String>,
    pub accepted_ids: BTreeSet<String>,
    pub dismissed_ids: BTreeSet<String>,
    pub platform: String,
}

/// 推荐条目。
#[derive(Debug, Clone, Serialize)]
pub struct Recommendation {
    pub id: String,
    pub catalog_id: String,
    pub kind: CatalogKind,
    pub title: String,
    pub url: String,
    /// 中文兜底理由；前端用 `evidence` 里的属性本地化重写。
    pub reason: String,
    pub score: f64,
    pub evidence: serde_json::Value,
    pub match_state: String,
    pub status: String,
    pub created_at: String,
}

/// 归一化名称：去空白、标点与大小写，便于和已安装清单比对。
pub fn normalize_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn months_since(iso: &str) -> Option<i64> {
    let then = crate::assistant::types::parse_iso(iso)?;
    let now = time::OffsetDateTime::now_utc();
    Some(((now - then).whole_days() / 30).max(0))
}

fn freshness(entry: &CatalogEntry) -> f64 {
    match months_since(&entry.updated_at) {
        Some(m) if m <= 6 => 1.0,
        Some(m) if m <= 12 => 0.6,
        Some(m) if m <= 24 => 0.3,
        _ => 0.1,
    }
}

fn role_match(entry: &CatalogEntry, profile: &Profile) -> f64 {
    if entry.roles.is_empty() {
        return 1.0;
    }
    if profile.role.is_some_and(|role| entry.roles.contains(&role)) {
        1.0
    } else {
        0.0
    }
}

fn goal_relevance(entry: &CatalogEntry, profile: &Profile) -> f64 {
    let purposes: BTreeSet<&str> = profile.purposes.iter().map(|s| s.as_str()).collect();
    let hit = entry
        .purposes
        .iter()
        .filter(|p| purposes.contains(p.as_str()))
        .count();
    let base = if purposes.is_empty() {
        0.5
    } else {
        hit as f64 / purposes.len() as f64
    };
    let interests: BTreeSet<String> = profile.interests.iter().map(|s| s.to_lowercase()).collect();
    let tag_hit = if interests.is_empty() {
        0.0
    } else {
        let hits = entry
            .tags
            .iter()
            .filter(|t| interests.iter().any(|i| t.to_lowercase().contains(i)))
            .count();
        (hits as f64 / entry.tags.len().max(1) as f64) * 0.5
    };
    (base + tag_hit).min(1.0)
}

fn stage_ok(entry: &CatalogEntry, profile: &Profile) -> bool {
    if !matches!(profile.role, Some(Role::Student)) {
        return true;
    }
    let Some(stage) = profile.stage else {
        return true;
    };
    entry.stages.is_empty() || entry.stages.iter().any(|s| *s == stage)
}

/// 只有软件条目谈得上「已安装」：资源、课程、模板写的是网页，
/// 用名字包含去比对会把「Figma 学习中心」也判成已安装，纯属误报。
fn installed_match(entry: &CatalogEntry, ctx: &ScoreContext) -> bool {
    if entry.kind != CatalogKind::Software {
        return false;
    }
    let title = normalize_name(&entry.title);
    if title.is_empty() {
        return false;
    }
    ctx.installed.iter().any(|name| {
        let n = normalize_name(name);
        !n.is_empty() && (n.contains(&title) || title.contains(&n))
    })
}

fn bookmarked_match(entry: &CatalogEntry, ctx: &ScoreContext) -> bool {
    let Some(host) = host_of(&entry.url) else {
        return false;
    };
    ctx.bookmarked_domains.iter().any(|d| {
        let d = d.trim_start_matches("www.").to_lowercase();
        !d.is_empty() && (host == d || host.ends_with(&format!(".{d}")))
    })
}

/// 取 URL 的主机名。
pub fn host_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_lowercase();
    Some(host.trim_start_matches("www.").to_string())
}

/// 单条目打分（0..1）。
pub fn score_entry(entry: &CatalogEntry, profile: &Profile, ctx: &ScoreContext) -> f64 {
    let installed = installed_match(entry, ctx);
    let bookmarked = bookmarked_match(entry, ctx);

    let availability = match (installed, bookmarked) {
        (true, _) | (_, true) => 0.0,
        (false, false) if ctx.installed.is_empty() && ctx.bookmarked_domains.is_empty() => 0.5,
        _ => 1.0,
    };
    let feedback = if ctx.accepted_ids.contains(&entry.id) {
        1.0
    } else if ctx.dismissed_ids.contains(&entry.id) {
        0.0
    } else {
        0.5
    };
    let penalty = if installed || bookmarked { 0.20 } else { 0.0 };
    let risk_penalty = if entry.risk { 0.30 } else { 0.0 };

    let score = 0.35 * role_match(entry, profile)
        + 0.25 * goal_relevance(entry, profile)
        + 0.15 * availability
        + 0.10 * freshness(entry)
        + 0.10 * feedback
        - penalty
        - risk_penalty;
    score.clamp(0.0, 1.0)
}

/// 生成中文兜底理由，必须点到至少一个属性。
fn reason_of(entry: &CatalogEntry, profile: &Profile) -> String {
    let role = match profile.role {
        Some(Role::Student) => "学生",
        Some(Role::Worker) => "上班族",
        Some(Role::Freelancer) => "自由职业",
        None => "你",
    };
    let license = match entry.license.as_str() {
        "free" => "免费",
        "freemium" => "基础免费",
        "paid" => "付费",
        "trial" => "可试用",
        other => other,
    };
    // 有桌面端就说桌面端：深澜（DeepL）这类同时有客户端和网页版，说「网页版」不准确。
    let desktop = entry
        .platforms
        .iter()
        .any(|p| p == "windows" || p == "macos" || p == "linux");
    let platform = if desktop { "桌面端" } else { "网页版" };
    // 价格用许可证档位，不用 price_note —— 后者常写成「桌面端免费」，和平台连起来会重复。
    format!("适合{role}，{platform}，{license}")
}

/// 生成推荐列表：先按规则过滤，再按分数排序。
/// 单次推荐里同一类别最多出现几条；避免同分时被单一类别占满。
const PER_KIND_CAP: usize = 2;

fn pick_with_kind_cap<'a>(
    scored: &[(f64, &'a CatalogEntry)],
    limit: usize,
    cap: usize,
) -> Vec<(f64, &'a CatalogEntry)> {
    let mut picked: Vec<(f64, &'a CatalogEntry)> = Vec::new();
    let mut per_kind: std::collections::HashMap<CatalogKind, usize> =
        std::collections::HashMap::new();
    for (score, entry) in scored {
        if picked.len() >= limit {
            break;
        }
        let used = per_kind.entry(entry.kind).or_insert(0);
        if *used < cap {
            *used += 1;
            picked.push((*score, *entry));
        }
    }
    for (score, entry) in scored {
        if picked.len() >= limit {
            break;
        }
        if !picked.iter().any(|(_, e)| e.id == entry.id) {
            picked.push((*score, *entry));
        }
    }
    picked
}

pub fn recommend(catalog: &Catalog, profile: &Profile, ctx: &ScoreContext, limit: usize) -> Vec<Recommendation> {
    let mut scored: Vec<(f64, &CatalogEntry)> = catalog
        .entries
        .iter()
        .filter(|e| !ctx.dismissed_ids.contains(&e.id))
        .filter(|e| catalog.platform_ok(e, &ctx.platform))
        .filter(|e| stage_ok(e, profile))
        .map(|e| (score_entry(e, profile, ctx), e))
        .collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.1.id.cmp(&b.1.id)));

    // 同分条目按 id 排序时，`course.*` / `res.*` 会系统性挤掉 `sw.*`：
    // 于是给每类设一个上限，先按类挑，不够再按原顺序补齐，保证列表里有软件也有资源。
    let picked = pick_with_kind_cap(&scored, limit, PER_KIND_CAP);

    picked
        .into_iter()
        .map(|(score, entry)| {
            let installed = installed_match(entry, ctx);
            let bookmarked = bookmarked_match(entry, ctx);
            let match_state = if bookmarked {
                "bookmarked"
            } else if installed {
                "installed"
            } else if ctx.installed.is_empty() && ctx.bookmarked_domains.is_empty() {
                "unknown"
            } else {
                "not_bookmarked"
            };
            Recommendation {
                id: format!("rec-{}", entry.id),
                catalog_id: entry.id.clone(),
                kind: entry.kind,
                title: entry.title.clone(),
                url: entry.url.clone(),
                reason: reason_of(entry, profile),
                score: (score * 1000.0).round() / 1000.0,
                evidence: serde_json::json!({
                    "license": entry.license,
                    "price_note": entry.price_note,
                    "platforms": entry.platforms,
                    "level": entry.level,
                    "tags": entry.tags,
                    "role_match": profile
                        .role
                        .is_some_and(|role| entry.roles.contains(&role)),
                    "match_state": match_state,
                    "risk": entry.risk,
                }),
                match_state: match_state.to_string(),
                status: "new".to_string(),
                created_at: now_iso(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assistant::types::{ProfileMode, PURPOSE_TAGS};

    fn profile(role: Role, stage: Option<Stage>, purposes: &[&str]) -> Profile {
        let mut p = Profile::default_local("zh-CN", "Asia/Shanghai");
        p.mode = ProfileMode::Balanced;
        p.role = Some(role);
        p.stage = stage;
        p.purposes = purposes.iter().map(|s| s.to_string()).collect();
        p
    }

    fn ctx(platform: &str) -> ScoreContext {
        ScoreContext {
            platform: platform.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn installed_match_only_applies_to_software() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Student, Some(Stage::College), &["study"]);
        let ctx = ScoreContext {
            installed: ["Figma".to_string()].into_iter().collect(),
            ..ScoreContext::default()
        };
        let recs = recommend(&catalog, &p, &ctx, 24);
        let by_id: std::collections::HashMap<&str, &str> = recs
            .iter()
            .map(|r| (r.catalog_id.as_str(), r.match_state.as_str()))
            .collect();
        assert_eq!(by_id.get("sw.figma"), Some(&"installed"));
        assert_ne!(
            by_id.get("res.figma-learn"),
            Some(&"installed"),
            "网页资源不该因为名字里带 Figma 就判成已安装"
        );
    }

    #[test]
    fn recommend_mixes_kinds_when_scores_tie() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Student, Some(Stage::College), &["study"]);
        let ctx = ScoreContext::default();
        let picked = recommend(&catalog, &p, &ctx, 6);

        assert_eq!(picked.len(), 6);
        let kinds: std::collections::HashSet<CatalogKind> =
            picked.iter().map(|r| r.kind).collect();
        assert!(kinds.len() >= 2, "同分时不应被单一类别占满：{kinds:?}");
        assert!(
            picked.iter().any(|r| r.kind == CatalogKind::Software),
            "学生应该有可用的桌面软件推荐"
        );
        let per_kind = picked.iter().filter(|r| r.kind == CatalogKind::Software).count();
        assert!(per_kind <= PER_KIND_CAP);
    }

    #[test]
    fn builtin_catalog_parses_and_has_entries() {
        let catalog = Catalog::builtin();
        assert!(catalog.entries.len() >= 20);
        for entry in &catalog.entries {
            assert!(!entry.id.is_empty());
            assert!(entry.url.starts_with("https://"), "{} 必须是 https", entry.id);
            assert!(!entry.title.is_empty());
            assert!(PURPOSE_TAGS.contains(&entry.purposes[0].as_str()));
        }
    }

    #[test]
    fn ids_are_unique() {
        let catalog = Catalog::builtin();
        let ids: BTreeSet<&str> = catalog.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids.len(), catalog.entries.len());
    }

    #[test]
    fn student_sees_student_first() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Student, Some(Stage::College), &["study"]);
        let recs = recommend(&catalog, &p, &ctx("windows"), 5);
        assert_eq!(recs.len(), 5);
        assert!(recs[0].score >= recs[4].score);
        let top = &recs[0];
        assert!(top.evidence["role_match"].as_bool().unwrap_or(false));
    }

    #[test]
    fn installed_and_bookmarked_are_penalized() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Worker, None, &["work"]);
        let plain = recommend(&catalog, &p, &ctx("windows"), 50);
        let mut with_ctx = ctx("windows");
        with_ctx.installed.insert("Visual Studio Code".to_string());
        let penalized = recommend(&catalog, &p, &with_ctx, 50);
        let find = |list: &[Recommendation], id: &str| {
            list.iter().find(|r| r.catalog_id == id).map(|r| r.score).unwrap_or_default()
        };
        assert!(find(&penalized, "sw.vscode") < find(&plain, "sw.vscode"));
        assert_eq!(
            penalized
                .iter()
                .find(|r| r.catalog_id == "sw.vscode")
                .map(|r| r.match_state.as_str()),
            Some("installed")
        );
    }

    #[test]
    fn dismissed_entries_are_dropped() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Student, Some(Stage::College), &["study"]);
        let mut with_ctx = ctx("windows");
        with_ctx.dismissed_ids.insert("sw.anki".to_string());
        let recs = recommend(&catalog, &p, &with_ctx, 50);
        assert!(!recs.iter().any(|r| r.catalog_id == "sw.anki"));
    }

    #[test]
    fn k12_stage_filters_college_only_entries() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Student, Some(Stage::Primary), &["study"]);
        let recs = recommend(&catalog, &p, &ctx("windows"), 50);
        assert!(!recs.iter().any(|r| r.catalog_id == "sw.zotero"));
        assert!(recs.iter().any(|r| r.catalog_id == "course.math-khan"));
    }

    #[test]
    fn platform_filter_keeps_web_entries() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Worker, None, &["work"]);
        let linux = recommend(&catalog, &p, &ctx("linux"), 50);
        assert!(!linux.iter().any(|r| r.catalog_id == "sw.everything"));
        assert!(linux.iter().any(|r| r.catalog_id == "sw.obsidian"));
    }

    #[test]
    fn reasons_mention_an_attribute() {
        let catalog = Catalog::builtin();
        let p = profile(Role::Freelancer, None, &["work"]);
        for rec in recommend(&catalog, &p, &ctx("windows"), 10) {
            assert!(rec.reason.contains('，'), "理由应含属性分隔：{}", rec.reason);
        }
    }

    #[test]
    fn host_of_strips_www() {
        assert_eq!(host_of("https://www.figma.com/x").as_deref(), Some("figma.com"));
        assert_eq!(host_of("not a url"), None);
    }
}
