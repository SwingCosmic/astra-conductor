import { list, row, str, type NativeRow } from "../../translation/json.js";
import type { ToolActivityTracker } from "../../translation/ToolActivityTracker.js";

/** Maps Anthropic `server_tool_use` / `*_tool_result` blocks and citations into `ToolActivityTracker`. */
export function applyAnthropicToolBlock(
  tracker: ToolActivityTracker,
  block: NativeRow,
  slot: number,
): void {
  if (block.type === "server_tool_use") {
    const key = tracker.keyFor(block.id, slot);
    const input = row(block.input);
    const preview = str(input.query) || str(input.url);
    tracker.update({
      key,
      callId: str(block.id) || key,
      name: str(block.name).slice(0, 96) || "server_tool",
      state: "running",
      summaryText: preview,
      inputPreview: preview,
      rawInput: block.input,
    });
  } else if (str(block.type).endsWith("_tool_result")) {
    const search = block.type === "web_search_tool_result";
    const content = row(block.content);
    const failed =
      block.is_error === true ||
      !!content.error_code ||
      str(content.type).endsWith("_error");
    const text = failed
      ? "上游工具执行失败"
      : str(row(content.content).title) || str(content.stdout);
    const key = tracker.keyFor(block.tool_use_id, slot);
    tracker.update({
      key,
      callId: str(block.tool_use_id) || key,
      name:
        tracker.getActivity(key)?.name ??
        str(block.type)
          .replace(/_tool_result$/, "")
          .slice(0, 96),
      state: failed ? "failed" : "completed",
      summaryText: text,
      links: search ? list(block.content) : [content],
      outputPreview: failed ? undefined : text,
      rawOutput: failed ? undefined : block.content,
      rawError: failed ? block.content : undefined,
    });
  }
  tracker.citations(block.citations);
}
