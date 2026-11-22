import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, StoreItem } from "../api/client";
import { useStorePanelStore } from "../store/storePanelStore";

interface StorePanelProps {
  onLoadPack: (pack: Record<string, unknown>) => void;
}

/** 评论数据 */
interface Review {
  id: string;
  asset_id: string;
  user_id: string;
  user_name: string;
  rating: number;
  content: string;
  created_at: number;
}

/**
 * 商店面板：浏览商店 / 收藏 / 登录 / 购买 / 下载资产包 / 发布自己生成的资产 / 评论。
 */
export function StorePanel({ onLoadPack }: StorePanelProps) {
  const { t } = useTranslation();
  const store = useStorePanelStore();
  const [items, setItems] = useState<StoreItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string>("");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [publishName, setPublishName] = useState("");
  const [publishPrice, setPublishPrice] = useState("9.9");
  // 评分/评论
  const [ratings, setRatings] = useState<Record<string, { average: number; count: number }>>({});
  const [reviewsMap, setReviewsMap] = useState<Record<string, Review[]>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewText, setReviewText] = useState("");
  // 收藏 / 视图
  const [favorites, setFavorites] = useState<Set<string>>(new Set());
  const [view, setView] = useState<"all" | "mine">("all");
  const [, force] = useState(0);

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = async () => {
    setLoading(true);
    try {
      const list = await api.listStore();
      setItems(list);
      // 加载评分
      const ratingsMap: Record<string, { average: number; count: number }> = {};
      await Promise.all(
        list.map(async (item) => {
          ratingsMap[item.id] = await api.getRating(item.id);
        }),
      );
      setRatings(ratingsMap);
      // 加载收藏状态
      if (api.token) {
        const favs = await api.myFavorites();
        setFavorites(new Set(favs.map((f) => f.id)));
      }
    } catch {
      /* server not reachable */
    }
    setLoading(false);
  };

  /** 提交评论 */
  const handleReview = async (itemId: string) => {
    try {
      if (!api.token) {
        setMsg(t("store.loginRequired"));
        return;
      }
      await api.createReview(itemId, reviewRating, reviewText);
      setMsg(t("store.reviewDone"));
      setReviewingId(null);
      setReviewText("");
      await refresh();
      setReviewsMap((prev) => ({ ...prev, [itemId]: [] }));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  /** 展开/收起评论列表 */
  const handleToggleReviews = async (itemId: string) => {
    const expanding = reviewingId !== itemId;
    setReviewingId(expanding ? itemId : null);
    if (expanding && !reviewsMap[itemId]) {
      const list = await api.listReviews(itemId);
      setReviewsMap((prev) => ({ ...prev, [itemId]: list as unknown as Review[] }));
    }
  };

  /** 切换收藏 */
  const handleToggleFavorite = async (itemId: string) => {
    try {
      if (!api.token) {
        setMsg(t("store.loginRequired"));
        return;
      }
      const now = await api.toggleFavorite(itemId);
      setFavorites((prev) => {
        const next = new Set(prev);
        if (now) next.add(itemId);
        else next.delete(itemId);
        return next;
      });
      setMsg(now ? t("store.favorited") : t("store.unfavorited"));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  /** 星星渲染 */
  const renderStars = (avg: number) => {
    const full = Math.round(avg);
    return "★".repeat(full) + "☆".repeat(5 - full);
  };

  /** 时间格式化 */
  const fmtTime = (ts: number) =>
    new Date(ts * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });

  if (!store.open) return null;

  const handleLogin = async () => {
    try {
      await api.login(loginEmail, loginPass);
      setMsg(t("store.loginOk"));
      setLoginEmail("");
      setLoginPass("");
      force((x) => x + 1);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  /**
   * 注册：使用表单里输入的邮箱/密码。
   * 不再自动生成 `user{ts}@hackmagic.com` + 硬编码弱口令 `secret123` 的「体验账号」。
   */
  const handleRegister = async () => {
    try {
      const email = loginEmail.trim();
      if (!email || !loginPass) {
        setMsg(t("store.loginRequired"));
        return;
      }
      if (loginPass.length < 6) {
        setMsg(t("store.passwordTooShort"));
        return;
      }
      await api.register(email, loginPass, email.split("@")[0] || "用户");
      setMsg(t("store.registered"));
      setLoginEmail("");
      setLoginPass("");
      force((x) => x + 1);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handlePurchase = async (item: StoreItem) => {
    try {
      if (!api.token) {
        setMsg(t("store.loginRequired"));
        return;
      }
      await api.purchase(item.id);
      setMsg(`${t("store.bought")}: ${item.name}`);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handleDownload = async (item: StoreItem) => {
    try {
      const d = await api.download(item.id);
      onLoadPack(d.pack);
      setMsg(`${t("store.downloaded")}: ${d.name}`);
    } catch {
      setMsg(t("store.notOwned"));
    }
  };

  const handlePublish = async () => {
    try {
      const item = await api.publish({
        name: publishName || t("store.published"),
        asset_type: "pack",
        price: parseFloat(publishPrice) || 0,
        description: "由创作工厂生成",
        share_ratio: 0.7,
        pack_data: { manifest: { name: publishName || "AI 宠物", version: "1.0.0" } },
      });
      setMsg(`${t("store.published")}: ${item.name}`);
      setPublishName("");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const shownItems = view === "mine" ? items.filter((i) => favorites.has(i.id)) : items;

  return (
    <div className="studio-overlay" onClick={() => store.setOpen(false)}>
      <div className="studio-panel store-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-head">
          <span>🛍 {t("store.title")}</span>
          <button className="close" onClick={() => store.setOpen(false)}>
            ×
          </button>
        </div>

        {/* 账号 */}
        <div className="sys-sec">
          <div className="sec-title">
            👤 {t("store.account")}
            {api.token && <span className="store-user">{api.user?.nickname}</span>}
          </div>
          {!api.token ? (
            <div className="sec-row">
              <input
                className="sec-input"
                placeholder="邮箱"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
              />
              <input
                className="sec-input"
                type="password"
                placeholder="密码"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
              />
              <button className="cb-btn sec-btn" onClick={handleLogin}>
                {t("store.login")}
              </button>
              <button className="cb-btn sec-btn" onClick={handleRegister}>
                {t("store.register")}
              </button>
            </div>
          ) : null}
        </div>

        {/* 发布 */}
        <div className="sys-sec">
          <div className="sec-title">🚀 {t("store.publish")}</div>
          <div className="sec-row">
            <input
              className="sec-input"
              placeholder={t("store.name") ?? "Name"}
              value={publishName}
              onChange={(e) => setPublishName(e.target.value)}
            />
            <input
              className="sec-input short"
              placeholder={t("studio.publishPrice")}
              value={publishPrice}
              onChange={(e) => setPublishPrice(e.target.value)}
            />
            <button className="cb-btn sec-btn" onClick={handlePublish}>
              {t("studio.publishBtn")}
            </button>
          </div>
        </div>

        {/* 商店列表 */}
        <div className="sys-sec">
          <div className="sec-title">
            🎁 {t("store.list")}（{shownItems.length}）
            <button className="cb-btn sec-toggle" onClick={refresh}>
              ↻
            </button>
          </div>
          {/* 视图切换 */}
          <div className="store-tabs">
            <button
              className={`tab-btn ${view === "all" ? "on" : ""}`}
              onClick={() => setView("all")}
            >
              {t("store.all")}
            </button>
            <button
              className={`tab-btn ${view === "mine" ? "on" : ""}`}
              onClick={() => setView("mine")}
            >
              ♥ {t("store.myFavorites")}（{favorites.size}）
            </button>
          </div>
          {loading ? (
            <div className="sec-empty">{t("store.loading")}</div>
          ) : shownItems.length === 0 ? (
            <div className="sec-empty">
              {view === "mine" ? t("store.noFavorites") : t("store.empty")}
            </div>
          ) : (
            <ul className="store-list">
              {shownItems.map((item) => (
                <li key={item.id} className="store-item">
                  <div className="store-info">
                    <div className="store-name">{item.name}</div>
                    <div className="store-meta">
                      by {item.author_name} · {t("store.sales")} {item.sales}
                    </div>
                    <div className="store-rating">
                      <span className="stars">
                        {renderStars(ratings[item.id]?.average ?? 0)}
                      </span>
                      <span className="rating-num">
                        {ratings[item.id]?.average?.toFixed(1) ?? "0.0"}
                        <span className="rating-count">
                          ({ratings[item.id]?.count ?? 0})
                        </span>
                      </span>
                    </div>
                  </div>
                  <div className="store-price">¥{item.price}</div>
                  <button
                    className={`cb-btn sec-btn fav-btn ${favorites.has(item.id) ? "on" : ""}`}
                    title={t("store.favorite")}
                    onClick={() => handleToggleFavorite(item.id)}
                  >
                    {favorites.has(item.id) ? "♥" : "♡"}
                  </button>
                  <button className="cb-btn sec-btn" onClick={() => handlePurchase(item)}>
                    {t("store.buy")}
                  </button>
                  <button className="cb-btn sec-btn" onClick={() => handleDownload(item)}>
                    {t("store.download")}
                  </button>
                  <button
                    className="cb-btn sec-btn"
                    onClick={() => handleToggleReviews(item.id)}
                  >
                    ⭐
                  </button>
                  {reviewingId === item.id && (
                    <div className="review-box">
                      {/* 已有评论 */}
                      <div className="review-list">
                        {reviewsMap[item.id]?.length ? (
                          reviewsMap[item.id].map((r) => (
                            <div key={r.id} className="review-entry">
                              <div className="review-head">
                                <span className="review-user">{r.user_name}</span>
                                <span className="review-stars-mini">
                                  {renderStars(r.rating)}
                                </span>
                                <span className="review-date">{fmtTime(r.created_at)}</span>
                              </div>
                              {r.content && <div className="review-body">{r.content}</div>}
                            </div>
                          ))
                        ) : (
                          <div className="review-none">{t("store.noReviews")}</div>
                        )}
                      </div>
                      {/* 发表评论 */}
                      <div className="review-stars">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            className={`star-btn ${n <= reviewRating ? "on" : ""}`}
                            onClick={() => setReviewRating(n)}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                      <input
                        className="sec-input"
                        placeholder={t("store.reviewPlaceholder")}
                        value={reviewText}
                        onChange={(e) => setReviewText(e.target.value)}
                      />
                      <button className="cb-btn sec-btn" onClick={() => handleReview(item.id)}>
                        {t("store.submit")}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {msg && <div className="store-msg">{msg}</div>}
        <div className="sec-empty hint">
          {t("store.hint")}
        </div>
      </div>
    </div>
  );
}
