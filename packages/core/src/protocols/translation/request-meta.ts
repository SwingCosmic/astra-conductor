import type {
  ChatEncodeInput,
  ChatLocalToolCandidate,
  RequestMetaSummary,
} from "./types.js";
import { list, str, type NativeRow } from "./json.js";

function declaredToolNames(
  tools: unknown,
  readNames: (tool: NativeRow) => string[],
): string[] {
  return list(tools).flatMap(tool => {
    const names = readNames(tool);
    if (names.length) return names;
    const type = str(tool.type);
    return type && type !== "function" ? [type] : Object.keys(tool);
  });
}

export function collectToolNames(
  localTools: readonly ChatLocalToolCandidate[],
  existingToolsField: unknown,
  readNames: (tool: NativeRow) => string[],
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const name of [
    ...declaredToolNames(existingToolsField, readNames),
    ...localTools.map(tool => tool.name),
  ]) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

export function buildRequestMeta(options: {
  input: ChatEncodeInput;
  temperature: number | null;
  maxTokens: number | null;
  reasoningEffort: string | null;
  toolNames: string[];
  historyCount: number;
  stream: boolean;
}): RequestMetaSummary {
  return {
    temperature: options.input.temperature ?? options.temperature,
    maxTokens: options.input.maxOutputTokens ?? options.maxTokens,
    reasoningEffort: options.input.reasoningEffort ?? options.reasoningEffort,
    toolNames: options.toolNames,
    historyCount: options.historyCount,
    stream: options.stream,
  };
}
