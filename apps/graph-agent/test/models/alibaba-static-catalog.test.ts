import { describe, expect, it, vi } from "vitest";
import type {
  GraphModelSnapshot,
  PublicConnection,
} from "@astra-conductor/contract/graph-agent";
import {
  cipher,
  fictionalSecret,
  fixture,
  temporaryDirectory,
} from "../helpers/graph-server.js";

describe("GraphAgent Alibaba / Qwen integration", () => {
  const prefix = "/api/v1/graph-agent/models/";

  it("supports Token Plan preset-only creation, site catalog filtered by the Key, and bidirectional address switch without key rotation", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          object: "list",
          data: [
            { id: "qwen4-max", object: "model" },
            { id: "auto", object: "model" },
            { id: "deepseek-v4.1-flash", object: "model" },
            { id: "wan2.7-image", object: "model" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    for (const list of [
      [
        { modelId: "wan2.7-image", capabilities: ["IG"] },
        { modelId: "qwen4-max", capabilities: ["TG"] },
      ],
      [
        { modelId: "qwen4-max", capabilities: ["TG"] },
        { modelId: "team-only", capabilities: ["TG"] },
      ],
    ]) {
      fetchSpy.mockResolvedValueOnce(
        Response.json({
          code: "200",
          successResponse: true,
          data: {
            success: true,
            DataV2: {
              ret: ["SUCCESS::"],
              data: {
                code: "200",
                success: true,
                data: { pageNo: 1, pageSize: 100, total: list.length, list },
              },
            },
          },
        }),
      );
    }
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: fetchSpy },
    });

    // 1. Create Token Plan connection on Qianwen official preset
    const createdRes = await (
      await graph.command("/api/v1/accounts/connections/create", {
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        operationId: "tp-create-1",
        displayName: "My Token Plan",
        apiKey: fictionalSecret,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
          },
          {
            protocol: "openai-responses",
            baseUrl: "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1",
          },
          {
            protocol: "anthropic-messages",
            baseUrl: "https://token-plan.maas.qianwenaiapi.com/apps/anthropic/v1",
            protocolVersion: "2023-06-01",
          },
        ],
      })
    ).json();
    expect(createdRes.ok, JSON.stringify(createdRes.error)).toBe(true);
    const conn: PublicConnection = createdRes.value;
    expect(conn.routes).toHaveLength(3);

    // 2. Refresh catalog via OpenAI /models (skips Anthropic /models)
    const refreshRes = await (
      await graph.command(prefix + "catalogs/refresh", {
        accountId: conn.accountId,
        source: "openai",
      })
    ).json();
    expect(refreshRes.ok, JSON.stringify(refreshRes.error)).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models",
    );

    const snapshot: GraphModelSnapshot = refreshRes.value;
    const accountCatalog = snapshot.accountCatalogs.find(
      c => c.accountId === conn.accountId,
    );
    expect(accountCatalog?.discoveryMode).toBe("vendor-filtered");
    expect(accountCatalog?.sources.map(s => s.source).sort()).toEqual([
      "openai",
      "qianwen-catalog",
    ]);
    const scope = {
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      accountId: conn.accountId,
      scope: "account" as const,
    };
    const listed = await graph.listModels(scope);
    expect(listed.items.map(item => item.modelId).sort()).toEqual([
      "auto",
      "deepseek-v4.1-flash",
      "qwen4-max",
      "wan2.7-image",
    ]);
    const detail = await graph.readModelDetail({ ...scope, modelId: "wan2.7-image" });
    expect(detail.summaryFields.operations).toMatchObject({
      source: "qianwen-catalog",
      value: ["image-generation"],
    });
    expect(accountCatalog?.catalog.state).toBe("ready");

    // Refreshing just the site still re-checks membership. A failed site
    // request can only supply metadata for IDs left on this Key.
    fetchSpy
      .mockResolvedValueOnce(Response.json({ data: [{ id: "auto" }] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const reduced = await (
      await graph.command(prefix + "catalogs/refresh", {
        accountId: conn.accountId,
        source: "qianwen-catalog",
      })
    ).json();
    expect(reduced.ok, JSON.stringify(reduced.error)).toBe(true);
    const current = await graph.listModels(scope);
    expect(current.items.map(item => item.modelId)).toEqual(["auto"]);
    expect(current.incomplete).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(5);

    // 3. Switch Token Plan from Qianwen to Bailian WITHOUT re-entering API Key
    const editRes = await (
      await graph.command(`/api/v1/accounts/${conn.accountId}/connection/edit`, {
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        displayName: "My Token Plan",
        expectedRecordRevision: conn.recordRevision,
        routes: [
          {
            protocol: "openai-chat",
            baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
          },
          {
            protocol: "openai-responses",
            baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
          },
          {
            protocol: "anthropic-messages",
            baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1",
            protocolVersion: "2023-06-01",
          },
        ],
      })
    ).json();
    expect(editRes.ok, JSON.stringify(editRes.error)).toBe(true);
    const edited: PublicConnection = editRes.value;
    expect(edited.accountId).toBe(conn.accountId);
    expect(edited.routes[0]?.baseUrl).toBe(
      "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    );
    // Old route binding revision is invalidated
    expect(edited.routes[0]?.bindingRevision).not.toBe(conn.routes[0]?.bindingRevision);
    // Secret never appears in responses
    expect(JSON.stringify(edited)).not.toContain(fictionalSecret);
    expect(JSON.stringify(snapshot)).not.toContain(fictionalSecret);
  });

  it("supports Coding Plan fixed connection and offline static catalog without Responses", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: fetchSpy },
    });

    const createdRes = await (
      await graph.command("/api/v1/accounts/connections/create", {
        providerId: "alibaba",
        offeringId: "aliyun-coding-plan",
        operationId: "cp-create-1",
        displayName: "My Coding Plan",
        apiKey: fictionalSecret,
        routes: [],
      })
    ).json();
    expect(createdRes.ok, JSON.stringify(createdRes.error)).toBe(true);
    const conn: PublicConnection = createdRes.value;
    expect(conn.routes.map(r => r.protocol)).toEqual([
      "openai-chat",
      "anthropic-messages",
    ]);

    const refreshRes = await (
      await graph.command(prefix + "catalogs/refresh", {
        accountId: conn.accountId,
        source: "static",
      })
    ).json();
    expect(refreshRes.ok, JSON.stringify(refreshRes.error)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    const detail = await graph.readModelDetail({
      providerId: "alibaba",
      offeringId: "aliyun-coding-plan",
      accountId: conn.accountId,
      scope: "account",
      modelId: "qwen3.7-plus",
    });
    expect(detail.endpointEntries["openai-chat"]).toBeDefined();
    expect(detail.endpointEntries["anthropic-messages"]).toBeDefined();
    expect(detail.endpointEntries["openai-responses"]).toBeUndefined();
  });
});
