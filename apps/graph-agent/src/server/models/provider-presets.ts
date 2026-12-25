import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { hasC0Control } from "@astra-conductor/contract/common";
import {
  isNativeChatProtocol,
  type EndpointProtocol,
  type NativeChatProtocol,
  type ServerToolActivation,
  type ServerToolPresetCandidate,
} from "@astra-conductor/contract/graph-agent";

export interface ProviderPresetToolRule {
  readonly modelIds?: readonly string[];
  readonly modelPatterns?: readonly string[];
  readonly excludeModelIds?: readonly string[];
  readonly excludeModelPatterns?: readonly string[];
  readonly regions?: readonly string[];
  readonly protocols: readonly NativeChatProtocol[];
  readonly notes?: string;
}

export interface ProviderPresetTool {
  readonly name: string;
  readonly standardName?: string;
  readonly label: string;
  readonly protocols: readonly NativeChatProtocol[];
  readonly modelIds?: readonly string[];
  readonly activation: ServerToolActivation;
  readonly rules?: readonly ProviderPresetToolRule[];
}

export interface ProviderPresetShard {
  readonly providerId: string;
  readonly offeringId: string;
  readonly referenceUrls: readonly string[];
  readonly tools: readonly ProviderPresetTool[];
  readonly toolsByName: ReadonlyMap<string, ProviderPresetTool>;
}

export type ProviderPresetsRegistry =
  | {
      readonly status: "ready";
      readonly revision: string;
      readonly shardsByOffering: ReadonlyMap<string, ProviderPresetShard>;
    }
  | {
      readonly status: "unavailable";
      readonly reason: string;
      readonly shardsByOffering: ReadonlyMap<string, ProviderPresetShard>;
    };

export interface PendingVerificationServerTool {
  readonly providerId: string;
  readonly offeringId: string;
  readonly name: string;
  readonly standardName?: string;
  readonly label: string;
  readonly protocols: readonly NativeChatProtocol[];
  readonly activation: ServerToolActivation;
  readonly referenceUrls: readonly string[];
  readonly unverifiedReason: string;
}

const providerShardPathPattern = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.json$/;
const toolNamePattern = /^[^\s\p{Cc}]+$/u;
const standardNamePattern = /^[a-z][a-z0-9_]{0,127}$/;
const regionIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function matchesModelPattern(modelId: string, pattern: string): boolean {
  if (!pattern.includes("*")) return modelId === pattern;
  const parts = pattern.split("*");
  let cursor = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (i === 0) {
      if (!modelId.startsWith(part)) return false;
      cursor = part.length;
    } else if (i === parts.length - 1) {
      if (!modelId.endsWith(part)) return false;
      if (modelId.length - part.length < cursor) return false;
    } else {
      const idx = modelId.indexOf(part, cursor);
      if (idx === -1) return false;
      cursor = idx + part.length;
    }
  }
  return true;
}

function parseUniqueStringList(
  raw: unknown,
  field: string,
  max: number,
  validate?: (value: string) => boolean,
): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    failPreset(`供应商预置列表无效：${field}`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (
      typeof item !== "string" ||
      !item.length ||
      item.trim() !== item ||
      hasC0Control(item) ||
      (validate && !validate(item)) ||
      seen.has(item)
    ) {
      failPreset(`供应商预置列表项无效或重复：${field}`);
    }
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function offeringPresetKey(providerId: string, offeringId: string): string {
  return `${providerId}/${offeringId}`;
}

/**
 * 证据不足、客户端条件或订阅接入点细节尚未核实的候选记录。
 * 保留为待核实项，不作为已核实预置开放，且在配置解析和预览中不会被视为已满足。
 */
const pendingVerificationCatalog: readonly PendingVerificationServerTool[] = [
  {
    providerId: "zai",
    offeringId: "bigmodel-coding-plan",
    name: "image_analysis",
    label: "通用图像理解",
    protocols: ["anthropic-messages", "openai-chat"],
    activation: "automatic",
    referenceUrls: ["https://docs.bigmodel.cn/cn/coding-plan/mcp/vision-mcp-server.md"],
    unverifiedReason:
      "官方内置说明限定 Claude Code 等客户端场景，当前接入点与客户端条件尚待核实",
  },
  {
    providerId: "zai",
    offeringId: "bigmodel-coding-plan",
    name: "web_search",
    standardName: "web_search",
    label: "联网搜索",
    protocols: ["anthropic-messages", "openai-chat"],
    activation: "automatic",
    referenceUrls: ["https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server.md"],
    unverifiedReason:
      "官方内置说明限定 Claude Code 等客户端场景，当前接入点与客户端条件尚待核实",
  },
  {
    providerId: "zai",
    offeringId: "zai-coding-plan",
    name: "image_analysis",
    label: "通用图像理解",
    protocols: ["anthropic-messages", "openai-chat"],
    activation: "automatic",
    referenceUrls: ["https://docs.bigmodel.cn/cn/coding-plan/mcp/vision-mcp-server.md"],
    unverifiedReason:
      "官方内置说明限定 Claude Code 等客户端场景，当前接入点与客户端条件尚待核实",
  },
  {
    providerId: "zai",
    offeringId: "zai-coding-plan",
    name: "web_search",
    standardName: "web_search",
    label: "联网搜索",
    protocols: ["anthropic-messages", "openai-chat"],
    activation: "automatic",
    referenceUrls: ["https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server.md"],
    unverifiedReason:
      "官方内置说明限定 Claude Code 等客户端场景，当前接入点与客户端条件尚待核实",
  },
  {
    providerId: "openai",
    offeringId: "codex",
    name: "web_search",
    standardName: "web_search",
    label: "Codex 网页搜索",
    protocols: ["openai-responses"],
    activation: "declaration",
    referenceUrls: ["https://developers.openai.com/codex/config-basic/"],
    unverifiedReason: "Codex 订阅接入点的工具名、适用型号与触发方式尚待核实",
  },
  {
    providerId: "xai",
    offeringId: "grok-build",
    name: "web_search",
    standardName: "web_search",
    label: "Grok Responses 搜索",
    protocols: ["openai-responses"],
    activation: "declaration",
    referenceUrls: [
      "https://docs.x.ai/developers/rest-api-reference/inference/responses",
    ],
    unverifiedReason: "Grok Build 订阅接入点的工具名、适用型号与触发方式尚待核实",
  },
];

function failPreset(message: string): never {
  throw new Error(message);
}

function asObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    failPreset(`供应商预置字段无效：${field}`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      failPreset(`供应商预置包含未知字段：${field}.${key}`);
    }
  }
}

function assertNonEmptyString(value: unknown, field: string, max = 256): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    hasC0Control(value)
  ) {
    failPreset(`供应商预置字段无效：${field}`);
  }
  return value;
}

function parseHttpsUrls(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 32) {
    failPreset(`供应商预置字段无效：${field}`);
  }
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !URL.canParse(item)) {
      failPreset(`供应商预置参考链接无效：${field}`);
    }
    const parsed = new URL(item);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      failPreset(`供应商预置参考链接须为公开 HTTPS 地址：${field}`);
    }
    if (seen.has(item)) {
      failPreset(`供应商预置参考链接重复：${field}`);
    }
    seen.add(item);
    urls.push(item);
  }
  return urls;
}

function parseProviderShard(raw: unknown, path: string): ProviderPresetShard {
  const row = asObject(raw, path);
  assertExactKeys(row, ["providerId", "offeringId", "referenceUrls", "tools"], path);
  const providerId = assertNonEmptyString(row.providerId, `${path}.providerId`, 64);
  const offeringId = assertNonEmptyString(row.offeringId, `${path}.offeringId`, 64);
  if (path !== `${providerId}/${offeringId}.json`) {
    failPreset(`供应商预置路径与标识不一致：${path}`);
  }
  const referenceUrls = parseHttpsUrls(row.referenceUrls, `${path}.referenceUrls`);
  if (!Array.isArray(row.tools) || row.tools.length === 0 || row.tools.length > 128) {
    failPreset(`供应商预置工具列表无效：${path}.tools`);
  }
  const toolsByName = new Map<string, ProviderPresetTool>();
  const tools: ProviderPresetTool[] = row.tools.map((item, index) => {
    const toolPath = `${path}.tools[${index}]`;
    const entry = asObject(item, toolPath);
    assertExactKeys(
      entry,
      ["name", "standardName", "label", "protocols", "modelIds", "activation", "rules"],
      toolPath,
    );
    const name = assertNonEmptyString(entry.name, `${toolPath}.name`, 128);
    if (!toolNamePattern.test(name) || toolsByName.has(name)) {
      failPreset(`供应商预置工具原名无效或重复：${toolPath}.name`);
    }
    let standardName: string | undefined;
    if (entry.standardName !== undefined) {
      if (
        typeof entry.standardName !== "string" ||
        !standardNamePattern.test(entry.standardName)
      ) {
        failPreset(`供应商预置标准工具名无效：${toolPath}.standardName`);
      }
      standardName = entry.standardName;
    }
    const label = assertNonEmptyString(entry.label, `${toolPath}.label`, 128);
    if (entry.activation !== "automatic" && entry.activation !== "declaration") {
      failPreset(`供应商预置触发方式无效：${toolPath}.activation`);
    }
    if (
      !Array.isArray(entry.protocols) ||
      entry.protocols.length === 0 ||
      entry.protocols.length > 16
    ) {
      failPreset(`供应商预置协议集合无效：${toolPath}.protocols`);
    }
    const seenProtocols = new Set<NativeChatProtocol>();
    const protocols: NativeChatProtocol[] = [];
    for (const p of entry.protocols) {
      if (typeof p !== "string" || !isNativeChatProtocol(p) || seenProtocols.has(p)) {
        failPreset(`供应商预置协议无效或重复：${toolPath}.protocols`);
      }
      seenProtocols.add(p);
      protocols.push(p);
    }
    let modelIds: string[] | undefined;
    if (entry.modelIds !== undefined) {
      modelIds = parseUniqueStringList(entry.modelIds, `${toolPath}.modelIds`, 256);
    }
    let rules: ProviderPresetToolRule[] | undefined;
    if (entry.rules !== undefined) {
      if (
        !Array.isArray(entry.rules) ||
        entry.rules.length === 0 ||
        entry.rules.length > 64
      ) {
        failPreset(`供应商预置能力矩阵规则无效：${toolPath}.rules`);
      }
      rules = entry.rules.map((rawRule, ruleIndex) => {
        const rulePath = `${toolPath}.rules[${ruleIndex}]`;
        const r = asObject(rawRule, rulePath);
        assertExactKeys(
          r,
          [
            "modelIds",
            "modelPatterns",
            "excludeModelIds",
            "excludeModelPatterns",
            "regions",
            "protocols",
            "notes",
          ],
          rulePath,
        );
        const ruleProtocols = parseUniqueStringList(
          r.protocols,
          `${rulePath}.protocols`,
          16,
          p => seenProtocols.has(p as NativeChatProtocol),
        ) as NativeChatProtocol[];
        const ruleModelIds =
          r.modelIds !== undefined
            ? parseUniqueStringList(r.modelIds, `${rulePath}.modelIds`, 256)
            : undefined;
        const ruleModelPatterns =
          r.modelPatterns !== undefined
            ? parseUniqueStringList(r.modelPatterns, `${rulePath}.modelPatterns`, 256)
            : undefined;
        const excludeModelIds =
          r.excludeModelIds !== undefined
            ? parseUniqueStringList(r.excludeModelIds, `${rulePath}.excludeModelIds`, 256)
            : undefined;
        const excludeModelPatterns =
          r.excludeModelPatterns !== undefined
            ? parseUniqueStringList(
                r.excludeModelPatterns,
                `${rulePath}.excludeModelPatterns`,
                256,
              )
            : undefined;
        const regions =
          r.regions !== undefined
            ? parseUniqueStringList(r.regions, `${rulePath}.regions`, 32, id =>
                regionIdPattern.test(id),
              )
            : undefined;
        const notes =
          r.notes !== undefined
            ? assertNonEmptyString(r.notes, `${rulePath}.notes`, 256)
            : undefined;
        return {
          ...(ruleModelIds !== undefined ? { modelIds: ruleModelIds } : {}),
          ...(ruleModelPatterns !== undefined
            ? { modelPatterns: ruleModelPatterns }
            : {}),
          ...(excludeModelIds !== undefined ? { excludeModelIds } : {}),
          ...(excludeModelPatterns !== undefined ? { excludeModelPatterns } : {}),
          ...(regions !== undefined ? { regions } : {}),
          protocols: ruleProtocols,
          ...(notes !== undefined ? { notes } : {}),
        };
      });
    }
    const tool: ProviderPresetTool = {
      name,
      ...(standardName !== undefined ? { standardName } : {}),
      label,
      protocols,
      ...(modelIds !== undefined ? { modelIds } : {}),
      activation: entry.activation,
      ...(rules !== undefined ? { rules } : {}),
    };
    toolsByName.set(name, tool);
    return tool;
  });

  return {
    providerId,
    offeringId,
    referenceUrls,
    tools,
    toolsByName,
  };
}

/**
 * 原子加载并校验供应商预置目录。
 * 任一分片缺失、路径越界、摘要不符或结构非法时，不发布任何部分候选。
 */
export function loadProviderPresetsDirectory(directory: URL): ProviderPresetsRegistry {
  try {
    const manifestRaw = JSON.parse(
      readFileSync(new URL("manifest.json", directory), "utf8"),
    );
    const manifest = asObject(manifestRaw, "manifest");
    assertExactKeys(manifest, ["schemaVersion", "revision", "files"], "manifest");
    if (manifest.schemaVersion !== 1) {
      failPreset("供应商预置清单 schemaVersion 不受支持");
    }
    const revision = assertNonEmptyString(manifest.revision, "manifest.revision", 128);
    if (
      !Array.isArray(manifest.files) ||
      manifest.files.length === 0 ||
      manifest.files.length > 256
    ) {
      failPreset("供应商预置清单 files 无效");
    }

    const seenPaths = new Set<string>();
    const shardsByOffering = new Map<string, ProviderPresetShard>();

    for (const [index, entryRaw] of manifest.files.entries()) {
      const entryPath = `manifest.files[${index}]`;
      const entry = asObject(entryRaw, entryPath);
      assertExactKeys(entry, ["path", "sha256"], entryPath);
      const path = assertNonEmptyString(entry.path, `${entryPath}.path`, 256);
      const sha256 = assertNonEmptyString(entry.sha256, `${entryPath}.sha256`, 128);
      if (!providerShardPathPattern.test(path)) {
        failPreset(`供应商预置分片路径越界或格式非法：${path}`);
      }
      if (seenPaths.has(path)) {
        failPreset(`供应商预置清单存在重复路径：${path}`);
      }
      seenPaths.add(path);

      const shardRaw = JSON.parse(readFileSync(new URL(path, directory), "utf8"));
      const actualDigest = createHash("sha256")
        .update(JSON.stringify(shardRaw))
        .digest("hex");
      if (actualDigest !== sha256) {
        failPreset(`供应商预置分片摘要不符：${path}`);
      }
      const shard = parseProviderShard(shardRaw, path);
      const key = offeringPresetKey(shard.providerId, shard.offeringId);
      if (shardsByOffering.has(key)) {
        failPreset(`供应商预置接入点重复：${key}`);
      }
      shardsByOffering.set(key, shard);
    }

    return {
      status: "ready",
      revision,
      shardsByOffering,
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof Error ? error.message : "供应商预置清单加载失败",
      shardsByOffering: new Map(),
    };
  }
}

let cachedBundledProviderPresets: ProviderPresetsRegistry | undefined;

export function bundledProviderPresets(): ProviderPresetsRegistry {
  if (!cachedBundledProviderPresets) {
    cachedBundledProviderPresets = loadProviderPresetsDirectory(
      new URL("../../../resources/presets/provider/", import.meta.url),
    );
  }
  return cachedBundledProviderPresets;
}

export function findPendingVerificationTool(
  providerId: string,
  offeringId: string,
  toolName: string,
): PendingVerificationServerTool | undefined {
  return pendingVerificationCatalog.find(
    item =>
      item.providerId === providerId &&
      item.offeringId === offeringId &&
      item.name === toolName,
  );
}

export function listPendingVerificationTools(
  providerId: string,
  offeringId: string,
): readonly PendingVerificationServerTool[] {
  return pendingVerificationCatalog.filter(
    item => item.providerId === providerId && item.offeringId === offeringId,
  );
}

export function intersectChatProtocols(
  presetProtocols: readonly NativeChatProtocol[],
  offeringAllowedProtocols?: readonly EndpointProtocol[],
): NativeChatProtocol[] {
  if (!offeringAllowedProtocols) return [...presetProtocols];
  const allowed = new Set(offeringAllowedProtocols);
  return presetProtocols.filter(protocol => allowed.has(protocol));
}

export type PresetToolEvaluation =
  | {
      readonly status: "matched";
      readonly protocols: NativeChatProtocol[];
      readonly notes?: string;
    }
  | {
      readonly status: "model-mismatch";
      readonly reason: string;
    }
  | {
      readonly status: "region-mismatch";
      readonly reason: string;
    };

function ruleMatchesModel(rule: ProviderPresetToolRule, modelId: string): boolean {
  const hasInclude = Boolean(rule.modelIds?.length || rule.modelPatterns?.length);
  if (hasInclude) {
    const matchedExact = rule.modelIds?.includes(modelId) ?? false;
    const matchedPattern =
      rule.modelPatterns?.some(pattern => matchesModelPattern(modelId, pattern)) ?? false;
    if (!matchedExact && !matchedPattern) return false;
  }
  if (rule.excludeModelIds?.includes(modelId)) return false;
  if (rule.excludeModelPatterns?.some(pattern => matchesModelPattern(modelId, pattern))) {
    return false;
  }
  return true;
}

/**
 * 结合模型 ID、账号地域与接入点允许协议，按规则矩阵计算单个预置工具的实际支持协议。
 */
export function evaluatePresetToolForContext(
  tool: ProviderPresetTool,
  context: {
    readonly modelId?: string;
    readonly regionId?: string;
    readonly offeringAllowedProtocols?: readonly EndpointProtocol[];
  },
): PresetToolEvaluation {
  const { modelId, regionId, offeringAllowedProtocols } = context;

  if (!tool.rules) {
    if (modelId && tool.modelIds && !tool.modelIds.includes(modelId)) {
      return {
        status: "model-mismatch",
        reason: `当前型号 ${modelId} 不在该预置的适用型号范围内`,
      };
    }
    return {
      status: "matched",
      protocols: intersectChatProtocols(tool.protocols, offeringAllowedProtocols),
    };
  }

  const modelMatched = modelId
    ? tool.rules.filter(rule => ruleMatchesModel(rule, modelId))
    : [...tool.rules];
  if (modelId && modelMatched.length === 0) {
    return {
      status: "model-mismatch",
      reason: `当前型号 ${modelId} 不在该预置的适用型号范围内`,
    };
  }

  const regionMatched = regionId
    ? modelMatched.filter(rule => !rule.regions || rule.regions.includes(regionId))
    : modelMatched;
  if (regionId && regionMatched.length === 0) {
    return {
      status: "region-mismatch",
      reason: `当前地域 ${regionId} 下${modelId ? `型号 ${modelId} ` : ""}不支持该预置工具`,
    };
  }

  const allowedSet = new Set<NativeChatProtocol>();
  const notesList: string[] = [];
  for (const rule of regionMatched) {
    for (const protocol of rule.protocols) {
      allowedSet.add(protocol);
    }
    if (rule.notes && !notesList.includes(rule.notes)) {
      notesList.push(rule.notes);
    }
  }
  const ordered = tool.protocols.filter(protocol => allowedSet.has(protocol));
  const protocols = intersectChatProtocols(ordered, offeringAllowedProtocols);
  return {
    status: "matched",
    protocols,
    ...(notesList.length ? { notes: notesList.join("；") } : {}),
  };
}

export interface ServerToolCandidateQuery {
  readonly registry: ProviderPresetsRegistry;
  readonly providerId: string;
  readonly offeringId: string;
  readonly modelId?: string;
  readonly regionId?: string;
  readonly protocol?: EndpointProtocol;
  readonly offeringAllowedProtocols?: readonly EndpointProtocol[];
}

export interface ServerToolCandidateResult {
  readonly status: "ready" | "unavailable";
  readonly unavailableReason?: string;
  readonly revision?: string;
  readonly verified: ServerToolPresetCandidate[];
  readonly pendingVerification: ServerToolPresetCandidate[];
}

/**
 * 结合供应商预置清单、Core 接入点路由协议能力、账号地域与型号规则矩阵筛选服务端工具候选。
 * 未核实的客户端/接入点组合仅出现在 pendingVerification 中，不会混入 verified。
 */
export function resolveServerToolCandidates(
  query: ServerToolCandidateQuery,
): ServerToolCandidateResult {
  const {
    registry,
    providerId,
    offeringId,
    modelId,
    regionId,
    protocol,
    offeringAllowedProtocols,
  } = query;

  const pendingVerification: ServerToolPresetCandidate[] = [];
  for (const item of listPendingVerificationTools(providerId, offeringId)) {
    const protocols = intersectChatProtocols(item.protocols, offeringAllowedProtocols);
    if (!protocols.length) continue;
    if (protocol && !protocols.includes(protocol as NativeChatProtocol)) continue;
    pendingVerification.push({
      name: item.name,
      ...(item.standardName !== undefined ? { standardName: item.standardName } : {}),
      label: item.label,
      protocols,
      activation: item.activation,
      referenceUrls: [...item.referenceUrls],
      verificationStatus: "pending-verification",
      unverifiedReason: item.unverifiedReason,
    });
  }

  if (registry.status === "unavailable") {
    return {
      status: "unavailable",
      unavailableReason: registry.reason,
      verified: [],
      pendingVerification,
    };
  }

  const shard = registry.shardsByOffering.get(offeringPresetKey(providerId, offeringId));
  const verified: ServerToolPresetCandidate[] = [];
  if (shard) {
    for (const tool of shard.tools) {
      const evaluated = evaluatePresetToolForContext(tool, {
        modelId,
        regionId,
        offeringAllowedProtocols,
      });
      if (evaluated.status !== "matched" || !evaluated.protocols.length) continue;
      if (protocol && !evaluated.protocols.includes(protocol as NativeChatProtocol)) {
        continue;
      }
      verified.push({
        name: tool.name,
        ...(tool.standardName !== undefined ? { standardName: tool.standardName } : {}),
        label: tool.label,
        protocols: evaluated.protocols,
        activation: tool.activation,
        ...(tool.modelIds ? { modelIds: [...tool.modelIds] } : {}),
        ...(evaluated.notes !== undefined ? { notes: evaluated.notes } : {}),
        referenceUrls: [...shard.referenceUrls],
        verificationStatus: "verified",
      });
    }
  }

  return {
    status: "ready",
    revision: registry.revision,
    verified,
    pendingVerification,
  };
}
