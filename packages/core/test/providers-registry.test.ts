import { providerServices } from "./service-helpers.js";
import { describe, expect, it } from "vitest";
import {
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  createProviderContributions,
  providerCatalog,
  type Account,
  type CredentialEnvelope,
  type CredentialCipherPort,
  type ProviderContribution,
} from "../src/internal.js";

class FakeCipher implements CredentialCipherPort {
  async isAvailable(): Promise<boolean> {
    return true;
  }

  async encrypt(plaintext: string): Promise<Uint8Array> {
    return Buffer.from(plaintext);
  }

  async decrypt(
    ciphertext: Uint8Array,
  ): Promise<{ plaintext: string; shouldReEncrypt: boolean }> {
    return { plaintext: Buffer.from(ciphertext).toString(), shouldReEncrypt: false };
  }
}

function fullRegistry(): ProviderRegistry {
  const storage = new MemoryStorage();
  const vault = new CredentialVault(storage, new FakeCipher());
  return new ProviderRegistry(
    createProviderContributions(
      providerServices({
        http: { fetch },
        clock: { now: () => new Date(0) },
        callbackServer: { start: async () => ({ port: 0 }) },
        storage,
        vault,
      }),
    ),
  );
}

function openAiDescriptor(): ProviderContribution["descriptor"] {
  const descriptor = providerCatalog.find(item => item.provider === "openai");
  if (!descriptor) throw new Error("missing openai descriptor");
  return { ...descriptor, capabilities: ["account", "usage"] };
}

const openAiFacets = {
  account: {
    providerId: "openai" as const,
    supportedMethods: ["browser-oauth", "device-code", "cli-import"] as const,
    startAuth: async () => {
      throw new Error("not used");
    },
  },
  usage: {
    providerId: "openai" as const,
    fetchUsage: async () => {
      throw new Error("not used");
    },
  },
};

describe("provider registry", () => {
  it("rejects a facet bound to another contribution", () => {
    expect(
      () =>
        new ProviderRegistry([
          {
            descriptor: { ...openAiDescriptor() },
            account: { ...openAiFacets.account, providerId: "zai" },
            usage: openAiFacets.usage,
          },
        ]),
    ).toThrow(/Account facet of zai is bound to contribution openai/);
  });

  it("rejects duplicate contributions for one provider", () => {
    const contribution: ProviderContribution = {
      descriptor: openAiDescriptor(),
      ...openAiFacets,
    };
    expect(() => new ProviderRegistry([contribution, contribution])).toThrow(
      /duplicate provider: openai/,
    );
  });

  it("rejects a declared capability without its facet", () => {
    expect(
      () =>
        new ProviderRegistry([
          { descriptor: openAiDescriptor(), account: openAiFacets.account },
        ]),
    ).toThrow(/declares usage capability without a facet/);
  });

  it("rejects a facet that is not declared as a capability", () => {
    expect(
      () =>
        new ProviderRegistry([
          {
            descriptor: { ...openAiDescriptor(), capabilities: ["account"] },
            ...openAiFacets,
          },
        ]),
    ).toThrow(/provides a usage facet without declaring it/);
  });

  it("rejects a declared inference capability without model policies", () => {
    expect(
      () =>
        new ProviderRegistry([
          {
            descriptor: {
              ...openAiDescriptor(),
              capabilities: ["account", "usage", "inference"],
            },
            ...openAiFacets,
          },
        ]),
    ).toThrow(/without a model policy for offering/);
  });

  it("rejects unknown capability names", () => {
    expect(
      () =>
        new ProviderRegistry([
          {
            descriptor: {
              ...openAiDescriptor(),
              capabilities: ["account", "usage", "quantum" as never],
            },
            ...openAiFacets,
          },
        ]),
    ).toThrow(/unknown capability: quantum/);
  });

  it("rejects duplicate offerings across contributions", () => {
    const xaiDescriptor = providerCatalog.find(item => item.provider === "xai");
    if (!xaiDescriptor) throw new Error("missing xai descriptor");
    const xaiContribution: ProviderContribution = {
      descriptor: {
        ...xaiDescriptor,
        offerings: [{ ...xaiDescriptor.offerings[0]!, id: "codex", provider: "xai" }],
      },
      account: {
        providerId: "xai",
        supportedMethods: ["device-code", "browser-oauth", "cli-import"],
        startAuth: async () => {
          throw new Error("not used");
        },
      },
      usage: {
        providerId: "xai",
        fetchUsage: async () => {
          throw new Error("not used");
        },
      },
    };
    expect(
      () => new ProviderRegistry([openAiDescriptorContribution(), xaiContribution]),
    ).toThrow(/duplicate offering: codex/);
  });

  it("fails lookup with explicit errors instead of falling back", () => {
    const registry = new ProviderRegistry([openAiDescriptorContribution()]);
    expect(registry.findOffering("bigmodel-coding-plan")).toBeNull();
    expect(registry.getDescriptor("zai")).toBeNull();
    expect(registry.getAccount("zai")).toBeNull();
    expect(registry.getUsage("zai")).toBeNull();
    expect(() => registry.requireDescriptor("zai")).toThrow(/供应商未注册：zai/);
    expect(() => registry.requireUsage("zai")).toThrow(/供应商用量能力不可用：zai/);
  });

  it("resolves both Z.ai offerings to the same facets and never cross providers", () => {
    const registry = fullRegistry();
    const bigmodel = registry.findOffering("bigmodel-coding-plan");
    const zai = registry.findOffering("zai-coding-plan");
    expect(bigmodel?.provider).toBe("zai");
    expect(zai?.provider).toBe("zai");
    expect(registry.getUsage(bigmodel!.provider)).toBe(registry.getUsage(zai!.provider));

    const openAiUsage = registry.requireUsage("openai");
    expect(openAiUsage).not.toBe(registry.getUsage("zai"));
    expect(openAiUsage.providerId).toBe("openai");
  });

  it("derives redeemResetCard and refreshCredentials from the provider facts", () => {
    const registry = fullRegistry();
    expect(typeof registry.requireUsage("openai").redeemResetCard).toBe("function");
    expect(typeof registry.requireUsage("zai").redeemResetCard).toBe("function");
    expect(typeof registry.requireUsage("xai").redeemResetCard).toBe("function");
    expect(typeof registry.requireAccount("openai").refreshCredentials).toBe("function");
    expect(registry.requireAccount("zai").refreshCredentials).toBeUndefined();
    expect(registry.requireAccount("opencode").refreshCredentials).toBeUndefined();
  });

  it.each([
    { provider: "openai", offeringId: "codex", minutes: 5, allowsOverride: true },
    {
      provider: "anthropic",
      offeringId: "claude-code",
      minutes: 5,
      allowsOverride: true,
    },
    { provider: "google", offeringId: "antigravity", minutes: 15, allowsOverride: false },
    { provider: "xai", offeringId: "grok-build", minutes: 5, allowsOverride: false },
    {
      provider: "moonshot",
      offeringId: "kimi-code-cn",
      minutes: 5,
      allowsOverride: false,
    },
    {
      provider: "moonshot",
      offeringId: "kimi-code-global",
      minutes: 5,
      allowsOverride: false,
    },
  ])(
    "applies the registered expiry policy for $provider/$offeringId",
    ({ provider, offeringId, minutes, allowsOverride }) => {
      const check = fullRegistry().requireAccount(provider).canUseCurrentCredentials!;
      const account: Account = {
        id: "account",
        provider,
        offeringId,
        authMethod: "browser-oauth",
        stableIdentity: "test",
        displayName: "test",
        maskedIdentifier: "***",
        enabled: true,
        credentialState: "available",
        publicMetadata: {},
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
      };
      const boundary = minutes * 60_000;
      const envelope: CredentialEnvelope = {
        version: 1,
        accountId: account.id,
        provider,
        authMethod: account.authMethod,
        expiresAt: new Date(boundary).toISOString(),
        secrets: { accessToken: "fictional" },
      };
      expect(check(account, envelope)).toBe(false);
      expect(
        check(account, { ...envelope, expiresAt: new Date(boundary + 1).toISOString() }),
      ).toBe(true);
      if (provider !== "moonshot") {
        expect(check(account, { ...envelope, expiresAt: null })).toBe(false);
      }
      expect(
        check({ ...account, publicMetadata: { refreshLeadMs: 60_000 } }, envelope),
      ).toBe(allowsOverride);
    },
  );

  it("aggregates exactly the catalog providers", () => {
    const registry = fullRegistry();
    expect(registry.getDescriptor("openrouter")?.offerings[0]).toMatchObject({
      id: "openrouter-api-key",
      iconKey: "openrouter",
      supportsSubscriptionUsage: false,
      authMethods: [{ method: "api-key" }],
      routeConfig: {
        mode: "fixed",
        allowedProtocols: ["openai-chat", "openai-responses"],
      },
    });
    expect(registry.descriptors.map(descriptor => descriptor.provider)).toEqual(
      providerCatalog.map(descriptor => descriptor.provider),
    );
  });
});

function openAiDescriptorContribution(): ProviderContribution {
  return { descriptor: openAiDescriptor(), ...openAiFacets };
}
