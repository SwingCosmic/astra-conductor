import type { LocalToolCandidate } from "../chat/ports/stream.js";
import type { LocalToolDefinition, ToolMode } from "./types.js";

/**
 * Registry for local tools available to GraphAgent (Chat and Work modes).
 * Exports `LocalToolCandidate[]` compatible with `chat/ports/stream.ts` and `resolveChatTools`.
 */
export class LocalToolRegistry {
  private readonly tools = new Map<string, LocalToolDefinition<unknown>>();
  private readonly insertionOrder: string[] = [];

  register<TInput>(tool: LocalToolDefinition<TInput>): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`Local tool '${tool.name}' is already registered.`);
    }
    this.tools.set(tool.name, tool as unknown as LocalToolDefinition<unknown>);
    this.insertionOrder.push(tool.name);
    return this;
  }

  get(name: string): LocalToolDefinition<unknown> | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  listAll(): readonly LocalToolDefinition<unknown>[] {
    return this.insertionOrder
      .map(name => this.tools.get(name))
      .filter((t): t is LocalToolDefinition<unknown> => t !== undefined);
  }

  listForMode(
    mode: ToolMode,
    predicate?: (tool: LocalToolDefinition<unknown>) => boolean,
  ): readonly LocalToolDefinition<unknown>[] {
    return this.listAll().filter(
      tool => tool.allowedModes.includes(mode) && (predicate ? predicate(tool) : true),
    );
  }

  exportCandidates(
    mode: ToolMode,
    predicate?: (tool: LocalToolDefinition<unknown>) => boolean,
  ): LocalToolCandidate[] {
    return this.listForMode(mode, predicate).map(tool => ({
      name: tool.name,
      ...(tool.standardName !== undefined ? { standardName: tool.standardName } : {}),
      description: tool.description,
      parameters: tool.parameters,
    }));
  }
}
