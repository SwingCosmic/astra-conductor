import { describe, expect, it, vi } from "vitest";
import {
  GrokBuildAdapter,
  CredentialVault,
  MemoryStorage,
  ProviderRegistry,
  RefreshCoordinator,
  toPublicUsage,
  type Account,
  type CredentialEnvelope,
} from "../src/internal.js";
import { createXAiProvider } from "../src/providers/xai/bundle.js";
import { httpServices, providerServices } from "./service-helpers.js";

const account: Account = {
  id: "grok-a",
  provider: "xai",
  offeringId: "grok-build",
  authMethod: "browser-oauth",
  stableIdentity: "user:a",
  displayName: "Grok",
  maskedIdentifier: "a***",
  enabled: true,
  credentialState: "available",
  publicMetadata: { userId: "a" },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const envelope: CredentialEnvelope = {
  version: 1,
  accountId: account.id,
  provider: account.provider,
  authMethod: account.authMethod,
  expiresAt: null,
  secrets: { accessToken: "private-access" },
};
const first = "private-first",
  second = "private-second";
const rpc = "https://grok.com/prod_mc_billing.ConsumerUiSvc/";

function frame(payload: Buffer, flag = 0) {
  const header = Buffer.alloc(5);
  header[0] = flag;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function inventory(...ids: string[]) {
  const cards = ids.map(id => {
    // field 10 id and optional field 30 Timestamp (Unix second 4,000,000,000).
    const expiry =
      id === first
        ? [242, 1, 6, 8, 128, 208, 172, 243, 14]
        : id === "expired"
          ? [242, 1, 2, 8, 1]
          : [];
    const entry = Buffer.from([82, id.length, ...Buffer.from(id), ...expiry]);
    return Buffer.from([82, entry.length, ...entry]);
  });
  return new Response(new Uint8Array(frame(Buffer.concat(cards))));
}

function grpc(status: number, message = "") {
  const trailer = Buffer.from(
    "grpc-status: " +
      status +
      "\r\ngrpc-message: " +
      encodeURIComponent(message) +
      "\r\n",
  );
  return new Response(new Uint8Array(frame(trailer, 128)));
}

function setup(result: () => Response = () => grpc(0)) {
  let list = () => inventory(second, "expired", first, first);
  const calls: RequestInit[] = [];
  const fetchImpl = vi.fn(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (url === rpc + "GetRemainingResets") return list();
      if (url === rpc + "RedeemReset") {
        calls.push(init!);
        return result();
      }
      if (url.includes("/billing?format=credits"))
        return Response.json({
          config: { creditUsagePercent: 25, prepaidBalance: { val: 500 } },
        });
      if (url.endsWith("/user?include=subscription"))
        return Response.json({ userId: "a", subscriptionTier: "SuperGrok Pro" });
      return new Response(null, { status: 404 });
    },
  );
  const adapter = new GrokBuildAdapter(httpServices(fetchImpl));
  async function current(owner = account) {
    const snapshot = await adapter.fetchUsage(owner, {
      ...envelope,
      accountId: owner.id,
    });
    const credits = toPublicUsage(snapshot, owner.offeringId, true).resetCredits;
    if (credits?.kind !== "itemized") throw new Error("missing reset items");
    return { credits, snapshot };
  }
  return {
    calls,
    fetchImpl,
    adapter,
    current,
    setList: (next: () => Response) => {
      list = next;
    },
  };
}

describe("Grok reset redemption", () => {
  it("does not rotate and retry an unauthorized write through the registered provider", async () => {
    const { calls, current, fetchImpl } = setup(
      () => new Response(null, { status: 401 }),
    );
    const { snapshot, credits } = await current();
    const storage = new MemoryStorage();
    storage.accounts.save(account);
    storage.snapshots.save(snapshot);
    const vault = new CredentialVault(storage, {
      isAvailable: async () => true,
      encrypt: async text => Buffer.from(text),
      decrypt: async bytes => ({
        plaintext: Buffer.from(bytes).toString(),
        shouldReEncrypt: false,
      }),
    });
    await vault.save(account, { ...envelope, expiresAt: "2099-01-01T00:00:00Z" });
    const services = providerServices({
      storage,
      vault,
      http: { fetch: fetchImpl },
      callbackServer: { start: async () => ({ port: 0 }) },
    });
    const registry = new ProviderRegistry([createXAiProvider(services)]);
    const coordinator = new RefreshCoordinator(storage, vault, registry);
    fetchImpl.mockClear();
    await expect(
      coordinator.redeemResetCredit(
        account.id,
        { kind: "item", itemId: credits.items[0]!.id },
        () => true,
      ),
    ).rejects.toMatchObject({ code: "authentication" });
    expect(calls).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("sorts, deduplicates and rechecks the chosen account-bound selection before one field-10 write", async () => {
    const { calls, fetchImpl, adapter, current, setList } = setup();
    const { credits, snapshot } = await current();
    expect(credits.canRedeem).toBe(true);
    expect(credits.items.map(item => item.expiresAt)).toEqual([
      new Date(4000000000000).toISOString(),
      null,
    ]);
    expect(JSON.stringify({ snapshot, credits })).not.toContain("private-");
    const itemId = credits.items[1]!.id;
    expect((await current({ ...account, id: "other" })).credits.items[1]!.id).not.toBe(
      itemId,
    );
    setList(() => inventory(first, second));
    fetchImpl.mockClear();
    await adapter.redeemResetCard(account, envelope, { kind: "item", itemId });
    expect(fetchImpl.mock.calls.map(([input]) => input)).toEqual([
      rpc + "GetRemainingResets",
      rpc + "RedeemReset",
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer private-access",
        "Content-Type": "application/grpc-web+proto",
        "X-Grpc-Web": "1",
      },
    });
    expect(calls[0]!.body).toEqual(
      new Uint8Array(frame(Buffer.from([82, second.length, ...Buffer.from(second)]))),
    );
  });
  it("does not fall back to another card on invalid, missing or unreadable selections", async () => {
    const { adapter, calls, current, setList } = setup();
    const itemId = (await current()).credits.items[1]!.id;
    for (const request of [
      { kind: "aggregate" },
      { kind: "item", itemId: "bad" },
    ] as const)
      await expect(
        adapter.redeemResetCard(account, envelope, request),
      ).rejects.toMatchObject({ code: "validation" });
    const request = { kind: "item", itemId } as const;
    await expect(
      adapter.redeemResetCard(account, { ...envelope, accountId: "other" }, request),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      adapter.redeemResetCard(account, { ...envelope, secrets: {} }, request),
    ).rejects.toMatchObject({ code: "authentication" });
    setList(() => inventory(first));
    await expect(
      adapter.redeemResetCard(account, envelope, request),
    ).rejects.toMatchObject({ outcome: "unavailable" });
    setList(() => new Response(null, { status: 503 }));
    await expect(
      adapter.redeemResetCard(account, envelope, request),
    ).rejects.toMatchObject({ code: "upstream" });
    expect(calls).toHaveLength(0);
  });
  it("accepts a successful status in response headers", async () => {
    const { adapter, current } = setup(
      () => new Response(null, { headers: { "grpc-status": "0" } }),
    );
    const itemId = (await current()).credits.items[0]!.id;
    await expect(
      adapter.redeemResetCard(account, envelope, { kind: "item", itemId }),
    ).resolves.toBeUndefined();
  });
  it.each([
    [() => grpc(9, "already redeemed " + first), "已使用"],
    [() => grpc(9, "does not exist " + first), "已失效"],
    [() => grpc(3, "Invalid token_id " + first), "已失效"],
    [() => grpc(13, first), "无法确认"],
    [() => new Response(null, { status: 401 }), "授权"],
    [() => new Response(null, { status: 429 }), "频繁"],
    [() => new Response(null, { status: 502 }), "无法确认"],
    [() => new Response(null), "无法确认"],
    [
      () => {
        throw new Error(first);
      },
      "无法确认",
    ],
  ] as const)(
    "never retries or exposes upstream details on a failed write (%#)",
    async (response, reason) => {
      const { adapter, calls, current } = setup(response);
      const itemId = (await current()).credits.items[0]!.id;
      const error = await adapter
        .redeemResetCard(account, envelope, { kind: "item", itemId })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({
        retryable: false,
        message: expect.stringContaining(reason),
      });
      expect(String(error)).not.toContain(first);
      expect(calls).toHaveLength(1);
    },
  );
});
