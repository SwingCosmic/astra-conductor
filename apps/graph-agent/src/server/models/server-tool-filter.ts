/**
 * 服务端工具优先于同名本地工具的纯过滤函数。
 * 阶段二仅用于离线校验，不挂接到 Chat 出站路径。
 */

export interface EffectiveServerTool {
  /** 供应商公开的原名（区分大小写），协议声明、回执与续写始终保留此名称。 */
  readonly name: string;
  /** 可选的 GraphAgent 标准工具名（小写 ASCII snake_case），仅用于冲突识别。 */
  readonly standardName?: string;
}

export interface LocalToolCandidate {
  /** 暴露给模型的本地工具名（区分大小写）。 */
  readonly name: string;
  /** 可选的 GraphAgent 本地工具标准名。 */
  readonly standardName?: string;
}

export type LocalToolCollisionKind = "native-name" | "standard-name" | "both";

export interface ExcludedLocalTool {
  readonly localName: string;
  readonly localStandardName?: string;
  readonly matchedBy: LocalToolCollisionKind;
  /** 触发排除的服务端工具原名列表（保留各自原名，不改写为标准名）。 */
  readonly serverToolNames: readonly string[];
  readonly matchedStandardName?: string;
  readonly reason: string;
}

export interface FilterLocalToolsResult<T extends LocalToolCandidate> {
  /** 保留的本地工具清单，保持原有次序。 */
  readonly kept: T[];
  /** 被排除的本地工具及冲突来源依据；每项本地工具至多记录一次。 */
  readonly excluded: ExcludedLocalTool[];
  /** 本轮生效的服务端工具，原样保留供应商原名供后续协议声明使用。 */
  readonly effectiveServerTools: EffectiveServerTool[];
}

function appendUnique(map: Map<string, string[]>, key: string, value: string): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value)) list.push(value);
}

/**
 * 按「服务端优先」规则从本轮本地工具清单中过滤与服务端原名或标准名冲突的项。
 * - 原名与标准名均严格区分大小写，不做模糊匹配。
 * - 多个服务端工具映射到同一标准名时，本地对应项只移除一次，并汇总全部服务端原名。
 * - 服务端声明清单始终保留供应商原名（如 `web_extractor`）。
 */
export function filterLocalToolsByServerTools<T extends LocalToolCandidate>(
  serverTools: readonly EffectiveServerTool[],
  localTools: readonly T[],
): FilterLocalToolsResult<T> {
  const effectiveServerTools: EffectiveServerTool[] = serverTools.map(tool => ({
    name: tool.name,
    ...(tool.standardName !== undefined ? { standardName: tool.standardName } : {}),
  }));

  if (effectiveServerTools.length === 0 || localTools.length === 0) {
    return {
      kept: [...localTools],
      excluded: [],
      effectiveServerTools,
    };
  }

  const byNativeName = new Map<string, string[]>();
  const byStandardName = new Map<string, string[]>();
  for (const tool of effectiveServerTools) {
    appendUnique(byNativeName, tool.name, tool.name);
    if (tool.standardName !== undefined && tool.standardName.length > 0) {
      appendUnique(byStandardName, tool.standardName, tool.name);
    }
  }

  const kept: T[] = [];
  const excluded: ExcludedLocalTool[] = [];

  for (const local of localTools) {
    const nativeHits: string[] = [];
    const standardHits: string[] = [];
    let matchedStandardName: string | undefined;

    for (const hit of byNativeName.get(local.name) ?? []) {
      if (!nativeHits.includes(hit)) nativeHits.push(hit);
    }
    if (local.standardName) {
      for (const hit of byNativeName.get(local.standardName) ?? []) {
        if (!nativeHits.includes(hit)) nativeHits.push(hit);
      }
    }

    const stdCandidates = [
      ...(local.standardName ? [local.standardName] : []),
      local.name,
    ];
    for (const candidate of stdCandidates) {
      const hits = byStandardName.get(candidate);
      if (hits?.length) {
        matchedStandardName ??= candidate;
        for (const hit of hits) {
          if (!standardHits.includes(hit)) standardHits.push(hit);
        }
      }
    }

    if (nativeHits.length === 0 && standardHits.length === 0) {
      kept.push(local);
      continue;
    }

    const serverToolNames = [...new Set([...nativeHits, ...standardHits])];
    const matchedBy: LocalToolCollisionKind =
      nativeHits.length > 0 && standardHits.length > 0
        ? "both"
        : nativeHits.length > 0
          ? "native-name"
          : "standard-name";
    const reason =
      matchedBy === "native-name"
        ? `与服务端工具原名 ${nativeHits.join("、")} 相同`
        : matchedBy === "standard-name"
          ? `与服务端工具 ${standardHits.join("、")} 的标准名映射 ${matchedStandardName} 冲突`
          : `同时命中服务端工具原名 ${nativeHits.join("、")} 与标准名映射 ${matchedStandardName}`;

    excluded.push({
      localName: local.name,
      ...(local.standardName !== undefined
        ? { localStandardName: local.standardName }
        : {}),
      matchedBy,
      serverToolNames,
      ...(matchedStandardName !== undefined ? { matchedStandardName } : {}),
      reason,
    });
  }

  return {
    kept,
    excluded,
    effectiveServerTools,
  };
}
