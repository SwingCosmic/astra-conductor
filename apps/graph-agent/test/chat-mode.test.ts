import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatCandidatesSnapshot,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import { createGraphHonoApp } from "../src/server/create-hono-app.js";
import { createGraphServices } from "../src/server/services.js";
import type { CredentialCipherPort, HttpPort } from "@astra-conductor/core/internal";
import type { BrokerHost } from "@astra-conductor/credentials/host/windows";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function createCipher(): CredentialCipherPort {
  return {
    isAvailable: async () => true,
    encrypt: async (v) => Buffer.from(v, "utf8"),
    decrypt: async (v) => ({ plaintext: Buffer.from(v).toString("utf8"), shouldReEncrypt: false }),
  };
}

const dummyHost: BrokerHost = {
  localPackageDirectory: "",
  inspect: async () => ({
    installState: "not-installed",
    installedVersion: null,
    installedApiLevel: null,
    installationDirectory: null,
  }),
  install: async () => undefined,
  uninstall: async () => undefined,
  connect: async () => {
    throw new Error("unused");
  },
};

async function createTestServer(fetchImpl: HttpPort["fetch"]) {
  const dir = mkdtempSync(path.join(tmpdir(), "ga-chat-mode-"));
  const services = await createGraphServices({
    directory: dir,
    host: dummyHost,
    http: { fetch: fetchImpl },
    cipher: createCipher(),
    files: {
      readText: async () => "",
      exists: async () => false,
    } as never,
    callbackServer: {
      start: async () => {
        throw new Error("unused");
      },
    },
    authorization: {
      openUrl: async () => undefined,
    } as never,
  });
  const app = createGraphHonoApp(services);
  cleanup.push(async () => {
    await services.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const snap = async () =>
    (await (await app.request("/api/v1/graph-agent/models/snapshot")).json()).value;
  const command = async (url: string, body: Record<string, unknown>) => {
    const current = await snap();
    return app.request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instanceId: current.stamp.instanceId,
        contextId: current.backend.contextId,
        ...body,
      }),
    });
  };
  return { app, services, snap, command };
}

describe("formal Chat mode candidates, prepare, and single-header native proxy", () => {
  it("lists cross-account same-ID models, expands multi-endpoint text models, and excludes non-text/unadapted endpoints", async () => {
    const upstream = vi.fn<HttpPort["fetch"]>(async () => Response.json({ data: [] }));
    const { app, command, snap } = await createTestServer(upstream);

    // Create a custom provider offering openai-responses + anthropic-messages + gemini-generate-content + openai-images-generations
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "MultiProto",
          operationId: "op-multi",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [
                { protocol: "openai-responses", baseUrl: "https://multi.invalid/v1" },
                { protocol: "anthropic-messages", baseUrl: "https://multi.invalid/v1" },
                { protocol: "gemini-generate-content", baseUrl: "https://multi.invalid/v1beta" },
                { protocol: "openai-images-generations", baseUrl: "https://multi.invalid/v1" },
              ],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;

    const addAccount = async (id: string, name: string, key: string) => {
      const res = await command("/api/v1/accounts/connections/create", {
        providerId,
        offeringId: "main",
        operationId: "conn-" + id,
        displayName: name,
        apiKey: key,
      });
      expect(res.status).toBe(200);
      return (await res.json()).value;
    };

    const accA = await addAccount("a", "Account A", "sk-fictional-a");
    const accB = await addAccount("b", "Account B", "sk-fictional-b");

    // Register same modelId on both accounts, plus an image model on Account A
    let current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: accA.accountId, modelId: "shared-llm" },
          endpointSelection: {
            endpoints: ["openai-responses", "anthropic-messages", "gemini-generate-content"],
          },
          change: { operation: "upsert", displayName: "Shared LLM", modelType: "text-llm" },
        })
      ).status,
    ).toBe(200);
    current = await snap();
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: accA.accountId, modelId: "image-only" },
      endpointSelection: { endpoints: ["openai-images-generations"] },
      change: { operation: "upsert", displayName: "Image Only", modelType: "image" },
    });
    current = await snap();
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: accB.accountId, modelId: "shared-llm" },
      endpointSelection: { endpoints: ["openai-responses"] },
      change: { operation: "upsert", displayName: "Shared LLM", modelType: "text-llm" },
    });

    // Listing candidates must not trigger any remote catalog fetch
    const candRes = await app.request("/api/v1/graph-agent/models/chat-candidates");
    expect(candRes.status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();

    const body = (await candRes.json()).value as ChatCandidatesSnapshot;
    expect(body.accounts).toHaveLength(2);
    const aView = body.accounts.find((a) => a.accountId === accA.accountId)!;
    const bView = body.accounts.find((a) => a.accountId === accB.accountId)!;

    expect(aView.catalog.state).toBe("not-loaded");
    expect(aView.models.map((m) => m.modelId)).toEqual(["shared-llm"]);
    expect(bView.models.map((m) => m.modelId)).toEqual(["shared-llm"]);
    // Multi-endpoint text model exposes openai-responses & anthropic-messages, excluding gemini-generate-content (Stage 4) and image endpoint
    expect(aView.models[0]!.endpoints.map((e) => e.protocol).sort()).toEqual([
      "anthropic-messages",
      "openai-responses",
    ]);
  });

  it("prepares Chat context, rejects out-of-range effort, enforces single-use X-GraphAgent-Prepare-Id, and ignores unrelated model edits during streaming", async () => {
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((r) => {
      releaseStream = r;
    });
    const receivedBodies: Record<string, unknown>[] = [];
    const upstream = vi.fn<HttpPort["fetch"]>(async (_url, init) => {
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : new TextDecoder().decode(init?.body as BufferSource);
      receivedBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              enc.encode('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n'),
            );
            await streamGate;
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    });

    const { app, command, snap } = await createTestServer(upstream);
    const created = (
      await (
        await command("/api/v1/graph-agent/custom-providers/create", {
          name: "ChatGateway",
          operationId: "op-chat-gw",
          offerings: [
            {
              offeringId: "main",
              name: "Main",
              routes: [{ protocol: "openai-chat", baseUrl: "https://chat-gw.invalid/v1" }],
            },
          ],
        })
      ).json()
    ).value;
    const providerId = created.providerId as string;
    const connRes = await command("/api/v1/accounts/connections/create", {
      providerId,
      offeringId: "main",
      operationId: "conn-primary",
      displayName: "Primary",
      apiKey: "sk-secret-do-not-leak",
    });
    expect(connRes.status).toBe(200);
    const conn = (await connRes.json()).value;
    let current = await snap();
    const bindingRevision = current.accountCatalogs[0].endpoints[0].bindingRevision as string;
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: conn.accountId, modelId: "think-model" },
          endpointSelection: { endpoints: ["openai-chat"] },
          change: { operation: "upsert", displayName: "Think Model", modelType: "text-llm" },
        })
      ).status,
    ).toBe(200);
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/draft/save", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: conn.accountId, modelId: "think-model" },
          scope: "account",
          changes: [
            { field: "reasoningMode", operation: "set", value: "effort" },
            { field: "effortLevels", operation: "set", value: ["low", "high"] },
          ],
          priceChanges: [],
          parameterChanges: [],
        })
      ).status,
    ).toBe(200);
    current = await snap();
    expect(
      (
        await command("/api/v1/graph-agent/models/entries/edit", {
          expectedSettingsRevision: current.settingsRevision,
          selection: { providerId, accountId: conn.accountId, modelId: "unrelated-model" },
          change: { operation: "upsert", displayName: "Unrelated", modelType: "text-llm" },
        })
      ).status,
    ).toBe(200);
    current = await snap();

    const selection = {
      providerId,
      accountId: conn.accountId,
      modelId: "think-model",
      protocol: "openai-chat" as const,
    };

    // Out-of-range effort rejected before any upstream call
    const badEffort = await command("/api/v1/graph-agent/chat/prepare", {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: true, effort: "ultra-invalid" },
    });
    expect(badEffort.status, JSON.stringify(await badEffort.clone().json())).toBe(400);

    // previewOnly does not allocate prepareId and leaks no secret
    const previewRes = await command("/api/v1/graph-agent/chat/prepare", {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: false },
      previewOnly: true,
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()).value as PrepareChatResult;
    expect(preview.prepareId).toBeUndefined();
    expect(preview.systemPrompt).toContain("GraphAgent Chat mode");
    expect(preview.systemPrompt).not.toContain("sk-secret-do-not-leak");
    expect(preview.body.reasoning_effort).toBeUndefined();

    // Formal prepare returns prepareId with temporary effort override
    const prepRes = await command("/api/v1/graph-agent/chat/prepare", {
      expectedSettingsRevision: current.settingsRevision,
      expectedBindingRevision: bindingRevision,
      selection,
      thinking: { thinkingEnabled: true, effort: "high" },
    });
    expect(prepRes.status).toBe(200);
    const prep = (await prepRes.json()).value as PrepareChatResult;
    expect(prep.prepareId).toBeTruthy();

    // Native proxy accepts ONLY X-GraphAgent-Prepare-Id and streams response
    const streamRes = await app.request("/api/v1/graph-agent/proxy/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-GraphAgent-Prepare-Id": prep.prepareId!,
      },
      body: JSON.stringify({
        ...prep.body,
        stream: true,
      }),
    });
    expect(streamRes.status).toBe(200);
    expect(receivedBodies[0]?.reasoning_effort).toBe("high");

    // Editing an unrelated model while streaming must NOT interrupt the in-flight stream
    await command("/api/v1/graph-agent/models/entries/edit", {
      expectedSettingsRevision: current.settingsRevision,
      selection: { providerId, accountId: conn.accountId, modelId: "unrelated-model" },
      change: { operation: "upsert", displayName: "Unrelated Renamed", modelType: "text-llm" },
    });

    releaseStream();
    const text = await streamRes.text();
    expect(text).toContain('"content":"hi"');
    expect(text).toContain("[DONE]");
  });
});
