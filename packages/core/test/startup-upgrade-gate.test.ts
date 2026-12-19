import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrokerError,
  type BrokerCredential,
  type CredentialDescription,
  type CredentialPatch,
} from "@astra-conductor/credentials";
import type { StartupUpgradeStatus } from "@astra-conductor/contract/common";
import {
  CoreServices,
  MemoryStorage,
  ProviderRegistry,
  ServiceRegistry,
  SharedCredentialService,
  StartupGateController,
  StartupUpgradeRunner,
  createProviderContributions,
  decodeSharedCredential,
  ensureSharedCredentialsUpgradedOnAttach,
  localKeyContentType,
  probeBrokerWriteAccess,
  probeSharedCredentialsForUpgrade,
  sharedAccountIdentityKey,
  sharedCredentialContentType,
  silentLogger,
  subscriptionCredentialContentType,
  upgradeSharedBrokerCredentials,
  type Account,
  type BrokerUpgradeClient,
} from "../src/internal.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createRegistry(): ProviderRegistry {
  const unavailable = async (): Promise<never> => {
    throw new Error("unused");
  };
  const services = new ServiceRegistry()
    .value(CoreServices.storage, new MemoryStorage())
    .value(CoreServices.http, { fetch: unavailable })
    .value(CoreServices.clock, { now: () => new Date() })
    .value(CoreServices.files, { readText: unavailable })
    .value(CoreServices.environment, { homeDirectory: () => "", env: () => undefined })
    .value(CoreServices.callbackServer, { start: unavailable })
    .value(CoreServices.authorization, { present: async () => "awaiting-user" })
    .value(CoreServices.logger, silentLogger)
    .value(CoreServices.vault, {
      load: unavailable,
      save: unavailable,
      saveAccount: unavailable,
    });
  return new ProviderRegistry(createProviderContributions(services));
}

function makeLegacySubscriptionV3(
  id: string,
  provider: string,
  offeringId: string,
  dataVersion?: number,
): BrokerCredential {
  const payloadObj: Record<string, unknown> = {
    version: 3,
    ...(dataVersion !== undefined ? { dataVersion } : {}),
    accountId: id,
    providerId: provider,
    accountIdentifier: `${id}@example.com`,
    credential: {
      offeringId,
      authMethod:
        provider === "glm"
          ? "api-key"
          : provider === "claude"
            ? "cli-import"
            : "browser-oauth",
      stableIdentity: `stable-${id}`,
      claims: {},
      expiresAt: null,
      secrets:
        provider === "glm"
          ? { apiKey: `sk-${id}-secret` }
          : { accessToken: `tok-${id}-secret` },
    },
  };
  return {
    description: {
      credentialId: id,
      revision: "1",
      createdByClientId: "polyquota",
      lastUpdatedByClientId: "polyquota",
      contentType: subscriptionCredentialContentType,
      payloadFormatVersion: 3,
      metadata: {
        provider,
        supportsUsage: "true",
        ...(dataVersion !== undefined ? { dataVersion: String(dataVersion) } : {}),
      },
    },
    payload: Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url"),
  };
}

function makeLegacyLocalKeyV3(
  id: string,
  provider: string,
  dataVersion?: number,
): BrokerCredential {
  const payloadObj: Record<string, unknown> = {
    version: 3,
    ...(dataVersion !== undefined ? { dataVersion } : {}),
    accountId: id,
    providerId: provider,
    accountIdentifier: "sk-••••1234",
    credential: {
      apiKey: `sk-${id}-key-123456`,
      bindingRevision: `bind-${id}`,
    },
  };
  return {
    description: {
      credentialId: id,
      revision: "1",
      createdByClientId: "graph-agent",
      lastUpdatedByClientId: "graph-agent",
      contentType: localKeyContentType,
      payloadFormatVersion: 3,
      metadata: {
        provider,
        ...(dataVersion !== undefined ? { dataVersion: String(dataVersion) } : {}),
      },
    },
    payload: Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url"),
  };
}

function createMockBroker(
  initial: BrokerCredential[],
  options: { writable?: boolean; failOnIdOnce?: string } = {},
) {
  const records = new Map<string, BrokerCredential>(
    initial.map(item => [item.description.credentialId, structuredClone(item)]),
  );
  let writable = options.writable ?? true;
  let failedOnce = false;

  const client: BrokerUpgradeClient = {
    async listCredentials(): Promise<CredentialDescription[]> {
      return [...records.values()].map(r => structuredClone(r.description));
    },
    async getCredential(credentialId: string): Promise<BrokerCredential> {
      const found = records.get(credentialId);
      if (!found) throw new BrokerError("not-found");
      return structuredClone(found);
    },
    async update<T>(
      credentialId: string,
      observedRevision: string | undefined,
      callback: (
        credential: BrokerCredential,
        context: { signal: AbortSignal; operationId: string },
      ) => Promise<{ value: T; commit?: CredentialPatch }>,
    ) {
      if (!writable) throw new BrokerError("forbidden");
      const current = records.get(credentialId);
      if (!current) throw new BrokerError("not-found");
      if (
        observedRevision !== undefined &&
        current.description.revision !== observedRevision
      ) {
        throw new BrokerError("stale-revision");
      }
      if (options.failOnIdOnce === credentialId && !failedOnce) {
        failedOnce = true;
        throw new BrokerError("broker-disconnected");
      }
      const controller = new AbortController();
      const result = await callback(structuredClone(current), {
        signal: controller.signal,
        operationId: "op-1",
      });
      if (!result.commit) {
        return {
          value: result.value,
          operation: {
            operationId: "op-1",
            credentialId,
            clientId: "client",
            instanceId: "inst",
            status: "failed-released",
            leaseId: null,
            fence: "1",
            generation: "gen",
            baseRevision: current.description.revision,
            grantedAt: Date.now(),
            expiresAt: Date.now() + 10_000,
            hardDeadline: Date.now() + 60_000,
            resultRevision: null,
            requestHash: null,
            failureCode: "cancelled",
            retryable: false,
            upstreamOutcome: "unchanged",
          },
        };
      }
      const nextRev = String(BigInt(current.description.revision) + 1n);
      const nextMetadata = {
        ...current.description.metadata,
        ...(result.commit.setMetadata ?? {}),
      };
      for (const removed of result.commit.removeKeys ?? []) {
        delete nextMetadata[removed];
      }
      const updated: BrokerCredential = {
        description: {
          ...current.description,
          revision: nextRev,
          contentType: result.commit.contentType ?? current.description.contentType,
          payloadFormatVersion:
            result.commit.payloadFormatVersion ??
            current.description.payloadFormatVersion,
          metadata: nextMetadata,
        },
        payload: result.commit.payload ?? current.payload,
      };
      records.set(credentialId, updated);
      return {
        value: result.value,
        operation: {
          operationId: "op-1",
          credentialId,
          clientId: "client",
          instanceId: "inst",
          status: "committed",
          leaseId: null,
          fence: "1",
          generation: "gen",
          baseRevision: current.description.revision,
          grantedAt: Date.now(),
          expiresAt: Date.now() + 10_000,
          hardDeadline: Date.now() + 60_000,
          resultRevision: nextRev,
          requestHash: null,
          failureCode: null,
          retryable: null,
          upstreamOutcome: "committed",
        },
      };
    },
  };

  return {
    client,
    records,
    setWritable(value: boolean) {
      writable = value;
    },
  };
}

describe("StartupGateController", () => {
  it("gates business routes with 503 startup-initializing vs upgrade-in-progress and swaps atomically on activation", async () => {
    let releaseInit!: () => void;
    const initGate = new Promise<void>(resolve => {
      releaseInit = resolve;
    });

    const businessApp = new Hono();
    businessApp.get("/api/v1/providers", c =>
      c.json({ ok: true, value: { ready: true } }),
    );
    businessApp.get("/api/v1/events", () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              `event: ready\ndata: ${JSON.stringify({ schemaVersion: 1, instanceId: "biz-1", stamps: [] })}\n\n`,
            ),
          );
          controller.close();
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    });

    const gate = new StartupGateController({
      execute: async () => {
        await initGate;
        return { kind: "ready", upgraded: false, activated: businessApp };
      },
    });
    void gate.start();

    // During initializing: status is initializing and business API returns 503 startup-initializing
    const statusRes = await gate.app.request("/api/v1/startup/upgrade");
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      ok: true,
      value: { phase: "initializing" },
    });

    const blockedBiz = await gate.app.request("/api/v1/providers");
    expect(blockedBiz.status).toBe(503);
    expect(await blockedBiz.json()).toMatchObject({
      ok: false,
      error: { code: "startup-initializing", retryable: true },
    });

    // Open SSE stream BEFORE activation to verify seamless handoff
    const sseAbort = new AbortController();
    const sseRes = await gate.app.request("/api/v1/events", { signal: sseAbort.signal });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = decoder.decode((await reader.read()).value);
    expect(firstChunk).toContain("event: ready");
    expect(firstChunk).toContain('"startup-gate"');

    // Release init -> business app activates and SSE seamlessly streams idle + biz ready
    releaseInit();
    await gate.ready;

    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (value) rest += decoder.decode(value, { stream: true });
      if (done) break;
    }
    expect(rest).toContain("event: startup-upgrade");
    expect(rest).toContain('"phase":"idle"');
    expect(rest).toContain('"instanceId":"biz-1"');

    const okBiz = await gate.app.request("/api/v1/providers");
    expect(okBiz.status).toBe(200);
    expect(await okBiz.json()).toEqual({ ok: true, value: { ready: true } });

    // Retry while idle returns 409
    expect(
      (await gate.app.request("/api/v1/startup/upgrade/retry", { method: "POST" }))
        .status,
    ).toBe(409);
    gate.dispose();
  });

  it("exposes restricted recovery routes only when blocked on broker-not-writable on desktop and retriggers retry after switch", async () => {
    let switched = false;
    const onExit = vi.fn();
    const recoveryApp = new Hono();
    recoveryApp.get("/api/v1/credential-sharing/status", c =>
      c.json({ ok: true, value: { mode: "recovery" } }),
    );
    recoveryApp.post("/api/v1/credential-sharing/switch-to-private", c => {
      switched = true;
      return c.json({ ok: true, value: null });
    });

    const businessApp = new Hono();
    businessApp.get("/api/v1/providers", c =>
      c.json({ ok: true, value: { active: "private" } }),
    );

    const gate = new StartupGateController({
      onExit,
      getRecoveryApp: () => recoveryApp,
      execute: async emitter => {
        if (!switched) {
          const blocked: StartupUpgradeStatus = {
            phase: "blocked",
            targetBusinessVersion: 2,
            targetCredentialVersion: 2,
            total: 3,
            completed: 0,
            percent: 0,
            currentLabel: "Broker 不可写",
            error: {
              code: "broker-not-writable",
              message: "Broker 只读",
              retryable: true,
              canSwitchToPrivate: true,
            },
          };
          emitter.emit(blocked, true);
          return { kind: "blocked", status: blocked };
        }
        return { kind: "ready", upgraded: false, activated: businessApp };
      },
    });

    await gate.start();
    expect(gate.getStatus().phase).toBe("blocked");

    // Business API returns 503 upgrade-in-progress
    const bizRes = await gate.app.request("/api/v1/providers");
    expect(bizRes.status).toBe(503);
    expect(await bizRes.json()).toMatchObject({
      ok: false,
      error: { code: "upgrade-in-progress" },
    });

    // Allowed recovery GET works
    const recStatus = await gate.app.request("/api/v1/credential-sharing/status");
    expect(recStatus.status).toBe(200);
    expect(await recStatus.json()).toEqual({ ok: true, value: { mode: "recovery" } });

    // Triggering switch-to-private automatically retriggers startup gate -> ready!
    const switchRes = await gate.app.request(
      "/api/v1/credential-sharing/switch-to-private",
      {
        method: "POST",
      },
    );
    expect(switchRes.status).toBe(200);
    await gate.ready;
    expect(gate.getStatus().phase).toBe("idle");
    expect((await gate.app.request("/api/v1/providers")).status).toBe(200);

    // Exit returns 409 once idle
    expect(
      (await gate.app.request("/api/v1/startup/exit", { method: "POST" })).status,
    ).toBe(409);
    gate.dispose();
  });
});

describe("Shared Broker relay upgrade, write-permission gate, and dual-key dedup", () => {
  it("performs cross-product relay upgrade (PolyQuota -> GraphAgent), preserves v3 high-version records, and idempotently resumes partial failures", async () => {
    const providers = createRegistry();
    const mock = createMockBroker(
      [
        makeLegacySubscriptionV3("sub-codex", "codex", "codex"),
        makeLegacySubscriptionV3("sub-ag", "antigravity", "antigravity"),
        makeLegacySubscriptionV3("sub-glm", "glm", "bigmodel-coding-plan"),
        makeLegacyLocalKeyV3("key-gemini", "gemini"),
        makeLegacyLocalKeyV3("key-deepseek", "deepseek"),
        makeLegacyLocalKeyV3("key-custom", "custom-1234"),
        makeLegacySubscriptionV3("sub-future", "openai", "codex", 3),
      ],
      { writable: true },
    );

    // 1. PolyQuota starts first -> recognizes ONLY the 3 v1 subscription records (skips API keys, custom-*, and v3)
    const pqProbe = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: true,
      includeCustomProviders: false,
    });
    expect(pqProbe.upgradeTargets.map(d => d.credentialId)).toEqual([
      "sub-ag",
      "sub-codex",
      "sub-glm",
    ]);
    expect(pqProbe.skippedHigherVersionCount).toBe(1);

    const pqWrite = await probeBrokerWriteAccess(mock.client, pqProbe.upgradeTargets[0]!);
    expect(pqWrite.writable).toBe(true);
    // Write probe must not bump revisions!
    expect(mock.records.get("sub-ag")!.description.revision).toBe("1");

    const pqRes = await upgradeSharedBrokerCredentials(
      mock.client,
      pqProbe.upgradeTargets,
      {
        providers,
      },
    );
    expect(pqRes).toEqual({ upgradedCount: 3, skippedCount: 0 });

    expect(mock.records.get("sub-codex")!.description.metadata).toMatchObject({
      provider: "openai",
      dataVersion: "2",
    });
    expect(mock.records.get("sub-ag")!.description.metadata).toMatchObject({
      provider: "google",
      dataVersion: "2",
    });
    expect(mock.records.get("sub-glm")!.description.metadata).toMatchObject({
      provider: "zai",
      dataVersion: "2",
    });
    // Non-subscription records untouched (still v1); future v3 record untouched
    expect(
      mock.records.get("key-gemini")!.description.metadata.dataVersion,
    ).toBeUndefined();
    expect(
      mock.records.get("key-deepseek")!.description.metadata.dataVersion,
    ).toBeUndefined();
    expect(
      mock.records.get("key-custom")!.description.metadata.dataVersion,
    ).toBeUndefined();
    expect(mock.records.get("sub-future")!.description.metadata.dataVersion).toBe("3");

    // 2. GraphAgent starts next -> skips 3 already-v2 subscription records and v3, upgrades ONLY remaining 3
    const gaProbe = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: false,
      includeCustomProviders: true,
    });
    expect(gaProbe.upgradeTargets.map(d => d.credentialId)).toEqual([
      "key-custom",
      "key-deepseek",
      "key-gemini",
    ]);
    expect(gaProbe.skippedHigherVersionCount).toBe(1);

    const gaRes = await upgradeSharedBrokerCredentials(
      mock.client,
      gaProbe.upgradeTargets,
      {
        providers,
      },
    );
    expect(gaRes).toEqual({ upgradedCount: 3, skippedCount: 0 });
    expect(mock.records.get("key-gemini")!.description.metadata).toMatchObject({
      provider: "google",
      dataVersion: "2",
    });
    expect(mock.records.get("key-deepseek")!.description.metadata).toMatchObject({
      provider: "deepseek",
      dataVersion: "2",
    });
    expect(mock.records.get("key-custom")!.description.metadata).toMatchObject({
      provider: "custom-1234",
      dataVersion: "2",
    });
    expect(mock.records.get("sub-future")!.description.metadata.dataVersion).toBe("3");

    // 3. Subsequent startup on BOTH products sees 0 upgrade targets
    const pqAgain = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: true,
      includeCustomProviders: false,
    });
    const gaAgain = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: false,
      includeCustomProviders: true,
    });
    expect(pqAgain.upgradeTargets).toHaveLength(0);
    expect(gaAgain.upgradeTargets).toHaveLength(0);
  });

  it("handles partial Broker failure on record #2 and resumes idempotently skipping record #1", async () => {
    const providers = createRegistry();
    const mock = createMockBroker(
      [
        makeLegacySubscriptionV3("a-first", "codex", "codex"),
        makeLegacySubscriptionV3("b-second", "claude", "claude"),
      ],
      { writable: true, failOnIdOnce: "b-second" },
    );

    const probe1 = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: true,
    });
    await expect(
      upgradeSharedBrokerCredentials(mock.client, probe1.upgradeTargets, { providers }),
    ).rejects.toThrow("broker-disconnected");

    // First record already v2, second still v1
    expect(mock.records.get("a-first")!.description.metadata.dataVersion).toBe("2");
    expect(
      mock.records.get("b-second")!.description.metadata.dataVersion,
    ).toBeUndefined();

    // Retry re-probes -> only b-second remains, succeeds cleanly
    const probe2 = await probeSharedCredentialsForUpgrade(mock.client, {
      providers,
      usageOnly: true,
    });
    expect(probe2.upgradeTargets.map(d => d.credentialId)).toEqual(["b-second"]);
    await upgradeSharedBrokerCredentials(mock.client, probe2.upgradeTargets, {
      providers,
    });

    const decodedSecond = decodeSharedCredential(mock.records.get("b-second")!);
    expect(decodedSecond.account.provider).toBe("anthropic");
    expect(decodedSecond.account.offeringId).toBe("claude-code");
    expect(decodedSecond.dataVersion).toBe(2);
  });

  it("rejects read-only Broker on runtime attach when legacy v1 records exist and upgrades when writable", async () => {
    const providers = createRegistry();
    const mock = createMockBroker([makeLegacyLocalKeyV3("key-gemini", "gemini")], {
      writable: false,
    });

    await expect(
      ensureSharedCredentialsUpgradedOnAttach(mock.client, {
        providers,
        usageOnly: false,
        includeCustomProviders: true,
      }),
    ).rejects.toThrow("缺少写入权限");
    expect(
      mock.records.get("key-gemini")!.description.metadata.dataVersion,
    ).toBeUndefined();

    mock.setWritable(true);
    const res = await ensureSharedCredentialsUpgradedOnAttach(mock.client, {
      providers,
      usageOnly: false,
      includeCustomProviders: true,
    });
    expect(res.upgradedCount).toBe(1);
    expect(mock.records.get("key-gemini")!.description.metadata).toMatchObject({
      provider: "google",
      dataVersion: "2",
    });
  });

  it("deduplicates canonical openai account against legacy codex identityKey in SharedCredentialService.save()", async () => {
    const providers = createRegistry();
    const legacyAccount: Account = {
      id: "legacy-codex-1",
      provider: "codex",
      offeringId: "codex",
      authMethod: "browser-oauth",
      stableIdentity: "same-user-id",
      displayName: "user@example.com",
      maskedIdentifier: "us***@example.com",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const legacyIdentityKey = sharedAccountIdentityKey(legacyAccount);
    const legacyRecord: BrokerCredential = {
      description: {
        credentialId: legacyAccount.id,
        revision: "1",
        createdByClientId: "polyquota",
        lastUpdatedByClientId: "polyquota",
        contentType: sharedCredentialContentType,
        payloadFormatVersion: 1,
        metadata: {
          provider: "codex",
          offeringId: "codex",
          authMethod: "browser-oauth",
          maskedIdentifier: legacyAccount.maskedIdentifier,
          identityKey: legacyIdentityKey,
          supportsUsage: "true",
        },
      },
      payload: Buffer.from(
        JSON.stringify({
          version: 1,
          account: legacyAccount,
          credentials: {
            version: 1,
            accountId: legacyAccount.id,
            provider: "codex",
            authMethod: "browser-oauth",
            expiresAt: null,
            secrets: { accessToken: "secret-tok" },
          },
        }),
      ).toString("base64url"),
    };

    const broker = {
      listCredentials: vi.fn(async () => [legacyRecord.description]),
      getCredential: vi.fn(async () => legacyRecord),
      createCredential: vi.fn(),
      update: vi.fn(),
    };

    const service = new SharedCredentialService(broker, { providers });
    const newOpenAiAccount: Account = {
      ...legacyAccount,
      id: "new-openai-2",
      provider: "openai",
    };
    await expect(
      service.save(newOpenAiAccount, {
        version: 1,
        dataVersion: 2,
        accountId: newOpenAiAccount.id,
        provider: "openai",
        authMethod: "browser-oauth",
        expiresAt: null,
        secrets: { accessToken: "new-secret-tok" },
      }),
    ).rejects.toThrow("credential-identity-exists");
    expect(broker.createCredential).not.toHaveBeenCalled();
  });
});

describe("StartupUpgradeRunner backup and rollback", () => {
  it("writes manifest.json with checksums and restores original files when local upgrade fails", async () => {
    const dir = createTempDir("startup-runner-rollback-");
    const targetFile = path.join(dir, "settings.json");
    const originalContent = JSON.stringify({ key: "legacy-value" });
    writeFileSync(targetFile, originalContent, "utf8");

    const statuses: StartupUpgradeStatus[] = [];
    const runner = new StartupUpgradeRunner({
      backupsRootDir: path.join(dir, "backups"),
      probe: async () => ({
        businessDataVersion: 1,
        businessItems: 2,
        credentialItems: 0,
        backupFiles: [{ sourcePath: targetFile, relativeName: "settings.json" }],
      }),
      runLocalUpgrade: async ctx => {
        writeFileSync(targetFile, JSON.stringify({ key: "corrupted-halfway" }), "utf8");
        ctx.reportProgress("halfway", 1);
        throw new Error("simulated disk failure");
      },
      activate: async () => "activated",
    });

    const outcome = await runner.run({
      emit: status => statuses.push(status),
    });

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.status.backupDir).toMatch(/^provider-identity-v2-/);
      expect(outcome.status.error?.code).toBe("migration-failed");
      const manifestPath = path.join(
        dir,
        "backups",
        outcome.status.backupDir!,
        "manifest.json",
      );
      expect(existsSync(manifestPath)).toBe(true);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        files: Array<{ relativeName: string; sha256: string }>;
      };
      const expectedHash = createHash("sha256")
        .update(Buffer.from(originalContent))
        .digest("hex");
      expect(manifest.files).toEqual([
        expect.objectContaining({ relativeName: "settings.json", sha256: expectedHash }),
      ]);
    }
    // Original file restored bit-for-bit
    expect(readFileSync(targetFile, "utf8")).toBe(originalContent);
  });
});
