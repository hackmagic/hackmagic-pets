import { useEffect, useState } from "react";
import { api, StoreItem } from "../api/client";
import { useStorePanelStore } from "../store/storePanelStore";

interface StorePanelProps {
  t: (key: string) => string;
  onLoadPack: (pack: Record<string, unknown>) => void;
}

/**
 * 商店面板：浏览商店 / 登录 / 购买 / 下载资产包 / 发布自己生成的资产。
 */
export function StorePanel({ t: _t, onLoadPack }: StorePanelProps) {
  const store = useStorePanelStore();
  const [items, setItems] = useState<StoreItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string>("");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [publishName, setPublishName] = useState("");
  const [publishPrice, setPublishPrice] = useState("9.9");
  const [, force] = useState(0);

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = async () => {
    setLoading(true);
    try {
      setItems(await api.listStore());
    } catch {
      /* server not reachable */
    }
    setLoading(false);
  };

  if (!store.open) return null;

  const handleLogin = async () => {
    try {
      if (loginEmail.includes("register")) {
        // 简单注册：邮箱含 register 前缀时走注册
        await api.register(
          loginEmail.replace("register:", ""),
          loginPass,
          loginEmail.split("@")[0],
        );
      } else {
        await api.login(loginEmail, loginPass);
      }
      setMsg("登录成功");
      setLoginEmail("");
      setLoginPass("");
      force((x) => x + 1);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handleRegister = async () => {
    try {
      const email = `user${Date.now()}@hackmagic.com`;
      await api.register(email, "secret123", "体验用户");
      setMsg("已注册并登录：" + email);
      force((x) => x + 1);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handlePurchase = async (item: StoreItem) => {
    try {
      if (!api.token) {
        await handleRegister();
      }
      await api.purchase(item.id);
      setMsg(`已购买：${item.name}`);
      await refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const handleDownload = async (item: StoreItem) => {
    try {
      const d = await api.download(item.id);
      onLoadPack(d.pack);
      setMsg(`已下载并加载：${d.name}`);
    } catch (e) {
      setMsg("请先购买后再下载");
    }
  };

  const handlePublish = async () => {
    try {
      const item = await api.publish({
        name: publishName || "AI 生成宠物",
        asset_type: "pack",
        price: parseFloat(publishPrice) || 0,
        description: "由创作工厂生成",
        share_ratio: 0.7,
        pack_data: { manifest: { name: publishName || "AI 宠物", version: "1.0.0" } },
      });
      setMsg(`已发布，等待审核：${item.name}`);
      setPublishName("");
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <div className="studio-overlay" onClick={() => store.setOpen(false)}>
      <div className="studio-panel store-panel" onClick={(e) => e.stopPropagation()}>
        <div className="studio-head">
          <span>🛍 宠物商店</span>
          <button className="close" onClick={() => store.setOpen(false)}>
            ×
          </button>
        </div>

        {/* 账号 */}
        <div className="sys-sec">
          <div className="sec-title">
            👤 账号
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
                登录
              </button>
            </div>
          ) : (
            <div className="sec-row">
              <button className="cb-btn sec-btn" onClick={handleRegister}>
                注册新体验账号
              </button>
            </div>
          )}
        </div>

        {/* 发布 */}
        <div className="sys-sec">
          <div className="sec-title">🚀 发布我的创作</div>
          <div className="sec-row">
            <input
              className="sec-input"
              placeholder="名称"
              value={publishName}
              onChange={(e) => setPublishName(e.target.value)}
            />
            <input
              className="sec-input short"
              placeholder="价格"
              value={publishPrice}
              onChange={(e) => setPublishPrice(e.target.value)}
            />
            <button className="cb-btn sec-btn" onClick={handlePublish}>
              发布
            </button>
          </div>
        </div>

        {/* 商店列表 */}
        <div className="sys-sec">
          <div className="sec-title">
            🎁 商店（{items.length}）
            <button className="cb-btn sec-toggle" onClick={refresh}>
              ↻
            </button>
          </div>
          {loading ? (
            <div className="sec-empty">加载中...</div>
          ) : items.length === 0 ? (
            <div className="sec-empty">
              暂无商品（请确认服务端已启动，或等待审核）
            </div>
          ) : (
            <ul className="store-list">
              {items.map((item) => (
                <li key={item.id} className="store-item">
                  <div className="store-info">
                    <div className="store-name">{item.name}</div>
                    <div className="store-meta">
                      by {item.author_name} · 销量 {item.sales}
                    </div>
                  </div>
                  <div className="store-price">¥{item.price}</div>
                  <button className="cb-btn sec-btn" onClick={() => handlePurchase(item)}>
                    购买
                  </button>
                  <button className="cb-btn sec-btn" onClick={() => handleDownload(item)}>
                    下载
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {msg && <div className="store-msg">{msg}</div>}
        <div className="sec-empty hint">
          提示：请先启动服务端（server 目录 cargo run）
        </div>
      </div>
    </div>
  );
}
