import { describe, expect, it } from "vitest";
import {
  ContractValidationError,
  graphModelOperations,
  parseServerToolCalling,
} from "../src/graph-agent/index";

function baseDraft(extra: Record<string, unknown> = {}) {
  return {
    instanceId: "instance-1",
    contextId: "private:epoch-1",
    expectedSettingsRevision: "0",
    selection: {
      accountId: "acc_1",
      providerId: "alibaba",
      protocol: "openai-responses",
      modelId: "qwen3.7-max",
    },
    scope: "account",
    changes: [],
    priceChanges: [],
    parameterChanges: [],
    ...extra,
  };
}

function expectValidationPath(fn: () => unknown, expectedPath: string) {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ContractValidationError);
  expect((caught as ContractValidationError).fieldPath).toBe(expectedPath);
}

describe("GraphAgent serverToolCalling contract validation", () => {
  it("parses legacy drafts without serverToolCalling and supports explicit reset (null)", () => {
    const legacy = graphModelOperations.saveModelDraft.parseInput(baseDraft());
    expect(legacy.serverToolCalling).toBeUndefined();

    const reset = graphModelOperations.saveModelDraft.parseInput(
      baseDraft({ serverToolCalling: null }),
    );
    expect(reset.serverToolCalling).toBeNull();
  });

  it("normalizes trimmed names, omits blank standardName, and shares validation across save and both previews", () => {
    const payload = baseDraft({
      serverToolCalling: {
        enabled: true,
        tools: [
          {
            name: "  web_extractor  ",
            description: " 网页抓取 ",
            standardName: " web_extract ",
            protocols: ["openai-responses"],
          },
          {
            name: "web_search",
            description: "   ",
            standardName: "   ",
            protocols: ["openai-responses", "anthropic-messages"],
          },
        ],
      },
    });

    const expected = {
      enabled: true,
      tools: [
        {
          name: "web_extractor",
          description: "网页抓取",
          standardName: "web_extract",
          protocols: ["openai-responses"],
        },
        {
          name: "web_search",
          protocols: ["openai-responses", "anthropic-messages"],
        },
      ],
    };

    expect(
      graphModelOperations.saveModelDraft.parseInput(payload).serverToolCalling,
    ).toEqual(expected);
    expect(
      graphModelOperations.previewModelDraft.parseInput(payload).serverToolCalling,
    ).toEqual(expected);
    expect(
      graphModelOperations.previewRequest.parseInput({
        instanceId: "instance-1",
        contextId: "private:epoch-1",
        expectedSettingsRevision: "0",
        expectedBindingRevision: "bind-1",
        selection: {
          accountId: "acc_1",
          providerId: "alibaba",
          protocol: "openai-responses",
          modelId: "qwen3.7-max",
        },
        operation: "chat",
        parameters: { effort: null, contextWindow: null, maxOutputTokens: null },
        draft: payload,
      }).draft?.serverToolCalling,
    ).toEqual(expected);
  });

  it("rejects blank, internal-whitespace, control-char, and duplicate tool names with exact row paths", () => {
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [{ name: "   ", protocols: ["openai-responses"] }],
        }),
      "serverToolCalling.tools[0].name",
    );
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [{ name: "web search", protocols: ["openai-responses"] }],
        }),
      "serverToolCalling.tools[0].name",
    );
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [{ name: "web\nsearch", protocols: ["openai-responses"] }],
        }),
      "serverToolCalling.tools[0].name",
    );
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [
            { name: "web_search", protocols: ["openai-responses"] },
            { name: " web_search ", protocols: ["anthropic-messages"] },
          ],
        }),
      "serverToolCalling.tools[1].name",
    );
    // Case-sensitive names remain distinct.
    expect(
      parseServerToolCalling({
        enabled: true,
        tools: [
          { name: "web_search", protocols: ["openai-responses"] },
          { name: "Web_Search", protocols: ["openai-responses"] },
        ],
      })?.tools.map(t => t.name),
    ).toEqual(["web_search", "Web_Search"]);
  });

  it("rejects invalid standardName, empty/duplicate/non-chat protocols, and extra fields with exact paths", () => {
    for (const invalidStd of ["Web_Extract", "web-extract", "web extract", "1tool"]) {
      expectValidationPath(
        () =>
          parseServerToolCalling({
            enabled: true,
            tools: [
              {
                name: "web_extractor",
                standardName: invalidStd,
                protocols: ["openai-responses"],
              },
            ],
          }),
        "serverToolCalling.tools[0].standardName",
      );
    }

    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [{ name: "web_search", protocols: [] }],
        }),
      "serverToolCalling.tools[0].protocols",
    );

    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [
            { name: "web_search", protocols: ["openai-responses", "openai-responses"] },
          ],
        }),
      "serverToolCalling.tools[0].protocols",
    );

    for (const nonChat of [
      "openai-images-generations",
      "openai-embeddings",
      "openai-batch",
      "unknown",
    ]) {
      expectValidationPath(
        () =>
          parseServerToolCalling({
            enabled: true,
            tools: [{ name: "web_search", protocols: [nonChat] }],
          }),
        "serverToolCalling.tools[0].protocols",
      );
    }

    // Extra fields on container or tool rows (e.g. request body, url, source) are rejected.
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [],
          extraUrl: "https://example.com",
        }),
      "serverToolCalling",
    );
    expectValidationPath(
      () =>
        parseServerToolCalling({
          enabled: true,
          tools: [
            {
              name: "web_search",
              protocols: ["openai-responses"],
              source: "preset",
            },
          ],
        }),
      "serverToolCalling.tools[0]",
    );
    expectValidationPath(
      () =>
        graphModelOperations.previewRequest.parseInput({
          instanceId: "instance-1",
          contextId: "private:epoch-1",
          expectedSettingsRevision: "0",
          expectedBindingRevision: "bind-1",
          selection: {
            accountId: "acc_1",
            providerId: "alibaba",
            protocol: "openai-responses",
            modelId: "qwen3.7-max",
          },
          operation: "chat",
          parameters: { effort: null, contextWindow: null, maxOutputTokens: null },
          draft: baseDraft({
            serverToolCalling: {
              enabled: true,
              tools: [
                {
                  name: "web_search",
                  protocols: ["openai-responses"],
                  requestFragment: { type: "web_search" },
                },
              ],
            },
          }),
        }),
      "serverToolCalling.tools[0]",
    );
  });
});
