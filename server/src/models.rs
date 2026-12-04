use serde::{Deserialize, Serialize};

/// 用户角色
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum UserRole {
    User,
    Admin,
}

/// 用户
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub email: String,
    pub nickname: String,
    pub password_hash: String,
    pub role: UserRole,
    pub created_at: i64,
}

/// 资源类型
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AssetType {
    Model,
    Action,
    Music,
    Skin,
}

/// 资源（模型/动作/音乐/皮肤）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub asset_type: AssetType,
    pub author_id: String,
    pub price: f64,
    pub storage_key: String,
    pub version: u32,
    pub approved: bool,
}

/// 授权记录
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct License {
    pub id: String,
    pub user_id: String,
    pub asset_id: String,
    pub granted_at: i64,
    pub expires_at: Option<i64>, // None = 永久
}

/// 订单
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Order {
    pub id: String,
    pub user_id: String,
    pub item: String,
    pub amount: f64,
    pub status: OrderStatus,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum OrderStatus {
    Pending,
    Paid,
    Cancelled,
    Refunded,
}

/// 订阅计划
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    Vip,       // VIP 套装（买断）
    Monthly,   // 月卡（订阅）
    PayAsYouGo, // 按量计费
}

/// 商店发布项状态
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum StoreStatus {
    Pending, // 待审核
    Approved, // 已上架
    Rejected, // 已驳回
    Offline, // 已下架
}

/// 异步任务
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub payload: serde_json::Value,
    pub status: String, // pending/running/success/failed
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 宠物云档案
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetProfile {
    #[serde(default)]
    pub user_id: String,
    pub pet_name: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub skin_id: String,
    #[serde(default)]
    pub state: serde_json::Value,
    #[serde(default)]
    pub config: serde_json::Value,
    #[serde(default)]
    pub updated_at: i64,
}

/// 宠物云记忆
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetMemory {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub user_id: String,
    pub memory_type: String, // fact/emotion/event
    pub content: String,
    #[serde(default = "default_importance")]
    pub importance: f64,
    #[serde(default)]
    pub created_at: i64,
}

fn default_importance() -> f64 {
    0.5
}

/// 宠物游戏进度（用户 × 玩法 × 关卡）。
///
/// `best_score` 只增不减；`plays` / `total_seconds` 由每局战绩累加。
/// `cleared` 表示该关是否通关过（用于断点续玩与成就判断）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GameProgress {
    #[serde(default)]
    pub user_id: String,
    pub game_id: String,
    #[serde(default)]
    pub level_id: String,
    #[serde(default)]
    pub best_score: i64,
    #[serde(default)]
    pub plays: u32,
    #[serde(default)]
    pub total_seconds: i64,
    #[serde(default)]
    pub cleared: bool,
    #[serde(default)]
    pub updated_at: i64,
}

/// 宠物游戏战绩（单局汇总）。
///
/// 只存汇总，不存逐帧事件——跨端同步的体积约束见 PRD §6.2。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GameRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub user_id: String,
    pub game_id: String,
    #[serde(default)]
    pub level_id: String,
    /// 游玩模式：player（玩家）/ auto（宠物自主）
    #[serde(default = "default_game_mode")]
    pub mode: String,
    /// 结果：won / lost
    #[serde(default = "default_game_outcome")]
    pub outcome: String,
    #[serde(default)]
    pub score: i64,
    #[serde(default)]
    pub duration_seconds: i64,
    #[serde(default)]
    pub created_at: i64,
}

fn default_game_mode() -> String {
    "player".to_string()
}

fn default_game_outcome() -> String {
    "lost".to_string()
}

/// 商店商品评论
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Review {
    pub id: String,
    pub asset_id: String,
    pub user_id: String,
    pub user_name: String,
    pub rating: u8, // 1-5
    pub content: String,
    pub created_at: i64,
}

/// 商店发布项（创作者上架的资产包）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreItem {
    pub id: String,
    pub name: String,
    pub asset_type: AssetType,
    pub author_id: String,
    pub author_name: String,
    pub price: f64,
    pub description: String,
    /// 资产包内容（manifest 数据）
    pub pack_data: serde_json::Value,
    /// 作者分成比例 (0-1)，用于特装分成结算
    pub share_ratio: f64,
    pub status: StoreStatus,
    /// 累计销量
    pub sales: u32,
    /// 累计分成收入
    pub revenue: f64,
    pub created_at: i64,
}
