import type { NormalizedToolUsage } from "./types.js";
import { row, nonNegativeInt, type NativeRow } from "./json.js";

/** Shared usage envelopes accepted by compatible chat and messages endpoints. */
export function readToolUsage(data: NativeRow): Omit<NormalizedToolUsage, "byTool"> {
  const counts: Omit<NormalizedToolUsage, "byTool"> = {};
  const server = row(row(data.usage).server_tool_use);
  const tools = row(data.tool_usage ?? row(data.usage).tool_usage);
  const searches =
    nonNegativeInt(server.tool_search) ??
    nonNegativeInt(server.web_search_requests) ??
    nonNegativeInt(row(tools.web_search).num_requests);
  const fetches =
    nonNegativeInt(server.tool_fetch) ??
    nonNegativeInt(server.web_fetch_requests) ??
    nonNegativeInt(row(tools.web_extractor).num_requests);
  if (searches !== undefined) counts.searches = searches;
  if (fetches !== undefined) counts.fetches = fetches;
  const images =
    nonNegativeInt(server.tool_image_search) ??
    nonNegativeInt(row(tools.image_search).num_requests);
  const code =
    nonNegativeInt(server.code_execution_requests) ??
    nonNegativeInt(row(tools.code_interpreter).num_requests);
  if (images !== undefined) counts.imageSearches = images;
  if (code !== undefined) counts.codeExecutions = code;
  return counts;
}
