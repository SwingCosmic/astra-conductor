import type { LocalToolRegistry } from "../registry.js";
import type { LocalToolDefinition } from "../types.js";
import { filesEditTool } from "./files-edit.js";
import { filesListTool } from "./files-list.js";
import { filesReadTool } from "./files-read.js";
import { filesWriteTool } from "./files-write.js";

export * from "./revision.js";
export * from "./files-list.js";
export * from "./files-read.js";
export * from "./files-write.js";
export * from "./files-edit.js";

export const CORE_FILE_TOOLS: readonly LocalToolDefinition<never>[] = [
  filesListTool as unknown as LocalToolDefinition<never>,
  filesReadTool as unknown as LocalToolDefinition<never>,
  filesWriteTool as unknown as LocalToolDefinition<never>,
  filesEditTool as unknown as LocalToolDefinition<never>,
];

export const CORE_FILE_TOOL_NAMES = [
  "files_list",
  "files_read",
  "files_write",
  "files_edit",
] as const;

export function registerCoreFileTools(registry: LocalToolRegistry): LocalToolRegistry {
  registry.register(filesListTool);
  registry.register(filesReadTool);
  registry.register(filesWriteTool);
  registry.register(filesEditTool);
  return registry;
}
