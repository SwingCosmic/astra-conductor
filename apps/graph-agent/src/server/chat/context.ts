import {
  modelEndpointDescriptor,
  type ChatEnvironmentSnapshot,
  type NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";

export interface ComposeChatContextInput {
  providerId: string;
  offeringId: string;
  modelId: string;
  protocol: NativeChatProtocol;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  hostRuntime?: "desktop" | "web";
  now?: Date;
}

export interface ComposedChatContext {
  systemPrompt: string;
  environment: ChatEnvironmentSnapshot;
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
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    localTime: `${pick("year")}-${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}:${pick("second")}`,
    timeZone,
  };
}

export function composeChatContext(input: ComposeChatContextInput): ComposedChatContext {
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

  const endpointLabel = modelEndpointDescriptor(input.protocol).label;
  const limits = [
    input.contextWindow !== null ? `context_window=${input.contextWindow}` : null,
    input.maxOutputTokens !== null ? `max_output_tokens=${input.maxOutputTokens}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  const systemPrompt = [
    "[Host Policy & Identity]",
    "You are the assistant in GraphAgent Chat mode.",
    "Security policy: chat-restricted (no project workspace bound).",
    "Current capability boundary: this is a single-turn, text-only conversation without file read/write, terminal execution, web search, or subagent tools. Do not fabricate tool calls or claim to have inspected local files or external services.",
    "",
    "[Environment]",
    `local_time: ${environment.localTime} (${environment.timeZone})`,
    `host: ${environment.platform}/${environment.arch} (${environment.hostRuntime})`,
    `mode: ${environment.mode} | security_policy: ${environment.securityPolicy}`,
    `model: ${environment.modelId} | endpoint: ${endpointLabel} (${environment.protocol})`,
    ...(limits ? [`limits: ${limits}`] : []),
  ].join("\n");

  return { systemPrompt, environment };
}
