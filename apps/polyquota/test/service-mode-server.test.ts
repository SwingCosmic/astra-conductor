import type {
  PolyQuotaSnapshot,
  HostCapabilities,
  PublicError,
} from "@astra-conductor/contract/polyquota";
import { request as httpRequest } from "node:http";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireProfileLock,
  ProfileInUseError,
} from "@astra-conductor/core/host/profile-lock";
import { startServer } from "../src/platform/node/start-server.js";
import { rewriteRequest } from "../src/server/http/inbound-adapter.js";
import { ElectronProtocolAdapter } from "../src/platform/electron/protocol-adapter.js";
import { ElectronDynamicResourceService } from "../src/platform/electron/dynamic-resources.js";
import { errorStatus, publicError } from "../src/server/http/public-error.js";

// This suite exercises the HTTP contract on a headless host.
vi.mock("@astra-conductor/core/host/node-directory-picker", async () => {
  const { unavailableDirectoryPicker } = await import("@astra-conductor/core/internal");
  return { createNodeDirectoryPicker: () => unavailableDirectoryPicker };
});

const stops: (() => Promise<void>)[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map(stop => stop()));
  await Promise.all(
    directories
      .splice(0)
      .map(directory => rm(directory, { recursive: true, force: true })),
  );
});

async function server() {
  const directory = await mkdtemp(path.join(tmpdir(), "polyquota-server-test-"));
  directories.push(directory);
  const instance = await startServer({ port: 0, dataDirectory: directory, env: {} });
  stops.push(() => instance.stop());
  await instance.ready;
  return instance;
}

describe("service mode backend", () => {
  it("matches the documented route inventory and keeps refresh failures in successful business DTOs", async () => {
    const instance = await server();
    const routes = instance
      .businessApp!.routes.filter(route => route.method !== "ALL")
      .map(route => `${route.method} ${route.path}`);
    expect(routes.sort()).toEqual(
      [
        "GET /api/v1/status",
        "GET /api/v1/appearance",
        "POST /api/v1/appearance",
        "GET /api/v1/host/capabilities",
        "POST /api/v1/host/window/show",
        "GET /api/v1/polyquota/snapshot",
        "GET /api/v1/polyquota/accounts/:accountId/plan-detail",
        "GET /api/v1/events",
        "GET /api/v1/providers",
        "GET /api/v1/accounts/:accountId/connection",
        "POST /api/v1/accounts/connections/create",
        "POST /api/v1/accounts/:accountId/connection/edit",
        "POST /api/v1/accounts/:accountId/set-enabled",
        "POST /api/v1/accounts/:accountId/rename",
        "POST /api/v1/accounts/:accountId/delete",
        "POST /api/v1/accounts/:accountId/refresh-credentials",
        "POST /api/v1/polyquota/accounts/:accountId/refresh",
        "POST /api/v1/polyquota/accounts/:accountId/usage-analytics/query",
        "POST /api/v1/polyquota/accounts/refresh-all",
        "POST /api/v1/polyquota/reset-credits/redeem",
        "POST /api/v1/auth/sessions/start",
        "GET /api/v1/auth/sessions/:sessionId",
        "POST /api/v1/auth/sessions/:sessionId/finish",
        "POST /api/v1/auth/sessions/:sessionId/cancel",
        "POST /api/v1/polyquota/settings/save",
        "GET /api/v1/polyquota/system-status",
        "GET /api/v1/credential-sharing/status",
        "POST /api/v1/credential-sharing/export",
        "POST /api/v1/credential-sharing/select-directory",
        "POST /api/v1/credential-sharing/open-directory",
        "POST /api/v1/credential-sharing/adopt",
        "POST /api/v1/credential-sharing/install",
        "POST /api/v1/credential-sharing/check-release",
        "POST /api/v1/credential-sharing/release-auth",
        "POST /api/v1/credential-sharing/install-cached-release",
        "POST /api/v1/credential-sharing/install-release",
        "POST /api/v1/credential-sharing/uninstall",
        "POST /api/v1/credential-sharing/acknowledge-delivery",
        "POST /api/v1/credential-sharing/export/cancel",
        "POST /api/v1/credential-sharing/export/clear-target",
        "POST /api/v1/credential-sharing/export/resume",
        "POST /api/v1/credential-sharing/export/restart",
        "POST /api/v1/credential-sharing/enable-shared",
        "POST /api/v1/credential-sharing/switch-to-private",
        "POST /api/v1/credential-sharing/relocate",
        "POST /api/v1/credential-sharing/return-to-private",
        "POST /api/v1/credential-sharing/rejoin-shared",
        "POST /api/v1/credential-sharing/import/verify",
        "POST /api/v1/credential-sharing/import/confirm",
        "POST /api/v1/credential-sharing/import/cancel",
        "POST /api/v1/credential-sharing/retry",
        "POST /api/v1/notifications/:notificationId/acknowledge",
      ].sort(),
    );
    const refresh = vi
      .spyOn(instance.runtime.application, "refreshAccount")
      .mockResolvedValue({
        status: "failed",
        accountId: "account-1",
        error: { code: "network", message: "public failure", retryable: true },
      });
    const response = await instance.app.request(
      "/api/v1/polyquota/accounts/account-1/refresh",
      {
        method: "POST",
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      value: { status: "failed" },
    });
    expect(refresh).toHaveBeenCalledWith("account-1");
    const status = await instance.runtime.providers.getSnapshot();
    const picker = await fetch(`${instance.url}/v1/credential-sharing/select-directory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instanceId: status.instanceId,
        contextId: status.backend.contextId,
      }),
    });
    expect(picker.status).toBe(501);
    expect(await picker.json()).toMatchObject({
      ok: false,
      error: { code: "desktop-unavailable", message: "当前宿主不能打开目录选择器" },
    });
    const redeem = vi
      .spyOn(instance.runtime.application, "redeemResetCredit")
      .mockResolvedValue({
        status: "redeemed",
        accountId: "account-1",
        refreshStatus: "updated",
        remainingResetCredits: null,
      });
    for (const redemption of [
      { kind: "aggregate" },
      { kind: "item", itemId: "item-1" },
    ]) {
      const response = await instance.app.request(
        "/api/v1/polyquota/reset-credits/redeem",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accountId: "account-1", redemption }),
        },
      );
      expect(response.status).toBe(200);
      expect(redeem).toHaveBeenLastCalledWith("account-1", redemption);
    }
  });

  it("validates sharing risk confirmation and migration-key bodies before invoking the sharing service", async () => {
    const instance = await server();
    const sharing = instance.runtime.credentialSharing;
    const enable = vi.spyOn(sharing, "enableShared").mockResolvedValue();
    const returnToPrivate = vi.spyOn(sharing, "returnToPrivate").mockResolvedValue();
    const rejoin = vi.spyOn(sharing, "rejoinShared").mockResolvedValue();
    const snapshot = await instance.runtime.providers.getSnapshot();
    const context = {
      instanceId: snapshot.instanceId,
      contextId: snapshot.backend.contextId,
    };
    const migrationKey = `acm1_${Buffer.alloc(32, 7).toString("base64url")}`;
    const invalidBodies = [
      ["enable-shared", { unexpected: true }],
      ["return-to-private", {}],
      ["return-to-private", { acceptIndependentRefreshRisk: false }],
      ["return-to-private", { acceptIndependentRefreshRisk: "true" }],
      ["return-to-private", { acceptIndependentRefreshRisk: true, unexpected: true }],
      [
        "return-to-private",
        { acceptIndependentRefreshRisk: true, offlineSnapshotAt: "yesterday" },
      ],
      ["rejoin-shared", {}],
      ["rejoin-shared", { migrationKey: false }],
      ["rejoin-shared", { migrationKey: "wrong-key" }],
      ["rejoin-shared", { migrationKey, masterKey: "must-not-be-accepted" }],
      ["release-auth", {}],
      ["release-auth", { enabled: "true", accountId: null }],
      ["release-auth", { enabled: true, accountId: 5 }],
      ["release-auth", { enabled: true, accountId: null }],
      ["release-auth", { enabled: true, accountId: "not-an-account" }],
      ["release-auth", { enabled: false, accountId: null, unexpected: true }],
    ] as const;
    for (const [action, body] of invalidBodies) {
      const response = await fetch(`${instance.url}/v1/credential-sharing/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...context, ...body }),
      });
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const result = await response.text();
      expect(JSON.parse(result)).toMatchObject({
        ok: false,
        error: { code: "validation" },
      });
      expect(result).not.toContain(migrationKey);
    }
    expect(enable).not.toHaveBeenCalled();
    expect(returnToPrivate).not.toHaveBeenCalled();
    expect(rejoin).not.toHaveBeenCalled();
    for (const [action, body] of [
      ["enable-shared", {}],
      ["return-to-private", { acceptIndependentRefreshRisk: true }],
      [
        "return-to-private",
        { acceptIndependentRefreshRisk: true, offlineSnapshotAt: "2026-11-09T01:00:00Z" },
      ],
      ["rejoin-shared", { migrationKey }],
      ["release-auth", { enabled: false, accountId: null }],
    ] as const) {
      const response = await fetch(`${instance.url}/v1/credential-sharing/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...context, ...body }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, value: null });
    }
    expect(enable).toHaveBeenCalledOnce();
    expect(returnToPrivate).toHaveBeenCalledWith(true, undefined);
    expect(returnToPrivate).toHaveBeenCalledWith(true, "2026-11-09T01:00:00Z");
    expect(rejoin).toHaveBeenCalledWith(migrationKey);
  });

  it("locks before starting, ignores obsolete PID markers and unlocks after a listen failure", async () => {
    const live = await server();
    const directory = await mkdtemp(path.join(tmpdir(), "polyquota-lock-test-"));
    directories.push(directory);
    const marker = path.join(directory, ".runtime-owner.json");
    await writeFile(marker, "{");
    const options = {
      dataDirectory: directory,
      env: {},
      port: Number(new URL(live.url).port),
    };
    const release = acquireProfileLock(directory);
    try {
      await expect(startServer(options)).rejects.toThrow(ProfileInUseError);
    } finally {
      release();
    }
    await expect(startServer(options)).rejects.toMatchObject({ code: "EADDRINUSE" });
    const next = await startServer({ ...options, port: 0 });
    stops.push(() => next.stop());
    await next.ready;
    expect(() => acquireProfileLock(directory)).toThrow(ProfileInUseError);
    expect(await readFile(marker, "utf8")).toBe("{");
  });

  it("rejects new work while stopping and drains accepted work before releasing SQLite and its owner", async () => {
    const instance = await server();
    let release!: () => void;
    const operation = instance.runtime.track(
      () =>
        new Promise<void>(resolve => {
          release = resolve;
        }),
    );
    await Promise.resolve();
    const stop = instance.stop();
    expect(instance.runtime.state).toBe("stopping");
    expect((await instance.app.request("/api/v1/status")).status).toBe(503);
    await expect(instance.runtime.track(() => undefined)).rejects.toThrow("停止");
    await expect(
      startServer({ port: 0, dataDirectory: instance.dataDirectory, env: {} }),
    ).rejects.toThrow(ProfileInUseError);
    release();
    await operation;
    await stop;
    expect(instance.runtime.state).toBe("stopped");
    const next = await startServer({
      port: 0,
      dataDirectory: instance.dataDirectory,
      env: {},
    });
    stops.push(() => next.stop());
    await next.ready;
  });

  it("retains the profile lock after a stop timeout until late operations finish", async () => {
    const instance = await server();
    // This stop is expected to reject and is handled here instead of by afterEach.
    stops.pop();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => {
      finish = resolve;
    });
    const operation = instance.runtime.track(() => pending);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const timedOut = expect(instance.stop()).rejects.toThrow("Runtime drain exceeded");
      await vi.advanceTimersByTimeAsync(10_001);
      await timedOut;
      expect(() => acquireProfileLock(instance.dataDirectory)).toThrow(ProfileInUseError);
    } finally {
      vi.useRealTimers();
      finish();
      await operation;
      await instance.runtime.deferredDisposal;
    }
    const release = acquireProfileLock(instance.dataDirectory);
    release();
  });

  it("runs real loopback HTTP, SQLite persistence, SSE and exclusive data ownership without Electron", async () => {
    const instance = await server();
    const initial = await fetch(`${instance.url}/v1/polyquota/snapshot`).then(
      response => response.json() as Promise<{ ok: true; value: PolyQuotaSnapshot }>,
    );
    expect(initial.value.providers).toHaveLength(9);
    const alibaba = initial.value.providers.find(p => p.provider === "alibaba");
    expect(alibaba?.offerings.map(o => o.id)).toEqual(["aliyun-token-plan-subscription"]);
    expect(initial.value.providers.map(p => p.provider)).not.toContain("deepseek");
    expect(initial.value.providers.map(p => p.provider)).not.toContain(
      "compatible-api-key",
    );
    const openai = initial.value.providers.find(p => p.provider === "openai");
    expect(openai?.offerings.map(o => o.id)).toEqual(["codex"]);
    const google = initial.value.providers.find(p => p.provider === "google");
    expect(google?.offerings.map(o => o.id)).toEqual(["antigravity"]);
    // PolyQuota 只列出订阅用量接入点：Kimi Code 国内版 / 国际版可见，按量 API 被过滤。
    const moonshot = initial.value.providers.find(p => p.provider === "moonshot");
    expect(moonshot?.offerings.map(o => o.id)).toEqual([
      "kimi-code-cn",
      "kimi-code-global",
    ]);
    expect(
      moonshot?.offerings[0]?.authMethods.find(method => method.method === "device-code")
        ?.options,
    ).toEqual([
      expect.objectContaining({
        key: "cli-identity",
        type: "boolean",
        default: false,
      }),
    ]);
    expect(initial.value.instanceId).toBe(instance.runtime.application.instanceId);
    expect(
      (
        await fetch(`${instance.url}/v1/host/capabilities`).then(
          response => response.json() as Promise<{ ok: true; value: HostCapabilities }>,
        )
      ).value,
    ).toEqual({ desktop: false, notifications: "browser", credentials: false });
    await expect(
      startServer({ port: 0, dataDirectory: instance.dataDirectory, env: {} }),
    ).rejects.toThrow(ProfileInUseError);
    const abort = new AbortController();
    const response = await fetch(`${instance.url}/v1/events`, { signal: abort.signal });
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "event: ready",
    );
    const settings = {
      ...initial.value.settings,
      pollingEnabled: false,
      pollingIntervalMinutes: 23,
    };
    const saved = await fetch(`${instance.url}/v1/polyquota/settings/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    expect(await saved.json()).toEqual({ ok: true, value: null });
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "event: changed",
    );
    abort.abort();
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(() => expect(instance.runtime.events.subscriberCount).toBe(1)); // runtime auth projection only
    await instance.stop();
    await instance.stop();
    const restarted = await startServer({
      port: 0,
      dataDirectory: instance.dataDirectory,
      env: {},
    });
    stops.push(() => restarted.stop());
    await restarted.ready;
    const snapshot = await fetch(`${restarted.url}/v1/polyquota/snapshot`).then(
      value => value.json() as Promise<{ ok: true; value: PolyQuotaSnapshot }>,
    );
    expect(snapshot.value.settings).toEqual(settings);
    expect(snapshot.value.instanceId).not.toBe(initial.value.instanceId);
    expect(snapshot.value.revision).toBeLessThan(initial.value.revision + 3);
  });

  it("filters out non-usage offerings in provider management and rejects API-key connections without deleting existing records", async () => {
    const instance = await server();
    // Seed a non-usage account directly in storage (simulating a shared vault containing GraphAgent API keys).
    const storage = instance.runtime.registry.get(
      (await import("@astra-conductor/core/internal")).CoreServices.storage,
    );
    const seededAt = "2026-11-24T00:00:00.000Z";
    storage.accounts.save({
      id: "shared-deepseek-1",
      provider: "deepseek",
      offeringId: "deepseek-api-key",
      authMethod: "api-key",
      stableIdentity: "shared-deepseek-1",
      displayName: "DeepSeek Key",
      maskedIdentifier: "API Key ••••",
      publicMetadata: { supportsUsage: false, supportsInference: true },
      enabled: true,
      credentialState: "available",
      createdAt: seededAt,
      updatedAt: seededAt,
    });

    const providerSnapshot = await fetch(`${instance.url}/v1/providers`).then(
      response =>
        response.json() as Promise<{
          ok: true;
          value: {
            providers: Array<{
              provider: string;
              capabilities?: string[];
              offerings: Array<{ id: string; supportsSubscriptionUsage?: boolean }>;
            }>;
            accounts: Array<{ id: string }>;
          };
        }>,
    );
    expect(providerSnapshot.ok).toBe(true);
    const ids = providerSnapshot.value.providers.map(p => p.provider);
    expect(ids).not.toContain("deepseek");
    expect(ids).not.toContain("compatible-api-key");
    const openai = providerSnapshot.value.providers.find(p => p.provider === "openai");
    expect(openai?.offerings.map(o => o.id)).toEqual(["codex"]);
    expect(openai?.offerings[0]?.supportsSubscriptionUsage).toBe(true);
    const google = providerSnapshot.value.providers.find(p => p.provider === "google");
    expect(google?.offerings.map(o => o.id)).toEqual(["antigravity"]);
    expect(providerSnapshot.value.accounts).toEqual([]);

    for (const [providerId, offeringId] of [
      ["openai", "openai-api-key"],
      ["deepseek", "deepseek-api-key"],
      ["google", "gemini-api-key"],
    ] as const) {
      const response = await fetch(`${instance.url}/v1/accounts/connections/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceId: instance.runtime.providers.instanceId,
          contextId: instance.runtime.providers.getBackend().contextId,
          providerId,
          offeringId,
          displayName: "Blocked Key",
          operationId: `blocked-${offeringId}`,
          apiKey: "sk-fictional-polyquota-test",
          routes: [],
        }),
      });
      expect(response.status).toBe(409);
      const body = (await response.json()) as { ok: false; error: { code: string } };
      expect(body.error.code).toBe("capability-unavailable");
    }

    // Existing non-usage record remains untouched in storage.
    expect(storage.accounts.get("shared-deepseek-1")).toBeDefined();
  });

  it("rejects untrusted origins, Host headers, extra ids, malformed JSON and business bodies before mutation", async () => {
    const instance = await server();
    const save = vi.spyOn(instance.runtime.application, "saveSettings");
    const set = vi.spyOn(instance.runtime.providers, "setAccountEnabled");
    for (const [route, body, type] of [
      [
        "/v1/accounts/account-1/set-enabled",
        '{"accountId":"account-2","enabled":true}',
        "application/json",
      ],
      ["/v1/accounts/account-1/delete", '{"unexpected":1}', "application/json"],
      ["/v1/polyquota/settings/save", "{", "application/json"],
      ["/v1/polyquota/settings/save", '{"pollingEnabled":false}', "text/plain"],
      [
        "/v1/auth/sessions/session-1/cancel",
        '{"sessionId":"session-2"}',
        "application/json",
      ],
    ]) {
      const response = await fetch(`${instance.url}${route}`, {
        method: "POST",
        headers: { "Content-Type": type },
        body,
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { ok: boolean }).ok).toBe(false);
    }
    expect(save).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(
      (
        await fetch(`${instance.url}/v1/status`, {
          headers: { Origin: "https://untrusted.test" },
        })
      ).status,
    ).toBe(403);
    const rejectedHost = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        `${instance.url}/v1/status`,
        { headers: { Host: "attacker.test" } },
        response => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(rejectedHost).toBe(403);
    const preflight = await fetch(`${instance.url}/v1/polyquota/settings/save`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      "http://127.0.0.1:5173",
    );
    expect(
      (await fetch(`${instance.url}/v1/host/window/show`, { method: "POST" })).status,
    ).toBe(501);
    expect((await fetch(`${instance.url}/v1/auth/sessions/unknown`)).status).toBe(404);
    expect((await fetch(`${instance.url}/api/v1/status`)).status).toBe(404);
  });

  it("keeps real CLI parsing available and fails precisely at the missing credential backend without saving", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "polyquota-cli-test-"));
    directories.push(directory);
    const cli = path.join(directory, "cli");
    await mkdir(cli);
    const jwt = `header.${Buffer.from(JSON.stringify({ email: "fixture@example.test", sub: "fixture-user" })).toString("base64url")}.signature`;
    const raw = JSON.stringify({
      tokens: {
        id_token: jwt,
        access_token: "fixture-access",
        refresh_token: "fixture-refresh",
        account_id: "fixture-account",
      },
    });
    await writeFile(path.join(cli, "auth.json"), raw);
    const instance = await startServer({
      port: 0,
      dataDirectory: path.join(directory, "data"),
      env: { CODEX_HOME: cli },
    });
    stops.push(() => instance.stop());
    await instance.ready;
    const result = await fetch(`${instance.url}/v1/auth/sessions/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        offeringId: "codex",
        method: "cli-import",
        instanceId: instance.runtime.providers.instanceId,
        contextId: instance.runtime.providers.getBackend().contextId,
      }),
    });
    expect(result.status).toBe(503);
    expect(((await result.json()) as { error: PublicError }).error.code).toBe(
      "secure-storage",
    );
    expect(await readFile(path.join(cli, "auth.json"), "utf8")).toBe(raw);
    expect((await instance.runtime.application.getSnapshot()).accounts).toHaveLength(0);
  });

  it("preserves body, query, method and cancellation while stripping only the exact entrance prefix", async () => {
    const abort = new AbortController();
    const input = new Request("http://127.0.0.1/api/v1/status?q=test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"x":1}',
      signal: abort.signal,
    });
    const rewritten = rewriteRequest(input, "/api")!;
    expect(rewritten.url).toBe("http://127.0.0.1/v1/status?q=test");
    expect(rewritten.method).toBe("POST");
    expect(await rewritten.text()).toBe('{"x":1}');
    abort.abort();
    expect(rewritten.signal.aborted).toBe(true);
    expect(
      rewriteRequest(new Request("http://127.0.0.1/api-other/v1/status"), "/api"),
    ).toBeNull();
  });

  it("serves only registered dynamic resources and never falls back to the packaged UI", async () => {
    const instance = await server();
    const resourceRoot = instance.dataDirectory;
    await writeFile(path.join(resourceRoot, "icon.png"), new Uint8Array([1, 2, 3]));
    const resources = new ElectronDynamicResourceService(
      resourceRoot,
      new Map([
        ["icon", "icon.png"],
        ["escape", "../outside.png"],
        ["html", "index.html"],
      ]),
    );
    const adapter = new ElectronProtocolAdapter(
      instance.app,
      resources,
      new Set(["null"]),
    );
    const response = await adapter.handle(
      new Request("polyquota-app://resources/icon", { headers: { Origin: "null" } }),
    );
    expect(response.headers.get("content-type")).toBe("image/png");
    expect((await response.arrayBuffer()).byteLength).toBe(3);
    const status = await adapter.handle(new Request("polyquota-app://app/api/v1/status"));
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ ok: true });
    for (const url of [
      "polyquota-app://bad/v1/status",
      "polyquota-app://app/index.html",
      "polyquota-app://resources/unknown",
      "polyquota-app://resources/escape",
      "polyquota-app://resources/html",
      "polyquota-app://app/app/v1/status",
      "polyquota-app://app/resources/icon",
      "polyquota-app://resources/resources/icon",
      "polyquota-app://resources/v1/status",
      "polyquota-app://resources/icon?path=icon.png",
      "polyquota-app://resources/icon/other",
      "polyquota-app://app:123/v1/status",
      "https://app/v1/status",
    ])
      expect((await adapter.handle(new Request(url))).status).toBe(404);
    expect(
      (
        await adapter.handle(
          new Request("polyquota-app://app/api/v1/status", {
            headers: { Origin: "https://bad.test" },
          }),
        )
      ).status,
    ).toBe(403);
  });

  it.each([
    ["validation", 400],
    ["not-found", 404],
    ["conflict", 409],
    ["stale-context", 409],
    ["capability-unavailable", 409],
    ["desktop-unavailable", 501],
    ["secure-storage", 503],
    ["service-unavailable", 503],
    ["network", 502],
    ["internal", 500],
  ] as const)("maps %s to %s and redacts unknown errors", (code, status) => {
    expect(errorStatus({ code, message: "public", retryable: false })).toBe(status);
    expect(JSON.stringify(publicError(new Error("token=do-not-leak")))).not.toContain(
      "do-not-leak",
    );
  });

  it("persists appearance preferences in profile settings across restarts", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "polyquota-appearance-test-"));
    directories.push(directory);
    const first = await startServer({ port: 0, dataDirectory: directory, env: {} });
    await first.ready;
    const initial = await first.app.request("/api/v1/appearance");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      ok: true,
      value: { mode: "system", lightTheme: "default-light", darkTheme: "default-dark" },
    });

    const save = await first.app.request("/api/v1/appearance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "dark",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      }),
    });
    expect(save.status).toBe(200);
    await first.stop();

    const second = await startServer({ port: 0, dataDirectory: directory, env: {} });
    stops.push(() => second.stop());
    await second.ready;
    const reloaded = await second.app.request("/api/v1/appearance");
    expect(reloaded.status).toBe(200);
    expect(await reloaded.json()).toEqual({
      ok: true,
      value: {
        mode: "dark",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      },
    });
  });
});
