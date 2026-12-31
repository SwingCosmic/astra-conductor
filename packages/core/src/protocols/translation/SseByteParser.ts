export interface ParsedSseFrame {
  readonly eventType: string;
  readonly data: string;
}

/**
 * Incremental UTF-8 SSE byte parser supporting multi-byte characters split across chunks,
 * CRLF/LF line endings, multi-line `data:` blocks, and `event:` headers.
 */
export class SseByteParser {
  private readonly decoder = new TextDecoder("utf-8");
  private buffer = "";

  push(chunk: Uint8Array): ParsedSseFrame[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this.drain(false);
  }

  flush(): ParsedSseFrame[] {
    this.buffer += this.decoder.decode();
    return this.drain(true);
  }

  private drain(final: boolean): ParsedSseFrame[] {
    const frames: ParsedSseFrame[] = [];
    const parts = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = final ? "" : (parts.pop() ?? "");

    for (const rawFrame of parts) {
      if (!rawFrame.trim()) continue;
      let eventType = "";
      const dataLines: string[] = [];
      for (const line of rawFrame.split(/\r?\n/)) {
        if (!line || line.startsWith(":")) continue;
        if (line.startsWith("event:")) {
          eventType = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          const rest = line.slice(5);
          dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
        }
      }
      if (dataLines.length > 0) {
        frames.push({ eventType, data: dataLines.join("\n") });
      }
    }
    return frames;
  }
}
