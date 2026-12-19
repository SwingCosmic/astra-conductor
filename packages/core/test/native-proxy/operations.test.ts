import { describe, it, expect, vi } from "vitest";
import { type EndpointProtocol } from "@astra-conductor/contract/common";
import {
  type Account,
  type ConnectionProviderSource,
  type CredentialEnvelope,
  type OperationImplementation,
  type NativeDispatch,
  type TransferOptions,
  compileModelRequestPlan,
  createNativeBinding,
  createProtocolRegistry,
  protocolRegistry,
  openAiCatalog,
  resolveModelRoutes,
  prepareNativeOperation,
  transferNative,
  runNativeTask,
  nativeAuthRecovery,
  MAX_NATIVE_UPLOAD_BYTES,
  approvedBinaryBytes,
} from "../../src/internal.js";

const base = { target: () => ({ relativePath: "fixture", query: {} }), validate() {} };
const examples: OperationImplementation[] = [
  { ...base, feature: "json-sync", protocol: "openai-embeddings" },
  {
    ...base,
    feature: "media",
    protocol: "openai-images-edits",
    encodings: ["json", "multipart"],
    responseTypes: ["image/png"],
  },
  {
    ...base,
    feature: "async-task",
    protocol: "openai-batch",
    taskId: response => (response as { id: string }).id,
    statusTarget: id => ({ relativePath: "status/" + id, query: {} }),
    status: r => (r === "done" ? "complete" : r === "error" ? "failed" : "pending"),
    resultTarget: id => ({ relativePath: "result/" + id, query: {} }),
  },
];
const compose = (ops: OperationImplementation[]) =>
  createProtocolRegistry(
    [],
    [protocolRegistry.findNativeFamily("openai")!],
    [openAiCatalog],
    ops,
  );
const registry = compose(examples);
const account: Account = {
  id: "local",
  provider: "custom-fixture",
  offeringId: "main",
  authMethod: "api-key",
  stableIdentity: "local",
  displayName: "fixture",
  maskedIdentifier: "***",
  enabled: true,
  credentialState: "available",
  publicMetadata: { credentialBindingRevision: "rev" },
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
const secret = "fixture-token";
const envelope: CredentialEnvelope = {
  version: 1,
  accountId: account.id,
  provider: account.provider,
  authMethod: "api-key",
  expiresAt: null,
  secrets: { apiKey: secret },
  credentialBindingRevision: "rev",
};
function setup(protocol: EndpointProtocol) {
  const source: ConnectionProviderSource = {
    routes: () => [
      {
        protocol,
        baseUrl: "https://site.invalid/v1",
        protocolVersion: null,
        bindingRevision: "binding",
      },
    ],
    templateKind: () => "generic",
  };
  const [route] = resolveModelRoutes(account, envelope, source);
  const plan = compileModelRequestPlan({
    providerId: account.provider,
    offeringId: "main",
    route,
    localModelId: "model",
    parameters: {
      thinkingEnabled: false,
      effort: null,
      contextWindow: null,
      maxOutputTokens: 100,
    },
  });
  expect(plan.chat).toBeUndefined();
  const prepared = {
    binding: createNativeBinding(route),
    plan,
    ruleHeaders: {},
    fixedQuery: {},
  };
  const abort = new AbortController();
  const fetch = vi.fn<typeof globalThis.fetch>();
  const options: TransferOptions = {
    http: { fetch },
    registry,
    account,
    envelope,
    route,
    source,
    signal: abort.signal,
    requestSignal: abort.signal,
    check: vi.fn(),
    open: vi.fn(),
    abort: () => abort.abort(),
  };
  return { route, prepared, options, fetch };
}
describe("operation adapters", () => {
  it("validates composition and filters by actual implementation", () => {
    expect(protocolRegistry.supportedEndpoints()).toHaveLength(4);
    for (const e of examples) {
      expect(protocolRegistry.list(e.feature)).toEqual([]);
      expect(registry.find(e.feature, e.protocol)).toBe(e);
      expect(registry.list(e.feature)).toEqual([e]);
      expect(
        registry.supportedEndpoints({ feature: e.feature, family: "openai" }),
      ).toEqual([e.protocol]);
      expect(() => protocolRegistry.resolve(e.feature, e.protocol)).toThrow(
        expect.objectContaining({ code: "capability-unavailable" }),
      );
    }
    expect(
      registry.supportedEndpoints({
        feature: "json-sync",
        operation: "embeddings",
        family: "openai",
      }),
    ).toEqual(["openai-embeddings"]);
    expect(
      registry.supportedEndpoints({ feature: "media", operation: "embeddings" }),
    ).toEqual([]);
    expect(() => compose([...examples, examples[0]])).toThrow(/Duplicate/);
    expect(() =>
      compose([{ ...base, feature: "json-sync", protocol: "openai-images-edits" }]),
    ).toThrow(/Incompatible/);
    expect(() => createProtocolRegistry([], [], [], examples)).toThrow(
      /Missing protocol family/,
    );
  });
  it("shares model mapping, validation, authorization, retry classification and response guards", async () => {
    const { route, prepared, options, fetch } = setup("openai-embeddings");
    prepared.plan = {
      ...prepared.plan,
      upstreamModelId: "actual",
      constraints: { requiredFields: { format: "float" }, forbiddenFields: [] },
    };
    const prepare = (fields: Record<string, unknown>) =>
      prepareNativeOperation(
        "json-sync",
        { encoding: "json", fields },
        prepared,
        route,
        registry,
      );
    await expect(prepare({})).rejects.toMatchObject({ code: "validation" });
    const dispatch = await prepare({ format: "float" });
    expect(JSON.parse(new TextDecoder().decode(dispatch.bytes))).toMatchObject({
      model: "actual",
    });
    fetch
      .mockResolvedValueOnce(Response.json({ error: { type: secret } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ vector: [1] }))
      .mockResolvedValueOnce(Response.json({ value: secret }));
    const failure = await transferNative(dispatch, options).catch(e => e);
    expect(nativeAuthRecovery(failure, { published: false, aborted: false })).toBe(true);
    expect(failure.nativeType).toBeUndefined();
    expect(options.open).not.toHaveBeenCalled();
    await transferNative(dispatch, options);
    expect(new Headers(fetch.mock.calls[1][1]?.headers).get("authorization")).toBe(
      "Bearer " + secret,
    );
    expect(options.open).toHaveBeenCalledTimes(1);
    await expect(transferNative(dispatch, options)).rejects.toMatchObject({
      code: "upstream",
    });
    expect(options.open).toHaveBeenCalledTimes(1);
  });
  it("bounds multipart and preserves binary bytes while holding the transfer until consumption", async () => {
    const { route, prepared, options, fetch } = setup("openai-images-edits");
    const dispatch = await prepareNativeOperation(
      "media",
      {
        fields: { prompt: "paint" },
        encoding: "multipart",
        files: [{ name: "image", data: new Blob(["pixels"]), filename: "input.png" }],
      },
      prepared,
      route,
      registry,
    );
    expect(dispatch.contentType).toContain("multipart/form-data; boundary=");
    const form = await new Response(dispatch.bytes, {
      headers: { "content-type": dispatch.contentType },
    }).formData();
    expect(form.get("model")).toBe("model");
    expect(await (form.get("image") as Blob).text()).toBe("pixels");
    await expect(
      transferNative(
        { ...dispatch, bytes: new ArrayBuffer(MAX_NATIVE_UPLOAD_BYTES + 1) },
        options,
      ),
    ).rejects.toMatchObject({ code: "validation" });
    expect(fetch).not.toHaveBeenCalled();
    const bytes = new Uint8Array([0, 255, 128, 1, 2]);
    fetch
      .mockResolvedValueOnce(
        new Response(bytes, { headers: { "content-type": "image/png" } }),
      )
      .mockResolvedValueOnce(Response.json({}));
    let read: Promise<ArrayBuffer> | undefined;
    options.open = r => {
      read = r.arrayBuffer();
    };
    await transferNative(dispatch, options);
    expect(new Uint8Array(await read!)).toEqual(bytes);
    await expect(transferNative(dispatch, options)).rejects.toMatchObject({
      code: "upstream",
    });
    const reader = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(Buffer.from("fixture-"));
        c.enqueue(Buffer.from("token"));
        c.close();
      },
    }).getReader();
    await expect(
      approvedBinaryBytes(reader, [secret], options.signal).next(),
    ).rejects.toMatchObject({ code: "upstream" });
  });
  it("aborts idle binary response streams and rejects excess output", async () => {
    const { route, prepared, options, fetch } = setup("openai-images-edits");
    const dispatch = await prepareNativeOperation(
      "media",
      { encoding: "json", fields: {} },
      prepared,
      route,
      registry,
    );
    const cancel = vi.fn();
    fetch.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), {
        headers: { "content-type": "image/png" },
      }),
    );
    options.idleTimeoutMs = 25;
    await expect(transferNative(dispatch, options)).rejects.toMatchObject({
      code: "network",
    });
    expect(cancel).toHaveBeenCalledOnce();
    const reader = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(8 * 1024 * 1024 + 1));
        c.close();
      },
    }).getReader();
    await expect(
      approvedBinaryBytes(reader, [], options.signal).next(),
    ).rejects.toMatchObject({
      code: "upstream",
    });
  });
  it("polls with bounded GETs, reads the result once and respects cancellation", async () => {
    const { route, prepared, options } = setup("openai-batch");
    const dispatch = await prepareNativeOperation(
      "async-task",
      { fields: {}, encoding: "json" },
      prepared,
      route,
      registry,
    );
    const exchange = vi
      .fn<(d: NativeDispatch) => Promise<unknown>>()
      .mockResolvedValueOnce({ id: "42" })
      .mockResolvedValueOnce("pending")
      .mockResolvedValueOnce("done")
      .mockResolvedValueOnce("result");
    const config = { registry, signal: options.signal, intervalMs: 0, maxPolls: 2 };
    expect(await runNativeTask(dispatch, exchange, config)).toBe("result");
    expect(exchange.mock.calls.map(([d]) => [d.method, d.relativePath])).toEqual([
      ["POST", "fixture"],
      ["GET", "status/42"],
      ["GET", "status/42"],
      ["GET", "result/42"],
    ]);
    exchange.mockResolvedValueOnce({ id: "42" }).mockResolvedValue("pending");
    await expect(runNativeTask(dispatch, exchange, config)).rejects.toMatchObject({
      code: "network",
    });
    options.abort();
    await expect(runNativeTask(dispatch, exchange, config)).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
