import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BusinessDataVersionTooNewError,
  CURRENT_BUSINESS_DATA_VERSION,
  CURRENT_CREDENTIAL_DATA_VERSION,
  CredentialVault,
  LEGACY_OFFERING_ID_MAP,
  LEGACY_PROVIDER_ID_MAP,
  MemoryStorage,
  ProviderRegistry,
  canonicalizeOfferingId,
  canonicalizeProviderId,
  createProviderContributions,
  dataVersionFilePath,
  decodeSharedCredential,
  encodeSharedCredential,
  hasGraphAgentBusinessFiles,
  hasPolyQuotaBusinessFiles,
  isOutsideRefreshWindow,
  parseCredentialDataVersion,
  readDataVersionFile,
  recordFormat,
  resolveBusinessDataVersion,
  resolveRefreshLeadVendorKey,
  sharedCredentialMetadata,
  subscriptionClaims,
  writeDataVersionFile,
  type Account,
  type CredentialCipherPort,
  type CredentialEnvelope,
} from "../src/internal.js";
import { providerServices } from "./service-helpers.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "astra-identity-v2-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

class RecordingCipher implements CredentialCipherPort {
  encryptCalls = 0;

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async encrypt(plaintext: string): Promise<Uint8Array> {
    this.encryptCalls++;
    return Buffer.from(plaintext, "utf8");
  }

  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    return {
      plaintext: Buffer.from(ciphertext).toString("utf8"),
      shouldReEncrypt: false,
    };
  }
}

describe("identity migration pure functions", () => {
  it("maps every legacy provider and offering id while keeping canonical and custom ids unchanged", () => {
    expect(CURRENT_BUSINESS_DATA_VERSION).toBe(2);
    expect(CURRENT_CREDENTIAL_DATA_VERSION).toBe(2);
    expect(Object.keys(LEGACY_PROVIDER_ID_MAP)).toHaveLength(9);
    expect(LEGACY_OFFERING_ID_MAP).toEqual({ claude: "claude-code" });

    expect(canonicalizeProviderId("codex")).toBe("openai");
    expect(canonicalizeProviderId("claude")).toBe("anthropic");
    expect(canonicalizeProviderId("antigravity")).toBe("google");
    expect(canonicalizeProviderId("gemini")).toBe("google");
    expect(canonicalizeProviderId("glm")).toBe("zai");
    expect(canonicalizeProviderId("grok-build")).toBe("xai");
    expect(canonicalizeProviderId("kimi")).toBe("moonshot");
    expect(canonicalizeProviderId("github-copilot")).toBe("github");
    expect(canonicalizeProviderId("opencode-go")).toBe("opencode");

    for (const unchanged of [
      "openai",
      "anthropic",
      "google",
      "zai",
      "xai",
      "moonshot",
      "github",
      "opencode",
      "deepseek",
      "compatible-api-key",
      "custom-1234-5678",
    ]) {
      expect(canonicalizeProviderId(unchanged)).toBe(unchanged);
    }

    expect(canonicalizeOfferingId("claude")).toBe("claude-code");
    expect(canonicalizeOfferingId("claude-code")).toBe("claude-code");
    expect(canonicalizeOfferingId("codex")).toBe("codex");
    expect(canonicalizeOfferingId("antigravity")).toBe("antigravity");
  });

  it("parses credential dataVersion values and defaults missing values to 1", () => {
    expect(parseCredentialDataVersion(undefined)).toBe(1);
    expect(parseCredentialDataVersion(1)).toBe(1);
    expect(parseCredentialDataVersion(2)).toBe(2);
    expect(parseCredentialDataVersion("1")).toBe(1);
    expect(parseCredentialDataVersion("2")).toBe(2);
    expect(parseCredentialDataVersion("12")).toBe(12);

    for (const bad of [0, -1, 1.5, Number.NaN, "", "0", "02", "abc", null, {}]) {
      expect(() => parseCredentialDataVersion(bad)).toThrow(
        /Invalid credential dataVersion/,
      );
    }
  });
});

describe("data-version-store", () => {
  it("initializes empty profile directories to businessDataVersion 2", () => {
    const dir = createTempDir();
    const now = () => new Date("2026-12-08T00:00:00.000Z");

    const resolved = resolveBusinessDataVersion(dir, {
      hasExistingBusinessData: () => hasPolyQuotaBusinessFiles(dir),
      now,
    });
    expect(resolved).toEqual({
      version: 2,
      record: {
        businessDataVersion: 2,
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
      initialized: true,
      pendingPrivateCredentialUpgrade: false,
    });
    expect(JSON.parse(readFileSync(dataVersionFilePath(dir), "utf8"))).toEqual({
      businessDataVersion: 2,
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
  });

  it("returns version 1 when data-version.json is missing but legacy business files exist", () => {
    const pqDir = createTempDir();
    writeFileSync(path.join(pqDir, "polyquota.db"), "stub");
    expect(hasPolyQuotaBusinessFiles(pqDir)).toBe(true);
    expect(
      resolveBusinessDataVersion(pqDir, {
        hasExistingBusinessData: () => hasPolyQuotaBusinessFiles(pqDir),
      }),
    ).toEqual({
      version: 1,
      record: null,
      initialized: false,
      pendingPrivateCredentialUpgrade: false,
    });
    expect(readDataVersionFile(pqDir)).toBeNull();

    const gaDir = createTempDir();
    writeFileSync(path.join(gaDir, "graph-agent.sqlite3"), "stub");
    expect(hasGraphAgentBusinessFiles(gaDir)).toBe(true);
    expect(
      resolveBusinessDataVersion(gaDir, {
        hasExistingBusinessData: () => hasGraphAgentBusinessFiles(gaDir),
      }).version,
    ).toBe(1);
  });

  it("blocks startup with BusinessDataVersionTooNewError when businessDataVersion > 2", () => {
    const dir = createTempDir();
    writeDataVersionFile(dir, {
      businessDataVersion: 3,
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
    expect(() =>
      resolveBusinessDataVersion(dir, { hasExistingBusinessData: true }),
    ).toThrow(BusinessDataVersionTooNewError);
  });

  it("round-trips pendingPrivateCredentialUpgrade flags atomically", () => {
    const dir = createTempDir();
    writeDataVersionFile(dir, {
      businessDataVersion: 2,
      pendingPrivateCredentialUpgrade: true,
      updatedAt: "2026-12-08T01:00:00.000Z",
    });
    const resolved = resolveBusinessDataVersion(dir, { hasExistingBusinessData: true });
    expect(resolved.version).toBe(2);
    expect(resolved.pendingPrivateCredentialUpgrade).toBe(true);
  });
});

describe("credential dataVersion handling in CredentialVault and SharedCredentialService", () => {
  const now = "2026-12-08T00:00:00.000Z";

  it("lazily upgrades legacy codex ciphertext for an openai account to dataVersion 2 and rejects forged providers", async () => {
    const storage = new MemoryStorage();
    const cipher = new RecordingCipher();
    const vault = new CredentialVault(storage, cipher, () => new Date(now));
    const account: Account = {
      id: "acct-openai-1",
      provider: "openai",
      offeringId: "codex",
      authMethod: "browser-oauth",
      stableIdentity: "ws:1",
      displayName: "OpenAI",
      maskedIdentifier: "us***@example.test",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: now,
      updatedAt: now,
    };
    storage.accounts.save(account);
    // Simulate legacy v1 encrypted envelope without dataVersion and with old provider "codex".
    storage.credentials.save({
      accountId: account.id,
      encryptionVersion: 1,
      ciphertext: Buffer.from(
        JSON.stringify({
          version: 1,
          accountId: account.id,
          provider: "codex",
          authMethod: "browser-oauth",
          expiresAt: null,
          secrets: { accessToken: "legacy-access" },
        }),
        "utf8",
      ),
      updatedAt: now,
    });

    const loaded = await vault.load(account.id);
    expect(loaded).toMatchObject({
      provider: "openai",
      dataVersion: 2,
      secrets: { accessToken: "legacy-access" },
    });
    expect(cipher.encryptCalls).toBe(1);
    const reEncrypted = JSON.parse(
      Buffer.from(storage.credentials.get(account.id)!.ciphertext).toString("utf8"),
    ) as CredentialEnvelope;
    expect(reEncrypted.provider).toBe("openai");
    expect(reEncrypted.dataVersion).toBe(2);

    // Unrelated forged provider must still fail ownership validation.
    storage.credentials.save({
      accountId: account.id,
      encryptionVersion: 1,
      ciphertext: Buffer.from(
        JSON.stringify({
          version: 1,
          accountId: account.id,
          provider: "claude",
          authMethod: "browser-oauth",
          expiresAt: null,
          secrets: { accessToken: "forged-access" },
        }),
        "utf8",
      ),
      updatedAt: now,
    });
    await expect(vault.load(account.id)).rejects.toThrow("Credential ownership mismatch");
  });

  it("encodes dataVersion=2 in shared metadata & payload, defaults legacy payloads to 1, and rejects mismatches", () => {
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new RecordingCipher());
    const registry = new ProviderRegistry(
      createProviderContributions(
        providerServices({
          storage,
          vault,
          http: { fetch: vi.fn() },
          callbackServer: { start: async () => ({ port: 0 }) },
        }),
      ),
    );
    const account: Account = {
      id: "shared-openai-1",
      provider: "openai",
      offeringId: "codex",
      authMethod: "cli-import",
      stableIdentity: "ws:shared",
      displayName: "Test",
      maskedIdentifier: "te***",
      enabled: true,
      credentialState: "available",
      publicMetadata: { workspaceId: "ws-1" },
      createdAt: now,
      updatedAt: now,
    };
    const envelope: CredentialEnvelope = {
      version: 1,
      accountId: account.id,
      provider: "openai",
      authMethod: "cli-import",
      expiresAt: null,
      secrets: { accessToken: "tok-1" },
    };

    const format = recordFormat(account);
    const metadata = sharedCredentialMetadata(account, registry);
    const payload = encodeSharedCredential(account, envelope);
    expect(metadata.dataVersion).toBe("2");
    expect(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).dataVersion,
    ).toBe(2);

    const decodedV2 = decodeSharedCredential({
      description: { credentialId: account.id, ...format, metadata },
      payload,
    });
    expect(decodedV2.dataVersion).toBe(2);
    expect(decodedV2.credentials.dataVersion).toBe(2);

    // Mismatch: metadata says v1 (missing) while payload says v2.
    const { dataVersion: _omit, ...metadataWithoutVersion } = metadata;
    expect(() =>
      decodeSharedCredential({
        description: {
          credentialId: account.id,
          ...format,
          metadata: metadataWithoutVersion,
        },
        payload,
      }),
    ).toThrow("credential-data-version-mismatch");

    // Legacy v1 payload without dataVersion and metadata without dataVersion decodes as dataVersion 1.
    const parsedPayload = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    delete parsedPayload.dataVersion;
    const legacyPayload = Buffer.from(JSON.stringify(parsedPayload), "utf8").toString(
      "base64url",
    );
    const decodedV1 = decodeSharedCredential({
      description: {
        credentialId: account.id,
        ...format,
        metadata: metadataWithoutVersion,
      },
      payload: legacyPayload,
    });
    expect(decodedV1.dataVersion).toBe(1);
    expect(decodedV1.credentials.dataVersion).toBe(1);

    // Mismatch: metadata says v2 while payload has no dataVersion (v1).
    expect(() =>
      decodeSharedCredential({
        description: { credentialId: account.id, ...format, metadata },
        payload: legacyPayload,
      }),
    ).toThrow("credential-data-version-mismatch");
  });
});

describe("Batch B offering-indexed policies and google merge invariants", () => {
  it("indexes refresh lead vendor keys and subscriptionClaims by offeringId", () => {
    expect(resolveRefreshLeadVendorKey("antigravity")).toBe("antigravity");
    expect(resolveRefreshLeadVendorKey("codex")).toBe("codex");
    expect(resolveRefreshLeadVendorKey("claude-code")).toBe("claude");
    expect(resolveRefreshLeadVendorKey("grok-build")).toBe("grok-build");
    expect(resolveRefreshLeadVendorKey("kimi-code-cn")).toBe("kimi-coding");
    expect(resolveRefreshLeadVendorKey("kimi-code-global")).toBe("kimi-coding");

    // Antigravity keeps its 15-minute lead window despite providerId being "google".
    const base = new Date("2026-12-08T00:00:00.000Z");
    expect(
      isOutsideRefreshWindow(
        "antigravity",
        new Date(base.getTime() + 15 * 60_000).toISOString(),
        base,
      ),
    ).toBe(false);
    expect(
      isOutsideRefreshWindow(
        "antigravity",
        new Date(base.getTime() + 15 * 60_000 + 1).toISOString(),
        base,
      ),
    ).toBe(true);

    // All 11 subscription offerings have explicit claim whitelists.
    expect(Object.keys(subscriptionClaims).sort()).toEqual([
      "aliyun-token-plan-subscription",
      "antigravity",
      "bigmodel-coding-plan",
      "claude-code",
      "codex",
      "github-copilot",
      "grok-build",
      "kimi-code-cn",
      "kimi-code-global",
      "opencode-go",
      "zai-coding-plan",
    ]);
  });

  it("rejects subscription usage fetches for google's gemini-api-key offering", async () => {
    const storage = new MemoryStorage();
    const vault = new CredentialVault(storage, new RecordingCipher());
    const fetchMock = vi.fn<typeof fetch>();
    const registry = new ProviderRegistry(
      createProviderContributions(
        providerServices({
          storage,
          vault,
          http: { fetch: fetchMock },
          callbackServer: { start: async () => ({ port: 0 }) },
        }),
      ),
    );
    const googleUsage = registry.requireUsage("google");
    const geminiAccount: Account = {
      id: "gem-1",
      provider: "google",
      offeringId: "gemini-api-key",
      authMethod: "api-key",
      stableIdentity: "gem-1",
      displayName: "Gemini API",
      maskedIdentifier: "AI***76",
      enabled: true,
      credentialState: "available",
      publicMetadata: {},
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };
    const geminiEnvelope: CredentialEnvelope = {
      version: 1,
      accountId: "gem-1",
      provider: "google",
      authMethod: "api-key",
      expiresAt: null,
      secrets: { apiKey: "secret" },
    };
    await expect(googleUsage.fetchUsage(geminiAccount, geminiEnvelope)).rejects.toThrow(
      /Google 不支持该接入点的订阅用量：gemini-api-key/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
