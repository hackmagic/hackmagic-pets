import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConsentGrant, Profile } from "./types";

// 假后端：只保留内存状态，避免测试依赖 Tauri。
const backend = {
  profile: null as Profile | null,
  consents: [] as ConsentGrant[],
  settings: {} as Record<string, unknown>,
  secrets: [] as string[],
};

vi.mock("./api", () => ({
  isTauriAvailable: () => true,
  AssistError: class AssistError extends Error {},
  isAssistError: () => false,
  getProfile: async () => backend.profile,
  saveProfile: async (profile: Profile) => {
    backend.profile = { ...profile, version: (profile.version ?? 0) + 1 };
    return backend.profile;
  },
  listConsents: async () => ({
    notice_version: 1,
    active: backend.consents.map((c) => c.purpose),
    consents: [...backend.consents],
  }),
  grantConsent: async (purpose: string) => {
    backend.consents = [
      ...backend.consents,
      {
        id: purpose,
        purpose,
        scope: {},
        notice_version: 1,
        granted_at: new Date().toISOString(),
        expires_at: null,
        revoked_at: null,
      } as ConsentGrant,
    ];
    return { ok: true };
  },
  revokeConsent: async (purpose: string) => {
    backend.consents = backend.consents.filter((c) => c.purpose !== purpose);
    return { ok: true };
  },
  platformInfo: async () => ({
    os: "windows",
    version: "test",
    arch: "x86_64",
    capabilities: {},
  }),
  purgeAll: async () => ({ counts: {}, audit_kept: true }),
  setSecret: async (id: string) => {
    backend.secrets.push(id);
    return { ok: true };
  },
  secretIdForProvider: (id: string) => `provider.${id}.api_key`,
  setSetting: async (key: string, value: unknown) => {
    backend.settings[key] = value;
    return { ok: true };
  },
  catalogInfo: async () => ({
    version: "test",
    updated_at: "2026-11-22T00:00:00Z",
    count: 1,
    source: "builtin",
  }),
  recommend: async () => ({
    items: [
      {
        id: "rec-vscode",
        catalog_id: "vscode",
        kind: "software",
        title: "Visual Studio Code",
        url: "https://code.visualstudio.com/",
        reason: "",
        score: 0.82,
        evidence: { license: "free", platforms: ["windows", "web"], tags: ["编辑器"] },
        match_state: "matched",
        status: "new",
        created_at: "2026-11-22T00:00:00Z",
      },
    ],
    catalog_version: "test",
    generated_at: "2026-11-22T00:00:00Z",
    limitations: [],
  }),
  recommendAct: async () => ({ ok: true }),
  collectSoftware: async () => ({
    source: "installed_software",
    status: "ok",
    collected_at: "2026-11-22T00:00:00Z",
    window: null,
    items: [{ name: "Anki", version: "24.6", publisher: "", installed_at: null, scope: "machine", kind: "app" }],
    stats: { count: 1, duration_ms: 1 },
    limitations: [],
  }),
  collectBrowsers: async () => ({
    source: "browser",
    collected_at: "2026-11-22T00:00:00Z",
    window: null,
    browsers: [
      {
        id: "edge",
        profile: "Default",
        status: "ok",
        window_days: 30,
        history: null,
        bookmarks: { count: 1, top_domains: [{ domain: "apps.ankiweb.net", count: 1 }] },
        limitations: [],
      },
    ],
    limitations: [],
  }),
  openUrl: async () => ({ ok: true }),
}));

import AssistantPanel from "./AssistantPanel";
import { useAssistantStore } from "./assistantStore";

function resetStores() {
  backend.profile = null;
  backend.consents = [];
  backend.settings = {};
  backend.secrets = [];
  useAssistantStore.setState({
    open: true,
    step: "role",
    ready: true,
    busy: false,
    error: null,
    profile: null,
    consents: [],
    noticeVersion: 1,
    platform: null,
    lastPurge: null,
  });
}

const clickButton = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
};

describe("AssistantPanel 六步流程", () => {
  beforeEach(() => {
    resetStores();
  });

  it("选身份、选用途、改授权之后，收尾页仍然显示已选内容", async () => {
    render(<AssistantPanel />);

    // 身份步骤：选学生，默认落在大学
    clickButton("学生");
    clickButton("下一步");

    // 用途步骤
    await waitFor(() => expect(screen.getByText("想解决什么")).toBeTruthy());
    clickButton("学习与考试");
    clickButton("下一步");

    // 授权步骤：把四项都勾上；点下一步时才写后端，consents 随之变化
    await waitFor(() => expect(screen.getByText("数据授权")).toBeTruthy());
    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    checkboxes.forEach((cb) => {
      if (!cb.checked) fireEvent.click(cb);
    });
    clickButton("下一步");
    await waitFor(() => expect(backend.consents.length).toBeGreaterThan(0));

    // 模型步骤跳过 → 收尾
    await waitFor(() => expect(screen.getByText("连接大模型")).toBeTruthy());
    clickButton("暂时跳过");

    await waitFor(() => expect(screen.getByText("可以开始了")).toBeTruthy());
    // 关键回归点：身份与用途不能变回「—」
    expect(screen.getByText(/学生 · 大学/)).toBeTruthy();
    expect(screen.getByText(/学习与考试/)).toBeTruthy();
    expect(backend.profile?.role).toBe("student");
    expect(backend.profile?.purposes).toEqual(["study"]);
    expect(backend.consents.map((c) => c.purpose)).toContain("browser");

    // 收尾页应出现精选目录推荐，且「不感兴趣」会把它从列表移除
    await waitFor(() => expect(screen.getByText("Visual Studio Code")).toBeTruthy());
    clickButton("不感兴趣");
    await waitFor(() => expect(screen.queryByText("Visual Studio Code")).toBeNull());

    // 点「完成」必须关闭面板，而不是原地再存一次（用户反馈的「卡住」）
    clickButton("完成");
    await waitFor(() => expect(useAssistantStore.getState().open).toBe(false));
  });

  it("模型步骤选中供应商后，保存的是该供应商的默认模型", async () => {
    useAssistantStore.setState({ step: "provider" });
    render(<AssistantPanel />);

    const selects = screen.getAllByRole("combobox") as HTMLSelectElement[];
    // 默认 DeepSeek + deepseek-flash
    expect(selects[0].value).toBe("deepseek");
    expect(selects[1].value).toBe("deepseek-flash");

    // 换成 OpenAI，模型应跟着换成该家的第一个模型
    fireEvent.change(selects[0], { target: { value: "openai" } });
    const after = screen.getAllByRole("combobox") as HTMLSelectElement[];
    expect(after[1].value).toBe("gpt-4o-mini");

    const keyInput = screen.getByPlaceholderText("仅保存到本机钥匙串");
    fireEvent.change(keyInput, { target: { value: "sk-test-123" } });
    clickButton("保存配置");

    await waitFor(() => expect(backend.secrets).toContain("provider.openai.api_key"));
    expect(backend.settings["provider.primary"]).toEqual({
      id: "openai",
      base_url: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      auth: "byok",
    });
  });

  it("没选身份就点下一步，会停在原步骤并提示", async () => {
    render(<AssistantPanel />);

    clickButton("下一步");

    await waitFor(() => expect(screen.getByText("请先选择身份")).toBeTruthy());
    expect(useAssistantStore.getState().step).toBe("role");
    expect(backend.profile).toBeNull();
  });
});
