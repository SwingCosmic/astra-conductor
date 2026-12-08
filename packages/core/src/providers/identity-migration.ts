import { AppError } from "../errors.js";

export const CURRENT_BUSINESS_DATA_VERSION = 2;
export const CURRENT_CREDENTIAL_DATA_VERSION = 2;

export const LEGACY_PROVIDER_ID_MAP: Readonly<Record<string, string>> = Object.freeze({
  codex: "openai",
  claude: "anthropic",
  antigravity: "google",
  gemini: "google",
  glm: "zai",
  "grok-build": "xai",
  kimi: "moonshot",
  "github-copilot": "github",
  "opencode-go": "opencode",
});

export const LEGACY_OFFERING_ID_MAP: Readonly<Record<string, string>> = Object.freeze({
  claude: "claude-code",
});

const POSITIVE_INTEGER_STRING = /^[1-9]\d*$/;

export function canonicalizeProviderId(providerId: string): string {
  return Object.hasOwn(LEGACY_PROVIDER_ID_MAP, providerId)
    ? LEGACY_PROVIDER_ID_MAP[providerId]!
    : providerId;
}

export function canonicalizeOfferingId(offeringId: string): string {
  return Object.hasOwn(LEGACY_OFFERING_ID_MAP, offeringId)
    ? LEGACY_OFFERING_ID_MAP[offeringId]!
    : offeringId;
}

/**
 * Parses a credential dataVersion from metadata strings, JSON payload integers, or legacy missing fields.
 * Missing values default to version 1.
 */
export function parseCredentialDataVersion(value: unknown): number {
  if (value === undefined) return 1;
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value >= 1) return value;
    throw new AppError("validation", `Invalid credential dataVersion: ${String(value)}`);
  }
  if (typeof value === "string") {
    if (POSITIVE_INTEGER_STRING.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
    }
    throw new AppError("validation", `Invalid credential dataVersion: ${value}`);
  }
  throw new AppError("validation", "Invalid credential dataVersion");
}
