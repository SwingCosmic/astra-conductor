export type NativeRow = Record<string, unknown>;
export const row = (v: unknown): NativeRow =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as NativeRow) : {};
export const list = (v: unknown) => (Array.isArray(v) ? v.map(row) : []);
export const str = (v: unknown) => (typeof v === "string" ? v : "");

export interface ServerToolActivity {
  kind: "server-tool";
  name: string;
  state: "running" | "completed" | "failed" | "cancelled" | "incomplete";
  text: string;
  sources: { url: string; title: string }[];
}

export interface ServerToolDelta {
  kind: "server-tool";
  key: string;
  activity: ServerToolActivity;
}

export interface ToolUsage {
  searches?: number;
  fetches?: number;
  imageSearches?: number;
  codeExecutions?: number;
}

// These are wire item types, not a permission list. Client-side function calls are separate.
const serverCalls = new Set([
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

function imageResults(value: unknown) {
  if (typeof value !== "string") return list(value);
  try {
    return list(JSON.parse(value));
  } catch {
    return [];
  }
}

function responseText(item: NativeRow) {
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

function count(value: unknown) {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}

/** Output indices are hints. Different native IDs may reuse an index, and a
 * terminal snapshot can reorder items or omit earlier ones. */
export function itemIndex() {
  const ids = new Map<string, number>();
  const slots = new Map<number, { key: number; id: string }>();
  let nextKey = 0;
  return (id: unknown, slot?: number) => {
    const nativeId = str(id);
    let key = nativeId ? ids.get(nativeId) : undefined;
    const previous = slot === undefined ? undefined : slots.get(slot);
    if (previous && (!nativeId || !previous.id)) key ??= previous.key;
    key ??= nextKey++;
    if (nativeId) ids.set(nativeId, key);
    if (slot !== undefined) slots.set(slot, { key, id: nativeId || previous?.id || "" });
    return key;
  };
}

function publicUrl(value: unknown) {
  const raw = str(value);
  if (!raw || raw.length > 4096) return;
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
      return;
    if (
      [...url.searchParams.keys()].some(key =>
        /^(?:access[_-]?token|api[_-]?key|token|signature|x-amz-signature)$/i.test(key),
      )
    )
      return;
    return url.href;
  } catch {
    return;
  }
}

// Keep only public fields. Tool payloads, encrypted content, signatures and raw errors
// never become message segments. Each event replaces a snapshot, never appends a receipt.
export function createToolActivities(receive: (change: ServerToolDelta) => void) {
  const activities = new Map<string, ServerToolActivity>();
  const index = itemIndex();
  const usage: ToolUsage = {};
  const keyFor = (id: unknown, slot?: number) => "tool-" + index(id, slot);

  function update(
    key: string,
    name: string,
    state: ServerToolActivity["state"],
    text: string,
    links: unknown[] = [],
  ) {
    const prior = activities.get(key);
    const sources = new Map(prior?.sources.map(source => [source.url, source]));
    for (const link of links) {
      const data = row(link);
      const url = publicUrl(data.url ?? data.uri ?? link);
      if (!url || sources.size >= 50) continue;
      const title = str(data.title).slice(0, 240) || sources.get(url)?.title || "";
      sources.set(url, { url, title });
    }
    const activity: ServerToolActivity = {
      kind: "server-tool",
      name: name || prior?.name || "web_search",
      state:
        prior && (prior.state === "failed" || state === "running") ? prior.state : state,
      text: text.slice(0, 1500) || prior?.text || "",
      sources: [...sources.values()],
    };
    if (prior && JSON.stringify(prior) === JSON.stringify(activity)) return;
    activities.set(key, activity);
    receive({ key, kind: "server-tool", activity });
  }

  function citations(value: unknown) {
    // A text citation can refer to an earlier call. Do not attribute it to the last one.
    for (const item of list(value)) {
      const source = row(item.url_citation ?? item);
      const url = publicUrl(source.url);
      if (!url) continue;
      const calls = [...activities.entries()];
      const owner =
        calls.find(([, activity]) => activity.sources.some(s => s.url === url)) ??
        (calls.length === 1 && calls[0][1].state !== "failed" ? calls[0] : undefined);
      const [key, activity] = owner ?? ["citations", undefined];
      update(key, activity?.name ?? "citations", activity?.state ?? "completed", "", [
        source,
      ]);
    }
  }

  function responseItem(item: NativeRow, slot: number | undefined, done: boolean) {
    const type = str(item.type);
    if (!serverCalls.has(type)) return;
    const action = row(item.action);
    const name =
      action.type === "open_page" || action.type === "find_in_page"
        ? "web_fetch"
        : type.slice(0, -5);
    const status = str(item.status);
    const failed = status === "failed" || !!item.error;
    const state = failed
      ? "failed"
      : status === "incomplete" || (done && status === "in_progress")
        ? "incomplete"
        : status === "completed" || done
          ? "completed"
          : "running";
    const links = [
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
    const text = failed ? "上游工具执行失败" : responseText(item);
    update(keyFor(item.id, slot), name, state, text, links);
  }

  function responseEvent(type: string, data: NativeRow) {
    const match =
      /^response\.([a-z_]+_call)\.(in_progress|searching|interpreting|completed|failed)$/.exec(
        type,
      );
    if (match) {
      responseItem(
        { ...data, id: data.item_id, type: match[1], status: match[2] },
        count(data.output_index),
        false,
      );
    }
    if (type === "response.output_text.annotation.added") citations([data.annotation]);
  }

  function messagesBlock(block: NativeRow, slot: number) {
    if (block.type === "server_tool_use") {
      update(
        keyFor(block.id, slot),
        str(block.name).slice(0, 96) || "server_tool",
        "running",
        str(row(block.input).query),
      );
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
      const key = keyFor(block.tool_use_id, slot);
      update(
        key,
        activities.get(key)?.name ??
          str(block.type)
            .replace(/_tool_result$/, "")
            .slice(0, 96),
        failed ? "failed" : "completed",
        text,
        search ? list(block.content) : [content],
      );
    }
    citations(block.citations);
  }

  // Upstream counts are cumulative. A terminal snapshot replaces the earlier count.
  function recordUsage(data: NativeRow) {
    const server = row(row(data.usage).server_tool_use);
    const tools = row(data.tool_usage ?? row(data.usage).tool_usage);
    const searches =
      count(server.tool_search) ??
      count(server.web_search_requests) ??
      count(row(tools.web_search).num_requests);
    const fetches =
      count(server.tool_fetch) ??
      count(server.web_fetch_requests) ??
      count(row(tools.web_extractor).num_requests);
    if (searches !== undefined) usage.searches = searches;
    if (fetches !== undefined) usage.fetches = fetches;
    const images =
      count(server.tool_image_search) ?? count(row(tools.image_search).num_requests);
    const code =
      count(server.code_execution_requests) ??
      count(row(tools.code_interpreter).num_requests);
    if (images !== undefined) usage.imageSearches = images;
    if (code !== undefined) usage.codeExecutions = code;
  }

  function searchResults(results: unknown) {
    const links = list(results);
    if (links.length) update("search-results", "web_search", "completed", "", links);
  }

  return {
    responseItem,
    responseEvent,
    messagesBlock,
    citations,
    recordUsage,
    searchResults,
    get hasContent() {
      return activities.size > 0 || Object.values(usage).some(Boolean);
    },
    get usage() {
      return Object.keys(usage).length ? usage : undefined;
    },
  };
}
