import { describe, expect, it } from "vitest";
import {
  type EndpointProtocol,
  type GraphModelSnapshot,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
  prepareChat,
} from "../helpers/graph-server.js";

describe("2B model configuration transactions", () => {
  it("shares offering defaults, freezes an in-flight budget, and isolates account overrides", async () => {
    let started!: () => void, finish!: () => void;
    const pending = new Promise<void>(r => (started = r)),
      gate = new Promise<void>(r => (finish = r));
    const budgets: number[] = [];
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: {
        fetch: async (url, init) => {
          if (String(url).endsWith("/models"))
            return Response.json({
              data: [
                { id: "gpt-4.1-mini" },
                { id: "unverified-model" },
                { id: "gpt-image-1" },
              ],
            });
          const payload = JSON.parse(
            typeof init?.body === "string"
              ? init.body
              : new TextDecoder().decode(init?.body as BufferSource),
          );
          budgets.push(payload.max_completion_tokens ?? payload.max_tokens);
          if (budgets.length === 1) {
            started();
            await gate;
          }
          return Response.json({
            choices: [{ message: { content: "ok" } }],
            usage: {
              prompt_tokens: 10000,
              completion_tokens: 1000,
              prompt_tokens_details: { cached_tokens: 6000 },
            },
          });
        },
      },
    });
    const make = async (id: string) => {
      const r = await graph.command("/api/v1/accounts/connections/create", {
        operationId: id,
        providerId: "openai",
        offeringId: "openai-api-key",
        apiKey: fictionalSecret,
        displayName: id,
      });
      expect(r.status).toBe(200);
      return (await r.json()).value as PublicConnection;
    };
    const a = await make("officialA"),
      b = await make("officialB");
    const route = (c: PublicConnection) =>
      c.routes.find(r => r.protocol === "openai-chat")!.bindingRevision;
    const sel = (c: PublicConnection) => ({
      providerId: c.providerId,
      accountId: c.accountId,
      protocol: "openai-chat",
      modelId: "gpt-4.1-mini",
    });
    const root = "/api/v1/graph-agent/models/";
    const snap = async () =>
      (await (await graph.app.request(root + "snapshot")).json())
        .value as GraphModelSnapshot;
    const command = async (path: string, input: Record<string, unknown>) => {
      const r = await graph.command(root + path, input),
        result = await r.json();
      expect(r.status, JSON.stringify(result.error)).toBe(200);
      return result.value as GraphModelSnapshot;
    };
    for (const c of [a, b])
      await command("catalogs/refresh", {
        accountId: c.accountId,
        protocol: "openai-chat",
        expectedBindingRevision: route(c),
      });
    const draft = async (c: PublicConnection, scope: string, value: number) => {
      const s = await snap();
      return {
        selection: sel(c),
        scope,
        expectedBindingRevision: route(c),
        expectedSettingsRevision: s.settingsRevision,
        modelType: "text-llm",
        changes: [],
        priceChanges: [],
        parameterChanges: [{ field: "maxOutputTokens", operation: "set", value }],
      };
    };
    const readDetail = (c: PublicConnection, modelId: string) =>
      graph.readModelDetail({
        providerId: c.providerId,
        offeringId: c.offeringId,
        accountId: c.accountId,
        scope: "account",
        modelId,
      });
    const listAll = (c: PublicConnection, protocol?: EndpointProtocol) =>
      graph.listModels({
        providerId: c.providerId,
        offeringId: c.offeringId,
        accountId: c.accountId,
        scope: "account",
        ...(protocol ? { protocol } : {}),
      });
    const unknown = () => ({ ...sel(b), modelId: "unverified-model" });
    const status = async (modelId: string) => {
      const detail = await readDetail(b, modelId);
      return (detail.endpointEntries["openai-chat"] ?? detail.sharedEntry)!.actions.select
        .state;
    };
    expect((await listAll(b)).items.map(item => item.modelId)).toContain(
      "unverified-model",
    );
    expect(
      (await listAll(b, "openai-chat")).items.map(item => item.modelId),
    ).not.toContain("gpt-image-1");
    expect(await status("unverified-model")).toBe("disabled");
    const imageItem = (await listAll(b)).items.find(
      item => item.modelId === "gpt-image-1",
    );
    expect(imageItem).toMatchObject({
      modelType: "image",
      typeSource: "preset",
    });
    expect(imageItem?.effectiveProtocols).toEqual(
      expect.arrayContaining(["openai-images-generations", "openai-images-edits"]),
    );
    const imageEntry = (await readDetail(b, "gpt-image-1")).endpointEntries[
      "openai-images-generations"
    ];
    expect(imageEntry?.actions.edit.state).toBe("enabled");
    expect(imageEntry?.actions.select.state).toBe("disabled");
    await command("entries/edit", {
      selection: unknown(),
      expectedBindingRevision: route(b),
      expectedSettingsRevision: (await snap()).settingsRevision,
      change: {
        operation: "upsert",
        displayName: "unverified-model",
        modelType: "text-llm",
      },
    });
    expect(await status("unverified-model")).toBe("enabled");
    expect(
      (await listAll(b, "openai-chat")).items.map(item => item.modelId),
    ).not.toContain("gpt-image-1");
    let s = await command("draft/save", await draft(a, "offering", 2048));
    const entry = async (c: PublicConnection) =>
      (await readDetail(c, "gpt-4.1-mini")).endpointEntries["openai-chat"]!;
    expect((await entry(b)).parameters.maxOutputTokens).toBe(2048);
    const send = async (s: GraphModelSnapshot) => {
      const prepared = await prepareChat(graph.command, {
        selection: sel(b),
        expectedSettingsRevision: s.settingsRevision,
        expectedBindingRevision: route(b),
      });
      return graph.app.request("/api/v1/graph-agent/proxy/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-GraphAgent-Prepare-Id": prepared.prepareId!,
        },
        body: JSON.stringify(prepared.body),
      });
    };
    const first = send(s);
    try {
      await pending;
      const candidate = await draft(b, "account", 1024);
      const old = await snap();
      const preview = await graph.command(root + "request-preview", {
        selection: sel(b),
        expectedBindingRevision: route(b),
        expectedSettingsRevision: old.settingsRevision,
        operation: "chat",
        parameters: { effort: null, maxOutputTokens: null, contextWindow: null },
        draft: {
          ...candidate,
          instanceId: old.stamp.instanceId,
          contextId: old.backend.contextId,
        },
      });
      expect(preview.status).toBe(200);
      expect((await snap()).settingsRevision).toBe(old.settingsRevision);
      s = await command("draft/save", candidate);
      expect((await entry(a)).parameters.maxOutputTokens).toBe(2048);
    } finally {
      finish();
    }
    expect((await first).status).toBe(200);
    expect((await send(s)).status).toBe(200);
    expect(budgets).toEqual([2048, 1024]);
  });
  it("validates media model/endpoint pairs and stores the same upstream ID independently on generation and edits", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher());
    const routeIds = ["openai-images-generations", "openai-images-edits"];
    const created = (
      await (
        await graph.command("/api/v1/graph-agent/custom-providers/create", {
          name: "Images",
          operationId: "media",
          offerings: [
            {
              offeringId: "us",
              name: "US",
              routes: routeIds.map(protocol => ({
                protocol,
                baseUrl: "https://images.example/v1",
              })),
            },
          ],
        })
      ).json()
    ).value;
    const reply = await graph.command("/api/v1/accounts/connections/create", {
      displayName: "images",
      operationId: "media-account",
      providerId: created.providerId,
      offeringId: "us",
      apiKey: fictionalSecret,
    });
    const c = (await reply.json()).value as PublicConnection;
    let revision = (
      await (await graph.app.request("/api/v1/graph-agent/models/snapshot")).json()
    ).value.settingsRevision;
    const readImageDetail = () =>
      graph.readModelDetail({
        providerId: c.providerId,
        offeringId: "us",
        accountId: c.accountId,
        scope: "account",
        modelId: "image-id",
      });
    for (const r of c.routes) {
      const selection = {
        providerId: c.providerId,
        accountId: c.accountId,
        protocol: r.protocol,
        modelId: "image-id",
      };
      const input = {
        selection,
        expectedBindingRevision: r.bindingRevision,
        expectedSettingsRevision: revision,
      };
      const edit = (modelType: string) =>
        graph.command("/api/v1/graph-agent/models/entries/edit", {
          ...input,
          change: {
            operation: "upsert",
            displayName: "Images",
            modelType: modelType as "image",
          },
        });
      // 类型与目标端点不匹配：逐项返回字段级错误，指向 modelType。
      const mismatch = await edit("tts");
      expect(mismatch.status).toBe(400);
      expect((await mismatch.json()).error.fields[0].path).toBe("modelType");
      const result = await edit("image");
      expect(result.status).toBe(200);
      const snapshot = (await result.json()).value as GraphModelSnapshot;
      revision = snapshot.settingsRevision;
      const entry = (await readImageDetail()).endpointEntries[r.protocol]!;
      expect(entry.ioProfile).toBe(r.protocol.endsWith("edits") ? "edit" : "generate");
      expect(entry.actions.select.state).toBe("disabled");
      const draft: Record<string, unknown> = {
        ...input,
        target: { protocol: r.protocol },
        expectedSettingsRevision: revision,
        presetKey: "openai/gpt-image-1",
        modelType: "image",
        scope: "account",
        changes: [],
        priceChanges: [],
        parameterChanges: [{ field: "count", operation: "set", value: 11 }],
      };
      const failed = await graph.command("/api/v1/graph-agent/models/draft/save", draft);
      expect(failed.status).toBe(400);
      expect((await failed.json()).error.fields[0].path).toBe("count");
      const count = r.protocol.endsWith("edits") ? 3 : 2;
      draft.parameterChanges = [{ field: "count", operation: "set", value: count }];
      draft.endpointSelection = {
        endpoints: c.routes.map(route => route.protocol),
      };
      const saved = await graph.command("/api/v1/graph-agent/models/draft/save", draft);
      expect(saved.status).toBe(200);
      const updated = (await saved.json()).value as GraphModelSnapshot;
      revision = updated.settingsRevision;
      const detail = await readImageDetail();
      expect(detail.endpointEntries[r.protocol]).toMatchObject({
        parameterTemplate: { id: "image.gpt-image-1" },
        parameters: { count },
      });
      expect(detail.endpointSupport.effectiveEndpoints).toHaveLength(2);
    }
    const generation = c.routes.find(r => r.protocol === "openai-images-generations")!;
    const saved = await (
      await graph.command("/api/v1/graph-agent/models/endpoint-selection/save", {
        accountId: c.accountId,
        providerId: c.providerId,
        modelId: "image-id",
        scope: "account",
        expectedSettingsRevision: revision,
        choice: {
          endpoints: [generation.protocol],
        },
      })
    ).json();
    expect(saved.ok).toBe(true);
    const finalDetail = await readImageDetail();
    expect(finalDetail.endpointSupport.effectiveEndpoints).toHaveLength(1);
    expect(finalDetail.overriddenProtocols.sort()).toEqual([
      "openai-images-edits",
      "openai-images-generations",
    ]);
    expect(
      finalDetail.endpointEntries["openai-images-edits"]!.accountOverrides.parameters
        .count,
    ).toBe(3);
    expect(
      finalDetail.endpointEntries["openai-images-generations"]!.accountOverrides
        .parameters.count,
    ).toBe(2);
    expect(graph.upstream).not.toHaveBeenCalled();
  });
});
