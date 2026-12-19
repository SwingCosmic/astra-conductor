import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readModelPackDirectory } from "../../src/server/models/pack.js";
import type { StoredOverrideLayer } from "../../src/server/models/repository.js";
import { modelTypeDescriptor } from "@astra-conductor/contract/common";
import { GraphBusinessDatabase } from "../../src/platform/business-database.js";
import {
  type EndpointProtocol,
  type GraphModelSnapshot,
  type ListModelsRequest,
  type PublicConnection,
} from "@astra-conductor/contract/graph-agent";

import {
  fictionalSecret,
  temporaryDirectory,
  cipher,
  fixture,
} from "../helpers/graph-server.js";

describe("model type governance phase 1", () => {
  const prefix = "/api/v1/graph-agent/models/";
  const overridden = [
    "contextWindow",
    "maxOutputTokens",
    "inputModalities",
    "structuredOutput",
  ];
  /** 内置接入点中 DeepSeek 允许账号自定义地址；目录内容用 OpenAI 型号以命中带容量事实的预置。 */
  const openAiAccount = async (
    graph: Awaited<ReturnType<typeof fixture>>,
    operationId: string,
  ) => {
    const response = await graph.command("/api/v1/accounts/connections/create", {
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      operationId,
      displayName: "Gateway sandbox " + operationId,
      apiKey: fictionalSecret,
      routes: [{ protocol: "openai-chat", baseUrl: `https://${operationId}.invalid/v1` }],
    });
    const body = await response.json();
    expect(response.status, JSON.stringify(body.error)).toBe(200);
    return body.value as PublicConnection;
  };
  /** 中转站按缩减后的规格登记型号：上下文 1200、结构化输出不支持，并给出报价。 */
  const reduced = [
    {
      id: "gpt-4.1-mini",
      context_window: 1200,
      max_output_tokens: 4096,
      input_modalities: ["text"],
      capabilities: { structured_outputs: { supported: false } },
      prices: [{ kind: "input", amount: "2", currency: "USD", unit: "million-tokens" }],
    },
    {
      id: "gpt-4.1-mini-2025-04-14",
      context_window: 1200,
      capabilities: { structured_outputs: { supported: false } },
    },
  ];
  /** 打开一个 OpenAI API 账号并刷新目录，返回按账号读取快照与提交草稿的入口。 */
  async function sandbox(upstream: () => Promise<Response>, operationId: string) {
    const directory = await temporaryDirectory();
    const graph = await fixture(directory, cipher(), {
      http: { fetch: vi.fn(upstream) },
    });
    const connection = await openAiAccount(graph, operationId);
    const command = async (action: string, data: Record<string, unknown>) =>
      (await graph.command(prefix + action, data)).json();
    const snapshot = async () =>
      (await (await graph.app.request(prefix + "snapshot")).json())
        .value as GraphModelSnapshot;
    const run = async (action: string, data: Record<string, unknown>) => {
      const result = await command(action, data);
      expect(result.ok, JSON.stringify(result.error)).toBe(true);
      return result.value as GraphModelSnapshot;
    };
    const list = (conn = connection, extra: Partial<ListModelsRequest> = {}) =>
      graph.listModels({
        providerId: conn.providerId,
        offeringId: conn.offeringId,
        accountId: conn.accountId,
        scope: "account",
        ...extra,
      });
    const detail = (
      modelId: string,
      conn = connection,
      scope: "account" | "offering" = "account",
    ) =>
      graph.readModelDetail({
        providerId: conn.providerId,
        offeringId: conn.offeringId,
        accountId: conn.accountId,
        scope,
        modelId,
      });
    return { directory, graph, connection, command, snapshot, run, list, detail };
  }
  const bindingOf = (
    snap: GraphModelSnapshot,
    connection: PublicConnection,
    protocol: EndpointProtocol = "openai-chat",
  ) =>
    snap.accountCatalogs
      .find(acc => acc.accountId === connection.accountId)!
      .endpoints.find(ep => ep.protocol === protocol)!.bindingRevision;
  const refresh = async (harness: Awaited<ReturnType<typeof sandbox>>) =>
    harness.run("catalogs/refresh", {
      accountId: harness.connection.accountId,
    });

  it("inherits the offering endpoint set and restores it after an account override", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: [{ id: "gpt-4.1-mini" }] }),
      "endpoint-inheritance",
    );
    let snap = await refresh(harness);
    const { providerId, accountId } = harness.connection;
    const support = async () => (await harness.detail("gpt-4.1-mini")).endpointSupport;
    const set = async (scope: string, protocol: EndpointProtocol | null) => {
      snap = await harness.run("endpoint-selection/save", {
        providerId,
        accountId,
        modelId: "gpt-4.1-mini",
        scope,
        expectedSettingsRevision: snap.settingsRevision,
        choice: protocol ? { endpoints: [protocol] } : null,
      });
    };
    expect((await support()).mode).toBe("auto");
    await set("offering", "openai-chat");
    expect((await support()).effectiveEndpoints.map(e => e.protocol)).toEqual([
      "openai-chat",
    ]);
    await set("account", "openai-responses");
    expect((await support()).effectiveEndpoints.map(e => e.protocol)).toEqual([
      "openai-responses",
    ]);
    await set("account", null);
    expect((await support()).effectiveEndpoints.map(e => e.protocol)).toEqual([
      "openai-chat",
    ]);
    await set("offering", null);
    expect((await support()).mode).toBe("auto");
  });

  it("pins the matched preset and field values across pack changes until automatic matching is restored", async () => {
    const id = "gpt-4.1-mini-legal";
    const harness = await sandbox(
      async () =>
        Response.json({
          data: [
            { id, max_output_tokens: 1024 },
            { id: "gpt-4.1-mini-brand", display_name: "Custom Name" },
          ],
        }),
      "freeze-preset",
    );
    const { connection, snapshot, run } = harness;
    let snap = await refresh(harness);
    const entry = async (modelId = id) => (await harness.detail(modelId)).sharedEntry!;
    const save = async (changes: Record<string, unknown>) => {
      snap = await run("draft/save", {
        selection: {
          providerId: connection.providerId,
          accountId: connection.accountId,
          protocol: "openai-chat",
          modelId: id,
        },
        expectedBindingRevision: bindingOf(snap, connection),
        expectedSettingsRevision: snap.settingsRevision,
        scope: "account",
        changes: [],
        parameterChanges: [],
        priceChanges: [],
        ...changes,
      });
    };
    expect(await entry()).toMatchObject({
      displayName: "GPT 4.1 Mini Legal",
      presetPrefixMatch: true,
      presetKey: "openai/gpt-4.1-mini",
    });
    expect((await entry("gpt-4.1-mini-brand")).displayName).toBe("Custom Name");
    await save({ presetKey: (await entry()).presetKey });
    expect((await entry()).presetPrefixMatch).toBeFalsy();
    const stored = () => {
      const probe = new GraphBusinessDatabase(harness.directory);
      try {
        return probe.models.get({
          providerId: connection.providerId,
          offeringId: "deepseek-api-key",
          modelId: id,
          accountId: connection.accountId,
        })?.document.shared;
      } finally {
        probe.db.close();
      }
    };
    expect(stored()?.presetKey).toBe("openai/gpt-4.1-mini");
    expect(stored()?.presetSnapshot?.applied.facts).toContain("contextWindow");
    expect(stored()?.presetSnapshot?.applied.facts).not.toContain("maxOutputTokens");
    const pack = structuredClone(
      readModelPackDirectory(new URL("../../resources/model-presets/", import.meta.url)),
    );
    pack.revision = "fixture-frozen";
    const file = pack.files.find(item => item.path === "families/openai.json")!;
    const mini = file.presets.find(
      row => (row as { modelId: string }).modelId === "gpt-4.1-mini",
    ) as { capabilities: { facts: Record<string, unknown> }[] };
    Reflect.deleteProperty(mini, "displayName");
    Object.assign(mini.capabilities[0]!.facts, {
      contextWindow: 400000,
      maxOutputTokens: 16384,
      batchSupported: "supported",
    });
    file.sha256 = createHash("sha256")
      .update(
        JSON.stringify({
          presets: file.presets,
          ...(file.families !== undefined && { families: file.families }),
          templates: file.templates,
          sources: file.sources,
          rateCards: file.rateCards,
        }),
      )
      .digest("hex");
    pack.manifest.find(item => item.path === file.path)!.sha256 = file.sha256;
    await run("packs/change", {
      action: "import",
      pack,
      expectedSettingsRevision: snap.settingsRevision,
    });
    snap = await snapshot();
    expect(
      snap.presets.find(item => item.key === "openai/gpt-4.1-mini")?.displayName,
    ).toBe("GPT 4.1 Mini");
    expect((await entry("gpt-4.1-mini-brand")).fields.contextWindow.value).toBe(400000);
    expect((await entry()).fields.contextWindow.value).toBe(1047576);
    expect((await entry()).fields.batchSupported.value).not.toBe("supported");
    expect((await entry()).fields.maxOutputTokens.value).toBe(1024);
    await save({ applyPresetOverRemote: true });
    expect((await entry()).fields.maxOutputTokens.value).toBe(32768);
    expect((await entry()).fields.contextWindow.value).toBe(1047576);
    expect(stored()?.presetSnapshot?.applied.facts).toContain("maxOutputTokens");
    await save({ presetKey: null });
    expect(stored()?.presetSnapshot).toBeUndefined();
    expect((await entry()).accountOverrides.presetKey).toBeUndefined();
    expect((await entry()).fields.contextWindow.value).toBe(400000);
    expect((await entry()).fields.maxOutputTokens.value).toBe(1024);
  });

  it("overrides reduced remote catalog values with preset facts, resets single fields back, and keeps quotes and type", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: reduced }),
      "override-remote",
    );
    const { connection, command, snapshot, run } = harness;
    let snap = await refresh(harness);
    const entry = async (modelId: string) => (await harness.detail(modelId)).sharedEntry!;
    const bound = (modelId: string) => ({
      selection: {
        accountId: connection.accountId,
        providerId: connection.providerId,
        protocol: "openai-chat",
        modelId,
      },
      expectedBindingRevision: bindingOf(snap, connection),
    });
    const save = async (modelId: string, data: Record<string, unknown>) => {
      snap = await run("draft/save", {
        ...bound(modelId),
        expectedSettingsRevision: snap.settingsRevision,
        changes: [],
        priceChanges: [],
        parameterChanges: [],
        ...data,
      });
    };

    const initialMini = await entry("gpt-4.1-mini");
    expect(initialMini).toMatchObject({
      presetKey: "openai/gpt-4.1-mini",
      presetOverRemote: [],
      presetOverRemoteOptions: {
        contextWindow: 1047576,
        maxOutputTokens: 32768,
        inputModalities: ["text", "image"],
        structuredOutput: "schema",
      },
      modelTypes: ["text-llm"],
      typeSource: "preset",
      fields: {
        contextWindow: { value: 1200, source: { kind: "remote" } },
        maxOutputTokens: { value: 4096, source: { kind: "remote" } },
        inputModalities: { value: ["text"], source: { kind: "remote" } },
        structuredOutput: { value: "unsupported", source: { kind: "remote" } },
        operations: { value: ["chat"], source: { kind: "preset" } },
      },
    });
    const quotes = initialMini.prices;
    expect(quotes).toMatchObject([
      {
        key: { kind: "input", currency: "USD" },
        amount: { value: "2", source: { kind: "remote" } },
      },
    ]);
    // 系列参考继承来的字段同样可以改为取预置值。
    expect(
      (await entry("gpt-4.1-mini-2025-04-14")).presetOverRemoteOptions,
    ).toMatchObject({
      contextWindow: 1047576,
      structuredOutput: "schema",
    });

    const eligible = overridden.filter(key => key !== "inputModalities");
    // 本地修改在预置与远端目录之上，覆盖后仍然生效。
    await save("gpt-4.1-mini", {
      scope: "account",
      changes: [{ field: "inputModalities", operation: "set", value: ["text", "audio"] }],
    });
    await save("gpt-4.1-mini", { scope: "account", applyPresetOverRemote: true });
    let afterApply = await entry("gpt-4.1-mini");
    expect(afterApply).toMatchObject({
      presetOverRemote: eligible,
      modelTypes: ["text-llm"],
      typeSource: "preset",
      fields: {
        contextWindow: { value: 1047576, source: { kind: "preset" } },
        maxOutputTokens: { value: 32768, source: { kind: "preset" } },
        structuredOutput: { value: "schema", source: { kind: "preset" } },
        inputModalities: {
          value: ["text", "audio"],
          source: { kind: "user", scope: "account" },
        },
        operations: { value: ["chat"], source: { kind: "preset" } },
      },
    });
    expect(afterApply.prices).toEqual(quotes);
    expect(afterApply.accountOverrides).toMatchObject({ presetOverRemote: eligible });
    expect(afterApply.accountOverrides).toHaveProperty(
      "presetKey",
      "openai/gpt-4.1-mini",
    );
    // 自动精确匹配也在保存时固定参考型号。
    snap = await snapshot();
    expect((await entry("gpt-4.1-mini")).presetOverRemote).toEqual(eligible);

    // 对其中一个字段重置：改回远端取值，其余字段不变。
    await save("gpt-4.1-mini", {
      scope: "account",
      presetOverRemote: eligible.filter(field => field !== "contextWindow"),
    });
    expect(await entry("gpt-4.1-mini")).toMatchObject({
      presetOverRemote: ["maxOutputTokens", "structuredOutput"],
      fields: {
        contextWindow: { value: 1200, source: { kind: "remote" } },
        maxOutputTokens: { value: 32768, source: { kind: "preset" } },
      },
    });
    // 再次覆盖只补回当前没有取预置值的字段。
    await save("gpt-4.1-mini", { scope: "account", applyPresetOverRemote: true });
    expect([...(await entry("gpt-4.1-mini")).presetOverRemote].sort()).toEqual(
      [...eligible].sort(),
    );
    await save("gpt-4.1-mini-2025-04-14", {
      scope: "account",
      applyPresetOverRemote: true,
    });
    const dated = await entry("gpt-4.1-mini-2025-04-14");
    expect(dated).toMatchObject({
      presetOverRemote: ["contextWindow", "structuredOutput"],
      fields: { structuredOutput: { value: "schema", source: { kind: "preset" } } },
    });
    expect(dated.fields.structuredOutput.source).not.toHaveProperty("scope");

    // 更换参考型号与覆盖远端目录不能在同一次保存中提交。
    const mixed = await command("draft/save", {
      ...bound("gpt-4.1-mini"),
      expectedSettingsRevision: snap.settingsRevision,
      scope: "account",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
      presetKey: "openai/gpt-4.1",
      applyPresetOverRemote: true,
    });
    expect(mixed).toMatchObject({ ok: false, error: { code: "validation" } });

    // 更换参考型号后回到初始状态；换回原型号不恢复覆盖与逐字段重置。
    await save("gpt-4.1-mini", { scope: "account", presetKey: "openai/gpt-4.1" });
    expect(await entry("gpt-4.1-mini")).toMatchObject({
      presetKey: "openai/gpt-4.1",
      presetOverRemote: [],
      fields: { contextWindow: { value: 1200, source: { kind: "remote" } } },
    });
    await save("gpt-4.1-mini", { scope: "account", presetKey: "openai/gpt-4.1-mini" });
    afterApply = await entry("gpt-4.1-mini");
    expect(afterApply).toMatchObject({
      presetKey: "openai/gpt-4.1-mini",
      presetOverRemote: [],
      fields: {
        contextWindow: { value: 1200, source: { kind: "remote" } },
        structuredOutput: { value: "unsupported", source: { kind: "remote" } },
        inputModalities: {
          value: ["text", "audio"],
          source: { kind: "user", scope: "account" },
        },
      },
    });
  });

  it("offers the common reasoning effort levels when neither preset nor remote catalog lists them", async () => {
    const harness = await sandbox(
      async () =>
        Response.json({
          data: [
            { id: "gpt-4.1-mini", context_window: 1200 },
            { id: "gpt-5.6-luna", context_window: 1200 },
          ],
        }),
      "effort-levels",
    );
    await refresh(harness);
    const effortChoices = async (modelId: string) =>
      (await harness.detail(modelId)).endpointEntries["openai-chat"]!.parameterTemplate
        .fields.effort?.choices;
    // 预置没有给出档位：提供通用档位，供选择推理强度与勾选可选推理强度。
    expect(await effortChoices("gpt-4.1-mini")).toEqual([
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    // 预置给出了档位：只提供列出的档位，不补入通用档位。
    expect(await effortChoices("gpt-5.6-luna")).toEqual([
      "max",
      "xhigh",
      "high",
      "medium",
      "low",
      "none",
    ]);
  });

  it("preserves saved account references when the offering reference changes", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: reduced.slice(0, 1) }),
      "offering-own",
    );
    const own = harness.connection,
      other = await openAiAccount(harness.graph, "offering-other");
    const { run, snapshot } = harness;
    let snap = await refresh(harness);
    snap = await run("catalogs/refresh", { accountId: other.accountId });
    const entry = async (connection: PublicConnection) =>
      (await harness.detail("gpt-4.1-mini", connection)).sharedEntry!;
    const save = async (connection: PublicConnection, data: Record<string, unknown>) => {
      snap = await run("draft/save", {
        selection: {
          accountId: connection.accountId,
          providerId: connection.providerId,
          protocol: "openai-chat",
          modelId: "gpt-4.1-mini",
        },
        expectedBindingRevision: bindingOf(snap, connection),
        expectedSettingsRevision: snap.settingsRevision,
        changes: [],
        priceChanges: [],
        parameterChanges: [],
        ...data,
      });
    };

    // 全部账号范围以账号 own 取样执行覆盖，两个账号都取预置值。
    await save(own, { scope: "offering", applyPresetOverRemote: true });
    expect((await entry(own)).presetOverRemote).toEqual(overridden);
    expect((await entry(other)).presetOverRemote).toEqual(overridden);
    expect((await entry(other)).offeringOverrides.presetOverRemote).toEqual(overridden);
    // 账号 other 留下自己的覆盖记录；账号 own 自选参考型号后覆盖。
    await save(other, { scope: "account", applyPresetOverRemote: true });
    await save(own, {
      scope: "account",
      presetKey: "openai/gpt-4.1-mini",
      applyPresetOverRemote: true,
    });
    expect((await entry(other)).accountOverrides.presetOverRemote).toEqual(overridden);
    expect((await entry(own)).accountOverrides).toMatchObject({
      presetKey: "openai/gpt-4.1-mini",
      presetOverRemote: overridden,
    });
    // 两个账号均已保存参考型号，全部账号更换参考型号不改变各自的快照。
    await save(own, { scope: "offering", presetKey: "openai/gpt-4.1" });
    expect((await entry(own)).presetOverRemote).toEqual(overridden);
    expect((await entry(other)).presetOverRemote).toEqual(overridden);
    expect((await entry(other)).fields.contextWindow).toMatchObject({
      value: 1047576,
      source: { kind: "preset" },
    });
    snap = await snapshot();
    expect((await entry(own)).presetOverRemote).toEqual(overridden);
    expect((await entry(other)).presetOverRemote).toEqual(overridden);
  });

  it("reads a legacy operations override as user confirmation until a reset clears every group", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: [{ id: "legacy-model" }] }),
      "legacy-override",
    );
    const { connection, command, run, directory } = harness;
    let snap = await refresh(harness);
    const item = async () =>
      (await harness.list()).items.find(row => row.modelId === "legacy-model")!;
    expect(await item()).toMatchObject({ modelType: null, typeSource: "unverified" });
    // 旧版本在共享层和端点层分别保存过「支持的操作」。
    const legacy: StoredOverrideLayer = {
      facts: { operations: ["chat"] },
      prices: [],
      parameters: {},
      revision: "legacy",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const key = {
      providerId: connection.providerId,
      offeringId: connection.offeringId,
      modelId: "legacy-model",
      accountId: null,
    };
    const probe = new GraphBusinessDatabase(directory);
    try {
      probe.models.save(key, null, null, {
        shared: legacy,
        endpointOverrides: { "openai-chat": legacy },
      });
    } finally {
      probe.db.close();
    }
    expect(await item()).toMatchObject({
      modelType: "text-llm",
      typeSource: "user",
      typeSourceLabel: "用户覆盖",
    });
    expect((await item()).effectiveProtocols).toEqual([
      "openai-chat",
      "openai-responses",
    ]);
    expect(
      (await harness.detail("legacy-model")).endpointEntries["openai-chat"],
    ).toMatchObject({
      typeSource: "user",
      fields: {
        operations: {
          value: ["chat"],
          source: { kind: "user", scope: "offering" },
        },
      },
    });
    const bound = {
      selection: {
        accountId: connection.accountId,
        providerId: connection.providerId,
        protocol: "openai-chat",
        modelId: "legacy-model",
      },
      expectedBindingRevision: bindingOf(snap, connection),
    };
    // 「支持的操作」由模型类型决定，不再接受写入。
    const write = await command("draft/save", {
      ...bound,
      expectedSettingsRevision: snap.settingsRevision,
      scope: "offering",
      changes: [{ field: "operations", operation: "set", value: ["chat"] }],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(write).toMatchObject({ ok: false });
    expect(write.error.fields[0].path).toBe("operations");
    // 在全部账号范围重置并保存：所有层的覆盖一起删除，型号回到按证据判定，空行自动清理。
    snap = await run("draft/save", {
      ...bound,
      expectedSettingsRevision: snap.settingsRevision,
      scope: "offering",
      changes: [{ field: "operations", operation: "clear" }],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(await item()).toMatchObject({
      modelType: null,
      typeSource: "unverified",
      effectiveProtocols: [],
    });
    const verify = new GraphBusinessDatabase(directory);
    try {
      expect(verify.models.get(key)).toBeUndefined();
    } finally {
      verify.db.close();
    }
  });

  it("lets an unverified model take a type and return to unverified when the manual registration is removed", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: [{ id: "unverified-model" }] }),
      "unverified-type",
    );
    const { connection, run } = harness;
    let snap = await refresh(harness);
    const item = async () =>
      (await harness.list()).items.find(row => row.modelId === "unverified-model")!;
    const detail = () => harness.detail("unverified-model");
    expect(await item()).toMatchObject({
      modelType: null,
      typeSource: "unverified",
      effectiveProtocols: [],
    });
    expect((await detail()).sharedEntry).toMatchObject({
      typeSource: "unverified",
      actions: { select: { state: "disabled", reason: "请先选择模型类型" } },
    });
    const bound = {
      selection: {
        accountId: connection.accountId,
        providerId: connection.providerId,
        protocol: "openai-chat",
        modelId: "unverified-model",
      },
      expectedBindingRevision: bindingOf(snap, connection),
    };
    // 手工登记省略 modelType：按目标端点的类型确认，型号只留在匹配的端点上。
    snap = await run("entries/edit", {
      ...bound,
      expectedSettingsRevision: snap.settingsRevision,
      change: { operation: "upsert", displayName: "Unverified chat" },
    });
    expect(await item()).toMatchObject({
      modelType: "text-llm",
      typeSource: "user",
      typeSourceLabel: "手工确认",
      effectiveProtocols: ["openai-chat", "openai-responses"],
    });
    expect((await detail()).endpointEntries["openai-chat"]).toMatchObject({
      typeSource: "user",
      actions: { select: { state: "enabled" } },
    });
    // 移除登记：随登记写入的类型确认一起撤回。
    snap = await run("entries/edit", {
      ...bound,
      expectedSettingsRevision: snap.settingsRevision,
      change: { operation: "remove" },
    });
    expect(await item()).toMatchObject({
      modelType: null,
      typeSource: "unverified",
      effectiveProtocols: [],
    });
    // 草稿命令确认的类型记为用户覆盖。
    snap = await run("draft/save", {
      ...bound,
      expectedSettingsRevision: snap.settingsRevision,
      scope: "offering",
      modelType: "text-llm",
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    expect(await item()).toMatchObject({
      modelType: "text-llm",
      typeSource: "user",
      typeSourceLabel: "用户覆盖",
      effectiveProtocols: ["openai-chat", "openai-responses"],
    });
  });

  it("keeps a manual registration accessible after changing its type", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: [] }),
      "manual-retype",
    );
    const { run, connection } = harness;
    let snap = await refresh(harness);
    const modelId = "manual-retype";
    const bound = (protocol: EndpointProtocol) => ({
      selection: {
        accountId: connection.accountId,
        providerId: connection.providerId,
        modelId,
        protocol,
      },
      expectedSettingsRevision: snap.settingsRevision,
      expectedBindingRevision: bindingOf(snap, connection, protocol),
    });
    snap = await run("entries/edit", {
      ...bound("openai-chat"),
      change: { operation: "upsert", displayName: "Manual speech" },
    });
    snap = await run("draft/save", {
      ...bound("openai-audio-speech"),
      scope: "account",
      modelType: "tts",
      changes: [],
      parameterChanges: [],
      priceChanges: [],
    });
    expect(
      (await harness.list()).items.find(row => row.modelId === modelId),
    ).toMatchObject({
      displayName: "Manual speech",
      modelType: "tts",
      presence: "manual",
      effectiveProtocols: ["openai-audio-speech"],
    });
  });

  it("previews type changes without writes, restores endpoint overrides and rejects invalid modalities", async () => {
    const modelId = "phase-two";
    const harness = await sandbox(
      async () => Response.json({ data: [{ id: modelId }] }),
      "type-switch",
    );
    const { connection, command, run, snapshot } = harness;
    let snap = await refresh(harness);
    const draft = (protocol: EndpointProtocol, modelType: string) => ({
      selection: {
        accountId: connection.accountId,
        providerId: connection.providerId,
        modelId,
        protocol,
      },
      target: { protocol },
      expectedBindingRevision: bindingOf(snap, connection, protocol),
      expectedSettingsRevision: snap.settingsRevision,
      scope: "account",
      modelType,
      changes: [],
      priceChanges: [],
      parameterChanges: [],
    });
    const chat = () => draft("openai-chat", "text-llm");
    const speech = () => draft("openai-audio-speech", "tts");
    snap = await run("draft/save", {
      ...chat(),
      parameterChanges: ["maxConcurrency", "rpm", "tpm"].map(field => ({
        field,
        operation: "set",
        value: 12,
      })),
    });
    const { selection, expectedBindingRevision, expectedSettingsRevision } = chat();
    const request = await command("request-preview", {
      selection,
      expectedBindingRevision,
      expectedSettingsRevision,
      operation: "chat",
      parameters: (await harness.detail(modelId)).endpointEntries["openai-chat"]!
        .parameters,
      draft: {
        ...chat(),
        instanceId: snap.stamp.instanceId,
        contextId: snap.backend.contextId,
      },
    });
    expect(request.ok, JSON.stringify(request.error)).toBe(true);
    expect(JSON.stringify(request.value)).not.toMatch(
      /maxConcurrency|"rpm"|"tpm"|asyncMode|batchSupported/,
    );
    const preview = await command("draft/preview", speech());
    expect(preview).toMatchObject({
      ok: true,
      value: { modelTypes: ["tts"], fields: { outputModalities: { value: ["audio"] } } },
    });
    expect((await snapshot()).settingsRevision).toBe(snap.settingsRevision);
    for (const [field, value] of [
      ["inputModalities", []],
      ["outputModalities", []],
      ["outputModalities", ["text"]],
      ["toolCalling", "supported"],
    ]) {
      const result = await command("draft/save", {
        ...speech(),
        changes: [{ field, operation: "set", value }],
      });
      expect(result).toMatchObject({ ok: false, error: { fields: [{ path: field }] } });
    }
    snap = await run("draft/save", {
      ...speech(),
      changes: [
        { field: "inputModalities", operation: "set", value: ["text", "audio"] },
        { field: "asyncMode", operation: "set", value: "poll" },
        { field: "batchSupported", operation: "set", value: "supported" },
      ],
    });
    expect((await harness.detail(modelId)).modelType).toBe("tts");
    const row = (await harness.detail(modelId)).endpointEntries["openai-audio-speech"]!;
    expect(row.fields).toMatchObject({
      inputModalities: { value: ["text", "audio"] },
      asyncMode: { value: "poll" },
      batchSupported: { value: "supported" },
    });
    expect(row.parameters.rpm).toBeUndefined();
    snap = await run("draft/save", chat());
    expect((await harness.detail(modelId)).modelType).toBe("text-llm");
    expect(
      (await harness.detail(modelId)).endpointEntries["openai-chat"]!.parameters,
    ).toMatchObject({ maxConcurrency: 12, rpm: 12, tpm: 12 });
  });

  it("lists an image-recognition preset as its own type without any general protocol endpoint", async () => {
    const harness = await sandbox(
      async () => Response.json({ data: [{ id: "ocr-vision-1" }] }),
      "recognition-only",
    );
    const { connection, snapshot, run } = harness;
    // 导入一份含只做识别的型号的预置包；来源信息沿用同分片的既有条目。
    const pack = structuredClone(
      readModelPackDirectory(new URL("../../resources/model-presets/", import.meta.url)),
    );
    pack.revision = "fixture-recognition";
    const file = pack.files.find(item => item.path === "families/openai.json")!;
    file.presets.push({
      ...(file.presets[0] as Record<string, unknown>),
      key: "fixture/ocr-vision-1",
      vendor: "fixture",
      family: "Fixture OCR",
      series: "vision",
      modelId: "ocr-vision-1",
      displayName: "OCR Vision 1",
      capabilities: [
        {
          operation: "image-recognition",
          ioProfiles: [
            {
              kind: "image",
              requiredInputs: ["image"],
              optionalInputs: ["text"],
              outputs: ["text"],
            },
          ],
          facts: { operations: ["image-recognition"] },
          parameters: {},
          parameterTemplateRef: "image-recognition",
        },
      ],
      prices: [],
    });
    if (Array.isArray(file.families)) {
      file.families.push({ name: "Fixture OCR", iconKey: "openai" });
    }
    // 与校验器同口径：摘要在 {presets, families?, templates?, sources?, rateCards?} 全量上计算。
    file.sha256 = createHash("sha256")
      .update(
        JSON.stringify({
          presets: file.presets,
          ...(file.families !== undefined && { families: file.families }),
          ...(file.templates !== undefined && { templates: file.templates }),
          ...(file.sources !== undefined && { sources: file.sources }),
          ...(file.rateCards !== undefined && { rateCards: file.rateCards }),
        }),
      )
      .digest("hex");
    pack.manifest.find(item => item.path === file.path)!.sha256 = file.sha256;
    await run("packs/change", {
      expectedSettingsRevision: (await snapshot()).settingsRevision,
      action: "import",
      pack,
    });
    const snap = await refresh(harness);
    expect(snap.pack.active).toBe("fixture-recognition");
    const accountSummary = snap.accountCatalogs.find(
      row => row.accountId === connection.accountId,
    )!;
    expect(
      (await harness.list()).items.find(row => row.modelId === "ocr-vision-1"),
    ).toMatchObject({
      modelType: "image-recognition",
      typeSource: "preset",
      typeSourceLabel: "型号预置",
      effectiveProtocols: [],
    });
    expect((await harness.detail("ocr-vision-1")).endpointEntries).toEqual({});
    expect(
      accountSummary.endpoints.some(
        endpoint => endpoint.operation === "image-recognition",
      ),
    ).toBe(false);
    // 主输入与主输出由类型给出：图像 → 文本。
    expect(modelTypeDescriptor("image-recognition")).toMatchObject({
      label: "图像识别模型",
      primaryInput: "image",
      primaryOutput: "text",
    });
  });

  it("marks values supplied by the provider policy with their own source", async () => {
    const graph = await fixture(await temporaryDirectory(), cipher(), {
      http: { fetch: async () => Response.json({ data: [{ id: "deepseek-flash" }] }) },
    });
    const connection = (
      await (
        await graph.command("/api/v1/accounts/connections/create", {
          providerId: "deepseek",
          offeringId: "deepseek-api-key",
          operationId: "policy-source",
          displayName: "DeepSeek sandbox",
          apiKey: fictionalSecret,
          routes: [{ protocol: "openai-chat", baseUrl: "https://ds.invalid/v1" }],
        })
      ).json()
    ).value as PublicConnection;
    const result = await (
      await graph.command(prefix + "catalogs/refresh", {
        accountId: connection.accountId,
        protocol: "openai-chat",
        expectedBindingRevision: connection.routes[0].bindingRevision,
      })
    ).json();
    expect(result.ok, JSON.stringify(result.error)).toBe(true);
    const detail = await graph.readModelDetail({
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      accountId: connection.accountId,
      scope: "account",
      modelId: "deepseek-flash",
    });
    const entry = detail.endpointEntries["openai-chat"]!;
    expect(entry.fields.reasoningOutputMode).toEqual({
      value: "full",
      source: {
        kind: "policy",
        revision: "provider-profile-v1",
        checkedAt: null,
        referenceUrl: null,
      },
    });
  });
});
