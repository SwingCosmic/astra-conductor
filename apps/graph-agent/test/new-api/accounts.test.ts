import { describe, expect, it, vi } from "vitest";
import { readdir } from "node:fs/promises";
import type { GraphServicesOptions } from "../../src/server/services.js";
import {
  BrokerError,
  type BrokerCredential,
  type InitialRecord,
} from "@astra-conductor/credentials";
import { GraphBusinessDatabase } from "../../src/platform/business-database.js";
import {
  chatPath,
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "../helpers/graph-server.js";

describe("New API account operations", () => {
  const site = "https://station.example/prefix";
  const accessToken = "nap_fictional";
  const rawKey = "nextFictionalInferenceKey";
  const offeringSetup = async (
    upstream: typeof fetch,
    privateVault = true,
    options: Partial<GraphServicesOptions> = {},
  ) => {
    const directory = await temporaryDirectory();
    const graph = await fixture(directory, privateVault ? cipher() : undefined, {
      http: { fetch: upstream },
      ...options,
    });
    const draft = {
      templateKind: "new-api",
      name: "Station",
      icon: null,
      offerings: [
        {
          name: "Station",
          offeringId: "station",
          siteBaseUrl: site,
          routes: [{ protocol: "openai-chat", baseUrl: site + "/v1" }],
        },
      ],
    };
    const provider = graph.services.customProviders.create(draft, "station");
    return { graph, provider, draft, directory };
  };
  const accountSetup = async (upstream: typeof fetch) => {
    const { graph, provider, draft, directory } = await offeringSetup(upstream);
    const connection = await graph.services.providers.createConnection({
      providerId: provider.providerId,
      offeringId: "station",
      routes: [],
      operationId: "account",
      displayName: "Station account",
      apiKey: fictionalSecret,
    });
    const guard = {
      accountId: connection.accountId,
      providerId: provider.providerId,
      offeringId: "station",
      expectedRecordRevision: connection.recordRevision,
      expectedProviderRevision: provider.revision,
    };
    const call = async (
      kind: "usage" | "keys" | "select-key",
      extra: Record<string, unknown> = {},
    ) =>
      (
        await graph.command("/api/v1/graph-agent/new-api/" + kind, { ...guard, ...extra })
      ).json();
    return { graph, guard, call, draft, provider, directory };
  };

  it("lists offering keys and creates the first account without an existing inference credential, with durable retries", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer " + accessToken,
      );
      if (String(url) === site + "/api/token/?p=1&page_size=20")
        return Response.json({
          success: true,
          data: {
            page: 1,
            page_size: 20,
            total: 1,
            items: [{ id: 3, name: "Personal", key: rawKey }],
          },
        });
      expect(String(url)).toBe(site + "/api/token/3/key");
      return Response.json({ success: true, data: { key: rawKey } });
    });
    const { graph, provider, draft } = await offeringSetup(fetcher);
    const base = "/api/v1/graph-agent/new-api/offering/";
    const guard = {
      providerId: provider.providerId,
      offeringId: "station",
      expectedProviderRevision: provider.revision,
      accessToken,
    };
    expect((await graph.snapshot()).accounts).toHaveLength(0);
    const page = await (await graph.command(base + "keys", { ...guard, page: 1 })).json();
    expect(page.value.items[0]).toMatchObject({ id: 3, name: "Personal" });
    expect(JSON.stringify(page)).not.toContain(rawKey);
    const request = {
      ...guard,
      operationId: "first-station-key",
      tokenId: 3,
      displayName: "My first key",
    };
    const create = async (extra: Record<string, unknown> = {}) =>
      (await graph.command(base + "create-account", { ...request, ...extra })).json();
    expect(await create({ expectedProviderRevision: 99 })).toMatchObject({ ok: false });
    const first = await create();
    expect(first).toMatchObject({ ok: true, value: { displayName: "My first key" } });
    for (const secret of [accessToken, rawKey])
      expect(JSON.stringify(first)).not.toContain(secret);
    expect(await create()).toEqual(first);
    const secondSite = "https://second.example";
    const offering = draft.offerings[0];
    const changed = graph.services.customProviders.edit(
      provider.providerId,
      provider.revision,
      {
        ...draft,
        offerings: [
          {
            ...offering,
            siteBaseUrl: secondSite,
            routes: offering.routes.map(route => ({
              ...route,
              baseUrl: secondSite + "/v1",
            })),
          },
        ],
      },
    );
    expect(await create({ expectedProviderRevision: changed.revision })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    const restored = graph.services.customProviders.edit(
      provider.providerId,
      changed.revision,
      draft,
    );
    request.expectedProviderRevision = restored.revision;
    expect(await create({ tokenId: 4 })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect((await graph.snapshot()).accounts).toHaveLength(1);
    await graph.services.providers.deleteAccount(
      first.value.accountId,
      first.value.recordRevision,
    );
    expect(await create()).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect((await graph.snapshot()).accounts).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("keeps an unconnected Web host from requesting PAT management or creating accounts", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const { graph, provider } = await offeringSetup(fetcher, false);
    const guard = {
      providerId: provider.providerId,
      offeringId: "station",
      expectedProviderRevision: 1,
      accessToken,
    };
    const base = "/api/v1/graph-agent/new-api/offering/";
    expect(
      (await (await graph.command(base + "keys", { ...guard, page: 1 })).json()).ok,
    ).toBe(false);
    expect(
      (
        await (
          await graph.command(base + "create-account", {
            ...guard,
            operationId: "web",
            displayName: "Web key",
            tokenId: 3,
          })
        ).json()
      ).ok,
    ).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("creates the first account in an authorized headless broker and replays it after reconnect", async () => {
    const vaultDirectory = await temporaryDirectory();
    let stored: BrokerCredential | undefined;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ success: true, data: { key: rawKey } }),
      );
    const { graph, directory, provider } = await offeringSetup(fetcher, false, {
      brokerBinding: { vaultDirectory, clientId: "web" },
      host: {
        localPackageDirectory: vaultDirectory,
        inspect: async () => ({
          installState: "installed",
          installedVersion: "0.3.0",
          installationDirectory: vaultDirectory,
        }),
        install: async () => {},
        uninstall: async () => {},
        connect: async () => ({
          close() {},
          call: async (method, params) => {
            if (method === "status") return { ownership: "broker" };
            if (method === "getSnapshotWatermark")
              return {
                vaultId: "vault",
                storageVersion: "one",
                watermark: stored ? "b".repeat(64) : "a".repeat(64),
              };
            if (method === "listCredentials")
              return { items: stored ? [stored.description] : [], nextCursor: null };
            if (method === "createCredential" && !stored) {
              const request = params as InitialRecord;
              stored = {
                payload: request.payload,
                description: {
                  credentialId: request.credentialId,
                  contentType: request.contentType,
                  payloadFormatVersion: request.payloadFormatVersion,
                  metadata: request.metadata,
                  revision: "1",
                  createdByClientId: "web",
                  lastUpdatedByClientId: "web",
                },
              };
              return stored;
            }
            if (method === "getCredential" && stored) return stored;
            if (method === "disconnect") return {};
            throw new BrokerError("forbidden");
          },
        }),
      },
    });
    const create = async () =>
      (
        await graph.command("/api/v1/graph-agent/new-api/offering/create-account", {
          providerId: provider.providerId,
          offeringId: "station",
          expectedProviderRevision: 1,
          operationId: "headless",
          displayName: "Web station",
          tokenId: 3,
          accessToken,
        })
      ).json();
    const first = await create();
    expect(first).toMatchObject({ ok: true });
    expect(stored?.description.credentialId).toBe(first.value.accountId);
    expect(JSON.stringify(stored?.description)).not.toContain(rawKey);
    await graph.services.credentials.retry();
    expect(await create()).toMatchObject({
      ok: true,
      value: { accountId: first.value.accountId },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readdir(directory)).not.toContain("private-business.json");
  });
  it("removes only the replaced Key's catalog from the current visibility scope", async () => {
    const { guard, call, directory } = await accountSetup(async () =>
      Response.json({ success: true, data: { key: rawKey } }),
    );
    const probe = new GraphBusinessDatabase(directory);
    try {
      const key = {
        accountId: guard.accountId,
        offeringId: guard.offeringId,
        providerId: guard.providerId,
        visibilityRef: "private",
      };
      const other = { ...key, visibilityRef: "another-backend" };
      const emptyCatalog = {
        updatedAt: new Date().toISOString(),
        sources: {},
        models: [],
      };
      probe.models.saveAccountCatalog(key, emptyCatalog);
      probe.models.saveAccountCatalog(other, emptyCatalog);
      expect(await call("select-key", { accessToken, tokenId: 1 })).toEqual({
        ok: true,
        value: null,
      });
      expect(probe.models.getAccountCatalog(key)).toBeUndefined();
      expect(probe.models.getAccountCatalog(other)).toBeDefined();
    } finally {
      probe.db.close();
    }
  });
  it("keeps unconfirmed key models visible and rechecks saved chat until this binding is manually confirmed", async () => {
    let confirmed = true;
    const upstream = vi.fn<typeof fetch>(async url => {
      if (String(url) === site + "/v1/models")
        return Response.json({
          data: [
            { id: "tenant-model", supported_endpoint_types: confirmed ? ["openai"] : [] },
          ],
        });
      if (String(url) === site + "/api/pricing")
        return confirmed
          ? Response.json({
              success: true,
              group_ratio: { standard: 2 },
              data: [
                {
                  model_name: "tenant-model",
                  quota_type: 0,
                  model_ratio: 1,
                  completion_ratio: 2,
                  enable_groups: ["standard"],
                },
              ],
            })
          : new Response("", { status: 403 });
      throw new Error("unexpected network call");
    });
    const { graph, guard } = await accountSetup(upstream);
    const [connection] = (await graph.snapshot()).connections as PublicConnection[];
    const root = "/api/v1/graph-agent/models/";
    const selection = {
      accountId: guard.accountId,
      providerId: guard.providerId,
      protocol: "openai-chat" as const,
      modelId: "tenant-model",
    };
    const expectedBindingRevision = connection.routes[0].bindingRevision;
    const command = async (op: string, data: Record<string, unknown>) => {
      const response = await graph.command(root + op, data);
      expect(response.status).toBe(200);
      return (await response.json()).value as GraphModelSnapshot;
    };
    const refresh = () =>
      command("catalogs/refresh", {
        accountId: selection.accountId,
        protocol: selection.protocol,
        expectedBindingRevision,
      });
    const detail = () =>
      graph.readModelDetail({
        providerId: guard.providerId,
        offeringId: guard.offeringId,
        accountId: guard.accountId,
        scope: "account",
        modelId: "tenant-model",
      });
    await refresh();
    expect((await detail()).endpointEntries["openai-chat"]).toMatchObject({
      actions: { select: { state: "enabled" } },
      rateCard: null,
      rateCards: {},
      quotes: [
        { condition: "standard", amount: "4" },
        { condition: "standard", amount: "8" },
      ],
    });
    confirmed = false;
    const unconfirmed = await refresh();
    expect((await detail()).sharedEntry).toMatchObject({
      presence: "remote",
      actions: { select: { state: "disabled" }, preview: { state: "disabled" } },
    });
    expect(
      (
        await graph.command(chatPath + "/prepare", {
          selection,
          expectedSettingsRevision: unconfirmed.settingsRevision,
          expectedBindingRevision,
          previewOnly: true,
        })
      ).status,
    ).not.toBe(200);
    expect(upstream).toHaveBeenCalledTimes(4);
    await command("entries/edit", {
      selection,
      expectedBindingRevision,
      expectedSettingsRevision: unconfirmed.settingsRevision,
      change: {
        operation: "upsert",
        displayName: "Confirmed chat",
        modelType: "text-llm",
      },
    });
    expect((await detail()).endpointEntries["openai-chat"]).toMatchObject({
      presence: "remote-and-manual",
      actions: { select: { state: "enabled" }, preview: { state: "enabled" } },
    });
  });

  it("uses only the inference Key for usage and switches by token ID without returning credentials", async () => {
    let expectedKey = fictionalSecret;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const header = new Headers(init?.headers).get("authorization");
      expect(init).toMatchObject({
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      });
      if (String(url) === site + "/api/usage/token/") {
        expect(header).toBe("Bearer " + expectedKey);
        expect(init?.method).toBe("GET");
        return Response.json({
          code: true,
          data: {
            object: "token_usage",
            total_used: 31,
            total_available: 0,
            unlimited_quota: true,
            user_quota: { total_available: 47 },
          },
        });
      }
      expect(header).toBe("Bearer " + accessToken);
      if (String(url) === site + "/api/token/?p=2&page_size=20") {
        expect(init?.method).toBe("GET");
        return Response.json({
          success: true,
          data: {
            page: 2,
            page_size: 20,
            total: 21,
            items: [
              {
                id: 1,
                name: "Test",
                group: "Station",
                expired_time: -1,
                status: 1,
                key: rawKey,
                unused: accessToken,
              },
            ],
          },
        });
      }
      expect(String(url)).toBe(site + "/api/token/1/key");
      expect(init?.method).toBe("POST");
      return Response.json({ success: true, data: { key: rawKey } });
    });
    const { call, graph, guard } = await accountSetup(fetcher);
    expect(await call("usage")).toEqual({
      ok: true,
      value: {
        totalUsed: 31,
        totalAvailable: 0,
        totalGranted: null,
        unlimitedQuota: true,
        expiresAt: null,
        userQuota: { totalUsed: null, totalAvailable: 47 },
      },
    });
    expect(await call("keys", { accessToken, page: 2 })).toEqual({
      ok: true,
      value: {
        page: 2,
        pageSize: 20,
        total: 21,
        items: [{ id: 1, name: "Test", group: "Station", status: 1, expiresAt: -1 }],
      },
    });
    expect(await call("select-key", { accessToken, tokenId: 1 })).toEqual({
      ok: true,
      value: null,
    });
    const updated = (await graph.snapshot()).connections[0];
    expect(updated.recordRevision).not.toBe(guard.expectedRecordRevision);
    expect(await call("usage")).toMatchObject({
      ok: false,
      error: { code: "stale-binding" },
    });
    expectedKey = "sk-" + rawKey;
    expect(
      await call("usage", { expectedRecordRevision: updated.recordRevision }),
    ).toMatchObject({
      ok: true,
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
    const snapshot = JSON.stringify(await graph.snapshot());
    for (const secret of [accessToken, rawKey, fictionalSecret])
      expect(snapshot).not.toContain(secret);
  });

  it("rejects stale revisions, extra destinations and cross-site or cross-prefix execution routes before dispatch", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const { graph, guard, call } = await accountSetup(fetcher);
    expect(
      await call("keys", { accessToken, page: 1, site: "https://other.example" }),
    ).toMatchObject({ ok: false });
    expect(
      await call("keys", { accessToken, page: 1, expectedProviderRevision: 7 }),
    ).toMatchObject({ ok: false });
    const rows = graph.services.customProviders.routes(
      guard.providerId,
      guard.offeringId,
    )!;
    const source = vi.spyOn(graph.services.customProviders, "routes");
    for (const baseUrl of [
      "https://other.example/prefix/v1",
      "https://station.example/other/v1",
    ]) {
      source.mockReturnValue(rows.map(r => ({ ...r, baseUrl })));
      expect(await call("usage")).toMatchObject({ ok: false });
      expect(await call("keys", { accessToken, page: 1 })).toMatchObject({ ok: false });
      expect(await call("select-key", { accessToken, tokenId: 1 })).toMatchObject({
        ok: false,
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("discards a reveal when the offering changes during the request", async () => {
    let notify!: () => void;
    const started = new Promise<void>(resolve => {
      notify = resolve;
    });
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const { graph, guard, draft, call } = await accountSetup(async () => {
      notify();
      return response;
    });
    const result = call("select-key", { accessToken, tokenId: 1 });
    await started;
    graph.services.customProviders.edit(
      guard.providerId,
      guard.expectedProviderRevision,
      {
        ...draft,
        name: "Updated",
      },
    );
    finish(Response.json({ success: true, data: { key: rawKey } }));
    expect(await result).toMatchObject({ ok: false, error: { code: "stale-binding" } });
    expect((await graph.snapshot()).connections[0].recordRevision).toBe(
      guard.expectedRecordRevision,
    );
  });

  it("withholds upstream error text and rejects redirects and masked reveal responses", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(accessToken, { status: 403 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://other.example/" },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ success: true, data: { key: "abcd********wxyz" } }),
      );
    const { graph, guard, call } = await accountSetup(fetcher);
    for (let i = 0; i < 3; i++) {
      const result = await call("select-key", { accessToken, tokenId: 1 });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(accessToken);
    }
    expect((await graph.snapshot()).connections[0].recordRevision).toBe(
      guard.expectedRecordRevision,
    );
  });
});
