import type {
  DecodedNativeEvent,
  NormalizedToolState,
  NormalizedToolUsage,
  PublicToolSource,
  ToolDetailPayload,
} from "./types.js";
import {
  createItemIndex,
  list,
  row,
  sanitizePublicUrl,
  str,
  toSafeJsonValue,
  truncatePreview,
} from "./json.js";

/** Public-safe tool activity snapshot (zero secrets, opaque signatures, or raw error stacks). */
export interface PublicServerToolActivity {
  readonly key: string;
  readonly callId: string;
  readonly origin: "server";
  readonly name: string;
  readonly state: NormalizedToolState;
  readonly summaryText: string;
  readonly sources: PublicToolSource[];
  readonly inputPreview?: string;
  readonly outputPreview?: string;
}

export interface ServerToolActivityChange {
  readonly key: string;
  readonly activity: PublicServerToolActivity;
  readonly detail: ToolDetailPayload;
}

export interface ToolActivityUpdate {
  readonly key: string;
  readonly callId?: string;
  readonly name: string;
  readonly state: NormalizedToolState;
  readonly summaryText: string;
  readonly links?: unknown[];
  readonly inputPreview?: string;
  readonly outputPreview?: string;
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly rawError?: unknown;
}

const MAX_SUMMARY_LENGTH = 1500;
const MAX_INPUT_PREVIEW_LENGTH = 240;
const MAX_OUTPUT_PREVIEW_LENGTH = 500;
const MAX_TITLE_LENGTH = 240;
const MAX_SOURCES = 50;

/**
 * Protocol-agnostic server-tool activity tracker normalizing public summaries,
 * sanitized URLs, separated `ToolDetailPayload` records, and cumulative `NormalizedToolUsage`.
 */
export class ToolActivityTracker {
  private readonly activities = new Map<string, PublicServerToolActivity>();
  private readonly detailMap = new Map<string, ToolDetailPayload>();
  private readonly index = createItemIndex();
  private readonly usageCounts: Omit<NormalizedToolUsage, "byTool"> = {};

  constructor(private readonly receive: (change: ServerToolActivityChange) => void) {}

  keyFor(id: unknown, slot?: number): string {
    return "tool-" + this.index(id, slot);
  }

  getActivity(key: string): PublicServerToolActivity | undefined {
    return this.activities.get(key);
  }

  update(options: ToolActivityUpdate): void {
    const prior = this.activities.get(options.key);
    const callId = options.callId || prior?.callId || options.key;
    const priorDetail = this.detailMap.get(callId) ?? this.detailMap.get(options.key);

    const sources = new Map<string, PublicToolSource>(
      prior?.sources.map(source => [source.url, source]),
    );
    for (const link of options.links ?? []) {
      const data = row(link);
      const url = sanitizePublicUrl(data.url ?? data.uri ?? link);
      if (!url || sources.size >= MAX_SOURCES) continue;
      const title =
        str(data.title).slice(0, MAX_TITLE_LENGTH) || sources.get(url)?.title || "";
      sources.set(url, { url, title });
    }

    const name = options.name || prior?.name || "web_search";
    const state: NormalizedToolState =
      prior && (prior.state === "failed" || options.state === "running")
        ? prior.state
        : options.state;
    const summaryText =
      options.summaryText.slice(0, MAX_SUMMARY_LENGTH) || prior?.summaryText || "";
    const inputPreview =
      truncatePreview(options.inputPreview ?? "", MAX_INPUT_PREVIEW_LENGTH) ??
      prior?.inputPreview;
    const outputPreview =
      truncatePreview(options.outputPreview ?? "", MAX_OUTPUT_PREVIEW_LENGTH) ??
      prior?.outputPreview;
    const sourceList = [...sources.values()];

    const activity: PublicServerToolActivity = {
      key: options.key,
      callId,
      origin: "server",
      name,
      state,
      summaryText,
      sources: sourceList,
      ...(inputPreview !== undefined ? { inputPreview } : {}),
      ...(outputPreview !== undefined ? { outputPreview } : {}),
    };

    const nextInput =
      options.rawInput !== undefined
        ? toSafeJsonValue(options.rawInput)
        : priorDetail?.input;
    const nextOutput =
      options.rawOutput !== undefined
        ? toSafeJsonValue(options.rawOutput)
        : priorDetail?.output;
    const nextError =
      options.rawError !== undefined
        ? toSafeJsonValue(options.rawError)
        : priorDetail?.error;

    const detail: ToolDetailPayload = {
      callId,
      name,
      origin: "server",
      ...(nextInput !== undefined ? { input: nextInput } : {}),
      ...(nextOutput !== undefined ? { output: nextOutput } : {}),
      ...(nextError !== undefined ? { error: nextError } : {}),
      ...(sourceList.length > 0 ? { sources: sourceList } : {}),
    };
    this.detailMap.set(callId, detail);

    if (prior && JSON.stringify(prior) === JSON.stringify(activity)) return;
    this.activities.set(options.key, activity);
    this.receive({ key: options.key, activity, detail });
  }

  citations(value: unknown): void {
    for (const item of list(value)) {
      const source = row(item.url_citation ?? item);
      const url = sanitizePublicUrl(source.url);
      if (!url) continue;
      const calls = [...this.activities.entries()];
      const owner =
        calls.find(([, activity]) => activity.sources.some(s => s.url === url)) ??
        (calls.length === 1 && calls[0]![1].state !== "failed" ? calls[0] : undefined);
      const [key, activity] = owner ?? ["citations", undefined];
      this.update({
        key,
        callId: activity?.callId ?? key,
        name: activity?.name ?? "citations",
        state: activity?.state ?? "completed",
        summaryText: "",
        links: [source],
      });
    }
  }

  searchResults(results: unknown): void {
    const links = list(results);
    if (links.length) {
      this.update({
        key: "search-results",
        callId: "search-results",
        name: "web_search",
        state: "completed",
        summaryText: "",
        links,
        rawOutput: links,
      });
    }
  }

  recordUsage(counts: Omit<NormalizedToolUsage, "byTool">): void {
    Object.assign(this.usageCounts, counts);
  }

  toDecodedEvent(
    change: ServerToolActivityChange,
    keyPrefix: string,
  ): DecodedNativeEvent {
    const { activity, detail } = change;
    return {
      kind: "tool",
      key: keyPrefix + change.key,
      origin: "server",
      callId: activity.callId,
      name: activity.name,
      state: activity.state,
      summaryText: activity.summaryText,
      sources: activity.sources,
      ...(activity.inputPreview !== undefined
        ? { inputPreview: activity.inputPreview }
        : {}),
      ...(activity.outputPreview !== undefined
        ? { outputPreview: activity.outputPreview }
        : {}),
      detailPayload: detail,
    };
  }

  get hasContent(): boolean {
    return this.activities.size > 0 || Object.values(this.usageCounts).some(Boolean);
  }

  get details(): ReadonlyMap<string, ToolDetailPayload> {
    return this.detailMap;
  }

  get usage(): NormalizedToolUsage | undefined {
    const byToolMap = new Map<
      string,
      { name: string; count: number; failedCount: number }
    >();
    for (const activity of this.activities.values()) {
      if (activity.name === "citations") continue;
      const entry = byToolMap.get(activity.name) ?? {
        name: activity.name,
        count: 0,
        failedCount: 0,
      };
      entry.count += 1;
      if (activity.state === "failed") entry.failedCount += 1;
      byToolMap.set(activity.name, entry);
    }
    const result: NormalizedToolUsage = {
      ...this.usageCounts,
      ...(byToolMap.size > 0 ? { byTool: [...byToolMap.values()] } : {}),
    };
    return Object.keys(result).length > 0 ? result : undefined;
  }
}
