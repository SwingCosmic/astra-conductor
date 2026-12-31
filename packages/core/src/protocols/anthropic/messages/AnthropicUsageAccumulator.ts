import { readUsage } from "./usage.js";
import type { NormalizedToolUsage, NormalizedUsage } from "../../translation/types.js";
import { row, type NativeRow } from "../../translation/json.js";
import { emptyUsage, safeTokenCount } from "../../translation/usage.js";

/**
 * Accumulates Anthropic Messages `message_start.message.usage` and `message_delta.usage`
 * for a single message, preserving valid `input_tokens === 0` and returning `partial`
 * provenance if the stream is interrupted before `message_delta` arrives.
 */
export class AnthropicUsageAccumulator {
  private hasStart = false;
  private hasDelta = false;
  private inputTokens: number | null = null;
  private cacheReadInputTokens: number | null = null;
  private cacheCreationInputTokens: number | null = null;
  private outputTokens: number | null = null;
  private reasoningTokens: number | null = null;
  private raw: NativeRow = {};

  private applyCommonFields(usage: NativeRow): void {
    const input = safeTokenCount(usage.input_tokens);
    const cacheRead = safeTokenCount(usage.cache_read_input_tokens);
    const cacheWrite = safeTokenCount(usage.cache_creation_input_tokens);
    const reasoning =
      safeTokenCount(usage.reasoning_tokens) ??
      safeTokenCount(row(usage.output_tokens_details).reasoning_tokens);
    if (input !== null) this.inputTokens = input;
    if (cacheRead !== null) this.cacheReadInputTokens = cacheRead;
    if (cacheWrite !== null) this.cacheCreationInputTokens = cacheWrite;
    if (reasoning !== null) this.reasoningTokens = reasoning;
  }

  recordMessageStart(rawUsage: unknown): void {
    const usage = row(rawUsage);
    if (Object.keys(usage).length === 0) return;
    this.hasStart = true;
    this.raw = { ...this.raw, ...usage };
    this.applyCommonFields(usage);
  }

  recordMessageDelta(rawUsage: unknown): void {
    const usage = row(rawUsage);
    if (Object.keys(usage).length === 0) return;
    this.hasDelta = true;
    this.raw = { ...this.raw, ...usage };
    this.applyCommonFields(usage);
    const output = safeTokenCount(usage.output_tokens);
    if (output !== null) this.outputTokens = output;
  }

  recordComplete(rawUsage: unknown): void {
    const usage = row(rawUsage);
    if (Object.keys(usage).length === 0) return;
    this.recordMessageStart(usage);
    this.recordMessageDelta(usage);
  }

  get rawUsage(): NativeRow | undefined {
    return Object.keys(this.raw).length > 0 ? { ...this.raw } : undefined;
  }

  finalize(interrupted: boolean, toolUsage?: NormalizedToolUsage): NormalizedUsage {
    if (!this.hasStart && !this.hasDelta) {
      return emptyUsage(toolUsage);
    }
    const merged: NativeRow = {};
    if (this.inputTokens !== null) merged.input_tokens = this.inputTokens;
    if (this.cacheReadInputTokens !== null)
      merged.cache_read_input_tokens = this.cacheReadInputTokens;
    if (this.cacheCreationInputTokens !== null)
      merged.cache_creation_input_tokens = this.cacheCreationInputTokens;
    // Only report output_tokens once message_delta (or complete JSON) has arrived.
    if (this.hasDelta && this.outputTokens !== null) {
      merged.output_tokens = this.outputTokens;
    }
    if (this.reasoningTokens !== null) merged.reasoning_tokens = this.reasoningTokens;

    return readUsage(merged, {
      partial: interrupted || !this.hasDelta,
      toolUsage,
    });
  }
}
