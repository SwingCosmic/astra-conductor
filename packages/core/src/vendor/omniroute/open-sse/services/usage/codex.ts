/**
 * usage/codex.ts — Codex (OpenAI / ChatGPT backend) usage fetcher.
 *
 * Extracted from services/usage.ts (god-file decomposition): the Codex family — the ChatGPT
 * backend usage-API config and the getCodexUsage fetcher that reads the persisted workspace
 * binding and shapes quotas via buildCodexUsageQuotas. Depends only on the scalar leaf +
 * codexUsageQuotas — no host coupling — so it lives as a co-located provider leaf. usage.ts
 * imports getCodexUsage (dispatcher). Behavior-preserving move.
 */

import { buildCodexUsageQuotas } from "../codexUsageQuotas.ts";
import { getCodexBackendIdentityHeaders } from "../../config/codexClient.ts";
import { getFieldValue, toRecord } from "./scalars.ts";

// Codex (OpenAI) API config
const CODEX_CONFIG = {
  usageUrl: "https://chatgpt.com/backend-api/wham/usage",
};

/**
 * Codex (OpenAI) Usage - Fetch from ChatGPT backend API
 * IMPORTANT: Uses persisted workspaceId from OAuth to ensure correct workspace binding.
 * No fallback to other workspaces - strict binding to user's selected workspace.
 */
export async function getCodexUsage(
  accessToken?: string,
  providerSpecificData: Record<string, unknown> = {},
  fetchImpl: typeof fetch = fetch,
) {
  try {
    // Use persisted workspace ID from OAuth - NO FALLBACK
    const accountId =
      typeof providerSpecificData.workspaceId === "string"
        ? providerSpecificData.workspaceId
        : null;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      // Same UA/version identity chain as Codex inference (sub2api v0.1.178
      // unified-outbound-identity): usage probes must not show up upstream as
      // an anonymous half-identity next to the converged inference traffic.
      ...getCodexBackendIdentityHeaders(),
    };
    if (accountId) {
      headers["chatgpt-account-id"] = accountId;
    }

    const response = await fetchImpl(CODEX_CONFIG.usageUrl, {
      method: "GET",
      headers,
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          message: `Codex token expired or access denied. Please re-authenticate the connection.`,
        };
      }
      throw new Error(`Codex API error: ${response.status}`);
    }

    const data = await response.json();

    const { rateLimit, quotas, bankedResetCredits, rateLimitReachedType } =
      buildCodexUsageQuotas(data);

    return {
      plan: String(getFieldValue(data, "plan_type", "planType") || "unknown"),
      limitReached: Boolean(getFieldValue(rateLimit, "limit_reached", "limitReached")),
      quotas,
      // [astra] OmniRoute 907ca1c61a, parseCodexPaidCredits. Keep separate from reset counts.
      paidCredits: parsePaidCredits(toRecord(data).credits),
      // Banked reset credits (display-only, eligibility-gated — issue #5199).
      // Absent for most accounts; never throws when the upstream omits it.
      ...(bankedResetCredits !== undefined ? { bankedResetCredits } : {}),
      ...(rateLimitReachedType !== undefined ? { rateLimitReachedType } : {}),
    };
  } catch (error) {
    return { message: `Failed to fetch Codex usage: ${(error as Error).message}` };
  }
}

export type CodexPaidCredits = NonNullable<ReturnType<typeof parsePaidCredits>>;

function parsePaidCredits(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const hasCredits = fields.has_credits ?? fields.hasCredits;
  const raw = fields.balance;
  const amount = typeof raw === "string" && /^\d+(?:\.\d+)?$/u.test(raw.trim())
    ? Number(raw) : raw;
  return {
    balance: typeof amount === "number" && Number.isFinite(amount) && amount >= 0 ? amount : null,
    hasCredits: typeof hasCredits === "boolean" ? hasCredits : null,
    unlimited: fields.unlimited === true,
    limitReached: (fields.overage_limit_reached ?? fields.overageLimitReached) === true,
  };
}
