import type { NormalizedToolState } from "../../translation/types.js";
import {
  list,
  nonNegativeInt,
  row,
  str,
  type NativeRow,
} from "../../translation/json.js";
import type { ToolActivityTracker } from "../../translation/ToolActivityTracker.js";

const SERVER_CALL_TYPES = new Set([
  "web_search_call",
  "web_extractor_call",
  "web_fetch_call",
  "web_search_image_call",
  "image_search_call",
  "code_interpreter_call",
  "image_generation_call",
  "file_search_call",
  "mcp_call",
]);

function imageResults(value: unknown): NativeRow[] {
  if (typeof value !== "string") return list(value);
  try {
    return list(JSON.parse(value));
  } catch {
    return [];
  }
}

function responseText(item: NativeRow): string {
  if (item.type === "code_interpreter_call") {
    return (
      str(item.output) ||
      list(item.outputs)
        .filter(output => output.type === "logs")
        .map(output => str(output.logs))
        .join("\n")
    );
  }
  if (item.type === "web_extractor_call") return str(item.output);
  return str(row(item.action).query);
}

function resolveToolState(
  status: string,
  failed: boolean,
  done: boolean,
): NormalizedToolState {
  if (failed) return "failed";
  if (status === "incomplete" || (done && status === "in_progress")) return "incomplete";
  if (status === "completed" || done) return "completed";
  return "running";
}

function extractRawInput(item: NativeRow, action: NativeRow): unknown {
  if (Object.keys(action).length > 0) return action;
  if (item.arguments !== undefined) return item.arguments;
  if (item.urls !== undefined) return { urls: item.urls };
  return undefined;
}

function extractRawOutput(item: NativeRow, failed: boolean): unknown {
  if (failed) return undefined;
  if (item.outputs !== undefined) return item.outputs;
  if (item.output !== undefined) return item.output;
  if (item.results !== undefined) return item.results;
  return undefined;
}

export function applyResponsesToolItem(
  tracker: ToolActivityTracker,
  item: NativeRow,
  slot: number | undefined,
  done: boolean,
): void {
  const type = str(item.type);
  if (!SERVER_CALL_TYPES.has(type)) return;
  const action = row(item.action);
  const name =
    action.type === "open_page" || action.type === "find_in_page"
      ? "web_fetch"
      : type.slice(0, -5);
  const status = str(item.status);
  const failed = status === "failed" || !!item.error;
  const state = resolveToolState(status, failed, done);

  const links: unknown[] = [
    ...list(action.sources),
    ...list(item.sources),
    ...list(item.results),
    ...(Array.isArray(item.urls) ? item.urls : []),
    action.url,
    item.url,
  ];
  if (name === "image_search" || name === "web_search_image") {
    links.push(...imageResults(item.output));
  }
  const summaryText = failed ? "上游工具执行失败" : responseText(item);
  const key = tracker.keyFor(item.id, slot);
  tracker.update({
    key,
    callId: str(item.id) || key,
    name,
    state,
    summaryText,
    links,
    inputPreview: str(action.query) || str(action.url) || str(item.url),
    outputPreview: failed ? undefined : responseText(item),
    rawInput: extractRawInput(item, action),
    rawOutput: extractRawOutput(item, failed),
    rawError: failed ? (item.error ?? { failed: true }) : undefined,
  });
}

export function applyResponsesToolEvent(
  tracker: ToolActivityTracker,
  type: string,
  data: NativeRow,
): void {
  const match =
    /^response\.([a-z_]+_call)\.(in_progress|searching|interpreting|completed|failed)$/.exec(
      type,
    );
  if (match) {
    const rawStatus = match[2]!;
    const hasResultPayload =
      Object.keys(row(data.action)).length > 0 ||
      data.output !== undefined ||
      data.outputs !== undefined ||
      data.results !== undefined ||
      data.sources !== undefined ||
      data.urls !== undefined ||
      data.url !== undefined;
    // Wait for `response.output_item.done` (or `response.completed`) when the sub-event carries no payload.
    const status =
      rawStatus === "completed" && !hasResultPayload ? "in_progress" : rawStatus;
    applyResponsesToolItem(
      tracker,
      { ...data, id: data.item_id, type: match[1], status },
      nonNegativeInt(data.output_index),
      false,
    );
  }
  if (type === "response.output_text.annotation.added") {
    tracker.citations([data.annotation]);
  }
}
