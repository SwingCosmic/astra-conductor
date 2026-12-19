import { getRefreshLeadMs } from "@omniroute/open-sse/services/tokenRefresh.ts";
import type { Account, CredentialEnvelope, PublicMetadata } from "../models.js";
import type { ClockPort } from "../ports.js";

type CredentialReusePolicy =
  | { readonly mode: "account-expiry-window"; readonly vendorKey: string }
  | { readonly mode: "provider-expiry-window"; readonly vendorKey: string }
  | { readonly mode: "copilot-oauth" };

// Only offerings with a refresh preflight opt in. Fixed windows ignore account overrides.
const policies = {
  codex: { mode: "account-expiry-window", vendorKey: "codex" },
  "claude-code": { mode: "account-expiry-window", vendorKey: "claude" },
  antigravity: { mode: "provider-expiry-window", vendorKey: "antigravity" },
  "grok-build": { mode: "provider-expiry-window", vendorKey: "grok-build" },
  // Kimi 每次刷新都旋转令牌；提前量显式映射至 vendored tokenRefresh 的 "kimi-coding"（5 分钟）。
  "kimi-code-cn": { mode: "provider-expiry-window", vendorKey: "kimi-coding" },
  "kimi-code-global": { mode: "provider-expiry-window", vendorKey: "kimi-coding" },
  "github-copilot": { mode: "copilot-oauth" },
} satisfies Record<string, CredentialReusePolicy>;

export type RefreshableOfferingId = keyof typeof policies;

export function resolveRefreshLeadVendorKey(offeringId: string): string {
  const policy = Object.hasOwn(policies, offeringId)
    ? policies[offeringId as RefreshableOfferingId]
    : undefined;
  return policy && "vendorKey" in policy ? policy.vendorKey : offeringId;
}

export function isOutsideRefreshWindow(
  offeringId: string,
  expiresAt: string | null,
  now: Date,
  metadata?: PublicMetadata,
): boolean {
  if (!expiresAt) return false;
  const expiry = Date.parse(expiresAt);
  const vendorKey = resolveRefreshLeadVendorKey(offeringId);
  return (
    Number.isFinite(expiry) &&
    expiry - now.getTime() > getRefreshLeadMs(vendorKey, metadata)
  );
}

export function createCredentialReuseCheck(
  offeringId: RefreshableOfferingId,
  clock: ClockPort,
): (account: Account, envelope: CredentialEnvelope) => boolean {
  const policy = policies[offeringId];
  if (policy.mode === "copilot-oauth") {
    return (_account, envelope) =>
      envelope.expiresAt === null && envelope.secrets.copilotToken === undefined;
  }
  return (account, envelope) =>
    isOutsideRefreshWindow(
      offeringId,
      envelope.expiresAt,
      clock.now(),
      policy.mode === "account-expiry-window" ? account.publicMetadata : undefined,
    );
}
