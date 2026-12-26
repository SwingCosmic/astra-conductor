import {
  modelEndpointDescriptor,
  type ChatEnvironmentSnapshot,
  type NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";
import { PromptCompiler, PromptComposer } from "../prompts/composer.js";
import type { PromptBundleRevision } from "../prompts/loader.js";
import type {
  EffectiveServerTool,
  LocalToolCandidate,
} from "../models/server-tool-filter.js";

export interface ComposeChatContextInput {
  providerId: string;
  offeringId: string;
  modelId: string;
  protocol: NativeChatProtocol;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  hostRuntime?: "desktop" | "web";
  now?: Date;
  serverTools: readonly EffectiveServerTool[];
  localTools: readonly LocalToolCandidate[];
}

function formatLocalTime(now: Date): { localTime: string; timeZone: string } {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const pick = (type: string) => parts.find(p => p.type === type)?.value ?? "00";
  return {
    localTime: `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`,
    timeZone,
  };
}

export function composeChatContext(
  input: ComposeChatContextInput,
  bundle: PromptBundleRevision,
) {
  const now = input.now ?? new Date();
  const { localTime, timeZone } = formatLocalTime(now);
  const hostRuntime: "desktop" | "web" =
    input.hostRuntime ?? (process.versions.electron ? "desktop" : "web");

  const environment: ChatEnvironmentSnapshot = {
    localTime,
    timeZone,
    platform: process.platform,
    arch: process.arch,
    hostRuntime,
    mode: "chat",
    securityPolicy: "chat-restricted",
    providerId: input.providerId,
    offeringId: input.offeringId,
    modelId: input.modelId,
    protocol: input.protocol,
    contextWindow: input.contextWindow,
    maxOutputTokens: input.maxOutputTokens,
  };

  const localTools = new Set(input.localTools.map(t => t.name));
  const serverToolNames = [...new Set(input.serverTools.map(t => t.name))];
  const hasServerManagedSearch = serverToolNames.some(name =>
    ["web_search", "googleSearch", "google_search"].includes(name),
  );
  // This controls proactive message splitting only. The upstream may return any number of items.
  const supportsMultiMessage = false;
  const composition = new PromptComposer(bundle).compose({
    localTools,
    facts: {
      baseMode: environment.mode,
      safetyPolicy: environment.securityPolicy,
      loopProfile: "chat",
      submodes: [],
      "conversation.supportsMultiMessage": supportsMultiMessage,
      "conversation.isSingleTurnSlice": true,
      "conversation.isGroup": false,
      "capabilities.hasAnyTools": localTools.size + serverToolNames.length > 0,
      "capabilities.hasServerTools": serverToolNames.length > 0,
      "capabilities.hasServerManagedSearch": hasServerManagedSearch,
      "capabilities.hasWebSearch": localTools.has("web_search"),
      "model.providerId": environment.providerId,
      "model.offeringId": environment.offeringId,
      "model.modelId": environment.modelId,
      "model.protocol": environment.protocol,
      "model.contextWindow": environment.contextWindow,
      "model.maxOutputTokens": environment.maxOutputTokens,
    },
    variables: {
      ...environment,
      endpointLabel: modelEndpointDescriptor(environment.protocol).label,
      supportsMultiMessage,
      noLocalTools: !localTools.size,
      serverToolNames,
      hasServerManagedSearch,
      webReader: [...serverToolNames, ...localTools].find(name =>
        ["web_fetch", "web_extract", "web_extractor"].includes(name),
      ),
    },
  });
  return { ...new PromptCompiler().compile(composition), environment };
}
