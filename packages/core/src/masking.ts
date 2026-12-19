import type { PublicMetadata } from "@astra-conductor/contract/common";
import type { Account } from "./models.js";

const PREFIX_SEGMENT = /^[A-Za-z0-9]{1,4}[-_]/;
const LEGACY_API_KEY_PLACEHOLDER = "API Key ••••";

/**
 * Unified API key masking:
 * - Preserves leading prefix segments of 1..4 alphanumerics followed by `-` or `_`
 *   (e.g. `sk-`, `oc_sk_`, `sk-or-v1-`, `sk-proj-`).
 * - Masks the remaining body to keep only the first 2 and last 2 characters (`ab***yz`).
 * - Never exposes the entire body when body length is <= 4.
 */
export function maskApiKey(rawKey: string): string {
  const apiKey = rawKey.trim();
  if (!apiKey) return "***";
  let index = 0;
  while (index < apiKey.length) {
    const match = PREFIX_SEGMENT.exec(apiKey.slice(index));
    if (!match) break;
    const nextIndex = index + match[0].length;
    if (nextIndex >= apiKey.length) break;
    index = nextIndex;
  }
  const prefix = apiKey.slice(0, index);
  const body = apiKey.slice(index);
  if (body.length <= 4) {
    return prefix ? `${prefix}***` : "***";
  }
  return `${prefix}${body.slice(0, 2)}***${body.slice(-2)}`;
}

export interface AccountDisplayParts {
  primary: string;
  secondary?: string;
  hasCustomName: boolean;
}

/**
 * Unified display projection for both subscription and API key accounts:
 * always present `name + maskedIdentifier`, falling back to `maskedIdentifier`
 * alone when no user-defined name is set.
 */
export function resolveAccountDisplay(
  account: Pick<Account, "displayName" | "maskedIdentifier" | "publicMetadata">,
  isConnection: boolean,
): AccountDisplayParts {
  const masked = account.maskedIdentifier.trim();
  const display = account.displayName.trim();
  const hasName = isConnection
    ? Boolean(display) && display !== masked && display !== LEGACY_API_KEY_PLACEHOLDER
    : account.publicMetadata?.customDisplayName === true &&
      Boolean(display) &&
      display !== masked;
  if (hasName) {
    return {
      primary: display,
      ...(masked ? { secondary: masked } : {}),
      hasCustomName: true,
    };
  }
  return {
    primary: masked || display,
    hasCustomName: false,
  };
}

/** Preserves an explicitly customized local display name across re-auth, refresh, or broker sync. */
export function preserveCustomDisplayName(
  existing: Pick<Account, "displayName" | "publicMetadata"> | null | undefined,
  incomingDisplayName: string,
  incomingMetadata: PublicMetadata,
): { displayName: string; publicMetadata: PublicMetadata } {
  if (
    existing?.publicMetadata?.customDisplayName === true &&
    existing.displayName.trim()
  ) {
    return {
      displayName: existing.displayName,
      publicMetadata: { ...incomingMetadata, customDisplayName: true },
    };
  }
  return {
    displayName: incomingDisplayName,
    publicMetadata: incomingMetadata,
  };
}
