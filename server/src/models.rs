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
}

/// 订阅计划
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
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
