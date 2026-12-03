/**
 * Kimi Coding OAuth — device-code flow.
 *
 * [astra] deviations from upstream src/lib/oauth/providers/kimi-coding.ts at commit
 * 3ee283bb944d6d62cc219f74317d5186942e1780:
 * - Host decoupling: upstream persisted the device id in OmniRoute's data directory
 *   (`resolveDataDir()` + fs). The stable device id is now resolved by the caller
 *   (host settings) and passed in; this leaf never touches the filesystem.
 * - Transport injection: every request takes `fetchImpl`; endpoints (`config`) are a
 *   parameter so mainland-cn and global subscriptions can use their own auth hosts.
 * - Client identity: the `kimi_code_cli` platform / version claims and the CLI
 *   User-Agent are sent only when the caller opted into `KIMI_CODE_CLI_IDENTITY`.
 *   Otherwise requests carry a truthful User-Agent plus the factual device fields.
 * - The provider object became exported functions; form fields, grant types, error
 *   handling and the persisted device identity semantics are unchanged.
 */
import { randomUUID } from "node:crypto";
import { hostname, release } from "node:os";
import {
  buildKimiCodeIdentityHeaders,
  getKimiCodeCliUserAgent,
  normalizeKimiDeviceId,
  sanitizeKimiHeaderValue,
} from "@omniroute/open-sse/config/providers/registry/kimi/coding/runtime.ts";
import { getKimiDeviceModel } from "@omniroute/open-sse/utils/kimiDevice.ts";
import { parseKimiJwt } from "@omniroute/open-sse/utils/kimiJwt.ts";

/** [astra] `clientIdentity` value that opts into the official CLI fingerprint. */
export const KIMI_CODE_CLI_IDENTITY = "kimi-code-cli";

export interface KimiCodingEndpoints {
  deviceCodeUrl: string;
  tokenUrl: string;
  clientId: string;
}

/**
 * The device identity a grant was issued against. Kimi rotates the refresh token on
 * every refresh, so the persisted identity must be reused verbatim by later refreshes
 * (see tokenRefresh/providers/kimi.ts).
 */
export interface KimiCodeDeviceIdentity {
  deviceId: string;
  deviceName: string;
  deviceModel: string;
  osVersion: string;
}

/** [astra] How the caller presents itself: compatibility fingerprint or truthful UA. */
export interface KimiClientPresentation {
  clientIdentity?: string;
  userAgent?: string;
}

export function newKimiDeviceId(): string {
  return randomUUID();
}

/** [astra] replaces upstream getKimiDeviceId()/getKimiDeviceModel() host reads. */
export function resolveKimiCodeDeviceIdentity(deviceId: string): KimiCodeDeviceIdentity {
  return {
    deviceId: normalizeKimiDeviceId(deviceId),
    deviceName: sanitizeKimiHeaderValue(hostname()),
    deviceModel: sanitizeKimiHeaderValue(getKimiDeviceModel()),
    osVersion: sanitizeKimiHeaderValue(release()),
  };
}

/**
 * [astra] Custom headers required by Kimi OAuth. Compatibility mode reproduces the
 * official CLI fingerprint; the default keeps only the factual device fields and a
 * truthful User-Agent (when the caller supplies one).
 */
export function buildKimiOAuthHeaders(
  identity: KimiCodeDeviceIdentity,
  presentation: KimiClientPresentation = {},
): Record<string, string> {
  const cliFingerprint = presentation.clientIdentity === KIMI_CODE_CLI_IDENTITY;
  const { "X-Msh-Platform": _platform, "X-Msh-Version": _version, ...deviceFields } =
    buildKimiCodeIdentityHeaders(identity);
  const userAgent = cliFingerprint
    ? getKimiCodeCliUserAgent()
    : presentation.userAgent?.trim();
  return {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
    ...(cliFingerprint ? buildKimiCodeIdentityHeaders(identity) : deviceFields),
    ...(userAgent ? { "User-Agent": userAgent } : {}),
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** [astra] The verification URL is opened by the host and shown to the user. */
function validateVerificationUri(value: string): void {
  if ([...value].some((character) => (character.codePointAt(0) ?? 0) <= 0x1f)) {
    throw new Error("Kimi returned an invalid verification URL");
  }
  const url = new URL(value);
  const localHttp =
    url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !localHttp) {
    throw new Error("Kimi returned an unsupported verification URL");
  }
}

export interface KimiDeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export async function requestKimiDeviceCode(
  config: KimiCodingEndpoints,
  identity: KimiCodeDeviceIdentity,
  fetchImpl: typeof fetch = fetch,
  presentation: KimiClientPresentation = {},
): Promise<KimiDeviceAuthorization> {
  const response = await fetchImpl(config.deviceCodeUrl, {
    method: "POST",
    headers: buildKimiOAuthHeaders(identity, presentation),
    body: new URLSearchParams({
      client_id: config.clientId,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Device code request failed: ${error}`);
  }

  const data = record(await response.json());
  const deviceCode = stringValue(data.device_code);
  const userCode = stringValue(data.user_code);
  const verificationUriComplete = stringValue(data.verification_uri_complete);
  if (!deviceCode) throw new Error("Device authorization response missing device_code");
  if (!userCode) throw new Error("Device authorization response missing user_code");
  if (!verificationUriComplete) {
    throw new Error("Device authorization response missing verification_uri_complete");
  }
  const verificationUri = stringValue(data.verification_uri) ?? verificationUriComplete;
  validateVerificationUri(verificationUri);
  validateVerificationUri(verificationUriComplete);
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete,
    expiresIn:
      typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 1800,
    interval:
      typeof data.interval === "number" && data.interval > 0 ? Math.floor(data.interval) : 5,
  };
}

export async function pollKimiDeviceToken(
  config: KimiCodingEndpoints,
  deviceCode: string,
  identity: KimiCodeDeviceIdentity,
  fetchImpl: typeof fetch = fetch,
  presentation: KimiClientPresentation = {},
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const response = await fetchImpl(config.tokenUrl, {
    method: "POST",
    headers: buildKimiOAuthHeaders(identity, presentation),
    body: new URLSearchParams({
      client_id: config.clientId,
      device_code: deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  });

  // Read the body once: after a failed response.json() the stream is already
  // consumed, so a fallback response.text() would throw "Body is unusable"
  // and reject pollToken instead of surfacing the upstream error page.
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: "invalid_response", error_description: text };
  }

  return {
    ok: response.ok,
    data: record(data),
  };
}

export interface KimiMappedTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  tokenType: string | null;
  scope: string | null;
  /** Persist the device identity at login so refreshes use the SAME deviceId the grant was issued against. */
  identity: KimiCodeDeviceIdentity;
}

const DEFAULT_TOKEN_LIFETIME_SEC = 1800;

/** [astra] `expires_in` is not guaranteed on this endpoint; the access token is a JWT carrying `exp`. */
function resolveExpiresIn(accessToken: string, reported: unknown): number {
  if (typeof reported === "number" && Number.isFinite(reported) && reported > 0) {
    return reported;
  }
  const payload = parseKimiJwt(accessToken);
  if (typeof payload?.exp === "number" && Number.isFinite(payload.exp)) {
    return Math.max(1, payload.exp - Math.floor(Date.now() / 1000));
  }
  return DEFAULT_TOKEN_LIFETIME_SEC;
}

export function mapKimiCodingTokens(
  tokens: Record<string, unknown>,
  identity: KimiCodeDeviceIdentity,
): KimiMappedTokens {
  const accessToken = stringValue(tokens.access_token);
  if (!accessToken) throw new Error("Kimi token response is missing access_token");
  return {
    accessToken,
    refreshToken: stringValue(tokens.refresh_token) ?? null,
    expiresIn: resolveExpiresIn(accessToken, tokens.expires_in),
    tokenType: stringValue(tokens.token_type) ?? null,
    scope: stringValue(tokens.scope) ?? null,
    identity,
  };
}
