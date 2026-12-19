import { describe, expect, it } from "vitest";
import type { ModelRoute, ProtocolFamily } from "@astra-conductor/contract/common";
import { defaultErrorType, protocolRegistry } from "../../src/internal.js";
import {
  directoryFamilyNames,
  nativeErrorTypes,
  upstreamErrorSamples,
} from "./samples.js";

const family = (name: ProtocolFamily) => protocolRegistry.findNativeFamily(name)!;

describe("protocol families", () => {
  it("declares the version header of the family and takes its value from the binding", () => {
    const route = (protocolVersion: string | null): ModelRoute => ({
      protocol: "anthropic-messages",
      baseUrl: "https://relay.invalid/anthropic/v1",
      protocolVersion,
      bindingRevision: "fictional",
    });
    expect(family("anthropic").versionHeader).toBe("anthropic-version");
    expect(family("anthropic").versionHeaders(route("2023-06-01"))).toEqual({
      "anthropic-version": "2023-06-01",
    });
    // The Anthropic default applies when the binding names no version.
    expect(family("anthropic").versionHeaders(route(null))).toEqual({
      "anthropic-version": "2023-06-01",
    });
    expect(family("anthropic").versionHeaders(route("2024-10-01"))).toEqual({
      "anthropic-version": "2024-10-01",
    });
    for (const name of ["openai", "gemini"] as const) {
      expect(family(name).versionHeader).toBeUndefined();
      expect(family(name).versionHeaders(route(null))).toEqual({});
    }
  });

  it("registers the native families and returns undefined for unimplemented ones", () => {
    expect(protocolRegistry.nativeFamilies().map(item => item.family)).toEqual([
      ...directoryFamilyNames,
    ]);
    expect(protocolRegistry.findNativeFamily("grok-video")).toBeUndefined();
  });

  it.each([...directoryFamilyNames])(
    "%s errors keep a known type and take the family shell",
    name => {
      const current = family(name);
      const reported = (upstreamErrorSamples[name].error as { type: string }).type;
      expect(current.readErrorType(upstreamErrorSamples[name])).toBe(reported);
      for (const type of nativeErrorTypes) {
        expect(current.readErrorType({ error: { type, message: "fictional" } })).toBe(
          type,
        );
      }
      for (const value of [
        undefined,
        null,
        {},
        { error: "text" },
        { error: {} },
        { error: { type: 429 } },
      ]) {
        expect(current.readErrorType(value)).toBeUndefined();
      }
      const detail = { type: "rate_limit_error", message: "safe message" };
      expect(current.formatError(detail)).toEqual(
        name === "anthropic" ? { type: "error", error: detail } : { error: detail },
      );
    },
  );

  it("names a type by status when a refusal carried none that is safe", () => {
    expect(defaultErrorType(401)).toBe("authentication_error");
    expect(defaultErrorType(403)).toBe("permission_error");
    expect(defaultErrorType(404)).toBe("not_found_error");
    expect(defaultErrorType(429)).toBe("rate_limit_error");
    expect(defaultErrorType(400)).toBe("invalid_request_error");
    expect(defaultErrorType(499)).toBe("invalid_request_error");
    expect(defaultErrorType(500)).toBe("api_error");
    expect(defaultErrorType(503)).toBe("api_error");
  });
});
