import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { getBuiltInModelPolicy } from "@astra-conductor/core/internal";
import { bundledModelPack } from "../../src/server/models/pack.js";
import {
  bundledProviderPresets,
  loadProviderPresetsDirectory,
  resolveServerToolCandidates,
} from "../../src/server/models/provider-presets.js";
import { temporaryDirectory } from "../helpers/graph-server.js";

const shippedProviderPresetsDir = fileURLToPath(
  new URL("../../resources/presets/provider/", import.meta.url),
);

function offeringAllowedProtocols(providerId: string, offeringId: string) {
  return getBuiltInModelPolicy({ providerId, offeringId })?.routeConfig?.allowedProtocols;
}

describe("provider server-tool presets loader & candidate filtering", () => {
  it("loads the five exact Qwen Token Plan Responses candidates and isolates other protocols, offerings, and custom relays", () => {
    const presets = bundledProviderPresets();
    expect(presets.status).toBe("ready");

    const tokenPlanAllowed = offeringAllowedProtocols("alibaba", "aliyun-token-plan");
    const responses = resolveServerToolCandidates({
      registry: presets,
      providerId: "alibaba",
      offeringId: "aliyun-token-plan",
      modelId: "qwen4-max",
      protocol: "openai-responses",
      offeringAllowedProtocols: tokenPlanAllowed,
    });
    expect(responses.status).toBe("ready");
    expect(responses.verified.map(t => t.name)).toEqual([
      "web_search",
      "web_search_image",
      "image_search",
      "web_extractor",
      "code_interpreter",
    ]);
    expect(responses.verified.find(t => t.name === "web_extractor")).toMatchObject({
      name: "web_extractor",
      standardName: "web_extract",
      label: "网页抓取",
      protocols: ["openai-responses"],
      activation: "declaration",
      verificationStatus: "verified",
    });
    const names = (modelId: string) =>
      resolveServerToolCandidates({
        registry: presets,
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        modelId,
        regionId: "cn-beijing",
        protocol: "openai-responses",
        offeringAllowedProtocols: tokenPlanAllowed,
      }).verified.map(tool => tool.name);
    expect(names("deepseek-v4-pro")).toEqual(["web_search", "web_extractor"]);
    expect(names("deepseek-v4.1-flash-1214")).toEqual([
      "web_search",
      "web_extractor",
      "code_interpreter",
    ]);
    expect(names("glm-5.2")).toEqual(["web_search", "web_extractor"]);
    expect(names("glm-5.4")).toEqual(["web_search"]);
    expect(names("auto")).toEqual(names("qwen4-max"));
    expect(names("qwen3.7-max")).toEqual([
      "web_search",
      "web_extractor",
      "code_interpreter",
    ]);
    expect(names("qwen3.7-plus")).toEqual(names("qwen4-max"));
    expect(names("unrecognized")).toEqual([]);

    // Chat Completions and Anthropic Messages on the same offering get no presets.
    for (const protocol of ["openai-chat", "anthropic-messages"] as const) {
      const other = resolveServerToolCandidates({
        registry: presets,
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        modelId: "qwen3.7-max",
        protocol,
        offeringAllowedProtocols: tokenPlanAllowed,
      });
      expect(other.verified).toEqual([]);
    }

    // Legacy Coding Plan and custom relay with the same model ID do not receive Token Plan presets.
    for (const [providerId, offeringId] of [
      ["alibaba", "aliyun-coding-plan"],
      ["custom-relay-1", "default"],
    ] as const) {
      const isolated = resolveServerToolCandidates({
        registry: presets,
        providerId,
        offeringId,
        modelId: "qwen3.7-max",
        protocol: "openai-responses",
        offeringAllowedProtocols: offeringAllowedProtocols(providerId, offeringId),
      });
      expect(isolated.verified).toEqual([]);
    }
  });

  it("enforces the complete Qwen pay-as-you-go API model × region × protocol capability matrix", () => {
    const presets = bundledProviderPresets();
    const apiAllowed = offeringAllowedProtocols("alibaba", "aliyun-api-key");

    const query = (
      modelId: string,
      regionId: string,
      protocol?: "openai-chat" | "openai-responses" | "anthropic-messages",
    ) =>
      resolveServerToolCandidates({
        registry: presets,
        providerId: "alibaba",
        offeringId: "aliyun-api-key",
        modelId,
        regionId,
        ...(protocol ? { protocol } : {}),
        offeringAllowedProtocols: apiAllowed,
      }).verified;

    // 1. qwen4-max in Beijing supports Chat + Responses + Anthropic for web_search,
    //    and Responses-only for code_interpreter (Chat Completions is only qwen3.5-plus/qwen3-max).
    expect(query("qwen4-max", "cn-beijing", "openai-chat").map(t => t.name)).toEqual([
      "web_search",
    ]);
    expect(query("qwen4-max", "cn-beijing", "openai-responses").map(t => t.name)).toEqual(
      [
        "web_search",
        "web_extractor",
        "web_search_image",
        "image_search",
        "code_interpreter",
      ],
    );
    expect(
      query("qwen4-max", "cn-beijing", "anthropic-messages").map(t => t.name),
    ).toEqual(["web_search", "web_fetch"]);

    // 2. qwen4-max in Singapore loses Chat Completions web_search (turbo/max is Beijing-only).
    expect(query("qwen4-max", "ap-southeast-1", "openai-chat")).toEqual([]);
    expect(
      query("qwen4-max", "ap-southeast-1", "openai-responses").map(t => t.name),
    ).toEqual([
      "web_search",
      "web_extractor",
      "web_search_image",
      "image_search",
      "code_interpreter",
    ]);

    // 3. qwen4-35b-a3b: no Chat Completions web_search even in Beijing, no web_extractor/web_fetch.
    expect(query("qwen4-35b-a3b", "cn-beijing", "openai-chat")).toEqual([]);
    expect(
      query("qwen4-35b-a3b", "cn-beijing", "openai-responses").map(t => t.name),
    ).toEqual(["web_search", "web_search_image", "image_search", "code_interpreter"]);
    expect(
      query("qwen4-35b-a3b", "cn-beijing", "anthropic-messages").map(t => t.name),
    ).toEqual(["web_search"]);

    // 4. qwen3.8-flash: unsupported for web_search in Tokyo (ap-northeast-1),
    //    supported via Responses/Anthropic in Hong Kong & US (with US deployment-scope note).
    expect(
      query("qwen3.8-flash", "ap-northeast-1", "openai-responses").map(t => t.name),
    ).toEqual(["web_search_image", "image_search", "code_interpreter"]);
    expect(
      query("qwen3.8-flash", "cn-hongkong", "openai-responses").map(t => t.name),
    ).toContain("web_search");
    expect(query("qwen3.8-flash", "cn-hongkong", "openai-chat")).toEqual([]);
    expect(
      query("qwen3.8-flash", "us-east-1", "openai-responses").find(
        t => t.name === "web_search",
      )?.notes,
    ).toContain("美国部署范围");

    // 5. qwen3.6-27b is explicitly excluded from image search and code_interpreter.
    expect(
      query("qwen3.6-27b", "cn-beijing", "openai-responses").map(t => t.name),
    ).toEqual(["web_search"]);

    // 6. qwen3.5-plus supports code_interpreter on BOTH Responses and Chat Completions.
    expect(query("qwen3.5-plus", "cn-beijing", "openai-chat").map(t => t.name)).toEqual([
      "web_search",
      "code_interpreter",
    ]);

    // 7. glm-5.2 vs glm-5.3 and Beijing/Singapore region restriction.
    expect(query("glm-5.2", "cn-beijing", "openai-responses").map(t => t.name)).toEqual([
      "web_search",
      "web_extractor",
    ]);
    expect(query("glm-5.2", "cn-beijing", "openai-chat")).toEqual([]);
    expect(query("glm-5.2", "us-east-1", "openai-responses")).toEqual([]);
    expect(
      query("glm-5.3", "ap-southeast-1", "openai-responses").map(t => t.name),
    ).toEqual(["web_search"]);

    // 8. deepseek-v4.1-flash-1017 & kimi-k3.1-pro across all 6 regions (no Qwen-only image search).
    expect(
      query("deepseek-v4.1-flash-1017", "us-east-1", "openai-responses").map(t => t.name),
    ).toEqual(["web_search", "web_extractor", "code_interpreter"]);
    expect(
      query("kimi-k3.1-pro", "ap-northeast-1", "anthropic-messages").map(t => t.name),
    ).toEqual(["web_search", "web_fetch"]);
    expect(query("kimi-k3.1-pro", "ap-northeast-1", "openai-chat")).toEqual([]);

    // 9. Token Plan excludes decision-model and is Beijing-only.
    const tokenPlanAllowed = offeringAllowedProtocols("alibaba", "aliyun-token-plan");
    expect(
      resolveServerToolCandidates({
        registry: presets,
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        modelId: "decision-model",
        regionId: "cn-beijing",
        protocol: "openai-responses",
        offeringAllowedProtocols: tokenPlanAllowed,
      }).verified,
    ).toEqual([]);
    expect(
      resolveServerToolCandidates({
        registry: presets,
        providerId: "alibaba",
        offeringId: "aliyun-token-plan",
        modelId: "qwen4-max",
        regionId: "ap-southeast-1",
        protocol: "openai-responses",
        offeringAllowedProtocols: tokenPlanAllowed,
      }).verified,
    ).toEqual([]);
  });

  it("distinguishes DeepSeek models according to modelIds whitelist", () => {
    const presets = bundledProviderPresets();
    const allowed = offeringAllowedProtocols("deepseek", "deepseek-api-key");

    const v4Pro = resolveServerToolCandidates({
      registry: presets,
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      modelId: "deepseek-v4-pro",
      protocol: "openai-responses",
      offeringAllowedProtocols: allowed,
    });
    expect(v4Pro.verified).toHaveLength(1);
    expect(v4Pro.verified[0]).toMatchObject({
      name: "web_search",
      protocols: ["openai-responses"],
      activation: "declaration",
      modelIds: ["deepseek-v4-pro"],
    });

    const flash = resolveServerToolCandidates({
      registry: presets,
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      modelId: "deepseek-flash",
      protocol: "openai-responses",
      offeringAllowedProtocols: allowed,
    });
    expect(flash.verified).toEqual([]);

    const v4ProChat = resolveServerToolCandidates({
      registry: presets,
      providerId: "deepseek",
      offeringId: "deepseek-api-key",
      modelId: "deepseek-v4-pro",
      protocol: "openai-chat",
      offeringAllowedProtocols: allowed,
    });
    expect(v4ProChat.verified).toEqual([]);
  });

  it("keeps Codex, GLM Coding Plan, and Grok Build as pending-verification rather than verified presets", () => {
    const presets = bundledProviderPresets();

    for (const [providerId, offeringId, protocol, expectedTool] of [
      ["zai", "bigmodel-coding-plan", "anthropic-messages", "image_analysis"],
      ["zai", "zai-coding-plan", "openai-chat", "image_analysis"],
      ["openai", "codex", "openai-responses", "web_search"],
      ["xai", "grok-build", "openai-responses", "web_search"],
    ] as const) {
      const result = resolveServerToolCandidates({
        registry: presets,
        providerId,
        offeringId,
        protocol,
        offeringAllowedProtocols: offeringAllowedProtocols(providerId, offeringId),
      });
      expect(result.verified).toEqual([]);
      expect(result.pendingVerification).toContainEqual(
        expect.objectContaining({
          name: expectedTool,
          verificationStatus: "pending-verification",
          unverifiedReason: expect.any(String),
        }),
      );
    }
  });

  it("publishes zero partial candidates when any shard is missing, digest-mismatched, or escapes the directory, while model pack remains usable", async () => {
    const copyPresets = async () => {
      const dir = await temporaryDirectory();
      cpSync(shippedProviderPresetsDir, dir, { recursive: true });
      return dir;
    };

    // 1. Missing shard
    const missingDir = await copyPresets();
    rmSync(join(missingDir, "deepseek/deepseek-api-key.json"));
    const missingResult = loadProviderPresetsDirectory(pathToFileURL(missingDir + "/"));
    expect(missingResult.status).toBe("unavailable");
    expect(missingResult.shardsByOffering.size).toBe(0);

    // 2. Digest mismatch
    const digestDir = await copyPresets();
    const shardPath = join(digestDir, "alibaba/aliyun-token-plan.json");
    writeFileSync(
      shardPath,
      readFileSync(shardPath, "utf8").replace("网页抓取", "网页抽取"),
    );
    const digestResult = loadProviderPresetsDirectory(pathToFileURL(digestDir + "/"));
    expect(digestResult.status).toBe("unavailable");
    expect(digestResult.shardsByOffering.size).toBe(0);

    // 3. Path traversal in manifest
    const traversalDir = await copyPresets();
    const manifestPath = join(traversalDir, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.files[0].path = "../model/manifest.json";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const traversalResult = loadProviderPresetsDirectory(
      pathToFileURL(traversalDir + "/"),
    );
    expect(traversalResult.status).toBe("unavailable");
    expect(traversalResult.shardsByOffering.size).toBe(0);

    // Model pack stays completely independent and usable.
    expect(bundledModelPack().presets.length).toBeGreaterThan(0);
  });
});
