import { readErrorType } from "../shared.js";
import type { NativeFamily, SafeErrorDetail } from "../types.js";

const defaultVersion = "2023-06-01";

/**
 * The Anthropic family: `anthropic-version` carries the bound version, and errors are wrapped
 * in `{ type: "error" }`.
 */
export const anthropicFamily: NativeFamily = {
  family: "anthropic",
  versionHeader: "anthropic-version",
  versionHeaders(route) {
    return { "anthropic-version": route.protocolVersion ?? defaultVersion };
  },
  readErrorType,
  formatError(detail: SafeErrorDetail) {
    return { type: "error", error: detail };
  },
};
