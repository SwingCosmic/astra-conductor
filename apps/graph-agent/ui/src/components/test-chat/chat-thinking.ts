import type {
  ChatCandidateEndpoint,
  ChatThinkingOverride,
} from "@astra-conductor/contract/graph-agent";
import { formatEffortLabel as formatCatalogEffortLabel } from "../models/catalog-labels";

export interface EffectiveThinking {
  thinkingEnabled: boolean;
  /** 仅在按档位调节思考的端点上、且思考开启时有值。 */
  effort: string | null;
}

type ThinkingEndpoint = Pick<
  ChatCandidateEndpoint,
  "reasoningMode" | "defaultThinkingEnabled" | "defaultEffort" | "effortLevels"
>;

/**
 * 解析一次调用实际生效的思考开关与强度：用户覆盖优先，其次取端点默认值。
 * 档位顺序沿用服务端返回的 effortLevels（已由低到高排列）。
 */
export function resolveEffectiveThinking(
  endpoint: ThinkingEndpoint | null | undefined,
  override: ChatThinkingOverride | null,
): EffectiveThinking {
  if (!endpoint || endpoint.reasoningMode === "none") {
    return { thinkingEnabled: false, effort: null };
  }
  const thinkingEnabled = override?.thinkingEnabled ?? endpoint.defaultThinkingEnabled;
  if (!thinkingEnabled || endpoint.reasoningMode !== "effort") {
    return { thinkingEnabled, effort: null };
  }
  const effort =
    override?.effort !== undefined
      ? override.effort
      : (endpoint.defaultEffort ?? endpoint.effortLevels[0] ?? null);
  return { thinkingEnabled, effort };
}

/** 思考强度的展示文案；没有具体档位时显示“默认”。 */
export function formatEffortLabel(value: string | null): string {
  if (!value) return "默认";
  return formatCatalogEffortLabel(value);
}

/** 已发送消息元数据里的思考摘要；不按档位调节思考的端点没有摘要。 */
export function describeThinking(
  endpoint: Pick<ChatCandidateEndpoint, "reasoningMode">,
  effective: EffectiveThinking,
): string | null {
  if (endpoint.reasoningMode !== "effort") return null;
  return effective.thinkingEnabled ? `思考：${formatEffortLabel(effective.effort)}` : "思考：关闭";
}
