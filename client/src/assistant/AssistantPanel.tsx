/**
 * 生活管家引导面板（PRD 5.2 六步）。
 *
 * 只做界面编排：校验靠 onboarding.ts，持久化靠 assistantStore，文案靠 i18n.ts。
 * 每一步都能「上一步」回去改，授权与模型配置允许跳过。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { usePetStore } from "../store/petStore";
import * as api from "./api";
import {
  CONSENT_PURPOSES,
  PURPOSE_TAGS,
  type ConsentPurpose,
  type PurposeTag,
  type Role,
  type Stage,
} from "./types";
import {
  EMPTY_DRAFT,
  defaultConsentChoices,
  fromProfile,
  k12GuardActive,
  nextStep,
  prevStep,
  toProfile,
  validateStep,
  type ProfileDraft,
} from "./onboarding";
import { tAssistant } from "./i18n";
import {
  CUSTOM_MODEL,
  DEFAULT_PROVIDER_ID,
  PROVIDER_PRESETS,
  defaultBaseUrlFor,
  defaultModelFor,
  providerById,
  resolveProviderConfig,
} from "./providers";
import { useAssistantStore } from "./assistantStore";
import type { Recommendation } from "./types";
import "./assistant.css";

const ROLES: readonly Role[] = ["student", "worker", "freelancer"];
const STAGES: readonly Stage[] = ["primary", "middle", "high", "college"];

export default function AssistantPanel() {
  const lang = usePetStore((s) => s.lang);
  const store = useAssistantStore();
  const t = (key: string, vars?: Record<string, string | number>) =>
    tAssistant(lang, key, vars);

  const [draft, setDraft] = useState<ProfileDraft>(EMPTY_DRAFT);
  const [checked, setChecked] = useState<Record<ConsentPurpose, boolean>>(() =>
    defaultConsentChoices(EMPTY_DRAFT),
  );
  const [issue, setIssue] = useState<string | null>(null);
  const [providerId, setProviderId] = useState(DEFAULT_PROVIDER_ID);
  const [modelChoice, setModelChoice] = useState(defaultModelFor(DEFAULT_PROVIDER_ID));
  const [customModel, setCustomModel] = useState("");
  const [baseUrl, setBaseUrl] = useState(defaultBaseUrlFor(DEFAULT_PROVIDER_ID));
  const [apiKey, setApiKey] = useState("");
  const [providerNote, setProviderNote] = useState<string | null>(null);
  const [timezone, setTimezone] = useState("UTC");

  const desktop = useMemo(() => api.isTauriAvailable(), []);
  const hydratedRef = useRef(false);
  // 采集一次就够：同一会话里反复开面板不该反复读注册表与书签库。
  const signalsRef = useRef<{ installed: string[]; bookmarkedDomains: string[] } | null>(null);

  // 每次「打开面板」只回填一次：授权步骤里 consents 会变，如果跟着重跑，
  // 就会用空草稿覆盖用户刚选的身份与用途（验收时踩到的真实 bug）。
  useEffect(() => {
    if (!store.open) {
      hydratedRef.current = false;
      return;
    }
    if (hydratedRef.current || !store.ready) return;
    hydratedRef.current = true;

    if (store.profile) {
      setDraft(fromProfile(store.profile));
      setChecked(consentChoicesFrom(store.consents));
    } else {
      setDraft(EMPTY_DRAFT);
      setChecked(defaultConsentChoices(EMPTY_DRAFT));
    }
    try {
      setTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    } catch {
      setTimezone("UTC");
    }
  }, [store.open, store.ready, store.profile, store.consents]);

  // 进入收尾页时拉一次推荐；先补齐「已安装 / 已收藏」信号（未授权就保持未判断）。
  useEffect(() => {
    if (!store.open || store.step !== "done") return;
    if (store.recommendLoading || store.recommendations.length > 0) return;
    if (signalsRef.current) {
      void store.loadRecommendations(signalsRef.current);
      return;
    }
    void (async () => {
      const signals = await store.gatherRecommendSignals();
      signalsRef.current = signals;
      await store.loadRecommendations(signals);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.open, store.step]);

  // 学段从「小学/初中」切走后，恢复默认勾选（只在用户没手动改过的前提下由勾选状态承载）。
  useEffect(() => {
    if (!store.profile) setChecked(defaultConsentChoices(draft));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.role, draft.stage]);

  if (!store.open) return null;

  const close = () => store.closePanel();

  const currentProvider = providerById(providerId);
  const changeProvider = (id: string) => {
    setProviderId(id);
    setModelChoice(defaultModelFor(id));
    setBaseUrl(defaultBaseUrlFor(id));
    setProviderNote(null);
  };

  const goNext = async () => {
    const check = validateStep(store.step, draft);
    if (!check.ok) {
      setIssue(check.reason);
      return;
    }
    setIssue(null);

    if (store.step === "consent") {
      const ok = await applyConsents(checked, store);
      if (!ok) return;
    }

    // 模型配置可以跳过，但档案必须落库：跳过只是不保存 Provider，步骤照常收尾。
    if (store.step === "provider") {
      await finish();
      return;
    }

    if (store.step === "done") {
      close();
      return;
    }
    store.setStep(nextStep(store.step));
  };

  const saveProfileNow = async () => {
    const check = validateStep("role", draft);
    if (!check.ok) {
      setIssue(check.reason);
      return false;
    }
    const profile = toProfile(draft, {
      locale: lang,
      timezone,
      version: store.profile?.version ?? 0,
    });
    const saved = await store.persistProfile(profile);
    return saved !== null;
  };

  const saveProvider = async () => {
    if (!desktop) return;
    const model = (modelChoice === CUSTOM_MODEL ? customModel : modelChoice).trim();
    if (!model) {
      setProviderNote(t("provider.model.required"));
      return;
    }
    try {
      if (apiKey.trim().length > 0) {
        await api.setSecret(api.secretIdForProvider(providerId), apiKey.trim());
      }
      const config = resolveProviderConfig({ providerId, model, baseUrl });
      await api.setSetting("provider.primary", config);
      setProviderNote(t("provider.saved", { model: config.model }));
      setApiKey("");
    } catch {
      setProviderNote(t("error.ASSIST_INTERNAL"));
    }
  };

  const finish = async () => {
    if (store.step === "done") {
      close();
      return;
    }
    const ok = await saveProfileNow();
    if (!ok) return;
    await applyConsents(checked, store);
    store.setStep("done");
  };

  const stepIndex = Math.max(1, stepOrderIndex(store.step));
  const total = 6;

  // 收尾页按「已落库的事实」展示，而不是按草稿，避免再出现「选了但显示 —」。
  const savedRole = store.profile?.role ?? draft.role;
  const savedStage = store.profile?.stage ?? draft.stage;
  const savedPurposes = store.profile?.purposes ?? draft.purposes;
  const grantedPurposes = CONSENT_PURPOSES.filter((p) => hasGrant(store.consents, p));

  return (
    <div className="pet-overlay" onClick={close} role="presentation">
      <div
        className="pet-panel assist-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("panel.title")}
      >
        <header className="assist-head">
          <h2>{t("panel.title")}</h2>
          <span className="assist-step">{t("panel.step_of", { current: stepIndex, total })}</span>
          <button className="cb-btn" onClick={close} aria-label={t("panel.close")}>
            ×
          </button>
        </header>

        {!desktop && <p className="assist-warn">{t("panel.need_desktop")}</p>}
        {store.error && (
          <p className="assist-error">
            {t(`error.${store.error.code}`)}
            {store.error.hint ? ` · ${store.error.hint}` : ""}
          </p>
        )}

        <div className="assist-body">
          {store.step === "intro" && (
            <section>
              <h3>{t("intro.title")}</h3>
              <p>{t("intro.body")}</p>
            </section>
          )}

          {store.step === "role" && (
            <section>
              <h3>{t("role.title")}</h3>
              <p className="assist-hint">{t("role.hint")}</p>
              <div className="assist-chips">
                {ROLES.map((role) => (
                  <button
                    key={role}
                    className={`assist-chip${draft.role === role ? " is-on" : ""}`}
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        role,
                        stage: role === "student" ? (d.stage ?? "college") : null,
                      }))
                    }
                  >
                    {t(`role.${role}`)}
                  </button>
                ))}
              </div>

              {draft.role === "student" && (
                <>
                  <h4>{t("stage.title")}</h4>
                  <div className="assist-chips">
                    {STAGES.map((stage) => (
                      <button
                        key={stage}
                        className={`assist-chip${draft.stage === stage ? " is-on" : ""}`}
                        onClick={() => setDraft((d) => ({ ...d, stage }))}
                      >
                        {t(`stage.${stage}`)}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <label className="assist-field">
                <span>{t("stage_detail.hint")}</span>
                <input
                  value={draft.roleDetail}
                  maxLength={80}
                  onChange={(e) => setDraft((d) => ({ ...d, roleDetail: e.target.value }))}
                />
              </label>
            </section>
          )}

          {store.step === "goals" && (
            <section>
              <h3>{t("goals.title")}</h3>
              <p className="assist-hint">{t("goals.hint")}</p>
              <div className="assist-chips">
                {PURPOSE_TAGS.map((tag: PurposeTag) => {
                  const on = draft.purposes.includes(tag);
                  return (
                    <button
                      key={tag}
                      className={`assist-chip${on ? " is-on" : ""}`}
                      onClick={() =>
                        setDraft((d) => ({
                          ...d,
                          purposes: on
                            ? d.purposes.filter((p) => p !== tag)
                            : [...d.purposes, tag],
                        }))
                      }
                    >
                      {t(`purpose.${tag}`)}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {store.step === "consent" && (
            <section>
              <h3>{t("consent.title")}</h3>
              <p className="assist-hint">{t("consent.body")}</p>
              {k12GuardActive(draft) && <p className="assist-warn">{t("consent.k12_notice")}</p>}

              {CONSENT_PURPOSES.map((purpose) => (
                <label key={purpose} className="assist-check">
                  <input
                    type="checkbox"
                    checked={checked[purpose]}
                    onChange={(e) =>
                      setChecked((c) => ({ ...c, [purpose]: e.target.checked }))
                    }
                  />
                  <span>
                    <strong>{t(`consent.${purpose}`)}</strong>
                    <em>{t(`consent.${purpose}.desc`)}</em>
                  </span>
                </label>
              ))}

              {!Object.values(checked).some(Boolean) && (
                <p className="assist-hint">{t("consent.nothing_selected")}</p>
              )}
            </section>
          )}

          {store.step === "provider" && (
            <section>
              <h3>{t("provider.title")}</h3>
              <p className="assist-hint">{t("provider.body")}</p>
              <label className="assist-field">
                <span>{t("provider.vendor")}</span>
                <select value={providerId} onChange={(e) => changeProvider(e.target.value)}>
                  {PROVIDER_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <em>{t("provider.vendor.hint")}</em>
              </label>
              <label className="assist-field">
                <span>{t("provider.model")}</span>
                <select value={modelChoice} onChange={(e) => setModelChoice(e.target.value)}>
                  {currentProvider?.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value={CUSTOM_MODEL}>{t("provider.model.custom")}</option>
                </select>
              </label>
              {modelChoice === CUSTOM_MODEL && (
                <label className="assist-field">
                  <span>{t("provider.custom_model")}</span>
                  <input
                    value={customModel}
                    placeholder={t("provider.custom_model.placeholder")}
                    onChange={(e) => setCustomModel(e.target.value)}
                  />
                </label>
              )}
              <label className="assist-field">
                <span>{t("provider.base_url")}</span>
                <input
                  value={baseUrl}
                  placeholder="https://api.deepseek.com/v1"
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
                <em>{t("provider.base_url.hint")}</em>
              </label>
              <label className="assist-field">
                <span>{t("provider.api_key")}</span>
                <input
                  type="password"
                  value={apiKey}
                  placeholder={t("provider.api_key.placeholder")}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <em>
                  {currentProvider?.keyHint
                    ? t("provider.key_hint", { site: currentProvider.keyHint })
                    : t("provider.api_key.saved")}
                </em>
              </label>
              <button className="cb-btn" disabled={!desktop} onClick={() => void saveProvider()}>
                {t("provider.save")}
              </button>
              {providerNote && <p className="assist-hint">{providerNote}</p>}
            </section>
          )}

          {store.step === "done" && (
            <section>
              <h3>{t("done.title")}</h3>
              <p>{t("done.body")}</p>
              <dl className="assist-summary">
                <dt>{t("done.summary_role")}</dt>
                <dd>
                  {savedRole ? t(`role.${savedRole}`) : "—"}
                  {savedRole === "student" && savedStage ? ` · ${t(`stage.${savedStage}`)}` : ""}
                </dd>
                <dt>{t("done.summary_purposes")}</dt>
                <dd>{savedPurposes.map((p) => t(`purpose.${p}`)).join(" · ") || "—"}</dd>
                <dt>{t("done.summary_consent")}</dt>
                <dd>
                  {grantedPurposes.map((p) => t(`consent.${p}`)).join(" · ") ||
                    t("done.summary_none")}
                </dd>
              </dl>
              <RecommendBlock />
            </section>
          )}

          {issue && <p className="assist-error">{t(`issue.${issue}`)}</p>}
        </div>

        <footer className="assist-foot">
          <button
            className="cb-btn"
            onClick={() => store.setStep(prevStep(store.step))}
            disabled={store.step === "intro"}
          >
            {t("actions.back")}
          </button>
          <span className="assist-spacer" />
          {store.step === "provider" && (
            <button className="cb-btn" onClick={() => void finish()}>
              {t("actions.skip")}
            </button>
          )}
          {store.step === "done" ? (
            <button className="cb-btn primary" onClick={close}>
              {t("actions.finish")}
            </button>
          ) : (
            <button className="cb-btn primary" onClick={() => void goNext()} disabled={store.busy}>
              {store.step === "intro" ? t("intro.cta") : t("actions.next")}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

function hasGrant(consents: { purpose: string }[], purpose: string): boolean {
  return consents.some((c) => c.purpose === purpose);
}

/** 已保存的授权 → 勾选状态。 */
function consentChoicesFrom(consents: { purpose: string }[]): Record<ConsentPurpose, boolean> {
  return {
    software: hasGrant(consents, "software"),
    browser: hasGrant(consents, "browser"),
    activity: hasGrant(consents, "activity"),
    recent_files: hasGrant(consents, "recent_files"),
  };
}

function stepOrderIndex(step: string): number {
  return ["intro", "role", "goals", "consent", "provider", "done"].indexOf(step) + 1;
}

/** 把勾选状态同步到后端：勾上就授权，取消就撤回。 */
async function applyConsents(
  checked: Record<ConsentPurpose, boolean>,
  store: ReturnType<typeof useAssistantStore.getState>,
): Promise<boolean> {
  let ok = true;
  for (const purpose of CONSENT_PURPOSES) {
    const granted = hasGrant(store.consents, purpose);
    if (checked[purpose] && !granted) {
      ok = (await store.grant(purpose)) && ok;
    } else if (!checked[purpose] && granted) {
      ok = (await store.revoke(purpose)) && ok;
    }
  }
  return ok;
}

/** 收尾页的推荐列表：只展示精选目录条目，动作一律可撤销（不感兴趣 = 永久忽略）。 */
function RecommendBlock() {
  const lang = usePetStore((s) => s.lang);
  const store = useAssistantStore();
  const t = useMemo(() => (key: string, vars?: Record<string, string | number>) => tAssistant(lang, key, vars), [lang]);

  const roleKey = store.profile?.role ? `role.${store.profile.role}` : null;
  const reasonOf = (rec: Recommendation) => {
    const platforms = rec.evidence.platforms ?? [];
    // 有桌面端就按桌面端说：DeepL 这类既有客户端又有网页版的，说「网页版」会误导。
    const desktopReady = platforms.some((p) => p === "windows" || p === "macos" || p === "linux");
    const platform = desktopReady ? t("rec.platform.desktop") : t("rec.platform.web");
    const license = rec.evidence.license ?? "other";
    const known = ["free", "freemium", "paid", "trial"] as const;
    const price = known.includes(license as (typeof known)[number])
      ? t(`rec.price.${license}`)
      : t("rec.price.other");
    return t("rec.reason", {
      role: roleKey ? t(roleKey) : t("rec.empty"),
      platform,
      price,
    });
  };

  return (
    <section className="assist-rec">
      <div className="assist-rec-head">
        <h4>{t("rec.title")}</h4>
        <button
          className="cb-btn"
          onClick={() => void store.loadRecommendations()}
          disabled={store.recommendLoading}
        >
          {store.recommendLoading ? t("rec.loading") : t("rec.refresh")}
        </button>
      </div>
      <p className="assist-hint">{t("rec.hint")}</p>
      {store.recommendations.length === 0 && !store.recommendLoading && (
        <p className="assist-hint">{t("rec.empty")}</p>
      )}
      <ul className="assist-rec-list">
        {store.recommendations.map((rec) => (
          <li key={rec.id} className="assist-rec-item">
            <div className="assist-rec-title">
              <strong>{rec.title}</strong>
            </div>
            <p className="assist-hint">{reasonOf(rec)}</p>
            {rec.match_state === "installed" && (
              <span className="assist-badge">{t("rec.state.installed")}</span>
            )}
            {rec.match_state === "bookmarked" && (
              <span className="assist-badge">{t("rec.state.bookmarked")}</span>
            )}
            <div className="assist-rec-actions">
              <button className="cb-btn" onClick={() => void api.openUrl(rec.url)}>
                {t("rec.open")}
              </button>
              <button
                className="cb-btn"
                onClick={() => void store.actOnRecommendation(rec.id, "dismissed")}
              >
                {t("rec.dismiss")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {store.recommendLimitations.length > 0 && (
        <ul className="assist-limits">
          {store.recommendLimitations.map((code) => (
            <li key={code}>{t(`rec.limit.${code}`)}</li>
          ))}
        </ul>
      )}
      {store.catalogVersion && (
        <p className="assist-hint">{t("rec.version", { version: store.catalogVersion })}</p>
      )}
    </section>
  );
}
