import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, AdminStats, AdminUser, Settlement, StoreItem } from "../api/client";
import { useAdminPanelStore } from "../store/adminPanelStore";

/** 预置管理员账号（与服务端 seed_admin / .env 默认一致） */
const DEFAULT_ADMIN_EMAIL = "admin@hackmagic.com";
const DEFAULT_ADMIN_PASSWORD = "admin123";

/**
 * 管理后台面板：数据看板 / 商品审核 / 用户管理 / 分成结算。
 * 需以管理员账号登录（服务端预置 admin@hackmagic.com / admin123）。
 */
export function AdminPanel() {
  const { t } = useTranslation();
  const store = useAdminPanelStore();
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [msg, setMsg] = useState<string>("");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [pending, setPending] = useState<StoreItem[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [tab, setTab] = useState<"pending" | "users" | "settle">("pending");
  const [loading, setLoading] = useState(false);
  const [, force] = useState(0);

  const isAdmin = store.isAdmin;

  const loadAll = async () => {
    setLoading(true);
    try {
      const [s, p, u, st] = await Promise.all([
        api.adminStats(),
        api.pendingItems(),
        api.adminUsers(),
        api.settlements(),
      ]);
      setStats(s);
      setPending(p);
      setUsers(u);
      setSettlements(st);
    } catch (e) {
      setMsg((e as Error).message);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (store.open && isAdmin) void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.open, isAdmin]);

  const handleLogin = async (useDefault = false) => {
    try {
      await api.login(
        useDefault ? DEFAULT_ADMIN_EMAIL : email,
        useDefault ? DEFAULT_ADMIN_PASSWORD : pass,
      );
      if (api.user?.role !== "admin") {
        setMsg(t("admin.notAdmin"));
        return;
      }
      setMsg(t("admin.loginOk"));
      setEmail("");
      setPass("");
      store.setIsAdmin(true);
      force((x) => x + 1);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handleApprove = async (id: string) => {
    try {
      await api.approveItem(id);
      setMsg(t("admin.approved"));
      await loadAll();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handleReject = async (id: string) => {
    try {
      await api.rejectItem(id);
      setMsg(t("admin.rejected"));
      await loadAll();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const fmtTime = (ts: number) =>
    new Date(ts * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });

  if (!store.open) return null;

  return (
    <div className="studio-overlay" onClick={() => store.setOpen(false)}>
      <div className="studio-panel store-panel admin-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-head">
          <span>🛠 {t("admin.title")}</span>
          <button className="close" onClick={() => store.setOpen(false)}>
            ×
          </button>
        </div>

        {/* 管理员登录 */}
        {!isAdmin && (
          <div className="sys-sec">
            <div className="sec-title">🔐 {t("admin.login")}</div>
            <div className="sec-row">
              <input
                className="sec-input"
                placeholder={t("admin.email")}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="sec-input"
                type="password"
                placeholder={t("admin.password")}
                value={pass}
                onChange={(e) => setPass(e.target.value)}
              />
              <button className="cb-btn sec-btn" onClick={() => handleLogin(false)}>
                {t("admin.login")}
              </button>
            </div>
            <div className="sec-row">
              <button className="cb-btn sec-btn" onClick={() => handleLogin(true)}>
                {t("admin.useDefault")}
              </button>
              <span className="admin-hint">{t("admin.loginHint")}</span>
            </div>
          </div>
        )}

        {isAdmin && (
          <>
            {/* 数据看板 */}
            <div className="sys-sec">
              <div className="sec-title">
                📊 {t("admin.stats")}
                <button className="cb-btn sec-toggle" onClick={loadAll}>
                  ↻
                </button>
              </div>
              <div className="admin-stats">
                <div className="stat-card">
                  <div className="stat-num">{stats?.users ?? "-"}</div>
                  <div className="stat-label">{t("admin.users")}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-num">{stats?.assets ?? "-"}</div>
                  <div className="stat-label">{t("admin.assets")}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-num">{stats?.orders ?? "-"}</div>
                  <div className="stat-label">{t("admin.orders")}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-num">{stats?.licenses ?? "-"}</div>
                  <div className="stat-label">{t("admin.licenses")}</div>
                </div>
              </div>
            </div>

            {/* 标签页 */}
            <div className="sys-sec">
              <div className="store-tabs">
                <button
                  className={`tab-btn ${tab === "pending" ? "on" : ""}`}
                  onClick={() => setTab("pending")}
                >
                  {t("admin.pending")}（{pending.length}）
                </button>
                <button
                  className={`tab-btn ${tab === "users" ? "on" : ""}`}
                  onClick={() => setTab("users")}
                >
                  {t("admin.userList")}（{users.length}）
                </button>
                <button
                  className={`tab-btn ${tab === "settle" ? "on" : ""}`}
                  onClick={() => setTab("settle")}
                >
                  {t("admin.settlements")}（{settlements.length}）
                </button>
              </div>

              {loading ? (
                <div className="sec-empty">{t("store.loading")}</div>
              ) : tab === "pending" ? (
                pending.length === 0 ? (
                  <div className="sec-empty">{t("admin.noPending")}</div>
                ) : (
                  <ul className="store-list">
                    {pending.map((item) => (
                      <li key={item.id} className="store-item">
                        <div className="store-info">
                          <div className="store-name">{item.name}</div>
                          <div className="store-meta">
                            {t("admin.author")}: {item.author_name} · ¥{item.price}
                          </div>
                        </div>
                        <button
                          className="cb-btn sec-btn approve-btn"
                          onClick={() => handleApprove(item.id)}
                        >
                          ✓ {t("admin.approve")}
                        </button>
                        <button
                          className="cb-btn sec-btn reject-btn"
                          onClick={() => handleReject(item.id)}
                        >
                          ✕ {t("admin.reject")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : tab === "users" ? (
                <ul className="admin-list">
                  {users.map((u) => (
                    <li key={u.id} className="admin-list-item">
                      <span className="admin-name">{u.nickname}</span>
                      <span className="admin-email">{u.email}</span>
                      <span
                        className={`admin-role ${u.role === "admin" ? "admin-role-admin" : ""}`}
                      >
                        {u.role}
                      </span>
                      <span className="admin-date">{fmtTime(u.created_at)}</span>
                    </li>
                  ))}
                </ul>
              ) : settlements.length === 0 ? (
                <div className="sec-empty">{t("admin.empty")}</div>
              ) : (
                <ul className="admin-list">
                  {settlements.map((s) => (
                    <li key={s.author_id} className="admin-list-item">
                      <span className="admin-name">{s.author_name}</span>
                      <span className="admin-amount">¥{s.amount.toFixed(2)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {msg && <div className="store-msg">{msg}</div>}
      </div>
    </div>
  );
}
