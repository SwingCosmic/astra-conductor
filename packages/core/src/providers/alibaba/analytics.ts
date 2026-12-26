import type { AnalyticsData } from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import type {
  AnalyticsDefinition,
  ResolvedAnalyticsQuery,
  UsageAnalyticsCapability,
} from "../../analytics/types.js";
import type { Account, CredentialEnvelope, UsageSnapshot } from "../../models.js";
import type { ClockPort } from "../../ports.js";
import { QIANWEN_CLI_IDENTITY, QIANWEN_CLI_USER_AGENT } from "./qianwen-device-flow.js";
import {
  fetchQianwenMonitorSeries,
  loadQianwenPersonalModelOptions,
} from "./analytics-api.js";
import {
  QIANWEN_ANALYTICS_TIME_ZONE,
  QIANWEN_ANALYTICS_WINDOWS,
  QIANWEN_DEFAULT_WINDOW_ID,
  getQianwenWindowSpec,
  mapQianwenMonitorData,
  resolveQianwenWindowRange,
} from "./analytics-mapper.js";
import { ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID } from "./subscription.js";

/** 能力定义版本：窗口目录、统计口径或面板结构不兼容变更时递增以使旧 binding 失效。 */
export const QIANWEN_ANALYTICS_DEFINITION_VERSION = "qwen-token-plan-personal-v1";

export interface QianwenUsageAnalyticsDeps {
  readonly fetchImpl: typeof fetch;
  readonly clock: ClockPort;
  readonly defaultUserAgent: string;
  readonly validateAccessToken: (envelope: CredentialEnvelope) => string;
}

/**
 * 千问 Token Plan 个人版用量分析能力：
 * - 仅对 `aliyun-token-plan-subscription` 的 `device-code` 账号且已提交有效个人版订阅快照
 *   （`snapshot?.plan` 非空）返回定义；不强依赖档位表命中，也不要求当前存在周/月额度条；
 * - 按天窗口声明 `model` 单选维度，动态读取 `protocols/qianwen/catalog.ts` 中的 `PERSONAL` / `BOTH`
 *   条目，目录不可用时优雅降级返回空列表以保证默认全模型查询不受阻。
 */
export function createQianwenUsageAnalytics(
  deps: QianwenUsageAnalyticsDeps,
): UsageAnalyticsCapability {
  function resolveUserAgent(account: Account): string {
    return account.publicMetadata.clientIdentity === QIANWEN_CLI_IDENTITY
      ? QIANWEN_CLI_USER_AGENT
      : deps.defaultUserAgent;
  }

  return {
    describe(
      account: Account,
      snapshot: UsageSnapshot | null,
    ): AnalyticsDefinition | null {
      if (
        account.provider !== "alibaba" ||
        account.offeringId !== ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID ||
        account.authMethod !== "device-code"
      ) {
        return null;
      }
      if (!snapshot || typeof snapshot.plan !== "string" || !snapshot.plan.trim()) {
        return null;
      }

      const userAgent = resolveUserAgent(account);
      return {
        version: QIANWEN_ANALYTICS_DEFINITION_VERSION,
        timeZone: QIANWEN_ANALYTICS_TIME_ZONE,
        defaultWindowId: QIANWEN_DEFAULT_WINDOW_ID,
        windows: QIANWEN_ANALYTICS_WINDOWS.map(win => ({
          id: win.id,
          label: win.label,
          grain: win.grain,
          dimensionIds: win.supportsModelDimension ? ["model"] : [],
        })),
        resolveRange: (windowId, nowMs) => resolveQianwenWindowRange(windowId, nowMs),
        dimensions: [
          {
            id: "model",
            label: "模型",
            allowAll: true,
            options: (_context, signal) =>
              loadQianwenPersonalModelOptions(deps.fetchImpl, {
                signal,
                userAgent,
              }),
          },
        ],
      };
    },

    async query(
      account: Account,
      credential: CredentialEnvelope,
      query: ResolvedAnalyticsQuery,
      signal: AbortSignal,
    ): Promise<AnalyticsData> {
      if (
        account.provider !== "alibaba" ||
        account.offeringId !== ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID ||
        account.authMethod !== "device-code"
      ) {
        throw new AppError("capability-unavailable", "该账号不支持千问个人版用量分析");
      }

      // 复用主令牌有效期检查：过期或缺失时直接报 authentication，不发起任何出站请求。
      const accessToken = deps.validateAccessToken(credential);
      const spec = getQianwenWindowSpec(query.window.windowId);

      let models: string[] | undefined;
      for (const filter of query.filters) {
        if (filter.dimensionId !== "model") {
          throw new AppError("validation", `不支持的筛选维度：${filter.dimensionId}`);
        }
        if (!spec.supportsModelDimension) {
          throw new AppError("validation", "当前时间窗口不支持按模型筛选");
        }
        models = [filter.optionId];
      }

      const rawSeries = await fetchQianwenMonitorSeries(
        {
          startTimeMs: query.window.startMs,
          endTimeMs: query.window.endMs,
          stepSec: spec.stepSec,
          models,
          accessToken,
        },
        deps.fetchImpl,
        { userAgent: resolveUserAgent(account) },
        { signal },
      );

      return mapQianwenMonitorData(rawSeries, {
        windowId: spec.id,
        startMs: query.window.startMs,
        endMs: query.window.endMs,
        nowMs: deps.clock.now().getTime(),
      });
    },
  };
}
