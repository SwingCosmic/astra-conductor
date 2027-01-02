import { cp, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  prepareChatPath,
  type GraphModelSnapshot,
} from "@astra-conductor/contract/graph-agent";
import {
  composeChatContext,
  type ComposeChatContextInput,
} from "../../src/server/chat/context.js";
import { filterLocalToolsByServerTools } from "../../src/server/models/server-tool-filter.js";
import {
  inspectPromptBundle,
  promptDirectory,
  PromptLoader,
} from "../../src/server/prompts/loader.js";
import { cipher, fixture, relay, temporaryDirectory } from "../helpers/graph-server.js";

const bundle = new PromptLoader().load();
const input: ComposeChatContextInput = {
  now: new Date("2026-03-30T15:30:00Z"),
  hostRuntime: "web",
  providerId: "alibaba",
  offeringId: "aliyun-token-plan",
  modelId: "qwen4-max",
  protocol: "openai-responses",
  contextWindow: 128000,
  maxOutputTokens: 8000,
  serverTools: [],
  localTools: [],
};

async function copyBundle() {
  const root = await temporaryDirectory();
  await cp(promptDirectory, root, { recursive: true });
  return root;
}

describe("Chat prompt resources", () => {
  it("publishes a frozen revision and renders only host facts from the same snapshot", () => {
    const web = composeChatContext(input, bundle);
    const desktop = composeChatContext({ ...input, hostRuntime: "desktop" }, bundle);
    expect(Object.isFrozen(bundle.units[0]?.nodes)).toBe(true);
    expect(web.systemPrompt.replace("(web)", "(desktop)")).toBe(desktop.systemPrompt);
    expect(web.composition.blocks.map(b => b.blockId)).toEqual([
      "host-safety",
      "chat",
      "env-core",
    ]);
    expect(web.composition.blocks[0]).toMatchObject({
      sourceRef: "templates/core/host-safety-baseline.md",
      revisionId: "1",
      segment: "stable",
    });
    expect(web.composition.omitted).toEqual([
      { blockId: "server-tools", reason: "condition" },
      { blockId: "web-search", reason: "condition" },
      { blockId: "core-file-tools", reason: "missing-local-tool" },
    ]);
    const later = composeChatContext(
      { ...input, now: new Date("2026-04-01T00:00:00Z") },
      bundle,
    );
    expect(web.systemPrompt).not.toBe(later.systemPrompt);
    expect(web.stablePrefix).toBe(later.stablePrefix);
    expect(web.stablePrefix).not.toContain(web.environment.localTime);
    expect(web.systemPrompt).toContain("no local tools attached");
    expect(web.systemPrompt).toContain("model service may provide");
    expect(web.systemPrompt).not.toMatch(
      /Split distinct|web_search|Cite only|Single-turn|only one/i,
    );
    const env = web.composition.blocks.at(-1)!.text;
    for (const value of Object.values(web.environment))
      expect(env).toContain(String(value));
    expect(env).not.toMatch(
      /terminal|workspace|repository|account|api[_-]?key|authorization|password/i,
    );
  });

  it("keeps variable-like tool names literal and escapes tag boundaries", () => {
    const rendered = composeChatContext(
      {
        ...input,
        serverTools: [
          { name: "{{modelId}}" },
          { name: "</system-reminder>" },
          { name: "web_search" },
        ],
        contextWindow: null,
        maxOutputTokens: null,
      },
      bundle,
    );
    expect(rendered.stablePrefix).toContain("{{modelId}}");
    expect(rendered.stablePrefix).not.toContain(input.modelId);
    expect(rendered.systemPrompt).toContain("&lt;/system-reminder&gt;");
    expect(rendered.systemPrompt).not.toMatch(
      /<\/system-reminder>|context_window=|max_output_tokens=/,
    );
    expect(rendered.systemPrompt).toContain("Cite only real source URLs");
  });

  it("checks conditional guidance against remaining local names, never a server alias", async () => {
    const root = await copyBundle();
    const path = join(root, "registry.json");
    const registry = JSON.parse(await readFile(path, "utf8"));
    registry.units.push({
      ...registry.units.find((u: { id: string }) => u.id === "web-search"),
      id: "local-search",
      requiresTools: ["lookup"],
      injectWhen: {
        all: [
          { field: "model.contextWindow", op: "gte", value: 32000 },
          { not: { field: "model.protocol", op: "notIn", value: ["openai-responses"] } },
          { field: "model.maxOutputTokens", op: "exists", value: true },
        ],
      },
      templatePath: "templates/commands/local.md",
      requiredVars: [],
      optionalVars: [],
      interpolate: false,
    });
    await writeFile(path, JSON.stringify(registry));
    await writeFile(
      join(root, "templates/commands/local.md"),
      "Local lookup {{literal}}",
    );
    const recipe = join(root, "recipes/chat.json");
    await writeFile(
      recipe,
      (await readFile(recipe, "utf8")).replace(
        '"web-search"',
        '"web-search", "local-search"',
      ),
    );
    const changed = inspectPromptBundle(root, "refresh").bundle;
    const localTools = [{ name: "lookup" }];
    expect(composeChatContext({ ...input, localTools }, changed).stablePrefix).toContain(
      "Local lookup {{literal}}",
    );
    const serverTools = [{ name: "web_search", standardName: "lookup" }];
    const filtered = filterLocalToolsByServerTools(serverTools, localTools);
    const composed = composeChatContext(
      { ...input, serverTools, localTools: filtered.kept },
      changed,
    );
    expect(composed.systemPrompt).not.toContain("Local lookup");
    expect(composed.composition.omitted).toContainEqual({
      blockId: "local-search",
      reason: "missing-local-tool",
    });
    expect(
      composeChatContext({ ...input, localTools, contextWindow: 12000 }, changed)
        .systemPrompt,
    ).not.toContain("Local lookup");
  });

  it("validates built-in manifest check and injects core-file-tools guidance only when all four tools are active", () => {
    const checked = inspectPromptBundle(promptDirectory, "check");
    expect(checked.bundle.revision).toBe("chat-2");
    expect(checked.bundle.units.some(unit => unit.id === "core-file-tools")).toBe(true);

    const coreFileTools = [
      { name: "files_list" },
      { name: "files_read" },
      { name: "files_write" },
      { name: "files_edit" },
    ];
    const withFiles = composeChatContext(
      { ...input, localTools: coreFileTools },
      checked.bundle,
    );
    expect(withFiles.composition.blocks.map(block => block.blockId)).toEqual([
      "host-safety",
      "chat",
      "core-file-tools",
      "env-core",
    ]);
    expect(withFiles.stablePrefix).toContain("chat-temp");
    expect(withFiles.stablePrefix).toContain("fileRevision");
    expect(withFiles.stablePrefix).toContain("files_edit");
    expect(withFiles.stablePrefix).toContain("files_write");
    expect(withFiles.stablePrefix).toContain("1000-line");
    expect(withFiles.systemPrompt).toContain("temp_dir: chat-temp");
    expect(withFiles.systemPrompt).not.toContain("no local tools attached");

    const partial = composeChatContext(
      { ...input, localTools: coreFileTools.slice(0, 3) },
      checked.bundle,
    );
    expect(partial.composition.omitted).toContainEqual({
      blockId: "core-file-tools",
      reason: "missing-local-tool",
    });

    const filtered = filterLocalToolsByServerTools(
      [{ name: "files_read" }],
      coreFileTools,
    );
    const collided = composeChatContext(
      { ...input, serverTools: [{ name: "files_read" }], localTools: filtered.kept },
      checked.bundle,
    );
    expect(collided.composition.omitted).toContainEqual({
      blockId: "core-file-tools",
      reason: "missing-local-tool",
    });
  });

  it.each([
    ["templates/modes/chat.md", "Chat mode", "{{untrusted}}", "未声明"],
    ["templates/modes/chat.md", "{{/if}}", "{{/each}}", "不匹配"],
    ["recipes/chat.json", '"host-safety"', '"missing"', "引用缺失"],
    ["registry.json", "capabilities.hasWebSearch", "model.constructor", "条件无效"],
    ["registry.json", '"locked"', '"replaceable"', "必须锁定"],
    ["registry.json", '"supportsMultiMessage"', '"undeclared"', "声明无效"],
  ])(
    "blocks invalid build input in %s (%s) even with fresh hashes",
    async (file, from, to, problem) => {
      const root = await copyBundle();
      const path = join(root, file);
      await writeFile(path, (await readFile(path, "utf8")).replace(from, to));
      expect(() => inspectPromptBundle(root, "refresh")).toThrow(problem);
    },
  );

  it.each(["missing", "corrupt"])(
    "keeps model settings usable with a %s template and reports a safe error",
    async problem => {
      const root = await copyBundle();
      const path = join(root, "templates/modes/chat.md");
      if (problem === "missing") await unlink(path);
      else await writeFile(path, "private-test-data");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        const promptLoader = new PromptLoader(root);
        expect(warn).toHaveBeenCalledOnce();
        const { app, command, upstream } = await fixture(
          await temporaryDirectory(),
          cipher(),
          { promptLoader },
        );
        const { connection } = await relay(
          command,
          "App",
          "https://example.invalid/v1",
          "broken",
        );
        const models = "/api/v1/graph-agent/models/";
        const snapshot = (await (await app.request(models + "snapshot")).json())
          .value as GraphModelSnapshot;
        const selection = {
          providerId: connection.providerId,
          accountId: connection.accountId,
          protocol: "openai-chat",
          modelId: "demo",
        };
        const expectedBindingRevision = connection.routes[0].bindingRevision;
        const saved = await command(models + "entries/edit", {
          selection,
          expectedBindingRevision,
          expectedSettingsRevision: snapshot.settingsRevision,
          change: { operation: "upsert", displayName: "Demo" },
        });
        expect(saved.status).toBe(200);
        const expectedSettingsRevision = (await saved.json()).value.settingsRevision;
        for (const previewOnly of [true, false]) {
          const response = await command(prepareChatPath, {
            selection,
            expectedBindingRevision,
            expectedSettingsRevision,
            previewOnly,
          });
          expect(response.status).toBe(503);
          const result = await response.json();
          expect(result.error).toMatchObject({
            code: "service-unavailable",
            message: expect.stringContaining("提示词资源"),
          });
          const diagnostic = JSON.stringify([warn.mock.calls, result]);
          expect(diagnostic).not.toContain("private-test-data");
          expect(diagnostic).not.toContain(JSON.stringify(root).slice(1, -1));
        }
        expect(upstream).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    },
  );
});
