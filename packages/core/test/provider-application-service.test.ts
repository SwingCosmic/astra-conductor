import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  AppError,
  AuthCoordinator,
  CommonProviderApplicationService,
  CredentialMutationGate,
  MemoryStorage,
  ProviderRegistry,
  providerCatalog,
  type Account,
  type CredentialService,
  type ProviderAccountCapability,
} from "../src/internal.js";
import {
  createProviderRoutes,
  createCredentialRoutes,
  installCommonMiddleware,
} from "../src/http/index.js";

const sessions: AuthCoordinator[] = [];
afterEach(async () => {
  await Promise.all(
    sessions.splice(0).map(async auth => {
      auth.cancelAll();
      await auth.drain();
    }),
  );
});

function fixture(
  refreshCredentials?: ProviderAccountCapability["refreshCredentials"],
  mutations?: CredentialMutationGate,
) {
  const storage = new MemoryStorage();
  const descriptor = providerCatalog.find(item => item.provider === "zai")!;
  const account: Account = {
    id: "account-1",
    provider: "zai",
    offeringId: "zai-coding-plan",
    authMethod: "api-key",
    stableIdentity: "fixture",
    displayName: "Fixture",
    maskedIdentifier: "fi***re",
    enabled: true,
    credentialState: "available",
    publicMetadata: {},
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
  const vault: CredentialService = {
    load: vi.fn(async () => {
      throw new Error("Snapshot must not decrypt credentials");
    }),
    save: vi.fn(),
    saveAccount: vi.fn(),
  };
  const registry = new ProviderRegistry([
    {
      descriptor: { ...descriptor, capabilities: ["account"] },
      account: {
        providerId: "zai",
        supportedMethods: ["cli-import", "api-key"],
        async startAuth() {
          storage.accounts.save(account);
          return { status: "completed", account };
        },
        ...(refreshCredentials ? { refreshCredentials } : {}),
      },
    },
  ]);
  const auth = new AuthCoordinator(registry);
  sessions.push(auth);
  let contextId = "backend-1";
  let writable = true;
  const service = new CommonProviderApplicationService({
    storage,
    credentials: vault,
    registry,
    auth,
    mutations,
    backend: () => ({
      contextId,
      selected: writable ? "private" : "shared",
      active: writable ? "private" : "unavailable",
    }),
    assertWritable() {
      if (!writable) throw new AppError("permission", "Readonly backend");
    },
  });
  const app = new Hono();
  installCommonMiddleware(app);
  const options = { assertContext: service.assertContext.bind(service) };
  app.route("/", createProviderRoutes(service, options));
  app.route(
    "/",
    createCredentialRoutes({ getStatus: async () => ({}), install: vi.fn() }, options),
  );
  const post = (path: string, body: object) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return {
    service,
    app,
    post,
    vault,
    storage,
    account,
    switchBackend() {
      contextId = "backend-2";
      writable = false;
    },
  };
}

describe("common provider application and HTTP composition", () => {
  it("supports common account CRUD independently in each product and keeps list reads secret-free", async () => {
    const polyquota = fixture();
    const graphAgent = fixture();
    for (const product of [polyquota, graphAgent]) {
      const snapshot = await product.service.getSnapshot();
      const context = {
        instanceId: snapshot.stamp.instanceId,
        contextId: snapshot.backend.contextId,
      };
      const added = await product.post("/api/v1/auth/sessions/start", {
        ...context,
        offeringId: "zai-coding-plan",
        method: "api-key",
        apiKey: "fictional-secret",
      });
      expect(added.status).toBe(200);
      expect(await added.text()).not.toContain("fictional-secret");
      const list = await product.service.getSnapshot();
      expect(list.accounts).toHaveLength(1);
      expect(list.connections[0]?.actions.refreshCredentials).toEqual({
        state: "hidden",
      });
      expect(product.vault.load).not.toHaveBeenCalled();
      expect(
        (
          await product.post("/api/v1/accounts/account-1/set-enabled", {
            ...context,
            enabled: false,
          })
        ).status,
      ).toBe(200);
      expect(product.storage.accounts.get("account-1")?.enabled).toBe(false);
    }
    const snapshot = await polyquota.service.getSnapshot();
    expect(
      (
        await polyquota.post("/api/v1/accounts/account-1/delete", {
          instanceId: snapshot.instanceId,
          contextId: snapshot.backend.contextId,
          expectedRecordRevision: snapshot.connections[0]!.recordRevision,
        })
      ).status,
    ).toBe(200);
    expect(polyquota.storage.accounts.list()).toHaveLength(0);
    expect(graphAgent.storage.accounts.list()).toHaveLength(1);
    expect((await graphAgent.app.request("/api/v1/polyquota/snapshot")).status).toBe(404);
  });

  it("rejects missing, other-instance and retired backend contexts without writes", async () => {
    const product = fixture();
    const snapshot = await product.service.getSnapshot();
    const path = "/api/v1/auth/sessions/start";
    const request = {
      offeringId: "zai-coding-plan",
      method: "api-key",
      apiKey: "fictional-secret",
    };
    expect((await product.post(path, request)).status).toBe(400);
    const otherInstance = await product.post(path, {
      ...request,
      instanceId: "other",
      contextId: snapshot.backend.contextId,
    });
    expect(otherInstance.status).toBe(409);
    expect(await otherInstance.json()).toMatchObject({
      error: { code: "stale-context" },
    });
    product.switchBackend();
    expect(
      (
        await product.post(path, {
          ...request,
          instanceId: snapshot.instanceId,
          contextId: snapshot.backend.contextId,
        })
      ).status,
    ).toBe(409);
    expect(product.storage.accounts.list()).toHaveLength(0);
    const current = await product.service.getSnapshot();
    expect(current.actions.startAuth.state).toBe("disabled");
    expect(
      (
        await product.post(path, {
          ...request,
          instanceId: current.instanceId,
          contextId: current.backend.contextId,
        })
      ).status,
    ).toBe(403);
  });

  it("enforces backend capabilities behind the UI and never refreshes an unavailable backend", async () => {
    const product = fixture();
    product.storage.accounts.save(product.account);
    product.switchBackend();
    const snapshot = await product.service.getSnapshot();
    const context = {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
    };
    for (const [path, request] of [
      ["/api/v1/accounts/account-1/set-enabled", { enabled: false }],
      ["/api/v1/accounts/account-1/refresh-credentials", {}],
    ] as const) {
      const response = await product.post(path, { ...context, ...request });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: { code: "service-unavailable" },
      });
    }
    expect(product.vault.load).not.toHaveBeenCalled();
    expect(product.storage.accounts.get("account-1")?.enabled).toBe(true);
    const unsupported = await product.post("/api/v1/credential-sharing/export", {
      ...context,
      vaultDirectory: "C:/fictional-shared",
    });
    expect(unsupported.status).toBe(409);
    expect(await unsupported.json()).toMatchObject({
      error: { code: "capability-unavailable" },
    });
  });

  it("requires the deletion baseline and rejects a record changed after confirmation", async () => {
    const product = fixture();
    product.storage.accounts.save(product.account);
    const snapshot = await product.service.getSnapshot();
    const context = {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
    };
    const revision = snapshot.connections[0]!.recordRevision;
    const endpoint = "/api/v1/accounts/account-1/delete";
    expect((await product.post(endpoint, context)).status).toBe(400);
    await product.service.setAccountEnabled("account-1", false);
    const stale = await product.post(endpoint, {
      ...context,
      expectedRecordRevision: revision,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "conflict" } });
    expect(product.storage.accounts.get("account-1")?.enabled).toBe(false);
    const current = await product.service.getSnapshot();
    expect(
      (
        await product.post(endpoint, {
          ...context,
          expectedRecordRevision: current.connections[0]!.recordRevision,
        })
      ).status,
    ).toBe(200);
    expect(product.storage.accounts.list()).toHaveLength(0);
  });

  it("publishes disabled mutations during an export freeze and rejects direct writes", async () => {
    const mutations = new CredentialMutationGate();
    const product = fixture(undefined, mutations);
    product.storage.accounts.save(product.account);
    await mutations.freeze();
    const snapshot = await product.service.getSnapshot();
    for (const action of [
      "startAuth",
      "deleteAccount",
      "setAccountEnabled",
      "refreshCredentials",
    ])
      expect(snapshot.actions[action]?.state).toBe("disabled");
    const response = await product.post("/api/v1/accounts/account-1/set-enabled", {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
      enabled: false,
    });
    expect(response.status).toBe(409);
    expect(product.storage.accounts.get("account-1")?.enabled).toBe(true);
  });

  it("serializes enable and deletion with credential refresh so late saves cannot overwrite account edits", async () => {
    const releases: (() => void)[] = [];
    const product = fixture(async (_account, envelope) => {
      await new Promise<void>(resolve => releases.push(resolve));
      return { changed: true, envelope };
    });
    product.storage.accounts.save(product.account);
    product.vault.load = async () => ({
      version: 1,
      accountId: product.account.id,
      provider: "zai",
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey: "fictional-secret" },
    });
    product.vault.saveAccount = async account => {
      product.storage.accounts.save(account);
    };
    const refreshing = product.service.refreshCredentials("account-1");
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    const disabling = product.service.setAccountEnabled("account-1", false);
    releases[0]!();
    await Promise.all([refreshing, disabling]);
    expect(product.storage.accounts.get("account-1")?.enabled).toBe(false);
    const refreshingAgain = product.service.refreshCredentials("account-1");
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    const deleting = product.service.deleteAccount("account-1");
    releases[1]!();
    await Promise.all([refreshingAgain, deleting]);
    expect(product.storage.accounts.get("account-1")).toBeNull();
  });

  it("uses the same strict validation and null response for credential routes", async () => {
    const product = fixture();
    const snapshot = await product.service.getSnapshot();
    const context = {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
    };
    const stale = await product.post("/api/v1/credential-sharing/install", {
      ...context,
      operationId: "retired-export",
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "stale-context" } });
    const installed = await product.post("/api/v1/credential-sharing/install", context);
    expect(await installed.json()).toEqual({ ok: true, value: null });
    expect(
      (
        await product.post("/api/v1/credential-sharing/install", {
          ...context,
          secret: "unexpected",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await product.post("/api/v1/auth/sessions/start", {
          ...context,
          offeringId: "zai-coding-plan",
          method: "api-key",
          apiKey: "",
        })
      ).status,
    ).toBe(400);
    const response = await product.app.request("/api/v1/providers");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("renames subscription accounts and resets back to masked fallback when cleared", async () => {
    const product = fixture();
    product.storage.accounts.save(product.account);
    const snapshot = await product.service.getSnapshot();
    expect(snapshot.actions.renameAccount?.state).toBe("enabled");
    const context = {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
    };

    const renamed = await product.post("/api/v1/accounts/account-1/rename", {
      ...context,
      displayName: "主力账号",
    });
    expect(renamed.status).toBe(200);
    expect(product.storage.accounts.get("account-1")).toMatchObject({
      displayName: "主力账号",
      publicMetadata: expect.objectContaining({ customDisplayName: true }),
    });

    const cleared = await product.post("/api/v1/accounts/account-1/rename", {
      ...context,
      displayName: "   ",
    });
    expect(cleared.status).toBe(200);
    const afterClear = product.storage.accounts.get("account-1");
    expect(afterClear?.displayName).toBe(product.account.maskedIdentifier);
    expect(afterClear?.publicMetadata.customDisplayName).toBeUndefined();
  });

  it("recomputes masked API key and persists to credentials when editing a legacy Gemini connection", async () => {
    const storage = new MemoryStorage();
    const googleDescriptor = providerCatalog.find(item => item.provider === "google")!;
    const registry = new ProviderRegistry([
      { descriptor: { ...googleDescriptor, capabilities: ["multiple-accounts"] } },
    ]);
    const auth = new AuthCoordinator(registry);
    sessions.push(auth);
    const saved = new Map<string, { account: Account; envelope: unknown }>();
    const vault: CredentialService = {
      load: vi.fn(async (id: string) => {
        const found = saved.get(id);
        if (!found) throw new Error("missing");
        return found.envelope as Awaited<ReturnType<CredentialService["load"]>>;
      }),
      save: vi.fn(async () => undefined),
      saveAccount: vi.fn(async (acc, env) => {
        storage.accounts.save(acc);
        saved.set(acc.id, { account: acc, envelope: env });
      }),
      removeShared: vi.fn(async () => undefined),
      setSharedDisplayName: vi.fn(async () => undefined),
      recordRevision: () => "1",
    };
    const service = new CommonProviderApplicationService({
      storage,
      credentials: vault,
      registry,
      auth,
      backend: () => ({ contextId: "shared-1", selected: "shared", active: "shared" }),
    });

    // Legacy Gemini API record where maskedIdentifier mistakenly equaled displayName.
    const legacyAccount: Account = {
      id: "gemini-legacy-1",
      provider: "google",
      offeringId: "gemini-api-key",
      authMethod: "api-key",
      stableIdentity: "gemini-legacy-1",
      displayName: "My Gemini",
      maskedIdentifier: "My Gemini",
      enabled: true,
      credentialState: "available",
      publicMetadata: { credentialBindingRevision: "default-rev-1" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    storage.accounts.save(legacyAccount);
    saved.set(legacyAccount.id, {
      account: legacyAccount,
      envelope: {
        version: 1,
        accountId: legacyAccount.id,
        provider: "google",
        authMethod: "api-key",
        expiresAt: null,
        secrets: { apiKey: "AIzaSyExampleSecretKeyValue9876" },
        credentialBindingRevision: "default-rev-1",
      },
    });

    const current = await service.getConnection(legacyAccount.id);
    await service.editConnection(legacyAccount.id, {
      providerId: "google",
      offeringId: "gemini-api-key",
      displayName: "My Gemini",
      expectedRecordRevision: current.recordRevision,
      routes: current.routes.map(({ protocol, baseUrl, protocolVersion }) => ({
        protocol,
        baseUrl,
        protocolVersion,
      })),
    });

    expect(vault.saveAccount).toHaveBeenCalledTimes(1);
    const updated = storage.accounts.get(legacyAccount.id);
    expect(updated?.displayName).toBe("My Gemini");
    expect(updated?.maskedIdentifier).toBe("AI***76");
    expect(updated?.publicMetadata.customDisplayName).toBe(true);
  });

  it("syncs subscription account renames and clears through shared credentials", async () => {
    const storage = new MemoryStorage();
    const descriptor = providerCatalog.find(item => item.provider === "openai")!;
    const registry = new ProviderRegistry([
      { descriptor: { ...descriptor, capabilities: [] } },
    ]);
    const auth = new AuthCoordinator(registry);
    sessions.push(auth);
    const setSharedDisplayName = vi.fn(async () => undefined);
    const vault: CredentialService = {
      load: vi.fn(async () => {
        throw new Error("should not load");
      }),
      save: vi.fn(async () => undefined),
      saveAccount: vi.fn(async () => undefined),
      setSharedDisplayName,
    };
    const service = new CommonProviderApplicationService({
      storage,
      credentials: vault,
      registry,
      auth,
      backend: () => ({ contextId: "shared-1", selected: "shared", active: "shared" }),
    });
    const subAccount: Account = {
      id: "codex-shared-1",
      provider: "openai",
      offeringId: "codex",
      authMethod: "cli-import",
      stableIdentity: "personal:user-1",
      displayName: "sw***@gmail.com",
      maskedIdentifier: "sw***@gmail.com",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    storage.accounts.save(subAccount);

    await service.renameAccount(subAccount.id, "主力 Codex");
    expect(setSharedDisplayName).toHaveBeenNthCalledWith(1, subAccount.id, "主力 Codex");
    expect(storage.accounts.get(subAccount.id)).toMatchObject({
      displayName: "主力 Codex",
      publicMetadata: expect.objectContaining({ customDisplayName: true }),
    });

    await service.renameAccount(subAccount.id, "");
    expect(setSharedDisplayName).toHaveBeenNthCalledWith(2, subAccount.id, null);
    expect(storage.accounts.get(subAccount.id)?.displayName).toBe("sw***@gmail.com");
    expect(
      storage.accounts.get(subAccount.id)?.publicMetadata.customDisplayName,
    ).toBeUndefined();
  });

  it("recomputes maskedIdentifier unconditionally when renaming an API-key subscription account", async () => {
    const storage = new MemoryStorage();
    const descriptor = providerCatalog.find(item => item.provider === "opencode")!;
    const registry = new ProviderRegistry([
      { descriptor: { ...descriptor, capabilities: [] } },
    ]);
    const auth = new AuthCoordinator(registry);
    sessions.push(auth);
    const envelope = {
      version: 1 as const,
      accountId: "opencode-1",
      provider: "opencode",
      authMethod: "api-key" as const,
      expiresAt: null,
      secrets: { apiKey: "oc_sk_abcdef123456yz" },
    };
    const vault: CredentialService = {
      load: vi.fn(async () => envelope),
      save: vi.fn(async () => undefined),
      saveAccount: vi.fn(async acc => {
        storage.accounts.save(acc);
      }),
    };
    const service = new CommonProviderApplicationService({
      storage,
      credentials: vault,
      registry,
      auth,
      backend: () => ({ contextId: "private-1", selected: "private", active: "private" }),
    });
    storage.accounts.save({
      id: "opencode-1",
      provider: "opencode",
      offeringId: "opencode-go",
      authMethod: "api-key",
      stableIdentity: "opencode-go:fp1",
      displayName: "OpenCode Go",
      maskedIdentifier: "oc**************yz",
      enabled: true,
      credentialState: "available",
      publicMetadata: { product: "opencode-go" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await service.renameAccount("opencode-1", "我的 Go");
    expect(vault.saveAccount).toHaveBeenCalledTimes(1);
    expect(storage.accounts.get("opencode-1")).toMatchObject({
      displayName: "我的 Go",
      maskedIdentifier: "oc_sk_ab***yz",
      publicMetadata: expect.objectContaining({ customDisplayName: true }),
    });
  });
});
