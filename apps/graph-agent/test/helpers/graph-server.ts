import { afterEach, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { CredentialCipherPort } from "@astra-conductor/core/internal";
import { createGraphServices } from "../../src/server/services.js";
import type { GraphServicesOptions } from "../../src/server/services.js";
import { createGraphHonoApp } from "../../src/server/create-hono-app.js";
import {
  chatPath,
  type ListModelsRequest,
  type ModelDetailView,
  type ModelListPage,
  type PrepareChatResult,
  type PublicConnection,
  type ReadModelDetailRequest,
} from "@astra-conductor/contract/graph-agent";

const roots: string[] = [];
export const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0)) await stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
export const fictionalSecret = "fictional-stage-one-key-123456789";

export async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "graph-provider-stage1-"));
  roots.push(directory);
  return directory;
}

export function cipher(): CredentialCipherPort {
  const key = randomBytes(32);
  return {
    isAvailable: async () => true,
    encrypt: async plaintext => {
      const nonce = randomBytes(12);
      const operation = createCipheriv("aes-256-gcm", key, nonce);
      return Buffer.concat([
        nonce,
        operation.update(plaintext),
        operation.final(),
        operation.getAuthTag(),
      ]);
    },
    decrypt: async ciphertext => {
      const bytes = Buffer.from(ciphertext);
      const operation = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      operation.setAuthTag(bytes.subarray(-16));
      return {
        plaintext: Buffer.concat([
          operation.update(bytes.subarray(12, -16)),
          operation.final(),
        ]).toString(),
        shouldReEncrypt: false,
      };
    },
  };
}

export async function fixture(
  directory: string,
  protection?: CredentialCipherPort,
  overrides: Partial<GraphServicesOptions> = {},
) {
  const upstream = vi.fn(async () =>
    Response.json({
      success: true,
      code: 200,
      data: { planName: "GLM Coding Pro Plan", limits: [] },
    }),
  );
  const services = await createGraphServices({
    directory,
    host: {
      localPackageDirectory: directory,
      inspect: async () => ({
        installState: "not-installed",
        installedVersion: null,
        installationDirectory: null,
      }),
      install: async () => undefined,
      uninstall: async () => undefined,
      connect: async () => {
        throw new Error("no broker configured");
      },
    },
    http: { fetch: upstream },
    cipher: protection,
    files: { readText: async () => "{}" },
    callbackServer: {
      start: async () => {
        throw new Error("not expected");
      },
    },
    authorization: { present: async () => "awaiting-user" },
    ...overrides,
  });
  cleanup.push(() => services.stop());
  const app = createGraphHonoApp(services);
  const snapshot = async () =>
    (await (await app.request("/api/v1/providers")).json()).value;
  const command = async (route: string, body: Record<string, unknown> = {}) => {
    const current = await snapshot();
    const accountId = /^\/api\/v1\/accounts\/([^/]+)\/delete$/.exec(route)?.[1];
    const expectedRecordRevision = accountId
      ? current.connections.find(
          (connection: { accountId: string; recordRevision: string }) =>
            connection.accountId === accountId,
        )?.recordRevision
      : undefined;
    return app.request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instanceId: current.instanceId,
        contextId: current.backend.contextId,
        ...(expectedRecordRevision ? { expectedRecordRevision } : {}),
        ...body,
      }),
    });
  };
  const listModels = async (input: ListModelsRequest): Promise<ModelListPage> => {
    const res = await app.request("/api/v1/graph-agent/models/list", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body.error)).toBe(200);
    return body.value as ModelListPage;
  };
  const readModelDetail = async (
    input: ReadModelDetailRequest,
  ): Promise<ModelDetailView> => {
    const res = await app.request("/api/v1/graph-agent/models/detail", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const body = await res.json();
    expect(res.status, JSON.stringify(body.error)).toBe(200);
    return body.value as ModelDetailView;
  };
  return { services, app, snapshot, command, upstream, listModels, readModelDetail };
}

export async function relay(
  command: Awaited<ReturnType<typeof fixture>>["command"],
  name: string,
  baseUrl: string,
  operationId: string,
  offeringId = "default",
) {
  const routes = [{ protocol: "openai-chat", baseUrl }];
  const draft = {
    name,
    icon: null,
    offerings: [{ name: "Default", offeringId, routes }],
  };
  const provider = (
    await (
      await command("/api/v1/graph-agent/custom-providers/create", {
        ...draft,
        operationId: "provider-" + operationId,
      })
    ).json()
  ).value;
  const result = await command("/api/v1/accounts/connections/create", {
    displayName: name,
    operationId,
    apiKey: fictionalSecret,
    providerId: provider.providerId,
    offeringId,
  });
  const resultBody = await result.json();
  expect(result.status, JSON.stringify(resultBody.error)).toBe(200);
  const connection = resultBody.value as PublicConnection;
  return {
    connection,
    editUrl: (url: string) =>
      command("/api/v1/graph-agent/custom-providers/edit", {
        ...draft,
        providerId: provider.providerId,
        expectedRevision: provider.revision,
        offerings: [
          { ...draft.offerings[0], routes: [{ protocol: "openai-chat", baseUrl: url }] },
        ],
      }),
  };
}

export async function prepareChat(
  command: Awaited<ReturnType<typeof fixture>>["command"],
  input: Record<string, unknown>,
) {
  const response = await command(chatPath + "/prepare", input);
  expect(response.status).toBe(200);
  return (await response.json()).value as PrepareChatResult;
}
