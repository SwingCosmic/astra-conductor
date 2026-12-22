import { httpServices } from "./service-helpers.js";
import { describe, expect, it, vi } from "vitest";
import {
  AppError,
  CodexAccountProvisioner,
  CodexAdapter,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  providerCatalog,
  toPublicAccount,
  toPublicUsage,
  type Account,
  type AuthMethod,
  type CredentialCipherPort,
  type CredentialEnvelope,
  type ProviderContribution,
} from "../src/internal.js";

const now = new Date("2026-09-24T00:00:00.000Z");

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(payload)}.`;
}

function idToken(email: string, workspace: string, user: string): string {
  return jwt({
    email,
    exp: Math.floor(now.getTime() / 1000) + 3600,
    "https://api.openai.com/auth": {
      chatgpt_account_id: workspace,
      chatgpt_user_id: user,
      chatgpt_plan_type: "plus",
    },
  });
}

class FakeCipher implements CredentialCipherPort {
  available = true;
  rotate = false;

  async isAvailable(): Promise<boolean> {
    return this.available;
  }

  async encrypt(plaintext: string): Promise<Uint8Array> {
    return Buffer.from(`sealed:${Buffer.from(plaintext).toString("base64")}`);
  }

  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    const value = Buffer.from(ciphertext).toString();
    if (!value.startsWith("sealed:")) throw new Error("damaged ciphertext");
    return {
      plaintext: Buffer.from(value.slice(7), "base64").toString(),
      shouldReEncrypt: this.rotate,
    };
  }
}

function catalogDescriptor(provider: string): ProviderContribution["descriptor"] {
  const descriptor = providerCatalog.find(item => item.provider === provider);
  if (!descriptor) throw new Error(`missing catalog descriptor: ${provider}`);
  return { ...descriptor, capabilities: ["account", "usage"] };
}

/** 用本地构造的 CodexAdapter 拼出一份与真实目录一致的 contribution。 */
function codexContribution(adapter: CodexAdapter): ProviderContribution {
  return {
    descriptor: catalogDescriptor("openai"),
    account: {
      providerId: "openai",
      supportedMethods: ["browser-oauth", "device-code", "cli-import"],
      startAuth: async () => {
        throw new Error("not used in this test");
      },
      refreshCredentials: (account, envelope, options) =>
        adapter.refreshCredentials(account, envelope, options.force),
    },
    usage: {
      providerId: "openai",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
    },
  };
}

function account(
  id: string,
  enabled = true,
  authMethod: AuthMethod = "cli-import",
): Account {
  return {
    id,
    provider: "openai",
    offeringId: "codex",
    authMethod,
    stableIdentity: `workspace:${id}`,
    displayName: `${id}@example.test`,
    maskedIdentifier: `${id.slice(0, 2)}***@example.test`,
    enabled,
    credentialState: "available",
    publicMetadata: { workspaceId: `workspace-${id}` },
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

function envelope(
  accountId: string,
  suffix = "old",
  authMethod: AuthMethod = "cli-import",
): CredentialEnvelope {
  return {
    version: 1,
    accountId,
    provider: "openai",
    authMethod,
    expiresAt: new Date(now.getTime() - 60_000).toISOString(),
    secrets: {
      accessToken: `access-${suffix}`,
      refreshToken: `refresh-${suffix}`,
      idToken: `id-${suffix}`,
    },
  };
}

describe("stage 3 core boundaries", () => {
  it("provisions every Codex credential source and deduplicates stable identities", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    let sequence = 0;
    const provisioner = new CodexAccountProvisioner(
      storage,
      vault,
      () => now,
      () => `account-${++sequence}`,
    );
    const adapter = new CodexAdapter(httpServices(fetch, { now: () => now }));

    const browser = adapter.fromBrowserTokens({
      access_token: "browser-access",
      refresh_token: "browser-refresh",
      id_token: idToken("browser@example.test", "workspace-browser", "user-browser"),
      expires_in: 3600,
    });
    const browserAccount = await provisioner.save(browser);
    const repeated = await provisioner.save({
      ...browser,
      credentials: {
        ...browser.credentials,
        secrets: { ...browser.credentials.secrets, accessToken: "browser-access-new" },
      },
    });
    const deviceAccount = await provisioner.save(
      adapter.fromDeviceTokens({
        access_token: "device-access",
        refresh_token: "device-refresh",
        id_token: idToken("device@example.test", "workspace-device", "user-device"),
        expires_in: 3600,
      }),
    );
    const cliAccount = await provisioner.save(
      adapter.fromCliAuth({
        auth_mode: "chatgpt",
        tokens: {
          access_token: jwt({ exp: Math.floor(now.getTime() / 1000) + 3600 }),
          refresh_token: "cli-refresh",
          id_token: idToken("cli@example.test", "workspace-cli", "user-cli"),
          account_id: "workspace-cli",
        },
      }),
    );

    expect(repeated.id).toBe(browserAccount.id);
    expect(storage.accounts.list().map(item => item.id)).toEqual([
      browserAccount.id,
      deviceAccount.id,
      cliAccount.id,
    ]);
    expect(
      Buffer.from(storage.credentials.get(browserAccount.id)!.ciphertext).toString(),
    ).not.toContain("browser-access-new");
    expect(JSON.stringify(toPublicAccount(browserAccount))).not.toMatch(
      /accessToken|refreshToken|idToken|apiKey|stableIdentity/,
    );
  });

  it("rejects unavailable, damaged, and cross-account credential data without deleting it", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const first = account("first");
    const second = account("second");
    storage.accounts.save(first);
    storage.accounts.save(second);
    await vault.save(first, envelope(first.id));
    await vault.save(second, envelope(second.id));
    const firstRecord = storage.credentials.get(first.id)!;
    const secondRecord = storage.credentials.get(second.id)!;

    storage.credentials.save({ ...secondRecord, ciphertext: firstRecord.ciphertext });
    await expect(vault.load(second.id)).rejects.toMatchObject({ code: "secure-storage" });
    expect(storage.credentials.get(second.id)).not.toBeNull();

    storage.credentials.save({ ...firstRecord, ciphertext: Buffer.from("damaged") });
    await expect(vault.load(first.id)).rejects.toMatchObject({ code: "secure-storage" });
    expect(Buffer.from(storage.credentials.get(first.id)!.ciphertext).toString()).toBe(
      "damaged",
    );

    cipher.available = false;
    await expect(
      vault.save(first, envelope(first.id, "replacement")),
    ).rejects.toMatchObject({
      code: "secure-storage",
    });
    expect(Buffer.from(storage.credentials.get(first.id)!.ciphertext).toString()).toBe(
      "damaged",
    );
  });

  it("skips usage requests for an explicitly excluded subscription and an unknown API key offering", async () => {
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new FakeCipher());
    const excluded = account("excluded");
    excluded.publicMetadata.supportsUsage = false;
    const generic = {
      ...account("generic"),
      offeringId: "inference-only",
      authMethod: "api-key",
    };
    storage.accounts.save(excluded);
    storage.accounts.save(generic);
    const fetch = vi.fn().mockRejectedValue(new Error("Unexpected provider request"));
    const adapter = new CodexAdapter(httpServices(fetch, { now: () => now }));
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([codexContribution(adapter)]),
    );
    expect(await coordinator.refreshAll()).toEqual([]);
    for (const { id } of [excluded, generic])
      expect(await coordinator.refresh(id)).toEqual({ status: "skipped", accountId: id });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("isolates refresh failures, persists rotated tokens first, and coalesces concurrency", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const first = account("first");
    const second = account("second");
    const disabled = account("disabled", false);
    for (const item of [first, second, disabled]) {
      storage.accounts.save(item);
      await vault.save(item, envelope(item.id, item.id));
    }

    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/oauth/token")) {
        const body = String(init?.body);
        const source = new URLSearchParams(body).get("refresh_token") ?? "";
        calls.push(`refresh:${source}`);
        return Response.json({
          access_token: source.replace("refresh", "access-new"),
          refresh_token: source.replace("refresh", "refresh-new"),
          expires_in: 3600,
        });
      }
      const authorization = new Headers(init?.headers).get("Authorization") ?? "";
      calls.push(`usage:${authorization}`);
      if (authorization.includes("second"))
        return new Response("failure", { status: 500 });
      return Response.json({
        plan_type: "plus",
        rate_limit: {
          primary_window: {
            used_percent: 96,
            limit_window_seconds: 18_000,
            reset_after_seconds: 100,
          },
          secondary_window: {
            used_percent: 25,
            limit_window_seconds: 604_800,
            reset_after_seconds: 200,
          },
        },
      });
    };
    const adapter = new CodexAdapter(httpServices(fetchImpl, { now: () => now }));
    const logs: unknown[] = [];
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([codexContribution(adapter)]),
      { now: () => now },
      {
        info: (message, context) => logs.push({ message, context }),
        error: (message, context) => logs.push({ message, context }),
      },
    );

    const firstRun = coordinator.refresh(first.id);
    expect(coordinator.refresh(first.id)).toBe(firstRun);
    const [firstOutcome, secondOutcome, disabledOutcome] = await Promise.all([
      firstRun,
      coordinator.refresh(second.id),
      coordinator.refresh(disabled.id),
    ]);

    expect(firstOutcome.status).toBe("updated");
    if (firstOutcome.status === "updated") {
      expect(firstOutcome.notifications[0]?.level).toBe("critical");
    }
    expect(secondOutcome.status).toBe("failed");
    expect(disabledOutcome.status).toBe("skipped");
    expect(storage.snapshots.get(first.id)?.plan).toBe("plus");
    expect(storage.snapshots.get(second.id)).toBeNull();
    expect((await vault.load(second.id)).secrets.refreshToken).toContain(
      "refresh-new-second",
    );
    expect(calls.some(call => call.includes("disabled"))).toBe(false);
    expect(JSON.stringify([firstOutcome, secondOutcome, logs])).not.toMatch(
      /access-new-first|refresh-new-first|access-new-second|refresh-new-second/,
    );
  });

  it("refreshes an expired OAuth token before requesting usage", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const oauthAccount = account("oauth-expired", true, "browser-oauth");
    storage.accounts.save(oauthAccount);
    await vault.save(
      oauthAccount,
      envelope(oauthAccount.id, "oauth-expired", "browser-oauth"),
    );

    const calls: string[] = [];
    const adapter = new CodexAdapter(
      httpServices(
        async (input, init) => {
          const url = String(input);
          if (url.includes("/oauth/token")) {
            calls.push("refresh");
            return Response.json({
              access_token: "access-oauth-new",
              refresh_token: "refresh-oauth-new",
              expires_in: 3600,
            });
          }
          calls.push(new Headers(init?.headers).get("Authorization") ?? "");
          return Response.json({
            plan_type: "plus",
            rate_limit: {
              primary_window: { used_percent: 10, limit_window_seconds: 18_000 },
            },
          });
        },
        { now: () => now },
      ),
    );
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([codexContribution(adapter)]),
      { now: () => now },
    );

    await expect(coordinator.refresh(oauthAccount.id)).resolves.toMatchObject({
      status: "updated",
    });
    expect(calls).toEqual(["refresh", "Bearer access-oauth-new"]);
    expect((await vault.load(oauthAccount.id)).secrets.refreshToken).toBe(
      "refresh-oauth-new",
    );
  });

  it("recovers from an OAuth usage 401 by forcing one token refresh", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const oauthAccount = account("oauth-retry", true, "browser-oauth");
    const current = envelope(oauthAccount.id, "oauth-retry", "browser-oauth");
    current.expiresAt = new Date(now.getTime() + 60 * 60_000).toISOString();
    storage.accounts.save(oauthAccount);
    await vault.save(oauthAccount, current);

    const calls: string[] = [];
    const adapter = new CodexAdapter(
      httpServices(
        async (input, init) => {
          const url = String(input);
          if (url.includes("/oauth/token")) {
            calls.push("refresh");
            return Response.json({
              access_token: "access-retry-new",
              refresh_token: "refresh-retry-new",
              expires_in: 3600,
            });
          }
          const authorization = new Headers(init?.headers).get("Authorization") ?? "";
          calls.push(authorization);
          if (authorization === "Bearer access-oauth-retry") {
            return new Response("expired", { status: 401 });
          }
          return Response.json({
            plan_type: "plus",
            rate_limit: {
              primary_window: { used_percent: 10, limit_window_seconds: 18_000 },
            },
          });
        },
        { now: () => now },
      ),
    );
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([codexContribution(adapter)]),
      { now: () => now },
    );

    await expect(coordinator.refresh(oauthAccount.id)).resolves.toMatchObject({
      status: "updated",
    });
    expect(calls).toEqual([
      "Bearer access-oauth-retry",
      "refresh",
      "Bearer access-retry-new",
    ]);
  });

  it("forces and persists a manual OAuth credential refresh", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const oauthAccount = account("oauth-manual", true, "browser-oauth");
    const current = envelope(oauthAccount.id, "oauth-manual", "browser-oauth");
    current.expiresAt = new Date(now.getTime() + 60 * 60_000).toISOString();
    storage.accounts.save(oauthAccount);
    await vault.save(oauthAccount, current);
    const fetchMock = vi.fn(async () =>
      Response.json({
        access_token: "access-manual-new",
        refresh_token: "refresh-manual-new",
        expires_in: 7200,
      }),
    );
    const adapter = new CodexAdapter(httpServices(fetchMock, { now: () => now }));
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([codexContribution(adapter)]),
      { now: () => now },
    );

    await expect(coordinator.refreshCredentials(oauthAccount.id)).resolves.toEqual({
      status: "updated",
      accountId: oauthAccount.id,
      tokenExpiresAt: new Date(now.getTime() + 120 * 60_000).toISOString(),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect((await vault.load(oauthAccount.id)).secrets.refreshToken).toBe(
      "refresh-manual-new",
    );
  });

  it("uses duration-correct Codex window titles without duplicating labels", async () => {
    const adapter = new CodexAdapter(
      httpServices(async () =>
        Response.json({
          plan_type: "pro",
          rate_limit: {
            primary_window: {
              used_percent: 10,
              limit_window_seconds: 604_800,
              reset_after_seconds: 100,
            },
            secondary_window: {
              used_percent: 20,
              limit_window_seconds: 18_000,
              reset_after_seconds: 100,
            },
          },
        }),
      ),
    );
    const result = await adapter.fetchUsage(account("labels"), envelope("labels"));
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ key: "default", displayName: null });
    expect(result.groups[0]?.quotas).toMatchObject([
      { key: "session", displayName: "Weekly", windowSeconds: 604_800 },
      { key: "weekly", displayName: "Session", windowSeconds: 18_000 },
    ]);
  });

  it("skips low-quota alerts for unlimited meters", async () => {
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new FakeCipher(), () => now);
    const glmAccount: Account = {
      ...account("glm-unlimited"),
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
      authMethod: "api-key",
    };
    storage.accounts.save(glmAccount);
    await vault.save(glmAccount, {
      ...envelope(glmAccount.id),
      provider: "zai",
      authMethod: "api-key",
      secrets: { apiKey: "glm-key" },
    });
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([
        {
          descriptor: catalogDescriptor("zai"),
          account: {
            providerId: "zai",
            supportedMethods: ["cli-import", "api-key"],
            startAuth: async () => {
              throw new Error("not used in this test");
            },
          },
          usage: {
            providerId: "zai",
            fetchUsage: async current => ({
              accountId: current.id,
              plan: "lite",
              overallRemainingPercentage: null,
              groups: [
                {
                  key: "default",
                  displayName: null,
                  quotas: [
                    {
                      key: "models",
                      displayName: null,
                      windowSeconds: null,
                      used: 0,
                      total: 0,
                      remaining: 0,
                      remainingPercentage: 0,
                      resetAt: null,
                      unlimited: true,
                    },
                    {
                      key: "session",
                      displayName: null,
                      windowSeconds: 18_000,
                      used: 10,
                      total: 100,
                      remaining: 90,
                      remainingPercentage: 90,
                      resetAt: null,
                      unlimited: false,
                    },
                  ],
                },
              ],
              extras: [],
              extraCredits: null,
              resetCredits: null,
              fetchedAt: now.toISOString(),
            }),
          },
        },
      ]),
      { now: () => now },
    );

    const outcome = await coordinator.refresh(glmAccount.id);
    expect(outcome.status).toBe("updated");
    if (outcome.status !== "updated") return;
    expect(outcome.notifications).toEqual([]);
  });

  it("dispatches refresh through the registered provider facets", async () => {
    const storage = new MemoryStorage();
    const cipher = new FakeCipher();
    const vault = new CredentialVault(storage, cipher, () => now);
    const glmAccount: Account = {
      ...account("glm-account"),
      provider: "zai",
      offeringId: "bigmodel-coding-plan",
      authMethod: "api-key",
    };
    const glmEnvelope: CredentialEnvelope = {
      ...envelope(glmAccount.id),
      provider: "zai",
      authMethod: "api-key",
      secrets: { apiKey: "glm-key" },
    };
    storage.accounts.save(glmAccount);
    await vault.save(glmAccount, glmEnvelope);
    const calls: string[] = [];
    const coordinator = new RefreshCoordinator(
      storage,
      vault,
      new ProviderRegistry([
        {
          descriptor: catalogDescriptor("zai"),
          account: {
            providerId: "zai",
            supportedMethods: ["cli-import", "api-key"],
            startAuth: async () => {
              throw new Error("not used in this test");
            },
            refreshCredentials: async (_account, current) => {
              calls.push("credentials");
              return { envelope: current, changed: false };
            },
          },
          usage: {
            providerId: "zai",
            fetchUsage: async current => {
              calls.push("usage");
              return {
                accountId: current.id,
                plan: "pro",
                overallRemainingPercentage: 80,
                groups: [],
                extras: [],
                extraCredits: null,
                resetCredits: null,
                fetchedAt: now.toISOString(),
              };
            },
          },
        },
      ]),
      { now: () => now },
    );

    await expect(coordinator.refresh(glmAccount.id)).resolves.toMatchObject({
      status: "updated",
    });
    expect(calls).toEqual(["credentials", "usage"]);
  });

  it("upgrades stored flat quota snapshots at the public boundary", () => {
    const legacy = {
      accountId: "legacy",
      plan: "plus",
      quotas: [],
      resetCredits: 2,
      fetchedAt: now.toISOString(),
    } as unknown as Parameters<typeof toPublicUsage>[0];
    expect(toPublicUsage(legacy, "codex")).toMatchObject({
      planKey: "plus",
      planLabel: "Plus",
      overallRemainingPercentage: null,
      groups: [{ key: "default", displayName: null, quotas: [] }],
      extras: [],
      extraCredits: null,
      resetCredits: {
        kind: "aggregate",
        canRedeem: false,
        totals: [{ type: "legacy", total: 2 }],
      },
    });
  });

  it("resolves plan labels through the catalog → raw label → raw identifier chain", () => {
    const base = {
      accountId: "chain",
      overallRemainingPercentage: null,
      groups: [],
      extras: [],
      extraCredits: null,
      resetCredits: null,
      fetchedAt: now.toISOString(),
    };
    // 目录命中：displayName 优先，rawPlanLabel 不参与。
    expect(
      toPublicUsage(
        { ...base, plan: "prolite", rawPlanLabel: "Pro Lite (legacy)" },
        "codex",
      ),
    ).toMatchObject({ planKey: "pro-100", planLabel: "Pro 100" });
    // 未命中但叶子上游提供了原始展示名：回退到 rawPlanLabel，planKey 显式 null。
    expect(
      toPublicUsage(
        { ...base, plan: "mystery_tier", rawPlanLabel: "Mystery Tier (Beta)" },
        "codex",
      ),
    ).toMatchObject({ planKey: null, planLabel: "Mystery Tier (Beta)" });
    // 未命中且无原始展示名：回退到原始标识串；空白 rawPlanLabel 视为缺失。
    expect(
      toPublicUsage({ ...base, plan: "mystery_tier", rawPlanLabel: "  " }, "codex"),
    ).toEqual(expect.objectContaining({ planKey: null, planLabel: "mystery_tier" }));
    // 既未命中也无标识：planLabel 为 null（UI 走"未识别档位"可见提示）。
    expect(toPublicUsage({ ...base, plan: "" }, "codex")).toEqual(
      expect.objectContaining({ planKey: null, planLabel: null }),
    );
  });

  it("projects the legacy flag for catalog entries kept for legacy accounts", () => {
    const base = {
      accountId: "legacy-flag",
      overallRemainingPercentage: null,
      groups: [],
      extras: [],
      extraCredits: null,
      resetCredits: null,
      fetchedAt: now.toISOString(),
    };
    // 目录 legacy 条目（新旧并存）：planLegacy 随解析结果固化，UI 据此展示"旧版"。
    expect(toPublicUsage({ ...base, plan: "SuperGrok Pro" }, "grok-build")).toMatchObject(
      {
        planKey: "supergrok-pro",
        planLabel: "SuperGrok Pro",
        planLegacy: true,
      },
    );
    // 改版后 Premium 档上报 `GrokPro`：命中新档条目，不带 legacy 标记。
    expect(toPublicUsage({ ...base, plan: "GrokPro" }, "grok-build")).toMatchObject({
      planKey: "premium",
      planLabel: "Premium",
      planLegacy: false,
    });
    // 普通档位与未识别档位不带 legacy 标记。
    expect(toPublicUsage({ ...base, plan: "prolite" }, "codex")).toMatchObject({
      planKey: "pro-100",
      planLegacy: false,
    });
    expect(toPublicUsage({ ...base, plan: "mystery_tier" }, "codex")).toMatchObject({
      planKey: null,
      planLegacy: false,
    });
  });

  it("passes the upstream quota detail identifier through to the public snapshot", () => {
    // antigravity 等叶子随行携带上游原始模型 id：投影不得裁掉，空白视为缺失。
    const usage = toPublicUsage(
      {
        accountId: "detail",
        plan: "prolite",
        overallRemainingPercentage: null,
        groups: [
          {
            key: "gemini",
            displayName: "Gemini Models",
            quotas: [
              {
                key: "flash_lite",
                displayName: "Gemini 3.1 Flash Lite",
                windowSeconds: 18_000,
                used: 500,
                total: 1000,
                remaining: 500,
                remainingPercentage: 50,
                resetAt: null,
                unlimited: false,
                detail: "  gemini-3.8-flash-tiered  ",
              },
              {
                key: "no_detail",
                displayName: null,
                windowSeconds: null,
                used: 0,
                total: 0,
                remaining: null,
                remainingPercentage: null,
                resetAt: null,
                unlimited: false,
                detail: "   ",
              },
            ],
          },
        ],
        extras: [],
        extraCredits: null,
        resetCredits: null,
        fetchedAt: now.toISOString(),
      },
      "codex",
    );
    expect(usage.groups[0]?.quotas[0]?.detail).toBe("gemini-3.8-flash-tiered");
    expect(usage.groups[0]?.quotas[1]).not.toHaveProperty("detail");
  });

  it("keeps only a read-only count from pre-upgrade reset-credit extras", () => {
    const legacy = {
      accountId: "legacy",
      plan: "plus",
      overallRemainingPercentage: 80,
      groups: [],
      extras: [
        {
          key: "reset-credits",
          value: "2",
          items: [
            { key: "weekly:0", kind: "weekly", expiresAt: null, actionToken: "c-1" },
            {
              key: "five-hour:1",
              kind: "five-hour",
              expiresAt: null,
              actionToken: "c-2",
            },
          ],
        },
      ],
      fetchedAt: now.toISOString(),
    } as unknown as Parameters<typeof toPublicUsage>[0];
    const usage = toPublicUsage(legacy, "codex", true);
    expect(usage.resetCredits).toEqual({
      kind: "aggregate",
      labelKey: "reset-opportunity",
      canRedeem: false,
      totals: [{ type: "legacy", total: 2 }],
    });
    expect(usage.extras).toEqual([]);
    expect(JSON.stringify(usage)).not.toContain("c-1");
  });

  it("projects a legacy wallet once and prefers structured empty and zero values", () => {
    const snapshot = {
      accountId: "old",
      plan: "",
      overallRemainingPercentage: null,
      groups: [],
      fetchedAt: now.toISOString(),
      resetCredits: null,
      extraCredits: null,
      extras: [
        { key: "extra-credits", value: "¥10.50" },
        { key: "auto-renew", value: "未开启" },
        { key: "reset-credits", value: "3" },
      ],
    };
    expect(toPublicUsage(snapshot, "kimi-code-cn")).toMatchObject({
      extraCredits: { kind: "legacy", labelKey: "addon-pack", text: "¥10.50" },
      extras: [{ key: "auto-renew", value: "未开启" }],
    });
    const items = [{ expiresAt: null, tokenId: "private" }];
    const usage = toPublicUsage(
      {
        ...snapshot,
        resetCredits: { kind: "inventory", items },
        extraCredits: { kind: "itemized", labelKey: "addon-pack", entries: [] },
      },
      "grok-build",
      true,
    );
    expect(usage.resetCredits).toEqual({
      kind: "inventory",
      labelKey: "reset-opportunity",
      canRedeem: false,
      items: [{ expiresAt: null }],
    });
    expect(usage.extraCredits).toEqual({
      kind: "itemized",
      labelKey: "addon-pack",
      entries: [],
    });
    expect(usage.extras).toEqual([{ key: "auto-renew", value: "未开启" }]);
    expect(
      toPublicUsage(
        {
          ...snapshot,
          resetCredits: { kind: "aggregate", totals: [{ type: "banked", total: 0 }] },
        },
        "codex",
        true,
      ).resetCredits,
    ).toMatchObject({ canRedeem: true, totals: [{ type: "banked", total: 0 }] });
    for (const value of ["-1", "NaN", "2.5", "9007199254740992", ""]) {
      expect(
        toPublicUsage({ ...snapshot, extras: [{ key: "reset-credits", value }] }, "codex")
          .resetCredits,
      ).toBeNull();
    }
  });

  it("rolls back in-memory transactions", () => {
    const storage = new MemoryStorage();
    expect(() =>
      storage.transaction(() => {
        storage.accounts.save(account("rolled-back"));
        throw new AppError("storage", "rollback");
      }),
    ).toThrow("rollback");
    expect(storage.accounts.get("rolled-back")).toBeNull();
  });
});

describe("credential vault secret vocabulary", () => {
  const copilotAccount: Account = {
    id: "copilot-1",
    provider: "github",
    offeringId: "github-copilot",
    authMethod: "device-code",
    stableIdentity: "github:1",
    displayName: "octocat",
    maskedIdentifier: "oc***at",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  function vaultWith(): { vault: CredentialVault; storage: MemoryStorage } {
    const storage = new MemoryStorage();
    storage.accounts.save(copilotAccount);
    return { vault: new CredentialVault(storage, new FakeCipher(), () => now), storage };
  }

  it("seals every documented secret field including the copilot session token", async () => {
    const { vault } = vaultWith();
    const envelope: CredentialEnvelope = {
      version: 1,
      accountId: copilotAccount.id,
      provider: "github",
      authMethod: "device-code",
      expiresAt: now.toISOString(),
      secrets: { accessToken: "gho_oauth", copilotToken: "tid_copilot" },
    };
    await expect(vault.save(copilotAccount, envelope)).resolves.toBeUndefined();
    await expect(vault.load(copilotAccount.id)).resolves.toMatchObject({
      secrets: { accessToken: "gho_oauth", copilotToken: "tid_copilot" },
    });
  });

  it("names the offending field when an undocumented secret is rejected", async () => {
    const { vault } = vaultWith();
    const rogue = {
      version: 1,
      accountId: copilotAccount.id,
      provider: "github",
      authMethod: "device-code",
      expiresAt: null,
      secrets: { accessToken: "gho", sessionBlob: "x" },
    } as unknown as CredentialEnvelope;
    await expect(vault.save(copilotAccount, rogue)).rejects.toThrow(
      "Credential envelope contains invalid fields: sessionBlob",
    );
  });
});
