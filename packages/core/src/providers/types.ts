import type {
  OfferingRouteConfig,
  PublicAuthOptionDescriptor,
} from "@astra-conductor/contract/common";
import type { AuthMethod, ProviderId } from "../models.js";

export type AuthMethodInteraction =
  | "browser-callback"
  | "device-code"
  | "local-import"
  | "secret-form";

/** 声明式授权选项：目录声明字段与说明，语义由供应商实现在认证时解释。 */
export type ProviderAuthOptionDescriptor = PublicAuthOptionDescriptor;

/**
 * 供应商贡献提供的共享能力面。`account`、`usage`、`model-catalog` 与
 * `inference` 必须有对应 facet（ProviderRegistry 构造期校验）；其余是行为
 * 声明。
 */
export type ProviderCapability =
  | "account"
  | "usage"
  | "model-catalog"
  | "inference"
  | "multiple-accounts";

export interface ProviderAuthMethodDescriptor {
  method: AuthMethod;
  interaction: AuthMethodInteraction;
  sourceLabel?: string;
  /** cli-import 展示用凭据路径提示；真实路径解析在各 auth-flow 内部，两者同源维护。 */
  sourcePathHint?: string;
  /**
   * 该认证方式的可选附加字段。前端只按 `type` 渲染控件并回传绑定值，协调器
   * 只做“键已声明”的交叉校验；取值含义由 `startAuth` 的实现解释。
   */
  options?: readonly ProviderAuthOptionDescriptor[];
}

export interface ProviderOfferingDescriptor {
  id: string;
  provider: ProviderId;
  displayName: string;
  description?: string;
  websiteUrl?: string;
  /** Existing subscription offerings default to their provider's usage capability. */
  supportsSubscriptionUsage?: boolean;
  connectionKind?: "editable-routes" | "fixed-routes";
  routeConfig?: OfferingRouteConfig;
  /** core 声明键、UI 持有资产映射；缺失映射时 UI 使用自己的视觉回退。 */
  iconKey?: string;
  /** 不参与综合剩余与单卡加权的规范化分组键列表（如 `model-limits`、`other_models`）。 */
  excludedUsageGroups?: readonly string[];
  authMethods: ProviderAuthMethodDescriptor[];
  /** 接入点级套餐目录：同一供应商的不同接入点计费模式可以完全不同。 */
  plans: readonly ProviderPlanDescriptor[];
}

/**
 * One-time plan catalog entry. Runtime scoring only looks these up; it does not
 * re-guess names. `source` records how the multiplier was filled in:
 * published vendor ratio, or a one-time inference from the identifier / name.
 */
export type ProviderPlanSource = "published" | "inferred";

export interface ProviderPlanDescriptor {
  key: string;
  displayName: string;
  /**
   * Data-layer identifiers that map to this entry: either raw `usage.plan`
   * strings (exact on the normalized form — lowercased, whitespace / `_` / `-`
   * collapsed to spaces) or regex literals as pure fallback. Evaluation is
   * exact-first: all string keys across the offering are tried in declaration
   * order, then regexes in declaration order against the normalized string,
   * so a broad regex can never steal an exact hit.
   */
  match: readonly (string | RegExp)[];
  /** Weight `w` relative to the provider baseline. Must be finite and greater than 0. */
  multiplier: number;
  /**
   * 可选的多分组独立权重映射，键为规范化后的 `group.key`（如 `gemini_models`、
   * `claude_and_gpt_models`），值使用与 `multiplier` 相同的供应商基线刻度（有限正数）。
   */
  groupMultipliers?: Readonly<Record<string, number>>;
  source: ProviderPlanSource;
  /**
   * 仍可继续使用的旧订阅条目（新旧并存，见数据侧 §7 规则 1）。到期前仍按
   * multiplier 参与加权；到期后上游字符串消失、条目自然失配，无需运行时清理。
   */
  legacy?: boolean;
  /** 可选 legacy 到期日（ISO `YYYY-MM-DD`）；出现时必须同时有 `legacy: true`。 */
  legacyUntil?: string;
  /**
   * 倍率出处（官方定价 / 公告页）与核实时间（ISO `YYYY-MM-DD`）。核心内部
   * 事实，不进公开目录快照；published 条目应携带，便于漂移审计。
   */
  sourceUrl?: string;
  verifiedAt?: string;
}

export interface ProviderDescriptor {
  provider: ProviderId;
  displayName: string;
  iconKey?: string;
  offerings: ProviderOfferingDescriptor[];
  capabilities: readonly ProviderCapability[];
}
