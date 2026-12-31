import type { PortableHistoryMessage } from "./types.js";

export interface PortableTurn {
  role: "user" | "assistant";
  text: string;
}

/**
 * Extracts portable public text turns from unified messages (§3.3):
 * - Keeps only `user` and `assistant` `text` segments (strips `step-boundary`, `notice`,
 *   `reasoning`, `tool`, `file`, signatures, and encrypted payloads).
 * - Merges adjacent same-role turns with `\n\n` to satisfy Anthropic/Gemini alternation.
 */
export function extractPortableTurns(
  historyMessages: readonly PortableHistoryMessage[],
): PortableTurn[] {
  const turns: PortableTurn[] = [];
  for (const message of historyMessages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = message.parts
      .filter(part => part.kind === "text" && typeof part.text === "string")
      .map(part => part.text!.trim())
      .filter(Boolean)
      .join("\n\n");
    if (!text) continue;
    const prev = turns.at(-1);
    if (prev && prev.role === message.role) {
      prev.text = `${prev.text}\n\n${text}`;
    } else {
      turns.push({ role: message.role, text });
    }
  }
  return turns;
}
