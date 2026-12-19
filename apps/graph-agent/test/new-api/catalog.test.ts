import { describe, expect, it } from "vitest";
import type { GraphServicesOptions } from "../../src/server/services.js";
import {
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "../helpers/graph-server.js";

describe("New API site and account model catalogs", () => {
  it("browses a subpath installation before adding a key and limits discovery by key and endpoint", async () => {
    const directory = await temporaryDirectory(),
      protection = cipher();
    const base = "https://relay.example/tenant-a";
    let publicPricing = true;
    const http: GraphServicesOptions["http"] = {
      async fetch(url, init) {
        const headers = new Headers(init?.headers);
        if (String(url) === base + "/api/pricing") {
          expect(headers.has("authorization") || headers.has("x-api-key")).toBe(false);
          if (!publicPricing) return new Response(null, { status: 403 });
          return Response.json({
            success: true,
            data: [
              { model_name: "listed-only", supported_endpoint_types: ["openai"] },
              {
                model_name: "chat",
                quota_type: 1,
                model_price: 0.1,
                supported_endpoint_types: ["openai"],
              },
              { model_name: "responses", supported_endpoint_types: ["openai-response"] },
            ],
          });
        }
        expect(String(url)).toBe(base + "/v1/models");
        expect(headers.get("authorization")).toBe("Bearer " + fictionalSecret);
        return Response.json({
          object: "list",
          data: [
            { id: "chat", supported_endpoint_types: ["openai"] },
            { id: "responses", supported_endpoint_types: ["openai-response"] },
          ],
        });
      },
    };
    const graph = await fixture(directory, protection, { http });
    const customRoot = "/api/v1/graph-agent/custom-providers";
    const draft = {
      name: "Relay",
      icon: null,
      templateKind: "new-api",
      offerings: [
        {
          name: "Tenant",
          offeringId: "tenant",
          siteBaseUrl: base,
          routes: [{ protocol: "openai-chat", baseUrl: base + "/v1" }],
        },
      ],
    };
    const provider = (
      await (
        await graph.command(customRoot + "/create", {
          ...draft,
          operationId: "new-api-directory",
        })
      ).json()
    ).value;
    const path =
      customRoot + "/" + provider.providerId + "/offerings/tenant/catalog?revision=";
    const listing = await (await graph.app.request(path + provider.revision)).json();
    expect(listing.ok).toBe(true);
    expect(listing.value.map((m: { modelId: string }) => m.modelId)).toEqual([
      "listed-only",
      "chat",
      "responses",
    ]);
    expect(listing.value[1].billing).toMatchObject({
      kind: "per-request",
      modelPrice: 0.1,
    });
    const connection: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: provider.providerId,
          offeringId: "tenant",
          displayName: "Scoped Key",
          operationId: "new-api-key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value;
    const refresh = async () => {
      const result = await (
        await graph.command("/api/v1/graph-agent/models/catalogs/refresh", {
          accountId: connection.accountId,
          protocol: "openai-chat",
          expectedBindingRevision: connection.routes[0].bindingRevision,
        })
      ).json();
      expect(result.ok).toBe(true);
      const list = await graph.listModels({
        providerId: provider.providerId,
        offeringId: "tenant",
        accountId: connection.accountId,
        scope: "account",
        protocol: "openai-chat",
      });
      expect(list.items.map(e => e.modelId)).toEqual(["chat"]);
    };
    await refresh();
    publicPricing = false;
    expect((await (await graph.app.request(path + provider.revision)).json()).ok).toBe(
      false,
    );
    await refresh();
    const edit = await graph.command(customRoot + "/edit", {
      ...draft,
      name: "Renamed",
      providerId: provider.providerId,
      expectedRevision: provider.revision,
    });
    expect(edit.status).toBe(200);
    expect(
      (await (await graph.app.request(path + provider.revision)).json()).error.code,
    ).toBe("conflict");
    await graph.services.stop();
    const reopened = await fixture(directory, protection, { http });
    publicPricing = true;
    expect(
      (await (await reopened.app.request(path + (provider.revision + 1))).json()).value,
    ).toEqual(listing.value);
  });
  it("aggregates paginated families, isolates public membership and saves cross-family choices atomically", async () => {
    const base = "https://relay.example/tenant";
    let unavailable = false,
      addChat = false,
      siteReads = 0;
    const calls = new Map<string, number>();
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        async fetch(url, init) {
          const u = new URL(String(url));
          if (u.pathname.endsWith("/pricing")) {
            siteReads++;
            if (unavailable) return new Response(null, { status: 503 });
            return Response.json({
              success: true,
              supported_endpoint: { fx: { method: "POST", path: "/v1/fx" } },
              data: [
                { model_name: "Echo", context_length: 128000 },
                { model_name: "public-only" },
              ],
            });
          }
          const anthropic = !!new Headers(init?.headers).get("x-api-key");
          const gemini = u.pathname.includes("v1beta");
          const family = gemini ? "gemini" : anthropic ? "anthropic" : "openai";
          calls.set(family, (calls.get(family) ?? 0) + 1);
          if (unavailable && anthropic) return new Response(null, { status: 503 });
          if (gemini)
            return Response.json(
              u.searchParams.has("pageToken")
                ? { models: [{ name: "models/echo" }] }
                : {
                    models: [{ name: "models/Echo", inputTokenLimit: 90000 }],
                    nextPageToken: "page2",
                  },
            );
          if (u.searchParams.has("after") || u.searchParams.has("after_id"))
            return Response.json({
              data: [{ id: "future", supported_endpoint_types: ["fx"] }],
            });
          return Response.json({
            data: [
              {
                id: "Echo",
                ...(anthropic
                  ? { context_window: 200000, supported_endpoint_types: ["anthropic"] }
                  : {
                      supported_endpoint_types: [
                        "openai-response",
                        "fx",
                        ...(addChat ? ["openai"] : []),
                      ],
                    }),
              },
            ],
            has_more: true,
            last_id: "Echo",
          });
        },
      },
    });
    const create = await (
      await graph.command("/api/v1/graph-agent/custom-providers/create", {
        operationId: "three-views",
        name: "Relay",
        icon: null,
        templateKind: "new-api",
        offerings: [
          {
            offeringId: "tenant",
            name: "Tenant",
            siteBaseUrl: base,
            routes: [
              "openai-chat",
              "openai-responses",
              "anthropic-messages",
              "gemini-generate-content",
            ].map(protocol => ({
              protocol,
              baseUrl: base + (protocol.startsWith("gemini") ? "/v1beta" : "/v1"),
            })),
          },
        ],
      })
    ).json();
    expect(create.ok, JSON.stringify(create.error)).toBe(true);
    const providerId = create.value.providerId;
    const connection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          operationId: "three-views-key",
          providerId,
          offeringId: "tenant",
          displayName: "Echo Key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value as PublicConnection;
    const { accountId } = connection;
    const prefix = "/api/v1/graph-agent/models/";
    const command = async (action: string, data: object) =>
      (await graph.command(prefix + action, { ...data })).json();
    const read = async () =>
      (await (await graph.app.request(prefix + "snapshot")).json())
        .value as GraphModelSnapshot;
    let snap = await read();
    const refresh = async () => command("catalogs/refresh", { accountId });
    const firstRefresh = await refresh();
    expect(firstRefresh.ok, JSON.stringify(firstRefresh.error)).toBe(true);
    snap = firstRefresh.value;
    const listAll = () =>
      graph.listModels({ providerId, offeringId: "tenant", accountId, scope: "account" });
    const readDetail = (modelId: string) =>
      graph.readModelDetail({
        providerId,
        offeringId: "tenant",
        accountId,
        scope: "account",
        modelId,
      });
    expect(Object.fromEntries(calls)).toEqual({ gemini: 2, anthropic: 2, openai: 2 });
    expect(siteReads).toBe(1);
    expect((await listAll()).items.map(m => m.modelId).sort()).toEqual([
      "Echo",
      "echo",
      "future",
    ]);
    let echo = await readDetail("Echo");
    expect(echo.summaryFields.contextWindow).toEqual({
      source: "site-catalog",
      value: 128000,
    });
    expect(
      echo.familyVariants.find(v => v.protocolFamily === "anthropic")?.effectiveFields
        .contextWindow?.value,
    ).toBe(200000);
    expect(
      echo.familyVariants.find(v => v.protocolFamily === "openai")?.effectiveFields
        .contextWindow?.source,
    ).toBe("site-catalog");
    expect(echo.fieldConflicts[0].values.map(v => v.value)).toEqual([
      128000, 90000, 200000,
    ]);
    expect(echo.sources.find(s => s.kind === "gemini")?.rawModelId).toBe("models/Echo");
    const future = await readDetail("future");
    expect(future.endpointDeclarations[0]).toMatchObject({
      adaptation: "unadapted",
      address: base + "/v1/fx",
    });
    expect(future.endpointSupport.effectiveEndpoints).toEqual([]);
    const effective = async () =>
      (await readDetail("Echo")).endpointSupport.effectiveEndpoints.map(e => e.protocol);
    expect(await effective()).toEqual(
      expect.arrayContaining(["openai-responses", "anthropic-messages"]),
    );
    const target = { providerId, accountId, modelId: "Echo", scope: "account" };
    const save = async (choice: unknown) =>
      command("endpoint-selection/save", {
        ...target,
        expectedSettingsRevision: snap.settingsRevision,
        choice,
      });
    const first = await save({ endpoints: ["openai-chat", "anthropic-messages"] });
    expect(first.ok, JSON.stringify(first.error)).toBe(true);
    snap = first.value;
    expect((await effective()).sort()).toEqual(["anthropic-messages", "openai-chat"]);
    expect((await command("endpoint-selection/read", target)).value.mode).toBe("custom");
    const wrong = await command("draft/save", {
      selection: { providerId, accountId, modelId: "Echo", protocol: "openai-chat" },
      scope: "account",
      expectedSettingsRevision: snap.settingsRevision,
      changes: [{ field: "contextWindow", operation: "set", value: 42 }],
      priceChanges: [],
      parameterChanges: [],
      endpointSelection: { endpoints: ["openai-images-edits"] },
    });
    expect(wrong.error.fields[0].path).toBe("endpoints");
    expect((await read()).settingsRevision).toBe(snap.settingsRevision);
    expect((await save({ endpoints: [] })).ok).toBe(false);
    expect((await save({ endpoints: ["fake"] })).ok).toBe(false);
    expect((await save({ endpoints: ["openai-images-edits"] })).ok).toBe(false);
    snap = (await save({ endpoints: ["anthropic-messages"] })).value;
    expect(await effective()).toEqual(["anthropic-messages"]);
    addChat = true;
    await refresh();
    snap = await read();
    expect(await effective()).toEqual(["anthropic-messages"]);
    expect(
      (await readDetail("Echo")).endpointSupport.autoAvailableEndpoints.map(
        e => e.protocol,
      ),
    ).toContain("openai-chat");
    snap = (await save(null)).value;
    expect(await effective()).toContain("openai-chat");
    expect((await readDetail("Echo")).endpointSupport.mode).toBe("auto");
    expect(await effective()).toContain("openai-responses");
    unavailable = true;
    await refresh();
    snap = await read();
    expect(snap.accountCatalogs[0].incomplete).toBe(true);
    expect((await listAll()).incomplete).toBe(true);
    echo = await readDetail("Echo");
    expect(echo.summaryFields.contextWindow?.value).toBe(128000);
    expect(echo.endpointSupport.effectiveEndpoints.map(e => e.protocol)).toContain(
      "anthropic-messages",
    );
  });

  it("reports an over-limit endpoint declaration and keeps the last successful catalog readable", async () => {
    const directory = await temporaryDirectory(),
      protection = cipher();
    const base = "https://relay.example/tenant-b";
    let overLimit = false;
    const http: GraphServicesOptions["http"] = {
      async fetch(url) {
        if (String(url) === base + "/api/pricing")
          return new Response("private", { status: 403 });
        expect(String(url)).toBe(base + "/v1/models");
        return Response.json({
          object: "list",
          data: overLimit
            ? [
                {
                  id: "wide-model",
                  supported_endpoint_types: Array.from(
                    { length: 257 },
                    (_, i) => "protocol-" + i,
                  ),
                },
              ]
            : [{ id: "chat", supported_endpoint_types: ["openai", "example-video"] }],
        });
      },
    };
    const graph = await fixture(directory, protection, { http });
    const customRoot = "/api/v1/graph-agent/custom-providers";
    const draft = {
      name: "Relay",
      icon: null,
      templateKind: "new-api",
      offerings: [
        {
          name: "Tenant",
          offeringId: "tenant",
          siteBaseUrl: base,
          routes: [{ protocol: "openai-chat", baseUrl: base + "/v1" }],
        },
      ],
    };
    const provider = (
      await (
        await graph.command(customRoot + "/create", {
          ...draft,
          operationId: "new-api-declaration-limit",
        })
      ).json()
    ).value;
    const connection: PublicConnection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: provider.providerId,
          offeringId: "tenant",
          displayName: "Scoped Key",
          operationId: "new-api-declaration-limit-key",
          apiKey: fictionalSecret,
        })
      ).json()
    ).value;
    const refresh = () =>
      graph.command("/api/v1/graph-agent/models/catalogs/refresh", {
        accountId: connection.accountId,
        protocol: "openai-chat",
        expectedBindingRevision: connection.routes[0].bindingRevision,
      });
    const accountSummary = (snapshot: GraphModelSnapshot) =>
      snapshot.accountCatalogs.find(c => c.accountId === connection.accountId)!;
    const list = () =>
      graph.listModels({
        providerId: provider.providerId,
        offeringId: "tenant",
        accountId: connection.accountId,
        scope: "account",
      });
    const first = await (await refresh()).json();
    expect(first.ok).toBe(true);
    const catalogRevision = (snapshot: GraphModelSnapshot) => {
      const state = accountSummary(snapshot).catalog;
      expect(state.state).toBe("ready");
      return state.state === "ready" ? state.catalogRevision : "";
    };
    expect(catalogRevision(first.value)).toBeTruthy();
    expect(accountSummary(first.value)).toMatchObject({
      catalog: { state: "ready" },
    });
    expect(
      accountSummary(first.value).sources.find(s => s.source === "openai")?.error,
    ).toBeNull();
    expect((await list()).items.map(i => i.modelId)).toEqual(["chat"]);

    overLimit = true;
    const failed = await (await refresh()).json();
    expect(failed).toMatchObject({ ok: false, error: { code: "upstream" } });
    expect(failed.error.message).toContain("257");
    // The failed refresh leaves the last successful catalog in place, under the same revision.
    const afterSnap = graph.services.models.getSnapshot();
    expect(catalogRevision(afterSnap)).toBe(catalogRevision(first.value));
    expect(accountSummary(afterSnap)).toMatchObject({
      catalog: { state: "ready", stale: true },
    });
    expect(
      accountSummary(afterSnap).sources.find(s => s.source === "openai"),
    ).toMatchObject({
      state: "error",
      error: { code: "upstream", message: expect.stringContaining("端点声明") },
    });
    expect((await list()).items.map(i => i.modelId)).toEqual(["chat"]);
  });
});
