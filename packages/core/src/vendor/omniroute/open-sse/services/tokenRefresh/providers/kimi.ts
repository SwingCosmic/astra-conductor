/**
 * Specialized refresh for Kimi Coding OAuth tokens.
 * Uses custom X-Msh-* headers required by Kimi OAuth API.
 *
 * Uses a stable device_id from the persisted device identity (stored at login) to
 * avoid anti-bot detection from ephemeral IDs. If absent, derives a deterministic ID
 * from the refresh token hash so it is at least stable across refreshes for the same
 * session.
 *
 * [astra] deviations from upstream open-sse/services/tokenRefresh/providers/kimiCoding.ts
 * at commit 3ee283bb944d6d62cc219f74317d5186942e1780:
 * - Transport injection (`fetchImpl`); the OmniRoute proxy context is removed.
 * - Endpoints and client id are parameters instead of the OmniRoute `PROVIDERS` table.
 * - Logger parameter removed (the adapter owns logging); `@ts-nocheck` dropped with
 *   explicit narrowings.
 * - Client identity follows the persisted `clientIdentity`: the official CLI
 *   fingerprint only in compatibility mode, otherwise the factual device fields.
 * - A missing `expires_in` falls back to a 30-minute lifetime (upstream forwarded
 *   `undefined`); tokenType / scope are no longer returned (the caller does not use them).
 */
import { pbkdf2Sync } from "node:crypto";
import { hostname, release } from "node:os";
import { normalizeKimiDeviceId } from "@omniroute/open-sse/config/providers/registry/kimi/coding/runtime.ts";
import { getKimiDeviceModel } from "@omniroute/open-sse/utils/kimiDevice.ts";
import {
  buildKimiOAuthHeaders,
  type KimiClientPresentation,
  type KimiCodeDeviceIdentity,
  type KimiCodingEndpoints,
} from "@omniroute/src/lib/oauth/providers/kimi-coding.ts";

export interface KimiRefreshResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

const DEFAULT_TOKEN_LIFETIME_SEC = 1800;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function refreshKimiCodingToken(
  refreshToken: string,
  persisted: Partial<KimiCodeDeviceIdentity>,
  config: KimiCodingEndpoints,
  fetchImpl: typeof fetch = fetch,
  presentation: KimiClientPresentation = {},
): Promise<KimiRefreshResult | { error: "unrecoverable_refresh_error"; code: string } | null> {
  // Prefer stable device_id persisted at login time; fall back to a
  // deterministic hash of the refresh token so it is at least consistent
  // across refreshes for the same session.
  const stableDeviceId =
    normalizeKimiDeviceId(persisted.deviceId) ||
    normalizeKimiDeviceId(
      pbkdf2Sync(refreshToken, "kimi-device-id", 1000, 16, "sha256").toString("hex"),
    );

  const deviceModel = text(persisted.deviceModel) || getKimiDeviceModel();
  const identity: KimiCodeDeviceIdentity = {
    deviceId: stableDeviceId,
    deviceName: text(persisted.deviceName) || hostname(),
    deviceModel,
    osVersion: text(persisted.osVersion) || release(),
  };

  try {
    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: config.clientId,
    });

    const response = await fetchImpl(config.tokenUrl, {
      method: "POST",
      headers: buildKimiOAuthHeaders(identity, presentation),
      body: params,
    });

    if (!response.ok) {
      const errorText = await response.text();

      // Detect unrecoverable errors
      try {
        const parsed: unknown = JSON.parse(errorText);
        const errorCode = record(parsed).error;
        if (errorCode === "invalid_grant" || errorCode === "invalid_request") {
          return { error: "unrecoverable_refresh_error", code: errorCode };
        }
      } catch {
        // not JSON — fall through
      }

      return null;
    }

    const tokens = record(await response.json().catch(() => ({})));
    const accessToken = text(tokens.access_token);
    if (!accessToken) return null;
    return {
      accessToken,
      refreshToken: text(tokens.refresh_token) || refreshToken,
      expiresIn:
        typeof tokens.expires_in === "number" && tokens.expires_in > 0
          ? tokens.expires_in
          : DEFAULT_TOKEN_LIFETIME_SEC,
    };
  } catch {
    return null;
  }
}
